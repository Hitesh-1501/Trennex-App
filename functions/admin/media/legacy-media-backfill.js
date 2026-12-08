'use strict';

// Offline operator tool only. A reviewed, exact evidence manifest is required for writes.
const { createHash } = require('node:crypto');
const { Timestamp } = require('firebase-admin/firestore');
const { inspectLegacy, legacyAssetId, SOURCES } = require('./legacy-media-inspect');
const { canonical } = require('./media-validation');

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const PAGE_SIZE = 25;
const CHECKPOINT = 'mediaMigration/c5';
const ENTRY_KEYS = ['assetId', 'sourcePath', 'field', 'storagePath', 'url', 'altText',
  'sortOrder', 'referenceHash', 'generation', 'sha256', 'contentType', 'byteLength',
  'width', 'height'];

function validateManifest(manifest, projectId) {
  if (!manifest || manifest.schemaVersion !== 1 || manifest.projectId !== projectId
      || !Array.isArray(manifest.entries) || manifest.entries.length > 5000
      || manifest.entries.some((entry) => !entry || typeof entry !== 'object'
        || Object.keys(entry).sort().join() !== [...ENTRY_KEYS].sort().join()
        || entry.assetId !== legacyAssetId(entry.sourcePath, entry.field)
        || !/^[a-f0-9]{64}$/.test(entry.sha256)
        || !/^[a-f0-9]{64}$/.test(entry.referenceHash)
        || !/^[1-9][0-9]*$/.test(entry.generation)
        || !Number.isSafeInteger(entry.byteLength) || entry.byteLength < 1
        || !Number.isSafeInteger(entry.width) || !Number.isSafeInteger(entry.height))) {
    throw Error('Invalid reviewed legacy manifest.');
  }
  const keys = manifest.entries.map((entry) => entry.assetId);
  if (new Set(keys).size !== keys.length) throw Error('Colliding legacy registry identities.');
  return new Map(manifest.entries.map((entry) => [entry.assetId, entry]));
}

function sameEntry(record, expected) {
  return expected && ENTRY_KEYS.every((key) => record[key] === expected[key]);
}

function nextPosition(source, cursor) {
  if (cursor) return { source, cursor };
  const next = SOURCES.indexOf(source) + 1;
  return next === SOURCES.length ? null : { source: SOURCES[next], cursor: null };
}

