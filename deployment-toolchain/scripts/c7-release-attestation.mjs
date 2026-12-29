import { createRequire } from 'node:module';
import { PROJECT, SHA, ID, assertStagingIdentity }
  from './c7-staging-identity.mjs';
import { collectC6WriterEvidence, collectC7Evidence,
  createAuthenticatedGet } from './c7-live-collector.mjs';
import { inspectOldWriterRoutes, requireOldWriterBarrier }
  from './c7-old-writer-barrier.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const toolRequire = createRequire(new URL('../package.json', import.meta.url));
const { FieldValue } = require('firebase-admin/firestore');
const { GoogleAuth } = toolRequire('google-auth-library');

const HEX = /^[0-9a-f]{64}$/;
const ACCOUNT = /^[a-z0-9._-]+@[a-z0-9.-]+\.gserviceaccount\.com$/;
const MAX_AGE_MS = 15 * 60 * 1000;

// An attestation document is never sufficient by itself. The caller must
// independently recollect the platform evidence and supply its fresh digest.
export function validateAttestation(snapshot, { kind, project, releaseSha,
  runId, gateRevision, evidenceDigest, executionIdentity, now = Date.now() }) {
  const value = snapshot?.exists ? snapshot.data() : null;
  if (!['barrier', 'release'].includes(kind) || project !== PROJECT
      || !SHA.test(releaseSha || '') || !ID.test(runId || '')
      || !Number.isSafeInteger(gateRevision) || gateRevision < 1
      || !HEX.test(evidenceDigest || '') || !ACCOUNT.test(executionIdentity || '')
      || !value || value.schemaVersion !== 2 || value.kind !== kind
      || value.project !== project || value.releaseSha !== releaseSha
      || value.runId !== runId || value.gateRevision !== gateRevision
      || value.evidenceDigest !== evidenceDigest
      || value.executionIdentity !== executionIdentity
      || value.evidenceSource !== 'INDEPENDENT_PLATFORM_APIS'
      || value.oldWriterDrain !== 'VERIFIED'
      || value.artifactProvenance !== 'VERIFIED'
      || value.valid !== true
      || typeof value.recordedAt?.toMillis !== 'function')
    throw Error('C7_ATTESTATION_UNTRUSTED_OR_MISMATCHED');
  const recorded = value.recordedAt.toMillis();
  if (!Number.isSafeInteger(recorded) || recorded > now
      || now - recorded > MAX_AGE_MS)
    throw Error('C7_ATTESTATION_STALE');
  if (kind === 'release' && (value.functionsReady !== true
      || value.indexesReady !== true || value.rulesReady !== true
      || value.schedulerReady !== true || value.globalReviewsReady !== true
      || value.metricsReady !== true))
    throw Error('C7_RELEASE_ATTESTATION_INCOMPLETE');
  return value;
}

export function requireIndependentProof(collectorResult, oldWriter) {
  if (!collectorResult || !HEX.test(collectorResult.digest || '')
      || collectorResult.evidence?.project !== PROJECT
      || collectorResult.evidence?.artifactProvenance !== 'VERIFIED'
      || collectorResult.evidence?.effectiveInheritedIam !== 'VERIFIED'
      || oldWriter?.executionDrainVerified !== true
      || oldWriter?.allRoutesFenced !== true)
    throw Error('C7_INDEPENDENT_RELEASE_PROOF_UNAVAILABLE');
  return collectorResult.digest;
}

// The collector deliberately marks artifact provenance and inherited IAM
// unverified until those platform proofs exist. This live path therefore
// cannot accept a hand-created Firestore document as release authority.
export async function verifyTrustedAttestation(db, args, gate, kind) {
  if (gate?.state !== 'CLOSED' || gate.releaseSha !== args.releaseSha
      || !Number.isSafeInteger(gate.revision) || gate.revision < 1)
    throw Error('C7_ATTESTATION_GATE_MISMATCH');
  const collected = kind === 'release'
    ? await collectC7Evidence(createAuthenticatedGet(), args)
    : await collectC6WriterEvidence(createAuthenticatedGet(), args);
  const digest = requireIndependentProof(collected, collected.evidence.oldWriter);
  const path = kind === 'release' ? 'c7ReleaseAttestations' : 'c7BarrierAttestations';
  if (!['release', 'barrier'].includes(kind)) throw Error('C7_ATTESTATION_KIND_INVALID');
  const snapshot = await db.doc(`${path}/${args.releaseSha}`).get();
  return validateAttestation(snapshot, { kind, project: args.project,
    releaseSha: args.releaseSha, runId: args.runId,
    gateRevision: gate.revision, evidenceDigest: digest,
    executionIdentity: process.env.C7_ATTESTER_SERVICE_ACCOUNT });
}

// No JSON evidence or attestation document is accepted as a producer input.
// The fixed collector and old-writer controller must establish proof first.
// Today the controller intentionally fails because an authoritative drain
// guarantee has not been established. No live attestation can be produced.
export async function produceBarrierAttestation(db, args) {
  assertStagingIdentity(args);
  const gateRef = db.doc('checkoutAdmission/staging');
  const gate = await gateRef.get();
  if (!gate.exists || gate.get('state') !== 'CLOSED'
      || gate.get('releaseSha') !== args.releaseSha
      || !Number.isSafeInteger(gate.get('revision')))
    throw Error('C7_ATTESTATION_GATE_MISMATCH');
  const collected = await collectC6WriterEvidence(createAuthenticatedGet(), args);
  const oldWriter = inspectOldWriterRoutes(collected.evidence);
  requireOldWriterBarrier(oldWriter);
  const digest = requireIndependentProof(collected, oldWriter);
  const credentials = await new GoogleAuth().getCredentials();
  const executionIdentity = credentials.client_email;
  if (!ACCOUNT.test(executionIdentity || '')
      || executionIdentity !== process.env.C7_ATTESTER_SERVICE_ACCOUNT)
    throw Error('C7_ATTESTER_IDENTITY_UNVERIFIED');
  const ref = db.doc(`c7BarrierAttestations/${args.releaseSha}`);
  await db.runTransaction(async (tx) => {
    const [currentGate, existing] = await Promise.all([tx.get(gateRef), tx.get(ref)]);
    if (existing.exists || !currentGate.exists
        || currentGate.get('state') !== 'CLOSED'
        || currentGate.get('revision') !== gate.get('revision')
        || currentGate.get('releaseSha') !== args.releaseSha)
      throw Error('C7_ATTESTATION_STALE_OR_REPLAYED');
    tx.create(ref, { schemaVersion: 2, kind: 'barrier', project: args.project,
      releaseSha: args.releaseSha, runId: args.runId,
      gateRevision: gate.get('revision'), executionIdentity,
      evidenceDigest: digest, evidenceSource: 'INDEPENDENT_PLATFORM_APIS',
      oldWriterDrain: 'VERIFIED', artifactProvenance: 'VERIFIED', valid: true,
      recordedAt: FieldValue.serverTimestamp() });
  });
  return { evidenceDigest: digest, gateRevision: gate.get('revision') };
}
