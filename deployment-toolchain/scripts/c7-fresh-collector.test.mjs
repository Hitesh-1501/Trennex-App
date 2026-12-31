import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFreshPlatform, collectFreshPlatform, authenticatedFreshGet }
  from './c7-fresh-collector.mjs';

const project = 'trennex-c7-staging';
const sha = 'a'.repeat(40);
const now = Date.parse('2027-01-10T00:00:00Z');
const value = { projectId: project, projectNumber: '1234567890', state: 'ACTIVE',
  creationProof: 'b'.repeat(64),
  effectiveIamDigest: 'c'.repeat(64),
  createTime: '2027-01-01T00:00:00Z', database: {
    name: `projects/${project}/databases/(default)`, locationId: 'asia-south1',
    createTime: '2027-01-01T00:01:00Z' }, functions: [], services: [] };

test('fresh project proof requires new exact project, database and no writers', () => {
  assert.match(validateFreshPlatform(value, sha, now), /^[0-9a-f]{64}$/);
  for (const changed of [
    { ...value, projectId: 'trennex-staging-ebbeb' },
    { ...value, createTime: '2020-01-01T00:00:00Z' },
    { ...value, functions: [{ name: 'createOrder' }] },
    { ...value, services: [{ name: 'createorder' }] },
    { ...value, database: { ...value.database, locationId: 'nam5' } },
  ]) assert.throws(() => validateFreshPlatform(changed, sha, now));
});

test('collector refuses arbitrary URLs before obtaining a token', async () => {
  const get = authenticatedFreshGet({ auth: { getClient: () => { throw Error('TOKEN_REQUESTED'); } } });
  for (const url of ['https://cloudresourcemanager.googleapis.com/v3/projects/trennex-ebbeb',
    'https://evil.example/v3/projects/trennex-c7-staging',
    'https://secretmanager.googleapis.com/v1/projects/trennex-c7-staging/secrets/ORDER_CURSOR_HMAC_KEY/versions/latest:access',
    'https://run.googleapis.com/v2/projects/trennex-c7-staging/locations/asia-south1/services/checkout',
    'http://cloudfunctions.googleapis.com/v2/projects/trennex-c7-staging/locations/asia-south1/functions'])
    await assert.rejects(get(url), /URL_DENIED/);
});

test('preflight rejects paginated writer inventory, not just first empty page', async () => {
  const created = new Date().toISOString();
  const get = async (url) => url.includes('/operations/')
    ? { name: 'operations/create-project-123456789', done: true,
      metadata: { createTime: created, ready: true, gettable: true },
      response: { projectId: project, name: 'projects/1234567890',
        parent: 'organizations/55555', state: 'ACTIVE' } }
    : url.includes('cloudresourcemanager')
    ? { projectId: project, name: 'projects/1234567890', state: 'ACTIVE',
      parent: 'organizations/55555', createTime: created }
    : url.includes('firestore.googleapis') ? value.database
      : url.includes('cloudfunctions') ? { nextPageToken: 'hidden-page' } : {};
  await assert.rejects(collectFreshPlatform(get, sha, {
    operationName: 'operations/create-project-123456789',
    provisioningPrincipal: 'provisioner@example.test',
    workflowRef: 'Hitesh-1501/Trennex-App/.github/workflows/deploy-c7-fresh-staging.yml@refs/heads/master',
    audit: async () => [{ insertId: 'creation', timestamp: created, protoPayload: {
      resourceName: 'projects/1234567890', methodName: 'CreateProject',
      serviceName: 'cloudresourcemanager.googleapis.com',
      authenticationInfo: { principalEmail: 'provisioner@example.test' },
    } }],
    writerPrincipals: ['serviceAccount:reviewed@example.test'],
    artifactGet: async (url) => {
      const params = new URL(url).searchParams;
      return { fullyExplored: true, mainAnalysis: {
        fullyExplored: true, analysisQuery: { scope: 'organizations/55555',
          resourceSelector: { fullResourceName: params.get('analysisQuery.resourceSelector.fullResourceName') },
          accessSelector: { permissions: [params.get('analysisQuery.accessSelector.permissions')] } },
        analysisResults: [] },
      };
    },
  }), /UNBOUNDED/);
});
