'use strict';

const { createHash } = require('node:crypto');
const { FieldPath, Timestamp } = require('firebase-admin/firestore');
const { validGrant } = require('../../admin-authorization');
const { MediaError, requestHash, MAX_BYTES } = require('./media-validation');
const { processImage, sha256 } = require('./media-processing');
const { hasActiveMedia } = require('../marketing/banner-references');

const TICKET_MS = 15 * 60 * 1000;
const LEASE_MS = 5 * 60 * 1000;
const MAX_PENDING = 20;
const DAILY_TICKET_LIMIT = 50;

function stableId(prefix, uid, operationId) {
  return `${prefix}_${createHash('sha256').update(`${uid}:${operationId}`)
    .digest('hex').slice(0, 24)}`;
}

function validDate(value) {
  return value instanceof Timestamp ? value.toDate().toISOString() : null;
}

function assetSummary(id, data) {
  return { id, status: data.status, origin: data.origin,
    displayName: data.displayName, normalizedName: data.normalizedName,
    contentType: data.contentType, width: data.width, height: data.height,
    byteLength: data.byteLength, altText: data.altText,
    full: data.full, thumbnail: data.thumbnail,
    revision: data.revision, createdAt: validDate(data.createdAt),
    updatedAt: validDate(data.updatedAt) };
}

function selection(id, data) {
  return { id, displayName: data.displayName, altText: data.altText,
    full: data.full, thumbnail: data.thumbnail };
}

function publicUrl(bucket, path) {
  return `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket.name)}`
    + `/o/${encodeURIComponent(path)}?alt=media`;
}

function descriptor(bucket, path, altText, sortOrder = 1) {
  return { storagePath: path, url: publicUrl(bucket, path), altText, sortOrder };
}

async function grantInTransaction(tx, db, session, scope = 'media') {
  const grant = await tx.get(db.doc(`adminRoleGrants/${session.uid}`));
  if (!grant.exists || !validGrant(grant.data(), session.uid, scope)
      || grant.data().version !== session.grantVersion) throw new MediaError('permission-denied');
}

async function replay(tx, db, session, action, input) {
  const hash = requestHash(action, input);
  const audit = await tx.get(db.doc(`adminAuditLogs/${input.operationId}`));
  if (!audit.exists) return { hash };
  const data = audit.data();
  if (data.kind !== 'MEDIA_MUTATION' || data.actorUid !== session.uid
      || data.grantVersion !== session.grantVersion || data.action !== action
      || data.requestHash !== hash) throw new MediaError('already-exists');
  const result = await tx.get(db.doc(`mediaOperationResults/${input.operationId}`));
  if (!result.exists || result.data().actorUid !== session.uid
      || result.data().requestHash !== hash || !result.data().response) {
    throw new MediaError('failed-precondition');
  }
  return { hash, response: result.data().response };
}

function record(tx, db, session, action, input, hash, targetId, response) {
  const now = Timestamp.now();
  tx.create(db.doc(`adminAuditLogs/${input.operationId}`), {
    schemaVersion: 1, kind: 'MEDIA_MUTATION', operationId: input.operationId,
    actorUid: session.uid, grantVersion: session.grantVersion, action,
    targetType: 'media', targetId, requestHash: hash, createdAt: now,
    result: { state: response.state ?? 'COMMITTED', assetId: response.asset?.id ?? null },
  });
  tx.create(db.doc(`mediaOperationResults/${input.operationId}`), {
    schemaVersion: 1, actorUid: session.uid, grantVersion: session.grantVersion,
    requestHash: hash, response, createdAt: now,
  });
}

