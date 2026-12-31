import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { FRESH_PROJECT } from './c7-fresh-identity.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const { GoogleAuth } = require('google-auth-library');
const principalPattern = /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/;
const operationPattern = /^operations\/[A-Za-z0-9._-]{8,180}$/;

export function validateFreshCreationProof(project, operation, auditEntries,
  { operationName, provisioningPrincipal, releaseSha, workflowRef }, now = Date.now()) {
  const number = project?.name?.split('/').at(-1);
  const created = Date.parse(project?.createTime || '');
  const started = Date.parse(operation?.metadata?.createTime || '');
  if (project?.projectId !== FRESH_PROJECT || !/^[1-9][0-9]*$/.test(number || '')
      || (project?.parent !== undefined && project.parent !== null
        && !/^organizations\/[1-9][0-9]*$/.test(project.parent))
      || !operationPattern.test(operationName || '') || operation?.name !== operationName
      || operation.done !== true || operation.error
      || operation.metadata?.ready !== true || operation.metadata?.gettable !== true
      || operation.response?.projectId !== FRESH_PROJECT
      || operation.response?.name !== project.name
      || operation.response?.state !== 'ACTIVE'
      || (operation.response?.parent || null) !== (project.parent || null)
      || !Number.isFinite(created) || !Number.isFinite(started)
      || started > created || created - started > 2 * 60 * 60 * 1000
      || now - created < 0 || now - created > 3 * 60 * 60 * 1000
      || !principalPattern.test(provisioningPrincipal || '')
      || !/^[0-9a-f]{40}$/.test(releaseSha || '')
      || ![
        'Hitesh-1501/Trennex-App/.github/workflows/deploy-c7-fresh-staging.yml@refs/heads/master',
        'Hitesh-1501/Trennex-App/.github/workflows/preflight-c7-fresh-staging.yml@refs/heads/master',
      ].includes(workflowRef)
      || !Array.isArray(auditEntries))
    throw Error('C7_FRESH_CREATION_PROVENANCE_UNVERIFIED');
  const belongs = (entry) => {
    const resource = entry.protoPayload?.resourceName || '';
    return resource === project.name || resource === `projects/${FRESH_PROJECT}`
      || resource.includes(`/${FRESH_PROJECT}`) || resource.includes(`/${number}`)
      || JSON.stringify(entry.protoPayload?.request || {}).includes(FRESH_PROJECT);
  };
  const createdEvents = auditEntries.filter((entry) => belongs(entry)
    && entry.protoPayload?.methodName?.endsWith('CreateProject')
    && entry.protoPayload?.serviceName === 'cloudresourcemanager.googleapis.com');
  if (createdEvents.length !== 1
      || createdEvents[0].protoPayload.authenticationInfo?.principalEmail !== provisioningPrincipal
      || Math.abs(Date.parse(createdEvents[0].timestamp || '') - started) > 2 * 60 * 60 * 1000
      || auditEntries.some((entry) => belongs(entry)
        && /SetIamPolicy|UpdateProject|ImportDocuments/.test(entry.protoPayload?.methodName || '')
        && entry.protoPayload?.authenticationInfo?.principalEmail !== provisioningPrincipal))
    throw Error('C7_FRESH_CREATION_AUDIT_UNVERIFIED');
  return createHash('sha256').update(JSON.stringify({
    projectId: FRESH_PROJECT, projectNumber: number, parent: project.parent || null,
    createdAt: project.createTime,
    operationName, provisioningPrincipal, releaseSha, workflowRef,
    creationAuditInsertId: createdEvents[0].insertId,
  })).digest('hex');
}

/** Read-only actual-parent/project Admin Activity query. Incomplete pages fail.
 * The protected capture runs in the short-lived creation-operation window;
 * later deployment verifies its durable receipt and current platform state. */
export function authenticatedFreshAudit({ fetchImpl = fetch,
  auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }) } = {}) {
  return async (parent, createdAt) => {
    if (parent !== null && !/^organizations\/[1-9][0-9]*$/.test(parent || '')
        || !Number.isFinite(Date.parse(createdAt || '')))
      throw Error('C7_FRESH_AUDIT_SCOPE_INVALID');
    const token = (await (await auth.getClient()).getAccessToken()).token;
    if (!token) throw Error('C7_FRESH_AUDIT_AUTH_UNAVAILABLE');
    const entries = [];
    let pageToken;
    const seen = new Set();
    const from = new Date(Date.parse(createdAt) - 2 * 60 * 1000).toISOString();
    for (let page = 0; page < 20; page += 1) {
      const response = await fetchImpl('https://logging.googleapis.com/v2/entries:list', {
        method: 'POST', redirect: 'error', headers: {
          authorization: `Bearer ${token}`, 'content-type': 'application/json',
        }, signal: AbortSignal.timeout(20000), body: JSON.stringify({
          resourceNames: [...(parent ? [parent] : []), `projects/${FRESH_PROJECT}`],
          filter: `logName:"cloudaudit.googleapis.com%2Factivity" AND timestamp>="${from}" AND (protoPayload.methodName:"CreateProject" OR protoPayload.methodName:"SetIamPolicy" OR protoPayload.methodName:"UpdateProject" OR protoPayload.methodName:"ImportDocuments")`,
          pageSize: 100, ...(pageToken ? { pageToken } : {}),
        }),
      });
      if (!response.ok) throw Error('C7_FRESH_AUDIT_API_UNAVAILABLE');
      const body = await response.text();
      if (body.length > 4 * 1024 * 1024) throw Error('C7_FRESH_AUDIT_RESPONSE_TOO_LARGE');
      const result = JSON.parse(body);
      if (!Array.isArray(result.entries) && result.entries !== undefined)
        throw Error('C7_FRESH_AUDIT_RESPONSE_INVALID');
      entries.push(...result.entries || []);
      if (!result.nextPageToken) return entries;
      if (seen.has(result.nextPageToken)) throw Error('C7_FRESH_AUDIT_PAGINATION_INVALID');
      seen.add(result.nextPageToken);
      pageToken = result.nextPageToken;
    }
    throw Error('C7_FRESH_AUDIT_INCOMPLETE');
  };
}
