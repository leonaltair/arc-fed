#!/usr/bin/env node
// Assert runtime-only matrix behavior from the GitHub Jobs API.

import { appendFileSync, readFileSync } from 'node:fs';

const [pagesFile, mode] = process.argv.slice(2);
if (!pagesFile || !['basic', 'failure', 'limit'].includes(mode)) {
  throw new Error('Usage: verify-l4-runtime.mjs <gh-api-slurp-json> <basic|failure|limit>');
}
const pages = JSON.parse(readFileSync(pagesFile, 'utf8'));
const jobs = pages.flatMap((page) => page.jobs);
const select = (prefix) => jobs.filter((job) => job.name.startsWith(prefix));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const intervals = (job) => {
  assert(job.started_at && job.completed_at, `${job.name}: missing timestamps`);
  return [Date.parse(job.started_at), Date.parse(job.completed_at)];
};
const maxOverlap = (selected) => {
  const events = selected.flatMap((job) => {
    const [start, end] = intervals(job);
    return [[start, 1], [end, -1]];
  }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let maximum = 0;
  for (const [, delta] of events) {
    current += delta;
    maximum = Math.max(maximum, current);
  }
  return maximum;
};
const summary = [];
if (mode === 'basic') {
  const parallel = select('L4-05 parallel/');
  assert(parallel.length === 4, `L4-05: expected 4 jobs, got ${parallel.length}`);
  assert(parallel.every((job) => job.conclusion === 'success'), 'L4-05: a parallel leg failed');
  const maximum = maxOverlap(parallel);
  assert(maximum <= 2, `L4-05: observed ${maximum} concurrent jobs, limit is 2`);
  summary.push(`L4-05 max-parallel=2; observed maximum=${maximum}`);

  const leases = select('L4-09 lease/');
  assert(leases.length === 4, `L4-09: expected 4 jobs, got ${leases.length}`);
  for (const lane of ['a', 'b']) {
    const sameLane = leases.filter((job) => job.name.startsWith(`L4-09 lease/${lane}/`));
    assert(sameLane.length === 2, `L4-09 ${lane}: expected two contenders`);
    const [first, second] = sameLane.sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
    const [, firstEnd] = intervals(first);
    const [secondStart] = intervals(second);
    assert(secondStart >= firstEnd, `L4-09 ${lane}: jobs in one concurrency group overlapped`);
  }
  summary.push('L4-09 lanes a/b: same-group jobs did not overlap');

  const expectedNames = new Map([
    ['spaces', 'L4-12 special/hello world'],
    ['colon', 'L4-12 special/stage: blue'],
    ['unicode', 'L4-12 special/中文 值：✅'],
  ]);
  for (const [id, name] of expectedNames) {
    const job = jobs.find((candidate) => candidate.name === name);
    assert(job, `L4-12 ${id}: API job name was not preserved: ${name}`);
    assert(job.labels.includes('ubuntu-latest'), `L4-12 ${id}: unexpected runs-on labels ${job.labels}`);
    assert(job.conclusion === 'success', `L4-12 ${id}: job failed`);
  }
  summary.push('L4-12 spaces/colon/Chinese names and ubuntu runs-on preserved');
} else if (mode === 'failure') {
  const bad = jobs.find((job) => job.name === 'L4-04 failure/bad');
  const good = jobs.filter((job) => job.name === 'L4-04 failure/good-1' || job.name === 'L4-04 failure/good-2');
  assert(bad?.conclusion === 'failure', 'L4-04/13: bad leg did not really fail');
  assert(good.length === 2 && good.every((job) => job.conclusion === 'success'), 'L4-04/13: good legs did not complete');
  for (const [lane, outcome] of [['bad', 'failure'], ['good-1', 'skipped'], ['good-2', 'skipped']]) {
    const marker = JSON.parse(readFileSync(`markers/failure-${lane}.json`, 'utf8'));
    assert(marker.outcome === outcome, `L4-04/13 ${lane}: expected marker ${outcome}, got ${marker.outcome}`);
  }
  summary.push('L4-04/13: bad=failure, good-1/good-2=success with fail-fast=false');
} else {
  const limited = select('L4-11 limit/');
  assert(limited.length === 256, `L4-11: expected 256 jobs, got ${limited.length}`);
  assert(limited.every((job) => job.conclusion === 'success'), 'L4-11: a limit leg failed');
  const indexes = limited.map((job) => Number(job.name.slice('L4-11 limit/'.length))).sort((a, b) => a - b);
  assert(indexes.every((value, index) => value === index), 'L4-11: matrix indexes are not exactly 0..255');
  summary.push('L4-11: 256/256 jobs completed successfully');
}
for (const line of summary) console.log(`PASS ${line}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### L4 runtime API assertions\n\n${summary.map((line) => `- ${line}`).join('\n')}\n`);
}
