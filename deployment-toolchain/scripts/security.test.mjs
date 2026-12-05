import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { validateAudit, validateAuthorization, claimOnce } from './security.mjs';

const report = JSON.parse(await readFile(new URL('../fixtures/reviewed-audit.json', import.meta.url)));
const lockfileBytes = await readFile(new URL('../package-lock.json', import.meta.url));
const lockfile = JSON.parse(lockfileBytes);
const policy = JSON.parse(await readFile(new URL('../deployment-audit-policy.json', import.meta.url)));
const now = new Date('2026-12-06T00:00:00Z');
const clone = (value) => structuredClone(value);
const audit = (overrides = {}) => ({ report, lockfile, lockfileBytes, policy, mode: 'controlled', auditExitCode: 1, now, ...overrides });
const auth = (overrides = {}) => ({ policy, now, event: 'workflow_dispatch', ref: 'refs/heads/master', runAttempt: 1,
  commit: 'a'.repeat(40), approvedCommit: 'a'.repeat(40), artifactDigest: 'b'.repeat(64),
  approvedDigest: 'b'.repeat(64), approvalId: '123e4567-e89b-42d3-a456-426614174000',
  dispatchApprovalId: '123e4567-e89b-42d3-a456-426614174000',
  ownerApproval: 'yes', bucket: 'trennex-staging-ebbeb-c4-claims',
  stagingProjectNumber: '123456789012', target: 'trennex-staging-ebbeb', ...overrides });

test('exact reviewed deployment graph passes only controlled mode', () => {
  assert.deepEqual(validateAudit(audit()), { findings: 15, advisories: 26 });
  assert.throws(() => validateAudit(audit({ mode: 'strict' })), /zero findings/);
});
test('hosted pubsub inherited path variant matches only reviewed lockfile relationships', async () => {
  const hosted = JSON.parse(await readFile(new URL('../fixtures/hosted-audit-47517665445.json', import.meta.url)));
  assert.deepEqual(validateAudit(audit({ report: hosted })), { findings: 15, advisories: 26 });
  const extra = clone(hosted);
  extra.vulnerabilities['@google-cloud/pubsub'].via.push('rimraf');
  assert.throws(() => validateAudit(audit({ report: extra })), /Unexpected inherited paths/);
  const missing = clone(hosted);
  missing.vulnerabilities['@google-cloud/pubsub'].via = ['google-gax'];
  assert.throws(() => validateAudit(audit({ report: missing })), /Unexpected inherited paths/);
  const brokenEdge = clone(lockfile);
  delete brokenEdge.packages['node_modules/@google-cloud/pubsub'].dependencies['google-gax'];
  assert.throws(() => validateAudit(audit({ report: hosted, lockfile: brokenEdge })), /Invalid reviewed alternate inherited paths/);
});
test('new advisory and inherited path fail closed', () => {
  const extra = clone(report); extra.vulnerabilities.tar.via.push({ ...extra.vulnerabilities.tar.via[0], url: 'https://github.com/advisories/GHSA-zzzz-zzzz-zzzz' });
  assert.throws(() => validateAudit(audit({ report: extra })), /Unexpected root advisory/);
  const path = clone(report); path.vulnerabilities['@google-cloud/pubsub'].via.push('rimraf');
  assert.throws(() => validateAudit(audit({ report: path })), /inherited paths/);
});
test('version, lock hash, severity and malformed audit are rejected', () => {
  const drift = clone(lockfile); drift.packages['node_modules/tar'].version = '7.5.25';
  assert.throws(() => validateAudit(audit({ lockfile: drift })), /Version drift/);
  assert.throws(() => validateAudit(audit({ lockfileBytes: Buffer.from('wrong') })), /SHA-256 mismatch/);
  const critical = clone(report); critical.vulnerabilities.tar.severity = 'critical'; critical.metadata.vulnerabilities.high--; critical.metadata.vulnerabilities.critical++;
  assert.throws(() => validateAudit(audit({ report: critical })), /Critical finding/);
  assert.throws(() => validateAudit(audit({ report: { error: 'unavailable' } })), /Audit unavailable/);
});
test('expired policy, project, commit and artifact mismatch fail closed', () => {
  assert.throws(() => validateAudit(audit({ now: new Date('2026-12-12T00:00:00Z') })), /expired/);
  assert.throws(() => validateAuthorization(auth({ target: 'trennex-ebbeb' })), /Staging target/);
  assert.throws(() => validateAuthorization(auth({ approvedCommit: 'c'.repeat(40) })), /commit mismatch/);
  assert.throws(() => validateAuthorization(auth({ approvedDigest: 'c'.repeat(64) })), /digest mismatch/);
  assert.throws(() => validateAuthorization(auth({ runAttempt: 2 })), /first-attempt/);
  assert.throws(() => validateAuthorization(auth({ ownerApproval: '' })), /approval missing/);
  assert.throws(() => validateAuthorization(auth({ dispatchApprovalId: 'different' })), /authorization ID mismatch/);
  assert.throws(() => validateAuthorization(auth({ now: new Date('2026-12-12T00:00:00Z') })), /expired/);
});
test('atomic storage claim prevents reused and concurrent authorization', async () => {
  const authorization = validateAuthorization(auth());
  let claimed = false;
  const fetchImpl = async (url, options) => {
    if (typeof url === 'string') {
      assert.match(url, /trennex-staging-ebbeb-c4-claims/);
      return { ok: true, json: async () => ({ projectNumber: '123456789012' }) };
    }
    assert.equal(url.searchParams.get('ifGenerationMatch'), '0');
    assert.equal(url.searchParams.get('name'), authorization.objectName);
    assert.equal(options.method, 'POST');
    if (claimed) return { status: 412, ok: false };
    claimed = true;
    return { status: 200, ok: true };
  };
  const attempts = await Promise.allSettled([claimOnce({ authorization, token: 'test', fetchImpl }),
    claimOnce({ authorization, token: 'test', fetchImpl })]);
  assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter((result) => result.status === 'rejected').length, 1);
  await assert.rejects(claimOnce({ authorization, token: 'test', fetchImpl }), /already claimed/);
});

