#!/usr/bin/env node
// Build a PR-scoped, grouped task matrix before any matrix legs are created.

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const args = process.argv.slice(2);
const options = { changed: [] };
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--changed') options.changed.push(args[++i]);
  else if (['--catalog', '--scenario', '--out'].includes(arg)) options[arg.slice(2)] = args[++i];
  else throw new Error(`Unknown argument: ${arg}`);
}
if (!options.catalog || !options.out || (!options.scenario && !options.changed.length)) {
  throw new Error('Usage: plan-scoped-tasks.mjs --catalog <file> (--scenario <name>|--changed <path>...) --out <plan.json>');
}
const catalog = JSON.parse(readFileSync(options.catalog, 'utf8'));
const { tasksPerModule, chunkSize, moduleNames, dependents = {} } = catalog;
if (moduleNames.length !== 50 || tasksPerModule !== 20 || chunkSize !== 10) {
  throw new Error('This fixture expects 50 modules, 20 tasks/module and 10 tasks/group');
}
const scenarios = {
  full: null,
  'pr-impact': ['services/auth/login.ts'],
  'pr-single': ['services/payments/refund.ts'],
  'pr-unrelated': ['README.md'],
};
if (options.scenario && !(options.scenario in scenarios)) {
  throw new Error(`Unknown scenario '${options.scenario}'`);
}
const changed = options.scenario ? scenarios[options.scenario] : options.changed;
const selectedModules = new Set();
if (changed === null) moduleNames.forEach((name) => selectedModules.add(name));
else {
  for (const file of changed) {
    for (const name of moduleNames) {
      if (file.startsWith(`services/${name}/`)) selectedModules.add(name);
    }
  }
  // Include transitive dependents of changed modules.
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const name of [...selectedModules]) {
      for (const dependent of dependents[name] || []) {
        if (!selectedModules.has(dependent)) {
          selectedModules.add(dependent);
          expanded = true;
        }
      }
    }
  }
}

const groups = [];
for (const module of moduleNames) {
  if (!selectedModules.has(module)) continue;
  const tasks = Array.from({ length: tasksPerModule }, (_, index) =>
    `${module}--task-${String(index + 1).padStart(3, '0')}`);
  for (let offset = 0; offset < tasks.length; offset += chunkSize) {
    groups.push({
      group: `${module}--shard-${Math.floor(offset / chunkSize) + 1}`,
      module,
      shard: Math.floor(offset / chunkSize) + 1,
      tasks: tasks.slice(offset, offset + chunkSize),
    });
  }
}
const selectedTasks = groups.flatMap((group) => group.tasks);
const modules = moduleNames.filter((name) => selectedModules.has(name)).map((module) => ({
  module,
  tasks: groups.filter((group) => group.module === module).flatMap((group) => group.tasks),
  test_groups: groups.filter((group) => group.module === module),
}));
const fingerprint = createHash('sha256').update(JSON.stringify(groups)).digest('hex');
const plan = {
  schemaVersion: 1,
  scenario: options.scenario || 'custom-changes',
  changed,
  totalTasks: moduleNames.length * tasksPerModule,
  selectedCount: selectedTasks.length,
  unselectedCount: moduleNames.length * tasksPerModule - selectedTasks.length,
  groupCount: groups.length,
  fingerprint,
  modules,
  groups,
};
writeFileSync(options.out, `${JSON.stringify(plan, null, 2)}\n`);
const matrixGroups = groups.length
  ? groups
  : [{ group: 'noop', module: 'noop', shard: 0, tasks: [] }];
const matrixModules = modules.length
  ? modules
  : [{ module: 'noop', tasks: [] }];
const outputs = {
  matrix: JSON.stringify({ include: matrixGroups }),
  module_matrix: JSON.stringify({ include: matrixModules }),
  module_count: String(modules.length),
  count: String(plan.selectedCount),
  group_count: String(plan.groupCount),
  total: String(plan.totalTasks),
  fingerprint,
};
for (const [key, value] of Object.entries(outputs)) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `
### PR-scoped task plan

| Metric | Value |
| --- | ---: |
| Catalog tasks | ${plan.totalTasks} |
| Selected tasks | **${plan.selectedCount}** |
| Not selected (no jobs created) | **${plan.unselectedCount}** |
| Dynamic matrix jobs | **${plan.groupCount}** |

Plan fingerprint: \`${fingerprint}\`

${groups.length ? groups.map((g) => `- \`${g.group}\`: ${g.tasks.length} tasks`).join('\n') : 'No affected tasks; the report will pass as an explicit no-op.'}
`);
}
console.log(JSON.stringify({ ...outputs, unselected: plan.unselectedCount }, null, 2));
