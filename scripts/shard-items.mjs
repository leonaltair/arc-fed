#!/usr/bin/env node
// Emit one deterministic shard; the aggregator proves union=completeness and no overlap.

import { writeFileSync } from 'node:fs';

const [indexText, totalText, out] = process.argv.slice(2);
const index = Number(indexText);
const total = Number(totalText);
if (!Number.isInteger(index) || !Number.isInteger(total) || index < 0 || index >= total || !out) {
  throw new Error('Usage: shard-items.mjs <zero-based-index> <total> <output>');
}
const items = Array.from({ length: 10 }, (_, item) => item).filter((item) => item % total === index);
writeFileSync(out, `${JSON.stringify({ index, total, items }, null, 2)}\n`);