test('one-use claim rejects a bucket outside the staging project', async () => {
  const authorization = validateAuthorization(auth());
  await assert.rejects(claimOnce({ authorization, token: 'test', fetchImpl: async () => ({
    ok: true, json: async () => ({ projectNumber: '999999999999' }),
  }) }), /not verified in the staging project/);
});

test('workflow YAML preserves credential isolation and strict default deployment', async () => {
  const { parse } = createRequire(import.meta.url)('yaml');
  const workflow = parse(await readFile(new URL('../../.github/workflows/deploy-c4-controlled-staging.yml', import.meta.url), 'utf8'));
  assert.equal(workflow.jobs.prepare.permissions.contents, 'read');
  assert.equal(workflow.jobs.prepare.permissions['id-token'], undefined);
  assert.equal(workflow.jobs.deploy.permissions['id-token'], 'write');
  assert.equal(workflow.jobs.deploy.environment, 'staging');
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  const prepare = JSON.stringify(workflow.jobs.prepare.steps);
  const deploy = JSON.stringify(workflow.jobs.deploy.steps);
  assert.doesNotMatch(prepare, /google-github-actions\/auth|STAGING_WIF_PROVIDER|id-token/);
  assert.match(prepare, /npm ci --prefix deployment-toolchain --ignore-scripts/);
  assert.match(deploy, /security\.mjs.*claim/);
  assert.match(deploy, /no-package-managers/);
  assert.doesNotMatch(deploy, /npm ci --prefix|npm install|actions\/upload-artifact/);
  const strict = await readFile(new URL('../../.github/workflows/deploy-staging.yml', import.meta.url), 'utf8');
  assert.match(strict, /Require clean Firebase CLI lockfile before privileged install/);
  assert.match(strict, /npm audit --package-lock-only --audit-level=low/);
  assert.doesNotMatch(strict, /deployment-audit-policy|C4_APPROVED_ARTIFACT_DIGEST/);
});
