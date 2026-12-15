#!/usr/bin/env node
// Request a GitHub OIDC token and validate the claims a cloud trust policy uses.
// The token is never logged; no cloud account or long-lived secret is required.

const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
if (!requestUrl || !requestToken) throw new Error('OIDC request variables are missing; grant id-token: write');

const url = new URL(requestUrl);
url.searchParams.set('audience', 'arc-fed-orchestration');
const response = await fetch(url, { headers: { authorization: `bearer ${requestToken}` } });
if (!response.ok) throw new Error(`OIDC endpoint returned HTTP ${response.status}`);
const body = await response.json();
if (!body.value) throw new Error('OIDC response did not contain a token');

const parts = body.value.split('.');
if (parts.length !== 3) throw new Error('OIDC credential is not a JWT');
const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
const expected = {
  iss: 'https://token.actions.githubusercontent.com',
  aud: 'arc-fed-orchestration',
  repository: process.env.GITHUB_REPOSITORY,
  ref: process.env.GITHUB_REF,
  event_name: 'workflow_dispatch',
};
for (const [key, value] of Object.entries(expected)) {
  if (claims[key] !== value) throw new Error(`${key}: expected '${value}', got '${claims[key]}'`);
}
const workflowPrefix = `${process.env.GITHUB_REPOSITORY}/.github/workflows/l6-runtime-delivery.yml@`;
if (!claims.job_workflow_ref?.startsWith(workflowPrefix)) {
  throw new Error(`Unexpected job_workflow_ref: ${claims.job_workflow_ref}`);
}
// GitHub may decorate sub with numeric owner/repository ids. Trust decisions should
// use the structured claims above instead of hard-coding one historical sub format.
if (!claims.sub?.startsWith('repo:') || !claims.sub.endsWith(`:ref:${claims.ref}`)) {
  throw new Error(`Unexpected subject: ${claims.sub}`);
}
console.log('OIDC token verified (signature verification belongs to the cloud provider).');
console.log(JSON.stringify({
  iss: claims.iss,
  aud: claims.aud,
  sub: claims.sub,
  repository: claims.repository,
  ref: claims.ref,
  job_workflow_ref: claims.job_workflow_ref,
}, null, 2));
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `
### OIDC identity (token not printed)

| Claim | Value |
| --- | --- |
| \`iss\` | \`${claims.iss}\` |
| \`aud\` | \`${claims.aud}\` |
| \`sub\` | \`${claims.sub}\` |
| \`job_workflow_ref\` | \`${claims.job_workflow_ref}\` |
`);
}