async function begin(db, session, input) {
  const uploadId = stableId('upl', session.uid, input.operationId);
  const path = `admin-media/pending/${session.uid}/${uploadId}/original`;
  const ref = db.doc(`mediaUploadTickets/${uploadId}`);
  return db.runTransaction(async (tx) => {
    await grantInTransaction(tx, db, session);
    const opened = await replay(tx, db, session, 'BEGIN', input);
    if (opened.response) return opened.response;
    const existing = await tx.get(ref);
    if (existing.exists) throw new MediaError('already-exists');
    const now = Timestamp.now();
    const day = now.toDate().toISOString().slice(0, 10);
    const quotaRef = db.doc(`mediaUploadQuotas/${session.uid}_${day}`);
    const quota = await tx.get(quotaRef);
    const count = quota.exists ? quota.data().count : 0;
    if (!Number.isSafeInteger(count) || count < 0 || count >= DAILY_TICKET_LIMIT) {
      throw new MediaError('resource-exhausted');
    }
    const expiresAt = Timestamp.fromMillis(now.toMillis() + TICKET_MS);
    const response = { uploadId, storagePath: path, expiresAt: expiresAt.toDate().toISOString(),
      expectedContentType: input.contentType, byteLength: input.byteLength,
      sha256: input.sha256, grantVersion: session.grantVersion };
    tx.create(ref, { schemaVersion: 1, uid: session.uid,
      grantVersion: session.grantVersion, operationId: input.operationId,
      path, expectedContentType: input.contentType, byteLength: input.byteLength,
      sha256: input.sha256,
      displayName: input.displayName ?? 'Untitled image', expiresAt,
      state: 'ISSUED', createdAt: now, updatedAt: now });
    tx.set(quotaRef, { uid: session.uid, day, count: count + 1, updatedAt: now });
    record(tx, db, session, 'BEGIN', input, opened.hash, uploadId, response);
    return response;
  });
}

function cursorBinding(session, input, kind) {
  return JSON.stringify({ kind, uid: session.uid, grantVersion: session.grantVersion,
    status: input.status ?? null, contentType: input.contentType ?? null,
    searchPrefix: input.searchPrefix ?? null });
}

function encodeCursor(session, input, kind, last) {
  return Buffer.from(JSON.stringify({ v: 1, b: cursorBinding(session, input, kind),
    id: last.id, seconds: last.createdAt.seconds, nanos: last.createdAt.nanoseconds }),
  'utf8').toString('base64url');
}

function decodeCursor(session, input, kind) {
  if (!input.cursor) return null;
  try {
    const bytes = Buffer.from(input.cursor, 'base64url');
    if (bytes.length > 1500 || bytes.toString('base64url') !== input.cursor) throw Error();
    const value = JSON.parse(bytes.toString('utf8'));
    if (Object.keys(value).sort().join(',') !== 'b,id,nanos,seconds,v'
        || value.v !== 1 || value.b !== cursorBinding(session, input, kind)
        || typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{10,128}$/.test(value.id)
        || !Number.isSafeInteger(value.seconds) || value.seconds < 0
        || !Number.isSafeInteger(value.nanos) || value.nanos < 0
        || value.nanos >= 1e9) throw Error();
    return { id: value.id, timestamp: new Timestamp(value.seconds, value.nanos) };
  } catch { throw new MediaError('invalid-argument'); }
}

async function list(db, session, input, approvedOnly = false) {
  let query = db.collection('mediaAssets');
  if (input.status) query = query.where('status', '==', input.status);
  if (input.contentType) query = query.where('contentType', '==', input.contentType);
  if (input.searchPrefix) query = query.where('normalizedName', '>=', input.searchPrefix)
    .where('normalizedName', '<', `${input.searchPrefix}\uf8ff`);
  const byName = Boolean(input.searchPrefix);
  query = query.orderBy(byName ? 'normalizedName' : 'createdAt', byName ? 'asc' : 'desc')
    .orderBy(FieldPath.documentId(), byName ? 'asc' : 'desc');
  const cursor = decodeCursor(session, input, approvedOnly ? 'selection' : 'media');
  if (cursor) {
    const snap = await db.doc(`mediaAssets/${cursor.id}`).get();
    if (!snap.exists || !snap.data().createdAt.isEqual(cursor.timestamp)) {
      throw new MediaError('invalid-argument');
    }
    const data = snap.data();
    if ((input.status && data.status !== input.status)
        || (input.contentType && data.contentType !== input.contentType)
        || (input.searchPrefix && !data.normalizedName?.startsWith(input.searchPrefix))) {
      throw new MediaError('invalid-argument');
    }
    query = byName ? query.startAfter(data.normalizedName, cursor.id)
      : query.startAfter(cursor.timestamp, cursor.id);
  }
  const snap = await query.limit(input.limit + 1).get();
  const docs = snap.docs.slice(0, input.limit);
  const items = docs.map((doc) => approvedOnly
    ? selection(doc.id, doc.data()) : assetSummary(doc.id, doc.data()));
  const result = { items };
  if (snap.size > input.limit && docs.length) {
    const last = docs.at(-1);
    result.nextCursor = encodeCursor(session, input, approvedOnly ? 'selection' : 'media',
      { id: last.id, createdAt: last.data().createdAt });
  }
  return result;
}

