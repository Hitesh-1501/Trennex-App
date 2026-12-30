import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { assertFreshExecution, FRESH_PROJECT, REGION } from './c7-fresh-identity.mjs';
import { authenticatedFreshGet } from './c7-fresh-collector.mjs';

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
    if (fn.name !== `${base}/functions/${id}` || fn.state !== 'ACTIVE'
        || fn.environment !== 'GEN_2' || fn.buildConfig?.runtime !== 'nodejs22'
        || fn.buildConfig?.entryPoint !== id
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

/** No Git SHA is inferred from a label or operator JSON. The currently
 * supported Firebase deploy path does not expose a verified source archive
 * digest in this collector, so release readiness remains closed. */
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
  const get = authenticatedFreshGet();
  const functionPage = await get(`https://cloudfunctions.googleapis.com/v2/${base}/functions?pageSize=100`);
  const indexPage = await get(`https://firestore.googleapis.com/v1/projects/${FRESH_PROJECT}/databases/(default)/collectionGroups/-/indexes?pageSize=100`);
  if (functionPage.nextPageToken || indexPage.nextPageToken)
    throw Error('C7_FRESH_ARTIFACT_PAGINATION_UNVERIFIED');
  validateFreshInventory(functionPage.functions || [], indexPage.indexes || []);
  // Complete independent source-archive and effective-IAM evidence is still
  // required. Do not synthesize VERIFIED from function inventory alone.
  requireFreshProvenance({ sourceContentVerified: false,
    effectiveIamVerified: false, rulesVerified: false,
    schedulerVerified: false, secretVerified: false });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
