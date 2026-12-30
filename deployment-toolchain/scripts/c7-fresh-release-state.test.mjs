import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransition } from './c7-fresh-release-state.mjs';

const request = { project: 'trennex-c7-staging', releaseSha: 'a'.repeat(40),
  runId: 'review_run_01', operationId: 'operation_01', expectedRevision: 0,
  nextState: 'BOOTSTRAP_VERIFIED', evidenceDigest: 'b'.repeat(64) };

test('fresh release state rejects wrong project, SHA, revision and arbitrary evidence', () => {
  assert.doesNotThrow(() => validateTransition(request));
  for (const patch of [{ project: 'trennex-staging-ebbeb' },
    { project: 'trennex-ebbeb' }, { releaseSha: 'invalid' },
    { expectedRevision: -1 }, { evidenceDigest: 'operator-says-ready' },
    { nextState: 'C6_BARRIER' }])
    assert.throws(() => validateTransition({ ...request, ...patch }));
});
