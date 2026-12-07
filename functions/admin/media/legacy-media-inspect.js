'use strict';

// Read-only inspector for a separately approved legacy registry backfill.
// It does not infer approval from a URL or modify Firestore/Storage.
const { createHash } = require('node:crypto');
const { FieldPath } = require('firebase-admin/firestore');

const SOURCES = Object.freeze(['categories', 'brands', 'products', 'variants']);
const MAX_OBJECT_BYTES = 10 * 1024 * 1024;

function descriptors(source, data) {
  if (source === 'categories') return [['icon', data.icon]];
  if (source === 'brands') return [['logo', data.logo]];
  if (source === 'variants') return [['image', data.image]];
  return [['thumbnail', data.thumbnail],
    ...(Array.isArray(data.images) ? data.images.slice(0, 20).map((image, i) => [`images.${i}`, image]) : [])];
}

async function inspectLegacy(db, bucket, { source, cursor = null, limit = 25 } = {}) {
  if (!SOURCES.includes(source) || !Number.isSafeInteger(limit) || limit < 1 || limit > 25
      || (cursor !== null && (typeof cursor !== 'string' || cursor.length > 256)))
    throw Error('Invalid bounded legacy inspection request.');
  let query = source === 'variants' ? db.collectionGroup('variants') : db.collection(source);
  query = query.orderBy(FieldPath.documentId()).limit(limit + 1);
  if (cursor) query = query.startAfter(cursor);
  const snap = await query.get();
  const records = [];
  for (const doc of snap.docs.slice(0, limit)) {
    const registry = await db.collection('mediaAssets')
      .where('legacySourcePath', '==', doc.ref.path).limit(1).get();
    for (const [field, value] of descriptors(source, doc.data())) {
      if (value === undefined || value === null) continue;
      const record = { sourcePath: doc.ref.path, field,
        status: 'UNKNOWN', storagePath: null, generation: null, sha256: null };
      const path = value?.storagePath;
      if (typeof path !== 'string' || !/^catalog\/(?:categories|products)\/[A-Za-z0-9_./-]+\.(?:png|jpe?g|webp)$/.test(path)
          || path.split('/').some((part) => !part || part === '.' || part === '..')) {
        record.status = 'INVALID_REFERENCE';
      } else {
        record.storagePath = path;
        record.status = registry.empty ? 'UNREGISTERED' : 'REGISTERED_SOURCE';
        try {
          const file = bucket.file(path);
          const [meta] = await file.getMetadata();
          if (Number(meta.size) > MAX_OBJECT_BYTES || Number(meta.size) < 1) {
            record.status = 'UNSUPPORTED_SIZE';
          } else {
            const [bytes] = await file.download({ validation: 'crc32c' });
            record.generation = String(meta.generation);
            record.sha256 = createHash('sha256').update(bytes).digest('hex');
            record.contentType = meta.contentType;
            record.byteLength = bytes.length;
          }
        } catch (error) {
          if (error?.code !== 404) throw error;
          record.status = 'MISSING_OBJECT';
        }
      }
      records.push(record);
    }
  }
  return { records, nextCursor: snap.size > limit ? snap.docs[limit - 1].ref.path : null,
    dryRun: true };
}

function backfillProposal(inspection) {
  if (!inspection || inspection.dryRun !== true || !Array.isArray(inspection.records)
      || inspection.nextCursor !== null) throw Error('Complete read-only inspection is required.');
  const blocked = inspection.records.filter((record) => record.status !== 'UNREGISTERED'
    && record.status !== 'REGISTERED_SOURCE');
  if (blocked.length) return { ready: false, blocked, entries: [] };
  const entries = inspection.records.filter((record) => record.status === 'UNREGISTERED')
    .map(({ sourcePath, field, storagePath, generation, sha256, contentType, byteLength }) => {
      if (!sourcePath || !field || !storagePath || !/^[1-9][0-9]*$/.test(generation)
          || !/^[a-f0-9]{64}$/.test(sha256)
          || !['image/png', 'image/jpeg', 'image/webp'].includes(contentType)
          || !Number.isSafeInteger(byteLength) || byteLength < 1
          || byteLength > MAX_OBJECT_BYTES) throw Error('Incomplete legacy object evidence.');
      return { sourcePath, field, storagePath, generation, sha256, contentType, byteLength };
    });
  return { ready: true, entries,
    sha256: createHash('sha256').update(JSON.stringify(entries)).digest('hex'),
    requiresSeparateApproval: true };
}

module.exports = { inspectLegacy, descriptors, backfillProposal };
