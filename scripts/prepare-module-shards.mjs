#!/usr/bin/env node
// Reusable callee: turn one module's selected tasks into its own shard matrix.

import { appendFileSync } from 'node:fs';

const module = process.env.MODULE;
const tasks = JSON.parse(process.env.TASKS_JSON || '[]');
const chunkSize = Number(process.env.CHUNK_SIZE || 10);
if (!module || module === 'noop' || !tasks.length || !Number.isInteger(chunkSize) || chunkSize < 1) {
  throw new Error('A concrete module, tasks and positive chunk size are required');
}
if (tasks.some((id) => !id.startsWith(`${module}--task-`))) throw new Error('Task/module mismatch');
const groups = [];
for (let offset = 0; offset < tasks.length; offset += chunkSize) {
  const shard = Math.floor(offset / chunkSize) + 1;
  groups.push({
    group: `${module}--shard-${shard}`,
    module,
    shard,
    tasks: tasks.slice(offset, offset + chunkSize),
  });
}
if (!process.env.GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is required');
appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify({ include: groups })}\n`);
console.log(`${module}: ${tasks.length} tasks -> ${groups.length} nested shard jobs`);
