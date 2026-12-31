import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireFreshProvenance, validateFreshInventory }
  from './c7-fresh-deployed.mjs';

const manifest = JSON.parse(readFileSync(new URL('../c7-source-manifest.json', import.meta.url)));
const workflow = readFileSync(new URL('../../.github/workflows/deploy-c7-fresh-staging.yml',
  import.meta.url), 'utf8');
function fixtures() {
  const functions = Object.entries(manifest.functions).map(([id, reviewed]) => ({
    name: `projects/trennex-c7-staging/locations/asia-south1/functions/${id}`,
    state: 'ACTIVE', environment: 'GEN_2',
    buildConfig: { runtime: 'nodejs22', entryPoint: id },
    ...(reviewed.kind === 'event' ? { eventTrigger: {
      eventType: reviewed.endpoint.eventTrigger.eventType,
      retryPolicy: 'RETRY_POLICY_RETRY',
      eventFilters: [
        ...Object.entries(reviewed.endpoint.eventTrigger.eventFilters)
          .map(([attribute, value]) => ({ attribute, value })),
        ...Object.entries(reviewed.endpoint.eventTrigger.eventFilterPathPatterns)
          .map(([attribute, value]) => ({ attribute, value, operator: 'match-path-pattern' })),
      ],
    } } : {}),
    serviceConfig: { service: `projects/trennex-c7-staging/locations/asia-south1/services/${id}`,
      uri: `https://${id}.example.test`,
      serviceAccountEmail: `c7-${id === 'processOrderMetricContributions' ? 'metric'
        : ['listAdminOrders', 'listAdminOrderEvents', 'listAdminReviews'].includes(id)
          ? 'cursor' : 'runtime'}@trennex-c7-staging.iam.gserviceaccount.com`,
      ...(reviewed.kind === 'schedule' ? { ingressSettings: 'ALLOW_INTERNAL_ONLY' } : {}),
      timeoutSeconds: `${reviewed.endpoint.timeoutSeconds}s`,
      maxInstanceCount: reviewed.endpoint.maxInstances,
      maxInstanceRequestConcurrency: reviewed.endpoint.concurrency,
      secretEnvironmentVariables: ['listAdminOrders', 'listAdminOrderEvents', 'listAdminReviews']
        .includes(id) ? [{ key: 'ORDER_CURSOR_HMAC_KEY',
          secret: 'ORDER_CURSOR_HMAC_KEY', version: '1' }] : [] },
  }));
  const indexes = manifest.indexes.map((item) => ({ ...item, state: 'READY' }));
  return { functions, indexes };
}

test('exact fresh Function and index inventory passes, configuration drift fails', () => {
  const { functions, indexes } = fixtures();
  assert.equal(validateFreshInventory(functions, indexes), true);
  functions[0].serviceConfig.maxInstanceRequestConcurrency = 99;
  assert.throws(() => validateFreshInventory(functions, indexes), /FUNCTION_DRIFT/);
  functions[0].serviceConfig.maxInstanceRequestConcurrency = 10;
  indexes[0].fields[0].order = 'DESCENDING';
  assert.throws(() => validateFreshInventory(functions, indexes), /INDEX_DRIFT/);
});

test('fresh inventory rejects runtime identity, private schedule and event trigger drift', () => {
  const { functions, indexes } = fixtures();
  const byId = (id) => functions.find((item) => item.name.endsWith(`/functions/${id}`));
  byId('createOrder').serviceConfig.serviceAccountEmail =
    'c7-cursor@trennex-c7-staging.iam.gserviceaccount.com';
  assert.throws(() => validateFreshInventory(functions, indexes), /FUNCTION_DRIFT/);
  byId('createOrder').serviceConfig.serviceAccountEmail =
    'c7-runtime@trennex-c7-staging.iam.gserviceaccount.com';
  byId('processOrderMetricContributions').serviceConfig.ingressSettings = 'ALLOW_ALL';
  assert.throws(() => validateFreshInventory(functions, indexes), /FUNCTION_DRIFT/);
  byId('processOrderMetricContributions').serviceConfig.ingressSettings = 'ALLOW_INTERNAL_ONLY';
  delete byId('refreshInventoryAvailability').eventTrigger;
  assert.throws(() => validateFreshInventory(functions, indexes), /FUNCTION_DRIFT/);
});

test('a source SHA label, inventory alone or direct IAM cannot authorize release', () => {
  assert.throws(() => requireFreshProvenance({ releaseSha: 'a'.repeat(40),
    sourceContentVerified: false, effectiveIamVerified: true,
    rulesVerified: true, schedulerVerified: true, secretVerified: true }),
  /SOURCE_PROVENANCE_UNVERIFIED/);
  assert.throws(() => requireFreshProvenance({ sourceContentVerified: true,
    effectiveIamVerified: false, rulesVerified: true, schedulerVerified: true,
    secretVerified: true }), /EFFECTIVE_IAM_UNVERIFIED/);
  assert.throws(() => validateFreshInventory([], []), /INVENTORY_DRIFT/);
});

test('fresh deployment is default-disabled by its separate repository gate, ordered and project-bound', () => {
  assert.match(workflow, /^    if: \$\{\{ vars\.C7_DEPLOY_ENABLED == 'true' \}\}$/m);
  assert.doesNotMatch(workflow, /^    if: false$/m);
  assert.match(workflow, /environment: c7-staging/);
  assert.match(workflow, /project_id: trennex-c7-staging/);
  const close = workflow.indexOf('name: Close C7 checkout admission');
  const deploy = workflow.indexOf('name: Deploy exact reviewed Rules');
  const receipt = workflow.indexOf('name: Record deploy command completion');
  const verify = workflow.indexOf('name: Independently verify deployed artifacts');
  const initialize = workflow.indexOf('name: Initialize and reconcile empty C7 metrics');
  assert.ok(close > 0 && close < deploy && deploy < receipt
    && receipt < verify && verify < initialize);
  assert.doesNotMatch(workflow, /--mode open/);
});

test('fresh source binds dedicated runtime, cursor and metric identities', () => {
  const script = `const e=require('./functions/index.js'); console.log(JSON.stringify(Object.fromEntries(Object.entries(e).map(([k,v])=>[k,v.__endpoint.serviceAccountEmail]))))`;
  const output = JSON.parse(execFileSync(process.execPath, ['-e', script], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8',
    env: { ...process.env, GCLOUD_PROJECT: 'trennex-c7-staging',
      FIRESTORE_EMULATOR_HOST: '', FUNCTIONS_EMULATOR: '' },
  }));
  assert.equal(Object.keys(output).length, 88);
  for (const [name, account] of Object.entries(output)) {
    const role = name === 'processOrderMetricContributions' ? 'metric'
      : ['listAdminOrders', 'listAdminOrderEvents', 'listAdminReviews'].includes(name)
        ? 'cursor' : 'runtime';
    assert.equal(account, `c7-${role}@trennex-c7-staging.iam.gserviceaccount.com`);
  }
});
