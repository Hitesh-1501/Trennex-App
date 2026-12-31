import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateFreshFields, validateFreshRules, validateFreshScheduler,
  validateFreshSecret, validateFreshEffectiveIam, collectFreshEffectiveIam,
  authenticatedFreshArtifactGet }
  from './c7-fresh-artifact-evidence.mjs';

const project = 'trennex-c7-staging';
const root = `projects/${project}`;
const manifest = JSON.parse(readFileSync(new URL('../c7-source-manifest.json', import.meta.url)));
const fields = manifest.fieldOverrides.map((item) => ({
  name: `${root}/databases/(default)/collectionGroups/${item.collectionGroup}/fields/${item.fieldPath}`,
  indexConfig: { usesAncestorConfig: false, indexes: item.indexes },
  ...(item.ttl ? { ttlConfig: { state: 'ACTIVE' } } : {}),
}));

test('exact field overrides and active TTL pass; drift fails', () => {
  assert.equal(validateFreshFields(fields), true);
  assert.throws(() => validateFreshFields(fields.slice(1)), /OVERRIDE_DRIFT/);
  assert.throws(() => validateFreshFields(fields.map((item, index) => index === 0
    ? { ...item, ttlConfig: { state: 'CREATING' } } : item)), /OVERRIDE_DRIFT/);
});

