import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectOldWriterRoutes, requireOldWriterBarrier }
  from './c7-old-writer-barrier.mjs';

const project = 'trennex-staging-ebbeb';
const serviceName = `projects/${project}/locations/asia-south1/services/createorder`;
const evidence = { functions: [{ name: `projects/${project}/locations/asia-south1/functions/createOrder`,
  url: 'https://asia-south1-trennex-staging-ebbeb.cloudfunctions.net/createOrder',
  serviceConfig: { service: serviceName, uri: 'https://createorder.run.app' } }],
services: [{ name: serviceName, uri: 'https://createorder.run.app',
  ingress: 'INGRESS_TRAFFIC_ALL', traffic: [{ revision: 'createorder-00001',
    tag: 'old', tagUri: 'https://old---createorder.run.app' }] }],
revisions: { [serviceName]: [{ name: `${serviceName}/revisions/createorder-00001` }] },
policies: { [serviceName]: { bindings: [{ role: 'roles/run.invoker', members: ['allUsers'] }] } } };

test('old writer route inventory includes callable, Run and tagged revision paths', () => {
  const result = inspectOldWriterRoutes(evidence);
  assert.equal(result.routeCount, 3);
  assert.equal(result.taggedRevisions, 1);
  assert.equal(result.executionDrainVerified, false);
  assert.throws(() => inspectOldWriterRoutes({ ...evidence, revisions: {} }),
    /ROUTE_EVIDENCE_INCOMPLETE/);
  assert.throws(() => inspectOldWriterRoutes({ ...evidence,
    services: [{ ...evidence.services[0], traffic: [{ tag: 'old' }] }] }),
  /ROUTE_EVIDENCE_INCOMPLETE/);
});

test('route metadata and timeout assertions cannot authorize a barrier', () => {
  assert.throws(() => requireOldWriterBarrier(inspectOldWriterRoutes(evidence)),
    /EFFECTIVE_IAM_UNVERIFIED/);
  assert.throws(() => requireOldWriterBarrier({ inheritedIamVerified: true,
    executionDrainVerified: true, timeoutElapsed: true }),
  /EXECUTION_DRAIN_UNPROVEN/);
});
