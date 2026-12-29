import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectC6WriterEvidence, createAuthenticatedGet, fieldOverrides, listBounded,
  rulesEvidence, validateCollectorRequest, validateFunctions,
  validateRun } from './c7-live-collector.mjs';

const project = 'trennex-staging-ebbeb';
const base = `projects/${project}/locations/asia-south1`;
const sha = 'a'.repeat(40);
const endpoint = { timeoutSeconds: 30, maxInstances: 2 };
const scheduledEndpoint = { timeoutSeconds: 60, maxInstances: 1 };
const reviewed = { functions: { listAdminOrders: { kind: 'callable', endpoint },
  processOrderMetricContributions: { kind: 'schedule', endpoint: scheduledEndpoint } } };
function fn(id, configuration = {}) {
  return { name: `${base}/functions/${id}`, environment: 'GEN_2', state: 'ACTIVE',
    buildConfig: { runtime: 'nodejs22', entryPoint: id },
    serviceConfig: { service: `${base}/services/${id}`, uri: `https://${id}.example.test`,
      timeoutSeconds: id === 'listAdminOrders' ? 30 : 60,
      maxInstanceCount: id === 'listAdminOrders' ? 2 : 1,
      ...(id === 'listAdminOrders' ? { secretEnvironmentVariables: [{
        key: 'ORDER_CURSOR_HMAC_KEY', secret: 'ORDER_CURSOR_HMAC_KEY', version: 'latest' }] } : {}) },
    ...configuration };
}
const functions = [fn('listAdminOrders'), fn('processOrderMetricContributions')];
const services = functions.map((item) => ({ name: item.serviceConfig.service,
  ingress: 'INGRESS_TRAFFIC_ALL', uri: item.serviceConfig.uri,
  traffic: [{ revision: `${item.name.split('/').at(-1)}-00001`, percent: 100 }] }));
const revisions = Object.fromEntries(functions.map((item) => [item.serviceConfig.service,
  [{ name: `${item.serviceConfig.service}/revisions/`
    + `${item.name.split('/').at(-1)}-00001` }]]));
const policies = Object.fromEntries(functions.map((item) => [item.serviceConfig.service,
  { bindings: [{ role: 'roles/run.invoker',
    members: ['serviceAccount:scheduler@example.test'] }] }]));
const jobs = [{ name: `${base}/jobs/firebase-schedule-processOrderMetricContributions-asia-south1`,
  state: 'ENABLED', httpTarget: { uri: 'https://processOrderMetricContributions.example.test',
    oidcToken: { serviceAccountEmail: 'scheduler@example.test' } } }];

test('collector rejects wrong identity, unsafe URLs and credential leakage routes', async () => {
  validateCollectorRequest({ project, releaseSha: sha });
  assert.throws(() => validateCollectorRequest({ project: 'trennex-ebbeb', releaseSha: sha }));
  const requested = [];
  const get = createAuthenticatedGet({ auth: { getClient: async () => ({
    getAccessToken: async () => ({ token: 'mock-token' }) }) },
  fetchImpl: async (url, options) => {
    requested.push([url.toString(), options.method]);
    return { ok: true, text: async () => '{}' };
  } });
  await get(`https://cloudfunctions.googleapis.com/v2/${base}/functions`);
  assert.equal(requested.length, 1);
  for (const url of [
    `https://cloudfunctions.googleapis.com/v2/projects/trennex-ebbeb/locations/asia-south1/functions`,
    `https://secretmanager.googleapis.com/v1/projects/${project}/secrets/key/versions/latest:access`,
    `https://evil.example.test/v1/projects/${project}/anything`,
  ]) await assert.rejects(get(url), /C7_COLLECTOR_URL_DENIED/);
});

test('bounded collector pagination rejects loops, truncation and unreachable regions', async () => {
  const url = `https://cloudfunctions.googleapis.com/v2/${base}/functions`;
  assert.deepEqual(await listBounded(async () => ({ functions: [{ name: 'one' }] }),
    url, 'functions'), [{ name: 'one' }]);
  await assert.rejects(listBounded(async () => ({ functions: [], nextPageToken: 'loop' }),
    url, 'functions'), /C7_COLLECTOR_PAGE_LOOP/);
  await assert.rejects(listBounded(async () => ({ functions: [], nextPageToken: 'next' }),
    url, 'functions', 1), /C7_COLLECTOR_PAGE_LIMIT/);
  await assert.rejects(listBounded(async () => ({ functions: [], unreachable: ['region'] }),
    url, 'functions'), /C7_COLLECTOR_REGION_UNREACHABLE/);
});