async function get(db, assetId) {
  const snap = await db.doc(`mediaAssets/${assetId}`).get();
  if (!snap.exists) throw new MediaError('not-found');
  return { asset: assetSummary(snap.id, snap.data()) };
}

async function pending(db, bucket, session, input) {
  let query = db.collection('mediaUploadTickets').where('uid', '==', session.uid)
    .where('state', 'in', ['ISSUED', 'PROCESSING'])
    .orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
  const cursor = decodeCursor(session, input, 'pending');
  if (cursor) query = query.startAfter(cursor.timestamp, cursor.id);
  const snap = await query.limit(Math.min(input.limit, MAX_PENDING) + 1).get();
  const docs = snap.docs.slice(0, input.limit);
  const items = await Promise.all(docs.map(async (doc) => {
    const data = doc.data();
    let objectGeneration = null;
    try {
      const [meta] = await bucket.file(data.path).getMetadata();
      if (Number(meta.size) === data.byteLength
          && meta.contentType === data.expectedContentType
          && meta.metadata?.uploadId === doc.id) objectGeneration = String(meta.generation);
    } catch (error) {
      if (error?.code !== 404) throw error;
    }
    return { uploadId: doc.id, state: data.state,
      storagePath: data.path, expectedContentType: data.expectedContentType,
      byteLength: data.byteLength, sha256: data.sha256,
      displayName: data.displayName, grantVersion: data.grantVersion,
      beginOperationId: data.operationId,
      objectGeneration,
      finalizeOperationId: data.finalizeOperationId ?? null,
      finalizeAltText: data.finalizeAltText ?? null,
      expiresAt: validDate(data.expiresAt), createdAt: validDate(data.createdAt) };
  }));
  const result = { items };
  if (snap.size > input.limit && docs.length) {
    const last = docs.at(-1);
    result.nextCursor = encodeCursor(session, input, 'pending',
      { id: last.id, createdAt: last.data().createdAt });
  }
  return result;
}

async function operationStatus(db, session, operationId) {
  const audit = await db.doc(`adminAuditLogs/${operationId}`).get();
  if (!audit.exists) return { state: 'UNCONFIRMED' };
  const data = audit.data();
  if (data.kind !== 'MEDIA_MUTATION' || data.actorUid !== session.uid
      || data.grantVersion !== session.grantVersion) throw new MediaError('permission-denied');
  const result = await db.doc(`mediaOperationResults/${operationId}`).get();
  if (!result.exists || result.data().actorUid !== session.uid
      || result.data().requestHash !== data.requestHash) {
    throw new MediaError('failed-precondition');
  }
  return { state: data.result?.state ?? 'COMMITTED', action: data.action,
    assetId: data.result?.assetId ?? null };
}

