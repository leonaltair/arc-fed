# Monorepo delivery fixture

`targets.json` is the input to the L4 change-driven delivery example. It is deliberately
small, but models a real monorepo contract:

- `paths`: files owned by a target;
- `dependencies`: shared files that also require the target to be rebuilt;
- `name` / `node`: values passed through a dynamic matrix into a reusable workflow.

The workflows use deterministic changed-file fixtures (`contracts`, `docs`, `unrelated`)
so the test does not depend on which files happened to change in a push. In a real
pipeline, replace that fixture with `git diff --name-only` (or a changed-files action)
and pass the result to `scripts/select-targets.mjs --changed <path>` once per path.
