import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { canonicalSha } from './c5-artifact.mjs';
import { FRESH_PROJECT, REGION } from './c7-fresh-identity.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const { GoogleAuth } = require('google-auth-library');
const manifest = JSON.parse(readFileSync(new URL('../c7-source-manifest.json', import.meta.url)));
const config = JSON.parse(readFileSync(new URL('../c7-fresh-environment.json', import.meta.url)));
const root = `projects/${FRESH_PROJECT}`;
const db = `${root}/databases/(default)`;
const base = `${root}/locations/${REGION}`;
const storageBucket = `${FRESH_PROJECT}.firebasestorage.app`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sha = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function validateFreshFields(fields) {
  if (!Array.isArray(fields) || fields.length !== manifest.fieldOverrides.length)
    throw Error('C7_FRESH_FIELD_OVERRIDE_DRIFT');
  const expected = manifest.fieldOverrides.map((item) => `${db}/collectionGroups/${item.collectionGroup}/fields/${item.fieldPath}`).sort();
  if (!same(fields.map((item) => item.name).sort(), expected))
    throw Error('C7_FRESH_FIELD_OVERRIDE_DRIFT');
  for (const item of fields) {
    const reviewed = manifest.fieldOverrides.find((override) =>
      item.name === `${db}/collectionGroups/${override.collectionGroup}/fields/${override.fieldPath}`);
    if (item.indexConfig?.usesAncestorConfig !== false
        || !same(item.indexConfig?.indexes || [], reviewed.indexes)
        || (reviewed.ttl === true ? item.ttlConfig?.state !== 'ACTIVE'
          : !!item.ttlConfig)) throw Error('C7_FRESH_FIELD_OVERRIDE_DRIFT');
  }
  return true;
}

export function validateFreshRules(firestoreRelease, firestoreRuleset,
  storageRelease, storageRuleset) {
  for (const [release, ruleset, path, name] of [
    [firestoreRelease, firestoreRuleset, 'firestore.rules', `${root}/releases/cloud.firestore`],
    [storageRelease, storageRuleset, 'storage.rules', `${root}/releases/firebase.storage/${storageBucket}`],
  ]) {
    const source = ruleset?.source?.files;
    if (release?.name !== name || !new RegExp(`^${root}/rulesets/[A-Za-z0-9_-]{1,120}$`)
      .test(release.rulesetName || '')
        || ruleset?.name !== release.rulesetName || source?.length !== 1
        || source[0].name !== path
        || canonicalSha(Buffer.from(source[0].content || ''), path) !== manifest.files[path])
      throw Error('C7_FRESH_RULES_RELEASE_DRIFT');
  }
  return true;
}

export function validateFreshScheduler(job, metricFn, policy) {
  const metricAccount = `c7-metric@${FRESH_PROJECT}.iam.gserviceaccount.com`;
  const schedule = job?.schedule;
  const bindings = policy?.bindings;
  if (job?.name !== `${base}/jobs/firebase-schedule-processOrderMetricContributions-${REGION}`
      || !['every 5 minutes', '*/5 * * * *'].includes(schedule)
      || job.state !== 'ENABLED' || job.httpTarget?.httpMethod !== 'POST'
      || job.httpTarget?.uri !== metricFn?.serviceConfig?.uri
      || job.httpTarget?.oidcToken?.serviceAccountEmail !== metricAccount
      || !Array.isArray(bindings) || bindings.some((binding) =>
        binding.members?.some((member) => ['allUsers', 'allAuthenticatedUsers'].includes(member)))
      || !bindings.some((binding) => binding.role === 'roles/run.invoker'
        && binding.members?.includes(`serviceAccount:${metricAccount}`)))
    throw Error('C7_FRESH_SCHEDULER_DRIFT');
  return true;
}