async function archive(db, session, input) {
  const ref = db.doc(`mediaAssets/${input.assetId}`);
  return db.runTransaction(async (tx) => {
    await grantInTransaction(tx, db, session);
    const opened = await replay(tx, db, session, 'ARCHIVE', input);
    if (opened.response) return opened.response;
    const snap = await tx.get(ref);
    if (!snap.exists) throw new MediaError('not-found');
    const before = snap.data();
    if (before.status !== 'APPROVED') throw new MediaError('failed-precondition');
    if (before.revision !== input.expectedRevision) throw new MediaError('aborted');
      if (await hasActiveMedia(tx, db, input.assetId)) throw new MediaError('failed-precondition');
    const after = { ...before, status: 'ARCHIVED', revision: before.revision + 1,
      updatedAt: Timestamp.now() };
    const response = { asset: assetSummary(input.assetId, after) };
    tx.set(ref, after);
    record(tx, db, session, 'ARCHIVE', input, opened.hash, input.assetId, response);
    return response;
  });
}

async function resolveApproved(tx, db, bucket, assetId, altText, sortOrder = 1,
  rendition = 'full') {
  const snap = await tx.get(db.doc(`mediaAssets/${assetId}`));
  if (!snap.exists || snap.data().status !== 'APPROVED'
      || snap.data().revision < 1 || !snap.data().full?.storagePath
      || !snap.data().thumbnail?.storagePath) throw new MediaError('failed-precondition');
  if (snap.data().origin === 'LEGACY_APPROVED') {
    const data = snap.data();
    const { approvedReference, legacyAssetId } = require('./legacy-media-inspect');
    if (assetId !== legacyAssetId(data.legacySourcePath, data.legacyField)
        || data.full.storagePath !== data.originalPath
        || data.thumbnail.storagePath !== data.originalPath
        || !approvedReference(data.full, bucket, data.originalPath)
        || !approvedReference(data.thumbnail, bucket, data.originalPath)) {
      throw new MediaError('failed-precondition');
    }
    return { ...data[rendition], altText: altText ?? data.altText, sortOrder };
  }
  if (snap.data().full.storagePath !== `catalog/media/${assetId}/full.webp`
      || snap.data().thumbnail.storagePath !== `catalog/media/${assetId}/thumb.webp`)
    throw new MediaError('failed-precondition');
  return descriptor(bucket, snap.data()[rendition].storagePath, altText ?? snap.data().altText,
    sortOrder);
}

function isPrecondition(error) {
  return error?.code === 412 || error?.statusCode === 412;
}

async function immutableWrite(bucket, path, bytes, hash) {
  const file = bucket.file(path);
  try {
    await file.save(bytes, { resumable: false, validation: 'crc32c',
      preconditionOpts: { ifGenerationMatch: 0 },
      metadata: { contentType: 'image/webp', cacheControl: 'public,max-age=31536000,immutable',
        metadata: { sha256: hash } } });
  } catch (error) {
    if (!isPrecondition(error)) throw error;
    const [existing] = await file.download();
    if (sha256(existing) !== hash) throw new MediaError('failed-precondition');
  }
  const [meta] = await file.getMetadata();
  if (meta.contentType !== 'image/webp' || String(meta.metadata?.sha256) !== hash
      || Number(meta.size) !== bytes.length) throw new MediaError('failed-precondition');
  return String(meta.generation);
}

async function rejectInvalid(db, session, input, ticketId, hash) {
  return db.runTransaction(async (tx) => {
    const ticketRef = db.doc(`mediaUploadTickets/${ticketId}`);
    const ticket = await tx.get(ticketRef);
    if (!ticket.exists || ticket.data().finalizeOperationId !== input.operationId
        || ticket.data().finalizeHash !== hash || ticket.data().state !== 'PROCESSING') {
      throw new MediaError('failed-precondition');
    }
    const opened = await replay(tx, db, session, 'FINALIZE', input);
    if (opened.response) return opened.response;
    const response = { state: 'REJECTED' };
    tx.update(ticketRef, { state: 'REJECTED', updatedAt: Timestamp.now() });
    record(tx, db, session, 'FINALIZE', input, hash, ticketId, response);
    return response;
  });
}

