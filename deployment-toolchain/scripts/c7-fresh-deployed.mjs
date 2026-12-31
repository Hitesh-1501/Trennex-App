import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { assertFreshExecution, FRESH_PROJECT, REGION, RELEASE_SHA } from './c7-fresh-identity.mjs';
import { authenticatedFreshGet } from './c7-fresh-collector.mjs';
import { authenticatedFreshSourceMedia, verifyFreshSourceProvenance }
  from './c7-fresh-source-provenance.mjs';
import { authenticatedFreshArtifactGet, collectFreshMetadata,
  collectFreshEffectiveIam } from './c7-fresh-artifact-evidence.mjs';
import { createRequire } from 'node:module';
import { inspect, transition, exactReplay } from './c7-fresh-release-state.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const manifest = JSON.parse(readFileSync(new URL('../c7-source-manifest.json', import.meta.url)));
const base = `projects/${FRESH_PROJECT}/locations/${REGION}`;
const exact = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const seconds = (value) => /^\d+s$/.test(String(value))
  ? Number(String(value).slice(0, -1)) : Number(value);

export function validateFreshInventory(functions, indexes) {
  if (!Array.isArray(functions) || !Array.isArray(indexes))
    throw Error('C7_FRESH_ARTIFACT_INVENTORY_UNAVAILABLE');
  const names = functions.map((item) => item.name?.split('/').at(-1)).sort();
  if (!exact(names, Object.keys(manifest.functions).sort())
      || new Set(names).size !== 88 || indexes.length !== 48)
    throw Error('C7_FRESH_ARTIFACT_INVENTORY_DRIFT');
  for (const fn of functions) {
    const id = fn.name?.split('/').at(-1);
    const reviewed = manifest.functions[id];
    const runtimeRole = id === 'processOrderMetricContributions' ? 'metric'
      : ['listAdminOrders', 'listAdminOrderEvents', 'listAdminReviews'].includes(id)
        ? 'cursor' : 'runtime';
    const expectedAccount = `c7-${runtimeRole}@${FRESH_PROJECT}.iam.gserviceaccount.com`;
    const event = reviewed.kind === 'event' ? reviewed.endpoint.eventTrigger : null;
    const expectedFilters = event ? [
      ...Object.entries(event.eventFilters || {}).map(([attribute, value]) => ({ attribute, value })),
      ...Object.entries(event.eventFilterPathPatterns || {}).map(([attribute, value]) =>
        ({ attribute, value, operator: 'match-path-pattern' })),
    ] : [];
    const observedFilters = fn.eventTrigger?.eventFilters || [];
    if (fn.name !== `${base}/functions/${id}` || fn.state !== 'ACTIVE'
        || fn.environment !== 'GEN_2' || fn.buildConfig?.runtime !== 'nodejs22'
        || fn.buildConfig?.entryPoint !== id
        || fn.serviceConfig?.serviceAccountEmail !== expectedAccount
        || (reviewed.kind === 'schedule' && fn.serviceConfig?.ingressSettings !== 'ALLOW_INTERNAL_ONLY')
        || (reviewed.kind === 'event' && !fn.eventTrigger)
        || (reviewed.kind !== 'event' && fn.eventTrigger)
        || (event && (fn.eventTrigger.eventType !== event.eventType
          || fn.eventTrigger.retryPolicy !== 'RETRY_POLICY_RETRY'
          || !exact(observedFilters.map((item) => JSON.stringify(item)).sort(),
            expectedFilters.map((item) => JSON.stringify(item)).sort())))
        || !fn.serviceConfig?.service?.startsWith(`${base}/services/`)
        || !fn.serviceConfig?.uri?.startsWith('https://')
        || (reviewed.endpoint.timeoutSeconds !== null
          && seconds(fn.serviceConfig?.timeoutSeconds) !== reviewed.endpoint.timeoutSeconds)
        || (reviewed.endpoint.maxInstances !== null
          && Number(fn.serviceConfig?.maxInstanceCount) !== reviewed.endpoint.maxInstances)
        || (reviewed.endpoint.concurrency !== null
          && Number(fn.serviceConfig?.maxInstanceRequestConcurrency) !== reviewed.endpoint.concurrency))
      throw Error('C7_FRESH_FUNCTION_DRIFT');
    const bindings = fn.serviceConfig.secretEnvironmentVariables || [];
    const cursor = ['listAdminOrders', 'listAdminOrderEvents', 'listAdminReviews'].includes(id);
    if (cursor && (bindings.length !== 1 || bindings[0].key !== 'ORDER_CURSOR_HMAC_KEY'
        || bindings[0].secret !== 'ORDER_CURSOR_HMAC_KEY' || !bindings[0].version)
        || !cursor && bindings.length)
      throw Error('C7_FRESH_SECRET_BINDING_DRIFT');
  }
  const key = (index) => JSON.stringify([index.collectionGroup, index.queryScope,
    index.fields.filter((field) => field.fieldPath !== '__name__')]);
  if (!exact(indexes.map(key).sort(), manifest.indexes.map(key).sort())
      || indexes.some((item) => item.state !== 'READY'))
    throw Error('C7_FRESH_INDEX_DRIFT');
  return true;
}

