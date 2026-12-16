#!/usr/bin/env node
// Keep special matrix values exact through expression -> env -> process.

const [id, actual] = process.argv.slice(2);
const expected = {
  spaces: 'hello world',
  colon: 'stage: blue',
  unicode: '中文 值：✅',
};
if (!(id in expected)) throw new Error(`Unknown special-value id: ${id}`);
if (actual !== expected[id]) throw new Error(`${id}: expected '${expected[id]}', got '${actual}'`);
console.log(`PASS L4-12 ${id}: ${actual}`);
