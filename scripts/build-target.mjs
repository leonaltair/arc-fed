#!/usr/bin/env node
// Produce a deterministic-schema build parcel for one dynamic-matrix target.

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const options = {};
for (let i = 0; i < args.length; i += 2) {
  if (!args[i]?.startsWith('--') || args[i + 1] === undefined) {
    throw new Error('Expected --name value pairs');
  }
  options[args[i].slice(2)] = args[i + 1];
}
for (const key of ['target', 'catalog', 'out', 'fingerprint']) {
  if (!options[key]) throw new Error(`--${key} is required`);
}

const catalog = JSON.parse(readFileSync(options.catalog, 'utf8'));
const target = catalog.targets.find((item) => item.name === options.target);
if (!target) throw new Error(`Target '${options.target}' is absent from ${options.catalog}`);

const parcel = {
  schemaVersion: 1,
  producer: 'l5-build-unit',
  target: target.name,
  requestedNode: String(target.node),
  actualNode: process.version,
  planFingerprint: options.fingerprint,
  runId: process.env.GITHUB_RUN_ID,
  runAttempt: process.env.GITHUB_RUN_ATTEMPT,
};
if (!parcel.runId || !parcel.runAttempt) throw new Error('GitHub run context is required');
const digest = createHash('sha256').update(JSON.stringify(parcel)).digest('hex');
parcel.digest = digest;

mkdirSync(dirname(options.out), { recursive: true });
writeFileSync(options.out, `${JSON.stringify(parcel, null, 2)}\n`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `digest=${digest}\n`);
console.log(`Built ${target.name}: digest=${digest}, node=${process.version}`);
