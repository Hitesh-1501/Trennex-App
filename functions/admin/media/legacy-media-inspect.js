'use strict';

// Read-only inspector for a separately approved legacy registry backfill.
// It does not infer approval from a URL or modify Firestore/Storage.
const { createHash } = require('node:crypto');
const { FieldPath } = require('firebase-admin/firestore');
const sharp = require('sharp');
const { MAX_DIMENSION, MAX_PIXELS, canonical } = require('./media-validation');

const SOURCES = Object.freeze(['categories', 'brands', 'products', 'variants']);
const MAX_OBJECT_BYTES = 10 * 1024 * 1024;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const legacyAssetId = (sourcePath, field) =>
  `leg_${sha256(`${sourcePath}:${field}`).slice(0, 24)}`;

function approvedReference(value, bucket, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || typeof value.url !== 'string' || typeof value.altText !== 'string'
      || value.altText.length > 200 || value.altText.includes('\u0000')) return false;
  try {
    const url = new URL(value.url);
    const emulator = bucket.name.startsWith('demo-');
    if (url.protocol !== (emulator ? 'http:' : 'https:')
        || url.host !== (emulator ? '10.0.2.2:9199' : 'firebasestorage.googleapis.com')
        || url.pathname !== `/v0/b/${bucket.name}/o/${encodeURIComponent(path)}`
        || url.search !== '?alt=media' || url.hash) return false;
    return true;
  } catch { return false; }
}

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
    for (const [field, value] of descriptors(source, doc.data())) {
      if (value === undefined || value === null) continue;
      const assetId = legacyAssetId(doc.ref.path, field);
      const registered = await db.doc(`mediaAssets/${assetId}`).get();
      const record = { assetId, sourcePath: doc.ref.path, field,
        status: 'UNKNOWN', storagePath: null, generation: null, sha256: null };
      const path = value?.storagePath;
      if (typeof path === 'string' && /^catalog\/media\/med_[a-f0-9]{24}\/(?:full|thumb)\.webp$/.test(path)) {
        record.status = 'ALREADY_MODERN';
        records.push(record);
        continue;
      }
      if (typeof path !== 'string' || !/^catalog\/(?:categories|products)\/[A-Za-z0-9_./-]+\.(?:png|jpe?g|webp)$/.test(path)
          || path.split('/').some((part) => !part || part === '.' || part === '..')) {
        record.status = 'INVALID_REFERENCE';
      } else if (!approvedReference(value, bucket, path)) {
        record.status = 'INVALID_REFERENCE';
      } else {
        record.storagePath = path;
        record.url = value.url;
        record.altText = value.altText;
        record.sortOrder = value.sortOrder ?? 1;
        record.referenceHash = sha256(canonical(value));
        record.status = registered.exists ? 'REGISTERED_SOURCE' : 'UNREGISTERED';
        try {
          const file = bucket.file(path);
          const [meta] = await file.getMetadata();
          if (Number(meta.size) > MAX_OBJECT_BYTES || Number(meta.size) < 1) {
            record.status = 'UNSUPPORTED_SIZE';
          } else {
            const [bytes] = await file.download({ validation: 'crc32c' });
            let image;
            try {
              image = await sharp(bytes, { failOn: 'warning',
                limitInputPixels: MAX_PIXELS }).metadata();
            } catch {
              record.status = 'INVALID_IMAGE';
              records.push(record);
              continue;
            }
            if (!Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height)
                || image.width < 1 || image.height < 1
                || image.width > MAX_DIMENSION || image.height > MAX_DIMENSION
                || image.width * image.height > MAX_PIXELS
                || image.pages > 1) {
              record.status = 'UNSUPPORTED_IMAGE';
              records.push(record);
              continue;
            }
            record.generation = String(meta.generation);
            record.sha256 = sha256(bytes);
            record.contentType = meta.contentType;
            record.byteLength = bytes.length;
            record.width = image.width;
            record.height = image.height;
            if (registered.exists && (registered.get('legacySourcePath') !== record.sourcePath
                || registered.get('legacyField') !== field
                || registered.get('sourceSha256') !== record.sha256
                || registered.get('originalGeneration') !== record.generation
                || registered.get('referenceHash') !== record.referenceHash)) record.status = 'CONFLICT';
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
  const blocked = inspection.records.filter((record) => !['UNREGISTERED',
    'REGISTERED_SOURCE', 'ALREADY_MODERN'].includes(record.status));
  if (blocked.length) return { ready: false, blocked, entries: [] };
  const entries = inspection.records.filter((record) => record.status === 'UNREGISTERED')
    .map(({ assetId, sourcePath, field, storagePath, url, altText, sortOrder,
      referenceHash, generation, sha256, contentType, byteLength, width, height }) => {
      if (!sourcePath || !field || !storagePath || !/^[1-9][0-9]*$/.test(generation)
          || !/^[a-f0-9]{64}$/.test(sha256)
          || !['image/png', 'image/jpeg', 'image/webp'].includes(contentType)
          || !Number.isSafeInteger(byteLength) || byteLength < 1
          || byteLength > MAX_OBJECT_BYTES || !Number.isSafeInteger(width)
          || !Number.isSafeInteger(height)) throw Error('Incomplete legacy object evidence.');
      return { assetId, sourcePath, field, storagePath, url, altText, sortOrder,
        referenceHash, generation, sha256, contentType, byteLength, width, height };
    });
  return { ready: true, entries,
    sha256: createHash('sha256').update(JSON.stringify(entries)).digest('hex'),
    requiresSeparateApproval: true };
}

module.exports = { inspectLegacy, descriptors, backfillProposal, legacyAssetId,
  approvedReference, SOURCES, MAX_OBJECT_BYTES };
