import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertStagingIdentity, parseArgs, PROJECT, SHA }
  from './c7-staging-identity.mjs';
import { validateC7Indexes } from './c7-live-artifact.mjs';

const require = createRequire(import.meta.url);
const { GoogleAuth } = require('google-auth-library');
const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root,
  'deployment-toolchain/c7-source-manifest.json')));
const c6Manifest = JSON.parse(readFileSync(join(root,
  'deployment-toolchain/c6-reviewed-manifest.json')));
const REGION = 'asia-south1';
const BASE = `projects/${PROJECT}/locations/${REGION}`;
const DB = `projects/${PROJECT}/databases/(default)/collectionGroups/-`;
const HOSTS = new Set(['cloudfunctions.googleapis.com', 'run.googleapis.com',
  'cloudscheduler.googleapis.com', 'firestore.googleapis.com',
  'firebaserules.googleapis.com', 'secretmanager.googleapis.com']);
const identity = (object) => createHash('sha256').update(JSON.stringify(object)).digest('hex');
const exact = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const name = (item) => item?.name;

export function validateCollectorRequest({ project, releaseSha }) {
  if (project !== PROJECT || !SHA.test(releaseSha || ''))
    throw Error('C7_COLLECTOR_IDENTITY_INVALID');
}

export function createAuthenticatedGet({ fetchImpl = fetch,
  auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }) } = {}) {
  return async (url) => {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !HOSTS.has(target.hostname)
        || target.port || target.username || target.password || target.hash
        || !new RegExp(`^/v[12]/projects/${PROJECT}/`).test(target.pathname)
        || /:access|:run|:setIamPolicy|:patch|:delete/i.test(target.pathname))
      throw Error('C7_COLLECTOR_URL_DENIED');
    const client = await auth.getClient();
    const token = (await client.getAccessToken()).token;
    if (!token) throw Error('C7_COLLECTOR_WIF_UNAVAILABLE');
    const response = await fetchImpl(target, { method: 'GET',
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error('C7_COLLECTOR_API_UNAVAILABLE');
    const content = await response.text();
    if (content.length > 8 * 1024 * 1024) throw Error('C7_COLLECTOR_RESPONSE_TOO_LARGE');
    return JSON.parse(content);
  };
}

export async function listBounded(get, base, key, maxPages = 8) {
  const all = [], seen = new Set();
  let token = '';
  for (let page = 0; page < maxPages; page += 1) {
    const url = `${base}${base.includes('?') ? '&' : '?'}pageSize=100`
      + (token ? `&pageToken=${encodeURIComponent(token)}` : '');
    const value = await get(url);
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !Array.isArray(value[key]) && value[key] !== undefined
        || value.nextPageToken !== undefined && typeof value.nextPageToken !== 'string')
      throw Error('C7_COLLECTOR_PAGE_INVALID');
    if (value?.unreachable?.length) throw Error('C7_COLLECTOR_REGION_UNREACHABLE');
    all.push(...(value[key] || []));
    if (all.length > 800) throw Error('C7_COLLECTOR_INVENTORY_UNBOUNDED');
    token = value.nextPageToken || '';
    if (!token) return all;
    if (seen.has(token)) throw Error('C7_COLLECTOR_PAGE_LOOP');
    seen.add(token);
  }
  throw Error('C7_COLLECTOR_PAGE_LIMIT');
}

export function validateFunctions(functions, expected) {
  const ids = functions.map((item) => item.name?.split('/').at(-1)).sort();
  if (!exact(ids, Object.keys(expected.functions).sort())
      || new Set(ids).size !== ids.length)
    throw Error('C7_COLLECTOR_FUNCTION_INVENTORY_DRIFT');
  for (const item of functions) {
    const id = item.name.split('/').at(-1);
    const reviewed = expected.functions[id];
    if (item.name !== `${BASE}/functions/${id}` || item.environment !== 'GEN_2'
        || item.state !== 'ACTIVE' || item.buildConfig?.runtime !== 'nodejs22'
        || item.buildConfig?.entryPoint !== id
        || !item.serviceConfig?.service?.startsWith(`${BASE}/services/`)
        || !item.serviceConfig?.uri?.startsWith('https://')
        || reviewed.endpoint.timeoutSeconds !== null
          && Number(item.serviceConfig?.timeoutSeconds) !== reviewed.endpoint.timeoutSeconds
        || reviewed.endpoint.maxInstances !== null
          && Number(item.serviceConfig?.maxInstanceCount) !== reviewed.endpoint.maxInstances)
      throw Error('C7_COLLECTOR_FUNCTION_CONFIGURATION_DRIFT');
    const bindings = item.serviceConfig.secretEnvironmentVariables || [];
    const needsCursor = ['listAdminOrders', 'listAdminOrderEvents', 'listAdminReviews'].includes(id);
    if (needsCursor && (bindings.length !== 1
        || bindings[0].key !== 'ORDER_CURSOR_HMAC_KEY'
        || bindings[0].secret !== 'ORDER_CURSOR_HMAC_KEY'
        || !bindings[0].version)
        || !needsCursor && bindings.length)
      throw Error('C7_COLLECTOR_SECRET_BINDING_DRIFT');
    if (reviewed.kind === 'firestore' && !item.eventTrigger
        || reviewed.kind !== 'firestore' && item.eventTrigger)
      throw Error('C7_COLLECTOR_TRIGGER_DRIFT');
  }
}

