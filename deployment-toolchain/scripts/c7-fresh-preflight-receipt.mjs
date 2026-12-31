import { createHash } from 'node:crypto';
import { FRESH_PROJECT, RELEASE_SHA } from './c7-fresh-identity.mjs';
import { validateFreshPlatform } from './c7-fresh-collector.mjs';
import { collectFreshEffectiveIam } from './c7-fresh-artifact-evidence.mjs';

export const PREFLIGHT_REF = 'Hitesh-1501/Trennex-App/.github/workflows/preflight-c7-fresh-staging.yml@refs/heads/master';
const path = 'c7FreshPreflight/current';
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function captureFreshPreflight(db, { releaseSha, runId }, platform,
  workflowRef = process.env.GITHUB_WORKFLOW_REF,
  provisioningPrincipal = process.env.C7_PROVISIONING_PRINCIPAL) {
  if (!RELEASE_SHA.test(releaseSha || '') || workflowRef !== PREFLIGHT_REF
      || !/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/.test(provisioningPrincipal || '')
      || !platform?.evidence || platform.digest !== validateFreshPlatform(platform.evidence, releaseSha))
    throw Error('C7_FRESH_PREFLIGHT_CAPTURE_DENIED');
  const receipt = { schemaVersion: 1, projectId: FRESH_PROJECT, releaseSha,
    runId, workflowRef, provisioningPrincipal,
    evidence: platform.evidence, digest: platform.digest,
    capturedAt: new Date().toISOString() };
  // create() rejects replacement. The dedicated protected preflight identity
  // writes this before the short-lived Resource Manager operation expires.
  await db.doc(path).create(receipt);
  return { digest: receipt.digest, releaseSha, capturedAt: receipt.capturedAt };
}

export async function verifyFreshPreflight(db, releaseSha, get, artifactGet,
  now = Date.now(), collectIam = collectFreshEffectiveIam) {
  const snapshot = await db.doc(path).get();
  const receipt = snapshot.data();
  if (!snapshot.exists || receipt?.schemaVersion !== 1
      || receipt.projectId !== FRESH_PROJECT || receipt.releaseSha !== releaseSha
      || receipt.workflowRef !== PREFLIGHT_REF
      || receipt.provisioningPrincipal !== process.env.C7_PROVISIONING_PRINCIPAL
      || !/^[A-Za-z0-9_-]{8,80}$/.test(receipt.runId || '')
      || !Number.isFinite(Date.parse(receipt.capturedAt || ''))
      || Date.parse(receipt.capturedAt) > now
      || now - Date.parse(receipt.capturedAt) > 90 * 24 * 60 * 60 * 1000
      || receipt.digest !== validateFreshPlatform(receipt.evidence, releaseSha, now))
    throw Error('C7_FRESH_PREFLIGHT_RECEIPT_INVALID');
  const project = await get(`https://cloudresourcemanager.googleapis.com/v3/projects/${FRESH_PROJECT}`);
  const number = project?.name?.split('/').at(-1);
  if (project.projectId !== FRESH_PROJECT || project.state !== 'ACTIVE'
      || number !== receipt.evidence.projectNumber
      || (project.parent || null) !== (receipt.evidence.projectParent || null)
      || project.createTime !== receipt.evidence.createTime)
    throw Error('C7_FRESH_PREFLIGHT_PROJECT_DRIFT');
  const iam = await collectIam(artifactGet, project, number);
  if (iam.digest !== receipt.evidence.effectiveIamDigest)
    throw Error('C7_FRESH_PREFLIGHT_WRITER_DRIFT');
  const database = await get(`https://firestore.googleapis.com/v1/projects/${FRESH_PROJECT}/databases/(default)`);
  if (database.name !== receipt.evidence.database.name
      || database.locationId !== receipt.evidence.database.locationId
      || database.createTime !== receipt.evidence.database.createTime)
    throw Error('C7_FRESH_PREFLIGHT_DATABASE_DRIFT');
  const base = `projects/${FRESH_PROJECT}/locations/asia-south1`;
  const [functions, services] = await Promise.all([
    get(`https://cloudfunctions.googleapis.com/v2/${base}/functions?pageSize=100`),
    get(`https://run.googleapis.com/v2/${base}/services?pageSize=100`),
  ]);
  if (functions.nextPageToken || services.nextPageToken
      || (functions.functions || []).length || (services.services || []).length)
    throw Error('C7_FRESH_PREFLIGHT_RESOURCES_PRESENT');
  return { digest: receipt.digest, evidence: receipt.evidence,
    receiptDigest: hash(receipt) };
}
