#!/usr/bin/env node
// Verify one reusable-workflow parcel and its cross-workflow digest output.

import { readFileSync } from 'node:fs';

const [file, expectedTarget, expectedFingerprint, expectedDigest] = process.argv.slice(2);
if (!file || !expectedTarget || !expectedFingerprint || !expectedDigest) {
  throw new Error('Usage: verify-build.mjs <file> <target> <fingerprint> <digest>');
}
const parcel = JSON.parse(readFileSync(file, 'utf8'));
const checks = {
  target: expectedTarget,
  planFingerprint: expectedFingerprint,
  digest: expectedDigest,
  runId: process.env.GITHUB_RUN_ID,
  producer: 'l5-build-unit',
};
for (const [key, expected] of Object.entries(checks)) {
  if (parcel[key] !== expected) {
    throw new Error(`${key}: expected '${expected}', got '${parcel[key]}'`);
  }
}
if (!parcel.actualNode.startsWith(`v${parcel.requestedNode}.`)) {
  throw new Error(`Requested Node ${parcel.requestedNode}, got ${parcel.actualNode}`);
}
console.log(`Verified ${parcel.target}: nested workflow output and artifact agree (${parcel.digest})`);