test('function and Run validation reject partial rollout, secret drift and missing Scheduler IAM', () => {
  validateFunctions(functions, reviewed);
  assert.throws(() => validateFunctions(functions.slice(0, 1), reviewed), /INVENTORY_DRIFT/);
  assert.throws(() => validateFunctions([fn('listAdminOrders', {
    serviceConfig: { ...functions[0].serviceConfig, secretEnvironmentVariables: [] } }),
  functions[1]], reviewed), /SECRET_BINDING_DRIFT/);
  validateRun(functions, services, revisions, policies, jobs);
  assert.throws(() => validateRun(functions, services.slice(1), revisions, policies, jobs),
    /RUN_INVENTORY_DRIFT/);
  assert.throws(() => validateRun(functions, services, revisions,
    { ...policies, [functions[1].serviceConfig.service]: { bindings: [] } }, jobs),
  /SCHEDULER_IAM_MISSING/);
  assert.throws(() => validateRun(functions, services, revisions, policies,
    [{ ...jobs[0], httpTarget: { ...jobs[0].httpTarget,
      uri: 'https://wrong-target.example.test' } }]), /SCHEDULER_IAM_MISSING/);
});

test('field and Rules evidence rejects mismatched override or revision source', async () => {
  const field = { name: `projects/${project}/databases/(default)/`
    + 'collectionGroups/products/fields/description',
  indexConfig: { indexes: [] } };
  assert.deepEqual(fieldOverrides([field]), [{ collectionGroup: 'products',
    fieldPath: 'description', indexes: [] }]);
  assert.throws(() => fieldOverrides([{ ...field, indexConfig: null }]));
  const release = `projects/${project}/releases/cloud.firestore`;
  const ruleset = `projects/${project}/rulesets/rules_01`;
  const content = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
  const get = async (url) => url.endsWith(release)
    ? { name: release, rulesetName: ruleset }
    : { name: ruleset, source: { files: [{ content }] } };
  assert.equal((await rulesEvidence(get, 'cloud.firestore', 'firestore.rules')).ruleset,
    ruleset);
  await assert.rejects(rulesEvidence(async (url) => url.endsWith(release)
    ? { name: release, rulesetName: ruleset }
    : { name: ruleset, source: { files: [{ content: 'allow read: if true;' }] } },
  'cloud.firestore', 'firestore.rules'), /RULES_SOURCE_DRIFT/);
});

test('C6 writer preflight inventories exact historical baseline without granting drain', async () => {
  const c6 = JSON.parse(readFileSync(new URL('../c6-reviewed-manifest.json',
    import.meta.url), 'utf8'));
  const service = `${base}/services/createorder`;
  const get = async (url) => {
    if (url.includes('/functions?')) return { functions: c6.exports.map((id) => ({
      name: `${base}/functions/${id}`,
      ...(id === 'createOrder' ? { serviceConfig: { service,
        uri: 'https://createorder.example.test' },
      url: 'https://asia-south1-trennex-staging-ebbeb.cloudfunctions.net/createOrder' } : {}) })) };
    if (url.includes('/revisions?')) return { revisions: [{ name: `${service}/revisions/old` }] };
    if (url.includes(':getIamPolicy')) return { bindings: [] };
    return { name: service, uri: 'https://createorder.example.test',
      traffic: [{ revision: 'old', percent: 100 }], ingress: 'INGRESS_TRAFFIC_ALL' };
  };
  const result = await collectC6WriterEvidence(get, { project, releaseSha: sha });
  assert.equal(result.evidence.artifactProvenance, 'UNVERIFIED');
  assert.equal(result.evidence.effectiveInheritedIam, 'UNVERIFIED');
  await assert.rejects(collectC6WriterEvidence(async (url) => {
    const value = await get(url);
    return value.functions ? { functions: value.functions.slice(1) } : value;
  }, { project, releaseSha: sha }), /C6_BASELINE_DRIFT/);
});