/** Only independently collected facts may set these flags in the live CLI.
 * This pure assertion is also used by negative tests. */
export function requireFreshProvenance(evidence) {
  if (evidence?.sourceContentVerified !== true)
    throw Error('C7_FRESH_SOURCE_PROVENANCE_UNVERIFIED');
  if (evidence?.effectiveIamVerified !== true)
    throw Error('C7_FRESH_EFFECTIVE_IAM_UNVERIFIED');
  if (evidence?.rulesVerified !== true || evidence?.schedulerVerified !== true
      || evidence?.secretVerified !== true)
    throw Error('C7_FRESH_INFRASTRUCTURE_UNVERIFIED');
  return createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
}

async function main() {
  if (process.argv.length !== 8 || process.argv[2] !== '--project'
      || process.argv[4] !== '--release-sha' || process.argv[6] !== '--run-id')
    throw Error('C7_FRESH_ARTIFACT_ARGUMENTS_INVALID');
  const args = { project: process.argv[3], releaseSha: process.argv[5],
    runId: process.argv[7] };
  assertFreshExecution(args);
  const operationId = process.env.C7_OPERATION_ID;
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(operationId || ''))
    throw Error('C7_FRESH_ARTIFACT_OPERATION_INVALID');
  initializeApp({ projectId: args.project });
  const db = getFirestore();
  const current = await inspect(db, args.releaseSha, args.runId);
  if (current.state !== 'ARTIFACTS_DEPLOYED') {
    process.stdout.write(`${JSON.stringify(await exactReplay(db,
      { ...args, operationId, nextState: 'ARTIFACTS_VERIFIED' }))}\n`);
    return;
  }
  if (current.revision !== 3) throw Error('C7_FRESH_ARTIFACT_STAGE_INVALID');
  const evidence = await collectVerifiedFreshArtifacts(db, args);
  const evidenceDigest = createHash('sha256').update(JSON.stringify({
    ...evidence, priorDigest: current.evidenceDigest,
  })).digest('hex');
  const result = await transition(db, { ...args, operationId, expectedRevision: 3,
    nextState: 'ARTIFACTS_VERIFIED', evidenceDigest });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

export async function collectVerifiedFreshArtifacts(db, args) {
  if (args.project !== FRESH_PROJECT || !RELEASE_SHA.test(args.releaseSha || ''))
    throw Error('C7_FRESH_ARTIFACT_IDENTITY_INVALID');
  const gate = await db.doc('checkoutAdmission/staging').get();
  if (gate.get('state') !== 'CLOSED' || gate.get('releaseSha') !== args.releaseSha
      || gate.get('revision') !== 1)
    throw Error('C7_FRESH_ADMISSION_NOT_CLOSED');
  const get = authenticatedFreshGet();
  const artifactGet = authenticatedFreshArtifactGet();
  const project = await get(`https://cloudresourcemanager.googleapis.com/v3/projects/${FRESH_PROJECT}`);
  const projectNumber = project.name?.split('/').at(-1);
  const functionPage = await get(`https://cloudfunctions.googleapis.com/v2/${base}/functions?pageSize=100`);
  if (functionPage.nextPageToken)
    throw Error('C7_FRESH_ARTIFACT_PAGINATION_UNVERIFIED');
  const metadata = await collectFreshMetadata(artifactGet, functionPage.functions || []);
  validateFreshInventory(functionPage.functions || [], metadata.indexes);
  const source = await verifyFreshSourceProvenance(functionPage.functions,
    projectNumber, authenticatedFreshSourceMedia());
  const iam = await collectFreshEffectiveIam(artifactGet, project, projectNumber);
  requireFreshProvenance({ sourceContentVerified: !!source.archiveDigest,
    effectiveIamVerified: !!iam.digest, rulesVerified: !!metadata.rulesets,
    schedulerVerified: !!metadata.scheduler, secretVerified: !!metadata.secret });
  return {
    releaseSha: args.releaseSha, runId: args.runId,
    source, iamDigest: iam.digest, metadataDigest: metadata.digest,
    admissionRevision: gate.get('revision'),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