async function page(db, bucket, { projectId, manifest, position = null,
  apply = false, confirmation = '' }) {
  if (!['demo-trennex', 'trennex-staging-ebbeb'].includes(projectId)
      || (apply && (projectId !== 'trennex-staging-ebbeb'
        ? confirmation !== 'BACKFILL-LEGACY-MEDIA:demo-trennex'
        : confirmation !== 'BACKFILL-LEGACY-MEDIA:trennex-staging-ebbeb'))) {
    throw Error('Explicit project and apply confirmation required.');
  }
  const approved = validateManifest(manifest, projectId);
  const checkpointRef = db.doc(CHECKPOINT);
  const checkpoint = await checkpointRef.get();
  const expectedPosition = checkpoint.exists ? checkpoint.get('position') : null;
  const manifestHash = sha256(JSON.stringify(manifest));
  if (apply && checkpoint.exists && checkpoint.get('manifestHash') !== manifestHash) {
    throw Error('Migration checkpoint belongs to another manifest.');
  }
  if (apply && checkpoint.exists && checkpoint.get('complete') === true) return {
    mode: 'ALREADY_COMPLETE', position: null, next: null, inspected: 0,
    blocked: [], unmatched: [], applied: 0, manifestHash,
  };
  const current = apply ? (expectedPosition ?? { source: SOURCES[0], cursor: null })
    : (position ?? { source: SOURCES[0], cursor: null });
  if (!current || !SOURCES.includes(current.source)
      || (current.cursor !== null && (typeof current.cursor !== 'string'
        || current.cursor.length > 256))) throw Error('Invalid migration position.');
  const inspection = await inspectLegacy(db, bucket, { source: current.source,
    cursor: current.cursor, limit: PAGE_SIZE });
  const eligible = inspection.records.filter((record) => record.status !== 'ALREADY_MODERN');
  const blocked = eligible.filter((record) => record.status !== 'UNREGISTERED'
    && record.status !== 'REGISTERED_SOURCE');
  const unmatched = eligible.filter((record) => !sameEntry(record, approved.get(record.assetId)));
  const next = inspection.nextCursor
    ? { source: current.source, cursor: inspection.nextCursor }
    : nextPosition(current.source, null);
  if (blocked.length || unmatched.length || !apply) return {
    mode: apply ? 'HELD' : 'DRY_RUN', position: current, next,
    inspected: inspection.records.length, blocked: blocked.map((item) => item.assetId),
    unmatched: unmatched.map((item) => item.assetId), applied: 0,
    manifestHash,
  };
  let applied = 0;
  for (const record of eligible) {
    if (record.status === 'REGISTERED_SOURCE') continue;
    const [metadata] = await bucket.file(record.storagePath).getMetadata();
    if (String(metadata.generation) !== record.generation
        || Number(metadata.size) !== record.byteLength
        || metadata.contentType !== record.contentType) throw Error('Legacy object metadata changed.');
    const [bytes] = await bucket.file(record.storagePath).download({ validation: 'crc32c' });
    if (sha256(bytes) !== record.sha256) throw Error('Legacy object hash changed.');
    const created = await db.runTransaction(async (tx) => {
      const source = await tx.get(db.doc(record.sourcePath));
      const assetRef = db.doc(`mediaAssets/${record.assetId}`);
      const existing = await tx.get(assetRef);
      const value = record.field.startsWith('images.')
        ? source.data()?.images?.[Number(record.field.slice(7))]
        : source.data()?.[record.field];
      if (!source.exists || sha256(canonical(value)) !== record.referenceHash) {
        throw Error('Legacy catalog reference changed.');
      }
      if (existing.exists) {
        if (existing.get('sourceSha256') !== record.sha256
            || existing.get('referenceHash') !== record.referenceHash) {
          throw Error('Legacy registry collision.');
        }
        return false;
      }
      const now = Timestamp.now();
      const media = { storagePath: record.storagePath, url: record.url,
        altText: record.altText, sortOrder: record.sortOrder };
      tx.create(assetRef, { schemaVersion: 1, status: 'APPROVED',
        origin: 'LEGACY_APPROVED', ownerUid: 'legacy-migration', grantVersion: 0,
        legacySourcePath: record.sourcePath, legacyField: record.field,
        referenceHash: record.referenceHash, sourceSha256: record.sha256,
        originalPath: record.storagePath, originalGeneration: record.generation,
        sha256: record.sha256, contentType: record.contentType,
        byteLength: record.byteLength, width: record.width, height: record.height,
        displayName: record.sourcePath.split('/').at(-1),
        normalizedName: record.sourcePath.split('/').at(-1).toLowerCase(),
        altText: record.altText, full: media, thumbnail: media, revision: 1,
        createdAt: now, updatedAt: now, approvedAt: now });
      return true;
    });
    if (created) applied += 1;
  }
  // A crash before this checkpoint repeats the page. Exact registry IDs make replay safe.
  await checkpointRef.set({ schemaVersion: 1, projectId, manifestHash,
    position: next, complete: next === null, lastPage: {
      source: current.source, cursor: current.cursor, inspected: inspection.records.length,
      registeredIds: eligible.map((item) => item.assetId), applied,
    }, updatedAt: Timestamp.now() });
  return { mode: 'APPLIED', position: current, next,
    inspected: inspection.records.length, blocked: [], unmatched: [],
    applied, manifestHash };
}

async function verifyAll(db, bucket, { projectId, manifest }) {
  const approved = validateManifest(manifest, projectId);
  const seen = new Set();
  const issues = [];
  for (const source of SOURCES) {
    let cursor = null;
    do {
      const inspection = await inspectLegacy(db, bucket, { source, cursor,
        limit: PAGE_SIZE });
      for (const record of inspection.records) {
        if (record.status === 'ALREADY_MODERN') continue;
        if (record.status !== 'REGISTERED_SOURCE'
            || !sameEntry(record, approved.get(record.assetId))) issues.push(record.assetId);
        seen.add(record.assetId);
      }
      cursor = inspection.nextCursor;
      if (seen.size > 5000) throw Error('Legacy verification exceeds reviewed bound.');
    } while (cursor);
  }
  for (const id of approved.keys()) if (!seen.has(id)) issues.push(id);
  return { verified: seen.size, expected: approved.size, issues };
}

module.exports = { page, verifyAll, validateManifest, CHECKPOINT, PAGE_SIZE };