async function finalize(db, bucket, session, input) {
  const ref = db.doc(`mediaUploadTickets/${input.uploadId}`);
  const hash = requestHash('FINALIZE', input);
  const assetId = stableId('med', session.uid, input.uploadId);
  const ticket = await db.runTransaction(async (tx) => {
    await grantInTransaction(tx, db, session);
    const opened = await replay(tx, db, session, 'FINALIZE', input);
    if (opened.response) return { response: opened.response };
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().uid !== session.uid
        || snap.data().grantVersion !== session.grantVersion) throw new MediaError('permission-denied');
    const data = snap.data();
    if (data.expiresAt.toMillis() <= Date.now() || data.state === 'REJECTED'
        || data.state === 'FINALIZED') throw new MediaError('failed-precondition');
    if (data.state === 'PROCESSING') {
      if (data.finalizeOperationId !== input.operationId || data.finalizeHash !== hash
          || data.objectGeneration !== input.objectGeneration) throw new MediaError('already-exists');
      if (data.leaseUntil.toMillis() > Date.now()) throw new MediaError('aborted');
    }
    const leaseUntil = Timestamp.fromMillis(Date.now() + LEASE_MS);
    tx.update(ref, { state: 'PROCESSING', finalizeOperationId: input.operationId,
      finalizeHash: hash, finalizeAltText: input.altText,
      objectGeneration: input.objectGeneration,
      leaseUntil, updatedAt: Timestamp.now() });
    return data;
  });
  if (ticket.response) return ticket.response;
  const source = bucket.file(ticket.path, { generation: input.objectGeneration });
  let processed;
  try {
    const [meta] = await source.getMetadata();
    if (String(meta.generation) !== input.objectGeneration
        || Number(meta.size) !== ticket.byteLength || Number(meta.size) > MAX_BYTES
        || meta.contentType !== ticket.expectedContentType
        || meta.metadata?.uploadId !== input.uploadId
        || meta.metadata?.grantVersion !== String(session.grantVersion)) {
      throw new MediaError('invalid-argument');
    }
    const [bytes] = await source.download({ validation: 'crc32c' });
    processed = await processImage(bytes, ticket.expectedContentType);
    if (processed.sha256 !== ticket.sha256) throw new MediaError('invalid-argument');
  } catch (error) {
    if (error instanceof MediaError && error.code === 'invalid-argument') {
      return rejectInvalid(db, session, input, input.uploadId, hash);
    }
    throw error;
  }
  // Advisory only: approval never substitutes another asset or skips byte validation.
  const duplicates = await db.collection('mediaAssets').where('sha256', '==', processed.sha256)
    .where('status', '==', 'APPROVED').limit(1).get();
  const duplicateAssetId = duplicates.docs[0]?.id ?? null;
  const fullPath = `catalog/media/${assetId}/full.webp`;
  const thumbPath = `catalog/media/${assetId}/thumb.webp`;
  const fullGeneration = await immutableWrite(bucket, fullPath, processed.full, processed.fullHash);
  const thumbGeneration = await immutableWrite(bucket, thumbPath, processed.thumb, processed.thumbHash);
  return db.runTransaction(async (tx) => {
    await grantInTransaction(tx, db, session);
    const opened = await replay(tx, db, session, 'FINALIZE', input);
    if (opened.response) return opened.response;
    const latest = await tx.get(ref);
    if (!latest.exists || latest.data().state !== 'PROCESSING'
        || latest.data().finalizeOperationId !== input.operationId
        || latest.data().finalizeHash !== hash
        || latest.data().objectGeneration !== input.objectGeneration
        || latest.data().expiresAt.toMillis() <= Date.now()) {
      throw new MediaError('failed-precondition');
    }
    const assetRef = db.doc(`mediaAssets/${assetId}`);
    const existing = await tx.get(assetRef);
    if (existing.exists) throw new MediaError('already-exists');
    const now = Timestamp.now();
    const asset = { schemaVersion: 1, status: 'APPROVED', origin: 'ADMIN_UPLOAD',
      ownerUid: session.uid, grantVersion: session.grantVersion,
      displayName: ticket.displayName, normalizedName: ticket.displayName.toLowerCase(),
      contentType: ticket.expectedContentType, width: processed.width,
      height: processed.height, byteLength: processed.byteLength,
      originalPath: ticket.path, originalGeneration: input.objectGeneration,
      sha256: processed.sha256, altText: input.altText,
      full: descriptor(bucket, fullPath, input.altText),
      thumbnail: descriptor(bucket, thumbPath, input.altText),
      fullGeneration, thumbGeneration, revision: 1,
      createdAt: now, updatedAt: now, approvedAt: now };
    const response = { state: 'COMMITTED', asset: assetSummary(assetId, asset),
      duplicateAssetId };
    tx.create(assetRef, asset);
    tx.update(ref, { state: 'FINALIZED', assetId, updatedAt: now });
    record(tx, db, session, 'FINALIZE', input, hash, assetId, response);
    return response;
  });
}

