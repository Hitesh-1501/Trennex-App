import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { FRESH_PROJECT, REGION, RELEASE_SHA } from './c7-fresh-identity.mjs';
import { authenticatedFreshAudit, validateFreshCreationProof }
  from './c7-fresh-project-provenance.mjs';
import { authenticatedFreshArtifactGet, collectFreshEffectiveIam }
  from './c7-fresh-artifact-evidence.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const { GoogleAuth } = require('google-auth-library');
const prefix = `projects/${FRESH_PROJECT}/locations/${REGION}`;
const allowedPaths = new Map([
  ['cloudresourcemanager.googleapis.com', new Set([`/v3/projects/${FRESH_PROJECT}`])],
  ['cloudfunctions.googleapis.com', new Set([`/v2/${prefix}/functions`])],
  ['run.googleapis.com', new Set([`/v2/${prefix}/services`])],
  ['firestore.googleapis.com', new Set([
    `/v1/projects/${FRESH_PROJECT}/databases/(default)`,
    `/v1/projects/${FRESH_PROJECT}/databases/(default)/collectionGroups/-/indexes`])],
]);

export function validateFreshPlatform(value, releaseSha, now = Date.now()) {
  if (!RELEASE_SHA.test(releaseSha || '') || value?.projectId !== FRESH_PROJECT
      || value?.state !== 'ACTIVE' || !/^[0-9]+$/.test(value.projectNumber || '')
      || (value.projectParent !== undefined && value.projectParent !== null
        && !/^organizations\/[1-9][0-9]*$/.test(value.projectParent))
      || !Number.isFinite(Date.parse(value.createTime || ''))
      || Date.parse(value.createTime) > now
      || now - Date.parse(value.createTime) > 90 * 24 * 60 * 60 * 1000
      || value.database?.name !== `projects/${FRESH_PROJECT}/databases/(default)`
      || value.database?.locationId !== REGION
      || !/^[0-9a-f]{64}$/.test(value.creationProof || '')
      || !/^[0-9a-f]{64}$/.test(value.effectiveIamDigest || '')
      || !Number.isFinite(Date.parse(value.database?.createTime || ''))
      || value.functions?.length !== 0 || value.services?.length !== 0)
    throw Error('C7_FRESH_PLATFORM_NOT_PRISTINE');
  return createHash('sha256').update(JSON.stringify({ releaseSha,
    projectId: value.projectId, projectNumber: value.projectNumber,
    projectParent: value.projectParent || null,
    projectCreateTime: value.createTime, creationProof: value.creationProof,
    effectiveIamDigest: value.effectiveIamDigest,
    database: value.database,
    functions: value.functions, services: value.services })).digest('hex');
}

export function authenticatedFreshGet({ fetchImpl = fetch,
  auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }) } = {}) {
  return async (url) => {
    const target = new URL(url);
    const operation = target.hostname === 'cloudresourcemanager.googleapis.com'
      && /^\/v3\/operations\/[A-Za-z0-9._-]{8,180}$/.test(target.pathname);
    if (target.protocol !== 'https:' || !allowedPaths.get(target.hostname)?.has(target.pathname)
        && !operation
        || target.username || target.password || target.port || target.hash
        || [...target.searchParams.keys()].some((key) => key !== 'pageSize'))
      throw Error('C7_FRESH_COLLECTOR_URL_DENIED');
    const token = (await (await auth.getClient()).getAccessToken()).token;
    if (!token) throw Error('C7_FRESH_COLLECTOR_AUTH_UNAVAILABLE');
    const response = await fetchImpl(target, { method: 'GET',
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error('C7_FRESH_COLLECTOR_API_UNAVAILABLE');
    const body = await response.text();
    if (body.length > 1024 * 1024) throw Error('C7_FRESH_COLLECTOR_RESPONSE_TOO_LARGE');
    return JSON.parse(body);
  };
}

export async function collectFreshPlatform(get, releaseSha, {
  operationName = process.env.C7_CREATION_OPERATION,
  provisioningPrincipal = process.env.C7_PROVISIONING_PRINCIPAL,
  workflowRef = process.env.GITHUB_WORKFLOW_REF,
  audit = authenticatedFreshAudit(),
  artifactGet = authenticatedFreshArtifactGet(),
  writerPrincipals,
} = {}) {
  if (!RELEASE_SHA.test(releaseSha || '')) throw Error('C7_FRESH_RELEASE_SHA_INVALID');
  const project = await get(`https://cloudresourcemanager.googleapis.com/v3/projects/${FRESH_PROJECT}`);
  if (!/^operations\/[A-Za-z0-9._-]{8,180}$/.test(operationName || ''))
    throw Error('C7_FRESH_CREATION_OPERATION_REQUIRED');
  const operation = await get(`https://cloudresourcemanager.googleapis.com/v3/${operationName}`);
  const logs = await audit(project.parent || null, operation.metadata?.createTime);
  const creationProof = validateFreshCreationProof(project, operation, logs, {
    operationName, provisioningPrincipal, workflowRef, releaseSha,
  });
  const effectiveIam = await collectFreshEffectiveIam(artifactGet, project,
    project.name.split('/').at(-1), writerPrincipals);
  const database = await get(`https://firestore.googleapis.com/v1/projects/${FRESH_PROJECT}/databases/(default)`);
  const functions = await get(`https://cloudfunctions.googleapis.com/v2/${prefix}/functions?pageSize=100`);
  const services = await get(`https://run.googleapis.com/v2/${prefix}/services?pageSize=100`);
  if (functions.nextPageToken || services.nextPageToken)
    throw Error('C7_FRESH_INVENTORY_UNBOUNDED');
  const evidence = { projectId: project.projectId, projectNumber: project.name?.split('/').at(-1),
    projectParent: project.parent || null,
    state: project.state, createTime: project.createTime, creationProof,
    effectiveIamDigest: effectiveIam.digest, database: {
      name: database.name, locationId: database.locationId,
      createTime: database.createTime },
    functions: functions.functions || [], services: services.services || [] };
  return { evidence, digest: validateFreshPlatform(evidence, releaseSha) };
}
