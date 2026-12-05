import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const validation = readFileSync(new URL('../../.github/workflows/pr-validation.yml', import.meta.url), 'utf8');
const deployment = readFileSync(new URL('../../.github/workflows/deploy-staging.yml', import.meta.url), 'utf8');
const emulatorJob = validation.split(/^  firebase-emulators:\s*$/m)[1]?.split(/^  catalog:\s*$/m)[0];

function condition(stepName) {
  const escaped = stepName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = emulatorJob?.match(new RegExp(`^      - name: ${escaped}\\r?\\n        if: ([^\\r\\n]+)$`, 'm'));
  assert.ok(match, `Missing ${stepName} event boundary`);
  return match[1];
}

function applies(expression, workflow, eventName, ref) {
  return runInNewContext(expression, {
    github: { workflow, event_name: eventName, ref },
  });
}

test('only direct PR and master push validation select the exact-match exception', () => {
  assert.match(validation, /^name: PR validation$/m);
  assert.match(validation, /^  pull_request:\s*$/m);
  assert.match(validation, /^  push:\r?\n    branches: \[master\]$/m);
  assert.match(validation, /^  workflow_call:\s*$/m);

  const isolated = condition('Validate reviewed isolated emulator findings');
  const strict = condition('Require zero emulator findings on reusable deployment calls');
  for (const [workflow, event, ref, expected] of [
    ['PR validation', 'pull_request', 'refs/pull/19/merge', true],
    ['PR validation', 'push', 'refs/heads/master', true],
    ['PR validation', 'push', 'refs/heads/feature', false],
    ['PR validation', 'workflow_dispatch', 'refs/heads/master', false],
    ['Deploy Firebase staging', 'workflow_dispatch', 'refs/heads/master', false],
    ['Deploy Firebase staging', 'push', 'refs/heads/master', false],
    ['Other reusable caller', 'pull_request', 'refs/pull/19/merge', false],
  ]) {
    assert.equal(applies(isolated, workflow, event, ref), expected,
      `isolated: ${workflow}/${event}/${ref}`);
    assert.equal(applies(strict, workflow, event, ref), !expected,
      `strict: ${workflow}/${event}/${ref}`);
  }
  assert.match(emulatorJob, /run: node scripts\/verify-emulator-audit\.mjs pr /);
  assert.match(emulatorJob, /run: node scripts\/verify-emulator-audit\.mjs strict /);
});

test('isolated emulator job has read-only permissions and no deployment authority', () => {
  assert.match(validation, /^permissions:\r?\n  contents: read$/m);
  assert.match(emulatorJob, /^    permissions:\r?\n      contents: read$/m);
  assert.match(emulatorJob, /uses: actions\/checkout@v7\r?\n        with:\r?\n          persist-credentials: false/);
  assert.match(emulatorJob, /--project demo-trennex/);
  assert.doesNotMatch(validation,
    /id-token:|secrets\.|vars\.|google-github-actions\/auth|firebase deploy|environment:|download-artifact/);
  assert.match(emulatorJob, /uses: actions\/upload-artifact@v4/);
});

test('reusable staging validation stays strict before privileged installation', () => {
  assert.match(deployment,
    /^  checks:\r?\n    uses: \.\/\.github\/workflows\/pr-validation\.yml$/m);
  assert.match(deployment, /^permissions:\r?\n  contents: read$/m);
  assert.match(deployment,
    /^  deploy:[\s\S]*?    permissions:\r?\n      contents: read\r?\n      id-token: write/m);
  const functionsAudit = deployment.indexOf('npm audit --package-lock-only --audit-level=low');
  const cliAudit = deployment.indexOf('npm audit --package-lock-only --audit-level=low', functionsAudit + 1);
  const install = deployment.indexOf('npm ci --prefix firebase-tests');
  const auth = deployment.indexOf('google-github-actions/auth@v3');
  assert.ok(functionsAudit >= 0 && cliAudit > functionsAudit && install > cliAudit && auth > install);
  assert.doesNotMatch(deployment, /verify-emulator-audit\.mjs pr|download-artifact/);
});
