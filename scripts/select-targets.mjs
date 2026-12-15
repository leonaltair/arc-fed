#!/usr/bin/env node
// Select build targets from a monorepo catalog and emit a GitHub Actions matrix.
// No dependencies: suitable for a fresh hosted runner before setup/install steps.

import { appendFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

function usage() {
  return `Usage:
  node scripts/select-targets.mjs --catalog <file> --scope <all|contracts|docs|unrelated>
  node scripts/select-targets.mjs --catalog <file> --changed <path> [--changed <path> ...]

Path patterns support exact paths, '*' within one path segment, and a trailing '/**'.
When GITHUB_OUTPUT is set, matrix/count/names/fingerprint are appended to it.`;
}

const args = process.argv.slice(2);
let catalogPath;
let scope;
const changed = [];
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--catalog') catalogPath = args[++i];
  else if (arg === '--scope') scope = args[++i];
  else if (arg === '--changed') changed.push(args[++i]);
  else if (arg === '--help') {
    console.log(usage());
    process.exit(0);
  } else throw new Error(`Unknown or incomplete argument: ${arg}\n${usage()}`);
}
if (!catalogPath) throw new Error(`--catalog is required\n${usage()}`);
if (scope && changed.length) throw new Error('Use either --scope or --changed, not both');
if (!scope && !changed.length) throw new Error('Provide --scope or at least one --changed path');

const fixtures = {
  all: null,
  contracts: ['libs/contracts/version.txt'],
  docs: ['docs/guide.md'],
  unrelated: ['README.md'],
};
if (scope && !(scope in fixtures)) {
  throw new Error(`Unknown scope '${scope}'. Expected ${Object.keys(fixtures).join(', ')}`);
}
const changedFiles = scope ? fixtures[scope] : changed;

function matches(pattern, file) {
  if (pattern.endsWith('/**')) {
    const prefix = pattern.slice(0, -3);
    return file.startsWith(`${prefix}/`);
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]*');
  return new RegExp(`^${escaped}$`).test(file);
}

const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
if (!Array.isArray(catalog.targets)) throw new Error('Catalog must contain a targets array');

const targets = catalog.targets.filter((target) => {
  if (!target.name || !Array.isArray(target.paths) || !Array.isArray(target.dependencies)) {
    throw new Error('Every target needs name, paths and dependencies');
  }
  if (changedFiles === null) return true;
  return changedFiles.some((file) =>
    [...target.paths, ...target.dependencies].some((pattern) => matches(pattern, file)),
  );
});
const names = targets.map((target) => target.name);
if (new Set(names).size !== names.length) throw new Error('Target names must be unique');

// An empty matrix expands to no legs but can still fail a reusable-workflow call.
// A sentinel keeps matrix expansion valid; the caller skips it when count is zero.
const matrixTargets = targets.length
  ? targets
  : [{ name: 'noop', node: 22, paths: [], dependencies: [], sentinel: true }];
const matrix = { include: matrixTargets };
const fingerprint = createHash('sha256')
  .update(JSON.stringify({ changedFiles, targets }))
  .digest('hex');
const outputs = {
  matrix: JSON.stringify(matrix),
  count: String(targets.length),
  names: names.join(','),
  fingerprint,
};
if (process.env.GITHUB_OUTPUT) {
  for (const [key, value] of Object.entries(outputs)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
}
console.log(JSON.stringify({ changedFiles, ...outputs }, null, 2));
