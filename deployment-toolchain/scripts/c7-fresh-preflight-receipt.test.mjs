import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureFreshPreflight, verifyFreshPreflight, PREFLIGHT_REF }
  from './c7-fresh-preflight-receipt.mjs';
import { validateFreshPlatform } from './c7-fresh-collector.mjs';
import { resolveFreshWriterPrincipals } from './c7-fresh-artifact-evidence.mjs';

const releaseSha = 'a'.repeat(40);
process.env.C7_PROVISIONING_PRINCIPAL = 'owner@example.test';
const evidence = () => ({ projectId: 'trennex-c7-staging', projectNumber: '123456789',
  state: 'ACTIVE', createTime: new Date().toISOString(), creationProof: 'b'.repeat(64),
  effectiveIamDigest: 'c'.repeat(64), database: {
    name: 'projects/trennex-c7-staging/databases/(default)',
    locationId: 'asia-south1', createTime: new Date().toISOString(),
  }, functions: [], services: [] });

function fixture() {
  let value;
  return { doc: (path) => {
    assert.equal(path, 'c7FreshPreflight/current');
    return { create: async (record) => {
      if (value) throw Error('ALREADY_EXISTS');
      value = record;
    }, get: async () => ({ exists: !!value, data: () => value }) };
  }, replace: (record) => { value = record; }, read: () => value };
}

test('capture requires protected preflight workflow and immutable create', async () => {
  const db = fixture();
  const data = evidence();
  const platform = { evidence: data, digest: validateFreshPlatform(data, releaseSha) };
  await assert.rejects(captureFreshPreflight(db, { releaseSha, runId: 'capture_12345' },
    platform, 'untrusted'), /CAPTURE_DENIED/);
  const receipt = await captureFreshPreflight(db, { releaseSha, runId: 'capture_12345' },
    platform, PREFLIGHT_REF);
  assert.equal(receipt.digest, platform.digest);
  await assert.rejects(captureFreshPreflight(db, { releaseSha, runId: 'capture_12345' },
    platform, PREFLIGHT_REF), /ALREADY_EXISTS/);
});

test('deployment verification fails closed on missing, changed or expired receipt', async () => {
  const db = fixture();
  await assert.rejects(verifyFreshPreflight(db, releaseSha), /RECEIPT_INVALID/);
  const data = evidence();
  const platform = { evidence: data, digest: validateFreshPlatform(data, releaseSha) };
  await captureFreshPreflight(db, { releaseSha, runId: 'capture_12345' },
    platform, PREFLIGHT_REF);
  await assert.rejects(verifyFreshPreflight(db, 'd'.repeat(40)), /RECEIPT_INVALID/);
  db.replace({ ...db.read(), digest: '0'.repeat(64) });
  await assert.rejects(verifyFreshPreflight(db, releaseSha), /RECEIPT_INVALID/);
  db.replace({ ...db.read(), digest: platform.digest,
    capturedAt: new Date(Date.now() - 91 * 86400000).toISOString() });
  await assert.rejects(verifyFreshPreflight(db, releaseSha), /RECEIPT_INVALID/);
});

test('deployment rechecks project, database, IAM and empty functions without LRO lookup', async () => {
  const db = fixture();
  const data = evidence();
  const platform = { evidence: data, digest: validateFreshPlatform(data, releaseSha) };
  await captureFreshPreflight(db, { releaseSha, runId: 'capture_12345' },
    platform, PREFLIGHT_REF);
  const project = { projectId: data.projectId, name: `projects/${data.projectNumber}`,
    state: 'ACTIVE', createTime: data.createTime };
  const get = async (url) => {
    if (url.includes('cloudresourcemanager')) return project;
    if (url.includes('firestore')) return data.database;
    if (url.includes('cloudfunctions') || url.includes('run.googleapis')) return {};
    throw Error(`Unexpected URL ${url}`);
  };
  const iam = async () => ({ digest: data.effectiveIamDigest });
  const result = await verifyFreshPreflight(db, releaseSha, get, () => {}, Date.now(), iam);
  assert.equal(result.digest, platform.digest);
  await assert.rejects(verifyFreshPreflight(db, releaseSha, get, () => {},
    Date.now(), async () => ({ digest: '0'.repeat(64) })), /WRITER_DRIFT/);
  project.createTime = '2020-01-01T00:00:00.000Z';
  await assert.rejects(verifyFreshPreflight(db, releaseSha, get, () => {},
    Date.now(), iam), /PROJECT_DRIFT/);
});

test('writer template resolves only an audited-format provisioning actor', () => {
  const writers = ['user:${C7_PROVISIONING_PRINCIPAL}',
    'serviceAccount:c7-runtime@trennex-c7-staging.iam.gserviceaccount.com'];
  assert.deepEqual(resolveFreshWriterPrincipals(writers, 'owner@example.test'),
    ['user:owner@example.test', writers[1]]);
  assert.throws(() => resolveFreshWriterPrincipals(writers, 'invalid'),
    /WRITER_IDENTITY_UNVERIFIED/);
  assert.throws(() => resolveFreshWriterPrincipals([writers[0], writers[0]],
    'owner@example.test'), /WRITER_IDENTITY_UNVERIFIED/);
});

test('separate capture workflow is variable-gated and cannot deploy or open checkout', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/preflight-c7-fresh-staging.yml',
    import.meta.url), 'utf8');
  assert.match(workflow, /if: \$\{\{ vars\.C7_PREFLIGHT_ENABLED == 'true' \}\}/);
  assert.match(workflow, /environment: c7-staging/);
  assert.match(workflow, /--mode capture-preflight/);
  assert.doesNotMatch(workflow, /firebase\.js deploy|--mode close|--mode open/);
});

test('all three release jobs have independent default-disabled repository gates', () => {
  const entries = [
    ['preflight-c7-fresh-staging.yml', 'C7_PREFLIGHT_ENABLED', 'c7-staging', 'C7_STAGING_PREFLIGHT_SERVICE_ACCOUNT'],
    ['deploy-c7-fresh-staging.yml', 'C7_DEPLOY_ENABLED', 'c7-staging', 'C7_STAGING_DEPLOY_SERVICE_ACCOUNT'],
    ['open-c7-fresh-staging.yml', 'C7_OPEN_ENABLED', 'c7-staging-open', 'C7_STAGING_OPEN_SERVICE_ACCOUNT'],
  ];
  for (const [file, gate, environment, account] of entries) {
    const source = readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8');
    assert.match(source, new RegExp(`^    if: \\$\\{\\{ vars\\.${gate} == 'true' \\}\\}$`, 'm'));
    assert.match(source, /workflow_dispatch:/);
    assert.match(source, /test "\$\{\{ github\.sha \}\}" = "\$\{\{ inputs\.reviewed_sha \}\}"/);
    assert.match(source, new RegExp(`environment: ${environment}`));
    assert.match(source, new RegExp(`service_account: \\$\\{\\{ vars\\.${account} \\}\\}`));
    assert.match(source, /group: firebase-staging-deploy/);
  }
});