test('Rules release identity and actual immutable ruleset source must match', () => {
  const fsRelease = { name: `${root}/releases/cloud.firestore`,
    rulesetName: `${root}/rulesets/firestore1` };
  const stRelease = { name: `${root}/releases/firebase.storage/${project}.firebasestorage.app`,
    rulesetName: `${root}/rulesets/storage1` };
  const fsRuleset = { name: fsRelease.rulesetName, source: { files: [
    { name: 'firestore.rules', content: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
  ] } };
  const stRuleset = { name: stRelease.rulesetName, source: { files: [
    { name: 'storage.rules', content: readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8') },
  ] } };
  assert.equal(validateFreshRules(fsRelease, fsRuleset, stRelease, stRuleset), true);
  assert.throws(() => validateFreshRules(fsRelease, { ...fsRuleset,
    source: { files: [{ name: 'firestore.rules', content: 'allow read, write: if true;' }] } },
  stRelease, stRuleset), /RULES_RELEASE_DRIFT/);
});

test('Scheduler and one-secret accessor reject public invocation or broad grants', () => {
  const account = `c7-metric@${project}.iam.gserviceaccount.com`;
  const uri = 'https://metric.example.test';
  const job = { name: `${root}/locations/asia-south1/jobs/firebase-schedule-processOrderMetricContributions-asia-south1`,
    schedule: '*/5 * * * *', state: 'ENABLED', httpTarget: { httpMethod: 'POST', uri,
      oidcToken: { serviceAccountEmail: account } } };
  const policy = { bindings: [{ role: 'roles/run.invoker',
    members: [`serviceAccount:${account}`] }] };
  assert.equal(validateFreshScheduler(job, { serviceConfig: { uri } }, policy), true);
  assert.throws(() => validateFreshScheduler(job, { serviceConfig: { uri } }, {
    bindings: [{ role: 'roles/run.invoker', members: ['allUsers'] }],
  }), /SCHEDULER_DRIFT/);
  const secret = { name: `${root}/secrets/ORDER_CURSOR_HMAC_KEY` };
  const cursor = `serviceAccount:c7-cursor@${project}.iam.gserviceaccount.com`;
  const secretPolicy = { bindings: [{ role: 'roles/secretmanager.secretAccessor',
    members: [cursor] }] };
  const functions = ['listAdminOrderEvents', 'listAdminOrders', 'listAdminReviews']
    .map((id) => ({ name: `${root}/locations/asia-south1/functions/${id}`,
      serviceConfig: { secretEnvironmentVariables: [{ key: 'ORDER_CURSOR_HMAC_KEY' }] } }));
  const versions = [{ name: `${secret.name}/versions/1`, state: 'ENABLED' }];
  assert.equal(validateFreshSecret(secret, secretPolicy, functions, versions), true);
  assert.throws(() => validateFreshSecret(secret, { bindings: [{
    role: 'roles/secretmanager.secretAccessor', members: ['allUsers'],
  }] }, functions, versions), /SECRET_SCOPE_DRIFT/);
  assert.throws(() => validateFreshSecret(secret, secretPolicy, functions,
    [{ ...versions[0], state: 'DISABLED' }]), /SECRET_SCOPE_DRIFT/);
});

test('incomplete IAM analysis and unapproved writers fail closed', () => {
  const analysis = { fullyExplored: true, mainAnalysis: { fullyExplored: true,
    analysisResults: [{ fullyExplored: true, iamBinding: { role: 'roles/datastore.user' },
      identityList: { identities: [{ name: 'serviceAccount:approved@example.test' }] } }] } };
  assert.equal(validateFreshEffectiveIam(analysis,
    ['serviceAccount:approved@example.test']), true);
  assert.throws(() => validateFreshEffectiveIam(analysis, []), /UNVERIFIED/);
  assert.throws(() => validateFreshEffectiveIam({ ...analysis, fullyExplored: false },
    ['serviceAccount:approved@example.test']), /UNVERIFIED/);
  assert.throws(() => validateFreshEffectiveIam(analysis,
    ['serviceAccount:other@example.test']), /UNAUTHORIZED_WRITER/);
  assert.throws(() => validateFreshEffectiveIam({ ...analysis,
    serviceAccountImpersonationAnalysis: [{ fullyExplored: true,
      analysisResults: [{ fullyExplored: true, iamBinding: {},
        identityList: { identities: [{ name: 'user:unreviewed@example.test' }] } }] }],
  }, ['serviceAccount:approved@example.test']), /UNAUTHORIZED_WRITER/);
});

test('effective IAM uses actual organization or personal project scope', async () => {
  const seen = [];
  const get = async (url) => {
    const target = new URL(url);
    seen.push(target.pathname);
    const query = target.searchParams;
    const secret = query.get('analysisQuery.accessSelector.permissions')
      === 'secretmanager.versions.access';
    return { fullyExplored: true, mainAnalysis: {
      fullyExplored: true, analysisQuery: {
        scope: query.get('analysisQuery.scope'),
        resourceSelector: { fullResourceName: query.get('analysisQuery.resourceSelector.fullResourceName') },
        accessSelector: { permissions: [query.get('analysisQuery.accessSelector.permissions')] },
      }, analysisResults: [{ fullyExplored: true, iamBinding: {},
        identityList: { identities: [{ name: secret
          ? `serviceAccount:c7-cursor@${project}.iam.gserviceaccount.com`
          : 'serviceAccount:writer@example.test' }] } }],
    } };
  };
  const personal = { name: 'projects/123456789', projectId: project };
  await collectFreshEffectiveIam(get, personal, '123456789',
    ['serviceAccount:writer@example.test']);
  assert.equal(seen.length, 4);
  assert.ok(seen.every((path) => path === '/v1/projects/123456789:analyzeIamPolicy'));
  seen.length = 0;
  await collectFreshEffectiveIam(get, { ...personal, parent: 'organizations/55555' },
    '123456789', ['serviceAccount:writer@example.test']);
  assert.ok(seen.every((path) => path === '/v1/organizations/55555:analyzeIamPolicy'));
});

test('artifact collector blocks secret values and arbitrary URLs before auth', async () => {
  const get = authenticatedFreshArtifactGet({ auth: {
    getClient: () => { throw Error('CREDENTIALS_REQUESTED'); },
  } });
  for (const url of [
    `https://secretmanager.googleapis.com/v1/${root}/secrets/ORDER_CURSOR_HMAC_KEY/versions/latest:access`,
    `https://firebaserules.googleapis.com/v1/projects/other/rulesets/abc`,
    `https://run.googleapis.com/v2/${root}/locations/asia-south1/services/createorder:delete`,
  ]) await assert.rejects(get(url), /URL_DENIED/);
});