export function validateRun(functions, services, revisions, policies, jobs) {
  const byName = new Map(services.map((item) => [item.name, item]));
  const expectedServices = new Set(functions.map((item) => item.serviceConfig.service));
  if (byName.size !== services.length || byName.size !== expectedServices.size
      || [...byName.keys()].some((item) => !expectedServices.has(item)))
    throw Error('C7_COLLECTOR_RUN_INVENTORY_DRIFT');
  for (const fn of functions) {
    const service = byName.get(fn.serviceConfig.service);
    const revisionList = revisions[fn.serviceConfig.service];
    const policy = policies[fn.serviceConfig.service];
    if (!service || service.name !== fn.serviceConfig.service
        || !Array.isArray(revisionList) || !revisionList.length
        || !policy || !Array.isArray(policy.bindings)
        || !['INGRESS_TRAFFIC_ALL', 'INGRESS_TRAFFIC_INTERNAL_ONLY',
          'INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER'].includes(service.ingress)
        || !Array.isArray(service.traffic)
        || service.traffic.some((route) => route.tag
          && (!route.revision || !(route.uri || route.tagUri)?.startsWith('https://')))
        || !service.uri?.startsWith('https://')
        || service.traffic.some((route) => route.revision
          && !revisionList.some((revision) => revision.name.endsWith(`/${route.revision}`))))
      throw Error('C7_COLLECTOR_RUN_EVIDENCE_INCOMPLETE');
  }
  const schedule = jobs.filter((job) => job.name?.includes('processOrderMetricContributions'));
  if (schedule.length !== 1 || schedule[0].state !== 'ENABLED'
      || !schedule[0].httpTarget?.oidcToken?.serviceAccountEmail
      || !schedule[0].httpTarget?.uri?.startsWith('https://'))
    throw Error('C7_COLLECTOR_SCHEDULER_EVIDENCE_INCOMPLETE');
  const scheduled = functions.find((item) => item.name.endsWith(
    '/functions/processOrderMetricContributions'));
  const iam = policies[scheduled?.serviceConfig?.service];
  const invoker = `serviceAccount:${schedule[0].httpTarget.oidcToken.serviceAccountEmail}`;
  if (!scheduled || !iam.bindings.some((binding) => binding.role === 'roles/run.invoker'
      && binding.members?.includes(invoker))
      || ![scheduled.url, scheduled.serviceConfig.uri,
        byName.get(scheduled.serviceConfig.service)?.uri]
        .includes(schedule[0].httpTarget.uri))
    throw Error('C7_COLLECTOR_SCHEDULER_IAM_MISSING');
  return schedule[0];
}

export function fieldOverrides(fields) {
  return fields.map((field) => {
    const match = new RegExp(`^projects/${PROJECT}/databases/\\(default\\)/`
      + 'collectionGroups/([^/]+)/fields/([^/]+)$').exec(field.name || '');
    if (!match || !Array.isArray(field.indexConfig?.indexes))
      throw Error('C7_COLLECTOR_FIELD_OVERRIDE_INVALID');
    return { collectionGroup: match[1], fieldPath: match[2],
      indexes: field.indexConfig.indexes,
      ...(field.ttlConfig?.state === 'ACTIVE' ? { ttl: true } : {}) };
  });
}

export async function rulesEvidence(get, releaseId, localFile) {
  const releaseName = `projects/${PROJECT}/releases/${releaseId}`;
  const release = await get(`https://firebaserules.googleapis.com/v1/${releaseName}`);
  if (release.name !== releaseName
      || !release.rulesetName?.startsWith(`projects/${PROJECT}/rulesets/`))
    throw Error('C7_COLLECTOR_RULES_RELEASE_INVALID');
  const ruleset = await get(`https://firebaserules.googleapis.com/v1/${release.rulesetName}`);
  const files = ruleset.source?.files;
  if (ruleset.name !== release.rulesetName || !Array.isArray(files)
      || files.length !== 1 || typeof files[0].content !== 'string'
      || files[0].content.replaceAll('\r\n', '\n') !== readFileSync(join(root, localFile), 'utf8')
        .replaceAll('\r\n', '\n'))
    throw Error('C7_COLLECTOR_RULES_SOURCE_DRIFT');
  return { release: release.name, ruleset: ruleset.name,
    sha256: createHash('sha256').update(files[0].content).digest('hex') };
}