// Manual, bounded maintenance only. Never schedule or invoke from a public callable.
// Expiry prevents finalize approval; a transaction claims each ticket before any delete.
async function cleanupExpired(db, bucket, { dryRun = true, limit = 20, now = Date.now() } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20 || !Number.isSafeInteger(now))
    throw new MediaError('invalid-argument');
  const cutoff = Timestamp.fromMillis(now);
  const snap = await db.collection('mediaUploadTickets')
    .where('expiresAt', '<=', cutoff).orderBy('expiresAt').limit(limit).get();
  const items = [];
  for (const doc of snap.docs) {
    const ticket = doc.data();
    if (!['ISSUED', 'PROCESSING', 'REJECTED', 'CLEANING'].includes(ticket.state)) continue;
    const assetId = stableId('med', ticket.uid, doc.id);
    if (dryRun) { items.push({ uploadId: doc.id, state: ticket.state, action: 'WOULD_CLEAN' }); continue; }
    const claimed = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      const asset = await tx.get(db.doc(`mediaAssets/${assetId}`));
      if (!fresh.exists || asset.exists || fresh.data().expiresAt.toMillis() > Date.now()
          || !['ISSUED', 'PROCESSING', 'REJECTED', 'CLEANING'].includes(fresh.data().state)
          || (fresh.data().state === 'CLEANING'
            && fresh.data().cleanupLeaseUntil?.toMillis() > Date.now())) return false;
      tx.update(doc.ref, { state: 'CLEANING', cleanupLeaseUntil: Timestamp.fromMillis(Date.now() + LEASE_MS),
        updatedAt: Timestamp.now() });
      return true;
    });
    if (!claimed) { items.push({ uploadId: doc.id, action: 'SKIPPED' }); continue; }
    const paths = [ticket.path, `catalog/media/${assetId}/full.webp`,
      `catalog/media/${assetId}/thumb.webp`];
    for (const path of paths) {
      const file = bucket.file(path);
      let meta;
      try { [meta] = await file.getMetadata(); } catch (error) {
        if (error?.code === 404) continue;
        throw error;
      }
      // A generation precondition makes concurrent replacement or reuse fail closed.
      await file.delete({ ifGenerationMatch: String(meta.generation) });
    }
    await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      const asset = await tx.get(db.doc(`mediaAssets/${assetId}`));
      if (!fresh.exists || fresh.data().state !== 'CLEANING' || asset.exists)
        throw new MediaError('failed-precondition');
      const at = Timestamp.now();
      tx.update(doc.ref, { state: 'CLEANED', updatedAt: at });
      tx.create(db.doc(`mediaCleanupAudit/${doc.id}`), {
        schemaVersion: 1, uploadId: doc.id, assetId, paths, cleanedAt: at,
      });
    });
    items.push({ uploadId: doc.id, action: 'CLEANED' });
  }
  return { items, dryRun };
}

module.exports = { stableId, publicUrl, descriptor, assetSummary, selection, grantInTransaction,
  begin, list, get, pending, operationStatus, archive, resolveApproved, finalize,
  immutableWrite, decodeCursor, encodeCursor, cleanupExpired };
