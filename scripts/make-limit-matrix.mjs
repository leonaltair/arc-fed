#!/usr/bin/env node
import { appendFileSync } from 'node:fs';

const matrix = {
  include: Array.from({ length: 256 }, (_, index) => ({ index })),
};
if (!process.env.GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is required');
appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(matrix)}\n`);
console.log('Generated the documented matrix upper-bound case: 256 jobs');