export function validateFreshSecret(secret, policy, functions, versions) {
  const expected = `${root}/secrets/ORDER_CURSOR_HMAC_KEY`;
  const cursor = `serviceAccount:c7-cursor@${FRESH_PROJECT}.iam.gserviceaccount.com`;
  if (secret?.name !== expected || !Array.isArray(versions)
      || !versions.some((version) => version.state === 'ENABLED'
        && new RegExp(`^${expected}/versions/[1-9][0-9]*$`).test(version.name || ''))
      || versions.some((version) => !new RegExp(`^${expected}/versions/[1-9][0-9]*$`)
        .test(version.name || ''))
      || !Array.isArray(policy?.bindings)
      || !policy.bindings.some((binding) => binding.role === 'roles/secretmanager.secretAccessor'
        && same(binding.members, [cursor]))
      || policy.bindings.some((binding) => binding.role === 'roles/secretmanager.secretAccessor'
        && !same(binding.members, [cursor])))
    throw Error('C7_FRESH_SECRET_SCOPE_DRIFT');
  const bound = functions.filter((fn) =>
    fn.serviceConfig?.secretEnvironmentVariables?.some((item) =>
      item.key === 'ORDER_CURSOR_HMAC_KEY'));
  if (!same(bound.map((fn) => fn.name.split('/').at(-1)).sort(),
    ['listAdminOrderEvents', 'listAdminOrders', 'listAdminReviews']))
    throw Error('C7_FRESH_SECRET_SCOPE_DRIFT');
  return true;
}

export function validateFreshEffectiveIam(analysis, approvedPrincipals) {
  if (!Array.isArray(approvedPrincipals) || approvedPrincipals.length === 0
      || new Set(approvedPrincipals).size !== approvedPrincipals.length
      || analysis?.fullyExplored !== true || analysis.mainAnalysis?.fullyExplored !== true
      || analysis.mainAnalysis?.nonCriticalErrors?.length
      || !Array.isArray(analysis.mainAnalysis?.analysisResults)
      || analysis.serviceAccountImpersonationAnalysis?.some((item) =>
        !item.fullyExplored || item.nonCriticalErrors?.length))
    throw Error('C7_FRESH_EFFECTIVE_IAM_UNVERIFIED');
  const approved = new Set(approvedPrincipals);
  for (const section of [analysis.mainAnalysis,
    ...(analysis.serviceAccountImpersonationAnalysis || [])]) {
    if (!Array.isArray(section.analysisResults))
      throw Error('C7_FRESH_EFFECTIVE_IAM_UNVERIFIED');
    for (const result of section.analysisResults) {
      if (result.fullyExplored !== true || result.iamBinding?.condition
          || !Array.isArray(result.identityList?.identities))
        throw Error('C7_FRESH_EFFECTIVE_IAM_UNVERIFIED');
      for (const identity of result.identityList.identities) {
        if (!approved.has(identity.name) || identity.analysisState?.code &&
            identity.analysisState.code !== 'OK')
          throw Error('C7_FRESH_UNAUTHORIZED_WRITER');
      }
    }
  }
  return true;
}

