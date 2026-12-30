import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
    serviceConfig: { service: `projects/trennex-c7-staging/locations/asia-south1/services/${id}`,
      uri: `https://${id}.example.test`,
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

test('fresh workflow remains disabled, ordered and project-bound', () => {
  assert.match(workflow, /if: false/);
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
