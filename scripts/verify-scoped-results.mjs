#!/usr/bin/env node
// Stable required-check report: verify results and prove unselected tasks did not
// become skipped matrix jobs.

import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [planFile, resultsDir, pagesFile] = process.argv.slice(2);
if (!planFile || !resultsDir || !pagesFile) throw new Error('Missing plan/results/jobs arguments');
const plan = JSON.parse(readFileSync(planFile, 'utf8'));
const pages = JSON.parse(readFileSync(pagesFile, 'utf8'));
const jobs = pages.flatMap((page) => page.jobs);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const expectedIds = plan.groups.flatMap((group) => group.tasks).sort();
const actual = [];
let files = [];
try {
  files = readdirSync(resultsDir).filter((name) => name.endsWith('.json')).sort();
} catch (error) {
  if (error.code !== 'ENOENT' || plan.selectedCount) throw error;
}
assert(files.length === plan.groupCount, `Expected ${plan.groupCount} result files, got ${files.length}`);
for (const group of plan.groups) {
  const file = join(resultsDir, `result-${group.group}.json`);
  const result = JSON.parse(readFileSync(file, 'utf8'));
  assert(result.group === group.group, `${file}: wrong group`);
  assert(result.fingerprint === plan.fingerprint, `${file}: stale plan`);
  assert(result.runId === process.env.GITHUB_RUN_ID, `${file}: wrong run`);
  actual.push(...result.results.map((task) => task.id));
  assert(result.results.every((task) => task.status === 'success'), `${file}: a logical task failed`);
  assert(JSON.stringify(result.results.map((task) => task.id).sort()) === JSON.stringify([...group.tasks].sort()), `${file}: wrong tasks`);
}
actual.sort();
assert(JSON.stringify(actual) === JSON.stringify(expectedIds), 'Selected tasks are missing, duplicated or unexpected');

const hierarchy = process.argv[5] || 'flat';
if (hierarchy === 'reusable') {
  const modules = [...new Set(plan.groups.map((group) => group.module))];
  const nestedJobs = jobs.filter((job) => job.name.startsWith('scoped/') && !job.name.includes('${{'));
  for (const module of modules) {
    const moduleJobs = nestedJobs.filter((job) => job.name.startsWith(`scoped/${module} / `));
    const expectedGroups = plan.groups.filter((group) => group.module === module);
    assert(moduleJobs.length === expectedGroups.length + 1,
      `${module}: expected prepare + ${expectedGroups.length} nested shards, got ${moduleJobs.map((job) => job.name)}`);
    assert(moduleJobs.filter((job) => job.name.endsWith('/ prepare')).length === 1,
      `${module}: missing reusable prepare job`);
    for (const group of expectedGroups) {
      const shard = moduleJobs.filter((job) => job.name.endsWith(`/ ${group.group}`));
      assert(shard.length === 1, `${group.group}: missing or duplicate caller/called shard name`);
      assert(shard[0].conclusion === 'success', `${group.group}: nested shard failed`);
    }
  }
  assert(nestedJobs.length === plan.groupCount + modules.length,
    `Unexpected nested job count: ${nestedJobs.map((job) => job.name)}`);
  assert(nestedJobs.every((job) => job.conclusion === 'success'), 'A nested reusable job did not succeed');
} else {
  const expectedJobNames = plan.groups.map((group) => `scoped/${group.group}`).sort();
  const concreteJobs = jobs.filter((job) => job.name.startsWith('scoped/') && !job.name.includes('${{'));
  const actualJobNames = concreteJobs.map((job) => job.name).sort();
  assert(JSON.stringify(actualJobNames) === JSON.stringify(expectedJobNames),
    `PR check noise or missing jobs: expected ${expectedJobNames.join(',') || '<none>'}; got ${actualJobNames.join(',') || '<none>'}`);
  assert(concreteJobs.every((job) => job.conclusion === 'success'), 'A concrete scoped job did not succeed');
  assert(concreteJobs.every((job) => job.conclusion !== 'skipped'), 'An unselected task became a skipped job');
}
if (plan.selectedCount) assert(process.env.TEST_RESULT === 'success', `Expected test=success, got ${process.env.TEST_RESULT}`);
else assert(process.env.TEST_RESULT === 'skipped', `Expected empty test=skipped, got ${process.env.TEST_RESULT}`);

const message = `${plan.selectedCount}/${plan.totalTasks} tasks passed in ${plan.groupCount} jobs; ${plan.unselectedCount} unselected tasks created no jobs`;
console.log(`PASS ${message}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `
### pull-request-validation

- **${message}**
- Result artifacts match the plan fingerprint and contain no duplicates.
- Jobs API matches the exact selected group set; no unselected skipped matrix legs.
`);
}
