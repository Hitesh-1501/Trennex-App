'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('./media-validation');

const hash = 'a'.repeat(64);

test('begin requires exact image metadata, hash and operation ID', () => {
  const valid = { operationId: 'media-begin-0001', contentType: 'image/png',
    byteLength: 128, sha256: hash, displayName: 'Image' };
  assert.deepEqual(v.beginInput(valid), valid);
  for (const patch of [{ contentType: 'image/svg+xml' }, { byteLength: v.MAX_BYTES + 1 },
    { sha256: 'invalid' }, { displayName: '../path' }, { unknown: true }]) {
    assert.throws(() => v.beginInput({ ...valid, ...patch }), v.MediaError);
  }
});

test('finalize, archive and bounded reads reject malformed or changed payloads', () => {
  assert.equal(v.finalizeInput({ operationId: 'media-final-0001',
    uploadId: 'upl_0123456789abcdef01234567', objectGeneration: '1796541280386491',
    altText: 'A blue shirt' }).objectGeneration, '1796541280386491');
  assert.throws(() => v.finalizeInput({ operationId: 'media-final-0001',
    uploadId: 'upl_0123456789abcdef01234567', objectGeneration: '-1',
    altText: 'A blue shirt' }), v.MediaError);
  assert.throws(() => v.archiveInput({ operationId: 'media-archive-0001',
    assetId: 'med_0123456789abcdef01234567', expectedRevision: 0 }), v.MediaError);
  assert.equal(v.listInput({}, true).status, 'APPROVED');
  assert.throws(() => v.listInput({ status: 'ARCHIVED' }, true), v.MediaError);
  assert.throws(() => v.listInput({ limit: 26 }), v.MediaError);
});

test('idempotency hash binds action and complete payload', () => {
  const input = { operationId: 'media-begin-0001', sha256: hash };
  assert.equal(v.requestHash('BEGIN', input), v.requestHash('BEGIN', { ...input }));
  assert.notEqual(v.requestHash('BEGIN', input),
    v.requestHash('BEGIN', { ...input, sha256: 'b'.repeat(64) }));
  assert.notEqual(v.requestHash('BEGIN', input), v.requestHash('FINALIZE', input));
});