export async function collectC7Evidence(get, { project, releaseSha,
  expected = manifest } = {}) {
  validateCollectorRequest({ project, releaseSha });
  const functions = await listBounded(get,
    `https://cloudfunctions.googleapis.com/v2/${BASE}/functions`, 'functions');
  validateFunctions(functions, expected);
  const services = await listBounded(get,
    `https://run.googleapis.com/v2/${BASE}/services`, 'services');
  const revisions = {}, policies = {};
  for (const serviceName of new Set(functions.map((item) => item.serviceConfig.service))) {
    revisions[serviceName] = await listBounded(get,
      `https://run.googleapis.com/v2/${serviceName}/revisions`, 'revisions');
    policies[serviceName] = await get(
      `https://run.googleapis.com/v1/${serviceName}:getIamPolicy?options.requestedPolicyVersion=3`);
  }
  const jobs = await listBounded(get,
    `https://cloudscheduler.googleapis.com/v1/${BASE}/jobs`, 'jobs');
  const scheduler = validateRun(functions, services, revisions, policies, jobs);
  const indexes = await listBounded(get,
    `https://firestore.googleapis.com/v1/${DB}/indexes`, 'indexes');
  const fields = await listBounded(get,
    `https://firestore.googleapis.com/v1/${DB}/fields?filter=`
      + encodeURIComponent('indexConfig.usesAncestorConfig:false OR ttlConfig:*'), 'fields');
  validateC7Indexes({ status: 'success', result: { indexes, fieldOverrides: fieldOverrides(fields) } });
  const secret = await get(`https://secretmanager.googleapis.com/v1/`
    + `projects/${PROJECT}/secrets/ORDER_CURSOR_HMAC_KEY`);
  if (secret.name !== `projects/${PROJECT}/secrets/ORDER_CURSOR_HMAC_KEY`)
    throw Error('C7_COLLECTOR_SECRET_METADATA_INVALID');
  const bucket = `${PROJECT}.firebasestorage.app`;
  const firestoreRules = await rulesEvidence(get, 'cloud.firestore', 'firestore.rules');
  const storageRules = await rulesEvidence(get, `firebase.storage/${bucket}`, 'storage.rules');
  const evidence = { schemaVersion: 1, project, releaseSha,
    functions, services, revisions, policies, scheduler, indexes,
    fieldOverrides: fieldOverrides(fields), secret: { name: secret.name },
    firestoreRules, storageRules,
    // Firebase CLI does not currently place the reviewed Git SHA in an
    // independently verifiable deployed artifact field. Never promote this
    // source comparison to release attestation without provenance evidence.
    artifactProvenance: 'UNVERIFIED', effectiveInheritedIam: 'UNVERIFIED' };
  return { evidence, digest: identity(evidence) };
}

export async function collectC6WriterEvidence(get, { project, releaseSha }) {
  validateCollectorRequest({ project, releaseSha });
  const functions = await listBounded(get,
    `https://cloudfunctions.googleapis.com/v2/${BASE}/functions`, 'functions');
  const ids = functions.map((item) => item.name?.split('/').at(-1)).sort();
  if (!exact(ids, [...c6Manifest.exports].sort()))
    throw Error('C7_OLD_WRITER_C6_BASELINE_DRIFT');
  const writer = functions.find((item) => item.name === `${BASE}/functions/createOrder`);
  const serviceName = writer?.serviceConfig?.service;
  if (!serviceName?.startsWith(`${BASE}/services/`))
    throw Error('C7_OLD_WRITER_SERVICE_UNAVAILABLE');
  const service = await get(`https://run.googleapis.com/v2/${serviceName}`);
  const revisions = await listBounded(get,
    `https://run.googleapis.com/v2/${serviceName}/revisions`, 'revisions');
  const policy = await get(`https://run.googleapis.com/v1/${serviceName}`
    + ':getIamPolicy?options.requestedPolicyVersion=3');
  const evidence = { project, releaseSha, functions, services: [service],
    revisions: { [serviceName]: revisions }, policies: { [serviceName]: policy },
    artifactProvenance: 'UNVERIFIED', effectiveInheritedIam: 'UNVERIFIED' };
  return { evidence, digest: identity(evidence) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.mode !== 'collect' || process.env.C7_CONFIRM_PROJECT !== PROJECT)
    throw Error('C7_COLLECTOR_EXPLICIT_STAGING_CONFIRMATION_REQUIRED');
  assertStagingIdentity(args);
  const { evidence, digest } = await collectC7Evidence(createAuthenticatedGet(), args);
  // Print only metadata. Secret values, access tokens and raw IAM are never logged.
  process.stdout.write(`${JSON.stringify({ project: evidence.project,
    releaseSha: evidence.releaseSha, digest,
    functions: evidence.functions.length, indexes: evidence.indexes.length,
    overrides: evidence.fieldOverrides.length,
    artifactProvenance: evidence.artifactProvenance,
    effectiveInheritedIam: evidence.effectiveInheritedIam })}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