export function resolveFreshWriterPrincipals(principals,
  provisioningPrincipal = process.env.C7_PROVISIONING_PRINCIPAL) {
  if (!Array.isArray(principals) || principals.length === 0
      || principals.includes('user:${C7_PROVISIONING_PRINCIPAL}')
        && !/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/.test(provisioningPrincipal || ''))
    throw Error('C7_FRESH_WRITER_IDENTITY_UNVERIFIED');
  const resolved = principals.map((value) => value === 'user:${C7_PROVISIONING_PRINCIPAL}'
    ? `user:${provisioningPrincipal}` : value);
  if (resolved.some((value) => !/^(?:user|serviceAccount):[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/.test(value))
      || new Set(resolved).size !== resolved.length)
    throw Error('C7_FRESH_WRITER_IDENTITY_UNVERIFIED');
  return resolved;
}

function allowedUrl(url) {
  const target = new URL(url);
  const path = target.pathname;
  const hosts = {
    'cloudresourcemanager.googleapis.com': [`/v3/${root}`],
    'cloudfunctions.googleapis.com': [`/v2/${base}/functions`],
    'firestore.googleapis.com': [`/v1/${db}/collectionGroups/-/indexes`,
      `/v1/${db}/collectionGroups/-/fields`],
    'cloudscheduler.googleapis.com': [`/v1/${base}/jobs/firebase-schedule-processOrderMetricContributions-${REGION}`],
    'secretmanager.googleapis.com': [`/v1/${root}/secrets/ORDER_CURSOR_HMAC_KEY`,
      `/v1/${root}/secrets/ORDER_CURSOR_HMAC_KEY/versions`,
      `/v1/${root}/secrets/ORDER_CURSOR_HMAC_KEY:getIamPolicy`],
    'firebaserules.googleapis.com': [`/v1/${root}/releases/cloud.firestore`,
      `/v1/${root}/releases/firebase.storage/${storageBucket}`],
    'run.googleapis.com': [`/v2/${base}/services/processordermetriccontributions:getIamPolicy`],
  };
  const dynamicRuleset = target.hostname === 'firebaserules.googleapis.com'
    && new RegExp(`^/v1/${root}/rulesets/[A-Za-z0-9_-]{1,120}$`).test(path);
  const assetAnalysis = target.hostname === 'cloudasset.googleapis.com'
    && new RegExp(`^/v1/(?:${root}|projects/[1-9][0-9]*|organizations/[1-9][0-9]*):analyzeIamPolicy$`).test(path);
  if (target.protocol !== 'https:' || target.username || target.password
      || target.port || target.hash || !hosts[target.hostname]?.includes(path)
        && !dynamicRuleset && !assetAnalysis || [...target.searchParams.keys()].some((key) =>
          !['pageSize', 'filter', 'analysisQuery.scope',
            'analysisQuery.resourceSelector.fullResourceName',
            'analysisQuery.accessSelector.permissions',
            'analysisQuery.options.expandGroups',
            'analysisQuery.options.analyzeServiceAccountImpersonation'].includes(key)))
    throw Error('C7_FRESH_ARTIFACT_URL_DENIED');
  return target;
}

export async function collectFreshEffectiveIam(get, project, projectNumber,
  approvedWriterPrincipals = config.approvedWriterPrincipals,
  provisioningPrincipal = process.env.C7_PROVISIONING_PRINCIPAL) {
  if (project?.projectId !== FRESH_PROJECT || project.name !== `projects/${projectNumber}`
      || !/^[1-9][0-9]*$/.test(projectNumber || '')
      || (project.parent !== undefined && project.parent !== null
        && !/^organizations\/[1-9][0-9]*$/.test(project.parent)))
    throw Error('C7_FRESH_IAM_SCOPE_UNVERIFIED');
  const scope = project.parent || `projects/${projectNumber}`;
  const approved = resolveFreshWriterPrincipals(approvedWriterPrincipals,
    provisioningPrincipal);
  const analyses = [];
  for (const [permission, resource, allowed] of [
    ...['datastore.entities.create', 'datastore.entities.update',
      'datastore.entities.delete'].map((permission) => [permission,
      `//firestore.googleapis.com/projects/${projectNumber}/databases/(default)`,
      approved]),
    ['secretmanager.versions.access',
      `//secretmanager.googleapis.com/${root}/secrets/ORDER_CURSOR_HMAC_KEY`,
      [`serviceAccount:c7-cursor@${FRESH_PROJECT}.iam.gserviceaccount.com`]],
  ]) {
    const params = new URLSearchParams({
      'analysisQuery.scope': scope,
      'analysisQuery.resourceSelector.fullResourceName': resource,
      'analysisQuery.accessSelector.permissions': permission,
      'analysisQuery.options.expandGroups': 'true',
      'analysisQuery.options.analyzeServiceAccountImpersonation': 'true',
    });
    const result = await get(`https://cloudasset.googleapis.com/v1/${scope}:analyzeIamPolicy?${params}`);
    if (result?.mainAnalysis?.analysisQuery?.scope !== scope
        || result.mainAnalysis.analysisQuery.resourceSelector?.fullResourceName !== resource
        || !result.mainAnalysis.analysisQuery.accessSelector?.permissions?.includes(permission))
      throw Error('C7_FRESH_EFFECTIVE_IAM_UNVERIFIED');
    validateFreshEffectiveIam(result, allowed);
    analyses.push(result);
  }
  return { digest: sha(analyses), analyses };
}

export function authenticatedFreshArtifactGet({ fetchImpl = fetch,
  auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }) } = {}) {
  return async (url) => {
    const target = allowedUrl(url);
    const token = (await (await auth.getClient()).getAccessToken()).token;
    if (!token) throw Error('C7_FRESH_ARTIFACT_AUTH_UNAVAILABLE');
    const response = await fetchImpl(target, { method: 'GET', redirect: 'error',
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw Error('C7_FRESH_ARTIFACT_API_UNAVAILABLE');
    const body = await response.text();
    if (body.length > 4 * 1024 * 1024) throw Error('C7_FRESH_ARTIFACT_RESPONSE_TOO_LARGE');
    return JSON.parse(body);
  };
}

export async function collectFreshMetadata(get, functions) {
  const [indexPage, fieldIndexPage, fieldTtlPage, firestoreRelease,
    storageRelease, scheduler, secret, secretPolicy, secretVersions,
    metricPolicy] = await Promise.all([
    get(`https://firestore.googleapis.com/v1/${db}/collectionGroups/-/indexes?pageSize=100`),
    get(`https://firestore.googleapis.com/v1/${db}/collectionGroups/-/fields?filter=${encodeURIComponent('indexConfig.usesAncestorConfig:false')}&pageSize=100`),
    get(`https://firestore.googleapis.com/v1/${db}/collectionGroups/-/fields?filter=${encodeURIComponent('ttlConfig:*')}&pageSize=100`),
    get(`https://firebaserules.googleapis.com/v1/${root}/releases/cloud.firestore`),
    get(`https://firebaserules.googleapis.com/v1/${root}/releases/firebase.storage/${storageBucket}`),
    get(`https://cloudscheduler.googleapis.com/v1/${base}/jobs/firebase-schedule-processOrderMetricContributions-${REGION}`),
    get(`https://secretmanager.googleapis.com/v1/${root}/secrets/ORDER_CURSOR_HMAC_KEY`),
    get(`https://secretmanager.googleapis.com/v1/${root}/secrets/ORDER_CURSOR_HMAC_KEY:getIamPolicy`),
    get(`https://secretmanager.googleapis.com/v1/${root}/secrets/ORDER_CURSOR_HMAC_KEY/versions?pageSize=100`),
    get(`https://run.googleapis.com/v2/${base}/services/processordermetriccontributions:getIamPolicy`),
  ]);
  if ([indexPage, fieldIndexPage, fieldTtlPage, secretVersions]
    .some((page) => page.nextPageToken))
    throw Error('C7_FRESH_ARTIFACT_PAGINATION_UNVERIFIED');
  const fields = [...new Map([...(fieldIndexPage.fields || []), ...(fieldTtlPage.fields || [])]
    .map((item) => [item.name, item])).values()];
  validateFreshFields(fields);
  const rulesetName = (release) => {
    if (!new RegExp(`^${root}/rulesets/[A-Za-z0-9_-]{1,120}$`).test(release?.rulesetName || ''))
      throw Error('C7_FRESH_RULESET_ID_INVALID');
    return release.rulesetName;
  };
  const [firestoreRuleset, storageRuleset] = await Promise.all([
    get(`https://firebaserules.googleapis.com/v1/${rulesetName(firestoreRelease)}`),
    get(`https://firebaserules.googleapis.com/v1/${rulesetName(storageRelease)}`),
  ]);
  validateFreshRules(firestoreRelease, firestoreRuleset, storageRelease, storageRuleset);
  const metric = functions.find((fn) => fn.name.endsWith('/functions/processOrderMetricContributions'));
  validateFreshScheduler(scheduler, metric, metricPolicy);
  validateFreshSecret(secret, secretPolicy, functions, secretVersions.versions || []);
  return { indexes: indexPage.indexes || [], fields, rulesets: [firestoreRelease.rulesetName,
    storageRelease.rulesetName], scheduler: scheduler.name, secret: secret.name,
    digest: sha({ indexes: indexPage.indexes, fields, rulesets: [firestoreRelease.rulesetName,
      storageRelease.rulesetName], scheduler, secret: secret.name, secretPolicy, metricPolicy }) };
}
