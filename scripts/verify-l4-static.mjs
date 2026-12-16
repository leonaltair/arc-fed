#!/usr/bin/env node
// Validate static matrix expansion, conditional step outcomes and shard coverage.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('Usage: verify-l4-static.mjs <merged-artifact-directory>');
const files = readdirSync(dir).sort();
const expected = [
  'cartesian-ubuntu-20.txt', 'cartesian-ubuntu-22.txt',
  'cartesian-macos-20.txt', 'cartesian-macos-22.txt',
  'include-ubuntu-20.txt', 'include-ubuntu-22.txt', 'include-macos-22.txt',
  'exclude-ubuntu-22.txt', 'exclude-macos-20.txt', 'exclude-macos-22.txt',
  'conditional-enabled.json', 'conditional-disabled.json',
  'shard-0.json', 'shard-1.json', 'shard-2.json',
].sort();
if (JSON.stringify(files) !== JSON.stringify(expected)) {
  throw new Error(`Matrix artifact set mismatch\nexpected=${expected.join(',')}\nactual=${files.join(',')}`);
}
const text = (name) => readFileSync(join(dir, name), 'utf8').trim();
const json = (name) => JSON.parse(text(name));
const tools = {
  'include-ubuntu-20.txt': 'tool=pnpm',
  'include-ubuntu-22.txt': 'tool=',
  'include-macos-22.txt': 'tool=npm',
};
for (const [file, value] of Object.entries(tools)) {
  if (text(file) !== value) throw new Error(`${file}: expected '${value}', got '${text(file)}'`);
}
if (json('conditional-enabled.json').outcome !== 'success') throw new Error('Enabled step did not run');
if (json('conditional-disabled.json').outcome !== 'skipped') throw new Error('Disabled step was not skipped');

const shards = [0, 1, 2].map((index) => json(`shard-${index}.json`));
const items = shards.flatMap((shard) => shard.items).sort((a, b) => a - b);
if (JSON.stringify(items) !== JSON.stringify(Array.from({ length: 10 }, (_, i) => i))) {
  throw new Error(`Shard coverage is incomplete or overlapping: ${JSON.stringify(shards)}`);
}
for (const shard of shards) {
  if (shard.total !== 3 || shard.items.some((item) => item % 3 !== shard.index)) {
    throw new Error(`Invalid shard assignment: ${JSON.stringify(shard)}`);
  }
}
console.log('PASS L4-01/02/03: exact matrix expansion');
console.log('PASS L4-06: step-level if alternatives run/skip correctly');
console.log('PASS L4-10: 3 shards cover items 0..9 exactly once');
