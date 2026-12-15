#!/usr/bin/env node
// Fan-in verification: prove that matrix artifacts arrived exactly once, then
// render a release manifest and a human-readable job summary.

import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const required = {
  ARTIFACT_DIR: process.env.ARTIFACT_DIR,
  EXPECTED_NAMES: process.env.EXPECTED_NAMES ?? '',
  EXPECTED_COUNT: process.env.EXPECTED_COUNT,
  PLAN_FINGERPRINT: process.env.PLAN_FINGERPRINT,
  GITHUB_RUN_ID: process.env.GITHUB_RUN_ID,
};
for (const [key, value] of Object.entries(required)) {
  if (value === undefined) throw new Error(`${key} is required`);
}
const expectedNames = required.EXPECTED_NAMES ? required.EXPECTED_NAMES.split(',').sort() : [];
if (Number(required.EXPECTED_COUNT) !== expectedNames.length) {
  throw new Error('Expected count and target names disagree');
}

// upload-artifact uses the least common ancestor of `path` as the archive root.
// Uploading `delivery/` therefore produces <target>.json, not delivery/<target>.json.
const deliveryDir = required.ARTIFACT_DIR;
let files = [];
try {
  files = readdirSync(deliveryDir).filter((name) => name.endsWith('.json')).sort();
} catch (error) {
  if (error.code !== 'ENOENT' || expectedNames.length) throw error;
}
const parcels = files.map((file) => JSON.parse(readFileSync(join(deliveryDir, file), 'utf8')));
const actualNames = parcels.map((parcel) => parcel.target).sort();
if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
  throw new Error(`Targets: expected ${expectedNames.join(',') || '<none>'}, got ${actualNames.join(',') || '<none>'}`);
}
if (new Set(actualNames).size !== actualNames.length) throw new Error('Duplicate target parcel');
for (const parcel of parcels) {
  if (parcel.planFingerprint !== required.PLAN_FINGERPRINT) {
    throw new Error(`${parcel.target}: stale plan fingerprint`);
  }
  if (parcel.runId !== required.GITHUB_RUN_ID) throw new Error(`${parcel.target}: wrong run id`);
}

const manifest = {
  schemaVersion: 1,
  runId: required.GITHUB_RUN_ID,
  planFingerprint: required.PLAN_FINGERPRINT,
  targets: parcels.map(({ target, digest, actualNode }) => ({ target, digest, node: actualNode })),
};
writeFileSync('release-manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `manifest=${JSON.stringify(manifest)}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const lines = [
    '',
    '### L4/L5 · Fan-in release manifest',
    '',
    `- Plan fingerprint: \`${required.PLAN_FINGERPRINT.slice(0, 12)}\``,
    `- Unique artifacts merged: **${parcels.length}**`,
    '',
    '| Target | Node | Digest |',
    '| --- | --- | --- |',
    ...parcels.map((p) => `| \`${p.target}\` | \`${p.actualNode}\` | \`${p.digest.slice(0, 12)}\` |`),
  ];
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}
console.log(`Fan-in verified: ${parcels.length} artifact(s), targets=${actualNames.join(',') || '<none>'}`);
