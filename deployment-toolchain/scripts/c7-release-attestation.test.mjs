import test from 'node:test';
import assert from 'node:assert/strict';
import { requireIndependentProof, validateAttestation }
  from './c7-release-attestation.mjs';

const args = { kind: 'barrier', project: 'trennex-staging-ebbeb',
  releaseSha: 'a'.repeat(40), runId: 'review_run_01', gateRevision: 3,
  evidenceDigest: 'b'.repeat(64),
  executionIdentity: 'c7-attester@trennex-staging-ebbeb.iam.gserviceaccount.com',
  now: 1000000 };
const value = { schemaVersion: 2, ...args, evidenceSource: 'INDEPENDENT_PLATFORM_APIS',
  oldWriterDrain: 'VERIFIED', artifactProvenance: 'VERIFIED', valid: true,
  recordedAt: { toMillis: () => 999000 } };
delete value.now;
const snap = (data) => ({ exists: true, data: () => data });

test('strict barrier document binds project, SHA, run, gate, identity and fresh digest', () => {
  validateAttestation(snap(value), args);
  for (const change of [{ project: 'demo-trennex' }, { releaseSha: 'c'.repeat(40) },
    { runId: 'another_run' }, { gateRevision: 4 }, { evidenceDigest: 'd'.repeat(64) },
    { executionIdentity: 'other@trennex-staging-ebbeb.iam.gserviceaccount.com' }])
    assert.throws(() => validateAttestation(snap(value), { ...args, ...change }));
  assert.throws(() => validateAttestation(snap({ ...value, schemaVersion: 1 }), args));
  assert.throws(() => validateAttestation(snap({ ...value,
    recordedAt: { toMillis: () => 1 } }), args), /STALE/);
  assert.throws(() => validateAttestation(snap({ ...value, valid: false }), args));
});

test('release document requires complete verification flags', () => {
  const release = { ...value, kind: 'release', functionsReady: true,
    indexesReady: true, rulesReady: true, schedulerReady: true,
    globalReviewsReady: true, metricsReady: true };
  validateAttestation(snap(release), { ...args, kind: 'release' });
  assert.throws(() => validateAttestation(snap({ ...release, rulesReady: false }),
    { ...args, kind: 'release' }), /INCOMPLETE/);
});

test('local or caller-supplied collector data cannot establish independent proof', () => {
  assert.throws(() => requireIndependentProof({ digest: 'a'.repeat(64),
    evidence: { project: args.project, artifactProvenance: 'UNVERIFIED',
      effectiveInheritedIam: 'UNVERIFIED' } }, { executionDrainVerified: true,
    allRoutesFenced: true }), /PROOF_UNAVAILABLE/);
  assert.throws(() => requireIndependentProof(null, {}), /PROOF_UNAVAILABLE/);
});
