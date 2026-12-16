# PR-scoped task matrix fixture

The catalog defines 50 modules × 20 logical tasks = **1000 tasks**. Each module is
split into groups of 10 tasks, so a full run has 100 jobs rather than 1000 jobs.

`auth` models a shared change: its four dependents (`account`, `session`, `identity`,
`audit`) must also run. That produces 5 modules × 20 tasks = **100 selected tasks**,
grouped into **10 jobs**. The other 900 tasks never become skipped jobs.

The workflows use deterministic dispatch scenarios so anyone can reproduce the same
selection without creating a PR. For a real PR, call `plan-scoped-tasks.mjs` with one
`--changed <path>` argument per file from `git diff --name-only base...head`.
