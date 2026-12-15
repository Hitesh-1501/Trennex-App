'use strict';

const { createHash } = require('node:crypto');
const { FieldPath, Timestamp, FieldValue } = require('firebase-admin/firestore');
const { validGrant } = require('../../admin-authorization');
const { resolveApproved } = require('../media/media-repository');
const { MediaError } = require('../media/media-validation');
const { BannerError } = require('./banner-validation');

const SOURCE_LIMIT = 100;
const DISPLAY_LIMIT = 5;
// Android's legacy active==true query cannot carry a schema-version predicate.
// Keep v2 in a separate private collection so Rules can preserve that query.
const collection = 'marketingBanners';
const canonical = (value) => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const hash = (action, input) => createHash('sha256').update(canonical({ action, input })).digest('hex');
const bannerIdFor = (uid, operationId) => `bnr_${createHash('sha256').update(`${uid}:${operationId}`).digest('hex').slice(0, 24)}`;
const date = (value) => value?.toDate ? value.toDate().toISOString() : value ?? null;
function detail(id, data) {
  if (data.schemaVersion !== 2) {
    return { id, schemaVersion: 1, title: data.title, subtitle: data.subtitle ?? '',
      image: imageDTO(data.image), placement: data.placement, active: data.active,
      sortOrder: data.sortOrder, actionType: data.actionType,
      actionValue: data.actionValue ?? null, status: 'LEGACY_ACTIVE' };
  }
  return { id, schemaVersion: 2, title: data.title, subtitle: data.subtitle,
    altText: data.altText, mediaAssetId: data.mediaAssetId,
    image: imageDTO(data.image), placement: data.placement,
    destination: data.destination, status: data.status, active: data.active,
    sortOrder: data.sortOrder, startAt: date(data.startAt), endAt: date(data.endAt),
    revision: data.revision, createdAt: date(data.createdAt), updatedAt: date(data.updatedAt),
    publishedAt: date(data.publishedAt), createdBy: data.createdBy,
    updatedBy: data.updatedBy };
}
function imageDTO(value) {
  if (!value || typeof value.storagePath !== 'string' || typeof value.url !== 'string'
      || !value.url.startsWith('https://')) return null;
  return { storagePath: value.storagePath, url: value.url,
    altText: typeof value.altText === 'string' ? value.altText : '',
    sortOrder: Number.isSafeInteger(value.sortOrder) ? value.sortOrder : 0 };
}
function cursorFor(session, filters, last) {
  const scope = hash('CURSOR', { uid: session.uid, version: session.grantVersion, filters, last });
  return Buffer.from(JSON.stringify({ last, scope })).toString('base64url');
}
function parseCursor(session, filters, value) {
  if (!value) return null;
  try {
    const payload = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (typeof payload.last !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.last)
        || payload.scope !== hash('CURSOR', { uid: session.uid,
          version: session.grantVersion, filters, last: payload.last })) throw new Error();
    return payload.last;
  } catch { throw new BannerError(); }
}
async function list(db, session, input) {
  const { cursor, ...filters } = input;
  const last = parseCursor(session, filters, cursor);
  let query = db.collection(collection).orderBy(FieldPath.documentId()).limit(input.limit + 1);
  if (last) query = query.startAfter(last);
  const snap = await query.get();
  const items = snap.docs.slice(0, input.limit).filter((doc) => {
    const data = doc.data();
    return (input.status === undefined || (data.schemaVersion === 2 ? data.status : 'LEGACY_ACTIVE') === input.status)
      && (input.active === undefined || data.active === input.active)
      && (input.placement === undefined || data.placement === input.placement);
  }).map((doc) => detail(doc.id, doc.data()));
  const result = { items };
  if (!last && (input.status === undefined || input.status === 'LEGACY_ACTIVE')) {
    const legacy = await db.collection('banners').limit(SOURCE_LIMIT + 1).get();
    if (legacy.size > SOURCE_LIMIT) throw new BannerError('resource-exhausted');
    result.legacyItems = legacy.docs.filter((doc) =>
      (input.active === undefined || doc.data().active === input.active)
      && (input.placement === undefined || doc.data().placement === input.placement))
      .map((doc) => detail(doc.id, doc.data()));
  }
  if (snap.size > input.limit) result.nextCursor = cursorFor(session, filters, snap.docs[input.limit - 1].id);
  return result;
}
async function get(db, bannerId) {
  let snap = await db.doc(`${collection}/${bannerId}`).get();
  if (!snap.exists) snap = await db.doc(`banners/${bannerId}`).get();
  if (!snap.exists) throw new BannerError('not-found');
  return { banner: detail(snap.id, snap.data()) };
}
async function grant(tx, db, session) {
  const snap = await tx.get(db.doc(`adminRoleGrants/${session.uid}`));
  if (!snap.exists || !validGrant(snap.data(), session.uid, 'promotions')
      || snap.data().version !== session.grantVersion) throw new BannerError('permission-denied');
}
async function opened(tx, db, session, action, input) {
  await grant(tx, db, session);
  const requestHash = hash(action, input);
  const audit = await tx.get(db.doc(`adminAuditLogs/${input.operationId}`));
  if (!audit.exists) return { requestHash };
  const previous = audit.data();
  if (previous.kind !== 'MARKETING_BANNER_MUTATION' || previous.actorUid !== session.uid
      || previous.grantVersion !== session.grantVersion || previous.action !== action
      || previous.requestHash !== requestHash) throw new BannerError('already-exists');
  const result = await tx.get(db.doc(`marketingOperationResults/${input.operationId}`));
  if (!result.exists || result.data().actorUid !== session.uid
      || result.data().grantVersion !== session.grantVersion
      || result.data().requestHash !== requestHash || !result.data().response) {
    throw new BannerError('failed-precondition');
  }
  return { requestHash, replay: result.data().response };
}
function record(tx, db, session, action, input, requestHash, id, before, after, response) {
  const now = FieldValue.serverTimestamp();
  tx.create(db.doc(`adminAuditLogs/${input.operationId}`), {
    schemaVersion: 1, kind: 'MARKETING_BANNER_MUTATION', operationId: input.operationId,
    actorUid: session.uid, grantVersion: session.grantVersion, action, targetType: 'banner',
    targetId: id, requestHash, createdAt: now,
    before: before ? { revision: before.revision ?? null, status: before.status ?? 'LEGACY_ACTIVE' } : null,
    after: { revision: after.revision, status: after.status }, result: { id, revision: after.revision },
  });
  tx.create(db.doc(`marketingOperationResults/${input.operationId}`), {
    schemaVersion: 1, actorUid: session.uid, grantVersion: session.grantVersion,
    requestHash, response, createdAt: now,
  });
}
async function destination(tx, db, value) {
  if (value.type === 'DISPLAY_ONLY') return;
  const group = { PRODUCT: 'products', CATEGORY: 'categories', BRAND: 'brands',
    PROMOTION: 'marketingCampaigns' }[value.type];
  const snap = await tx.get(db.doc(`${group}/${value.id}`));
  if (!snap.exists) throw new BannerError('failed-precondition');
  const data = snap.data();
  if (value.type === 'PROMOTION'
    ? data.status !== 'PUBLISHED' || data.active !== true
      || (data.endAt && data.endAt.toMillis() <= Date.now())
    : value.type === 'PRODUCT'
      ? data.status !== 'ACTIVE' || !['IN_STOCK', 'LOW_STOCK'].includes(data.availability)
      : data.active !== true) throw new BannerError('failed-precondition');
}
function overlaps(a, b) {
  const startA = a.startAt?.toMillis?.() ?? -Infinity;
  const endA = a.endAt?.toMillis?.() ?? Infinity;
  const startB = b.startAt?.toMillis?.() ?? -Infinity;
  const endB = b.endAt?.toMillis?.() ?? Infinity;
  return startA < endB && startB < endA;
}
async function publication(tx, db, bucket, id, candidate) {
  await destination(tx, db, candidate.destination);
  let image;
  try { image = await resolveApproved(tx, db, bucket, candidate.mediaAssetId, candidate.altText, candidate.sortOrder); }
  catch (error) {
    if (error instanceof MediaError) throw new BannerError('failed-precondition');
    throw error;
  }
  const capacityRef = db.doc('marketingBannerCapacity/homeHero');
  const [capacity, snapshot, legacy] = await Promise.all([
    tx.get(capacityRef),
    tx.get(db.collection(collection).where('active', '==', true).limit(SOURCE_LIMIT + 1)),
    tx.get(db.collection('banners').where('active', '==', true).limit(SOURCE_LIMIT + 1)),
  ]);
  if (snapshot.size + legacy.size > SOURCE_LIMIT) throw new BannerError('resource-exhausted');
  const overlapping = [...snapshot.docs, ...legacy.docs].filter((doc) => doc.id !== id && doc.data().placement === 'HOME_HERO'
    && (doc.data().schemaVersion !== 2 || doc.data().status === 'PUBLISHED')
    && overlaps(doc.data(), candidate));
  if (candidate.active && overlapping.length >= DISPLAY_LIMIT) throw new BannerError('resource-exhausted');
  const revision = capacity.exists ? capacity.data().revision : 0;
  if (!Number.isSafeInteger(revision) || revision < 0) throw new BannerError('failed-precondition');
  // Every competing publication writes this document, including the first one.
  // A query over an empty v2 collection alone does not serialize concurrent creates.
  tx.set(capacityRef, { revision: revision + 1, updatedAt: FieldValue.serverTimestamp() });
  return image;
}
async function mutate(db, bucket, session, action, input) {
  const id = input.bannerId ?? bannerIdFor(session.uid, input.operationId);
  const ref = db.doc(`${collection}/${id}`);
  return db.runTransaction(async (tx) => {
    const open = await opened(tx, db, session, action, input);
    if (open.replay) return open.replay;
    const snap = await tx.get(ref);
    const before = snap.exists ? snap.data() : null;
    if (before?.schemaVersion !== undefined && before.schemaVersion !== 2) throw new BannerError('failed-precondition');
    if (action !== 'SAVE' && !before) throw new BannerError('not-found');
    if (action === 'SAVE' && Boolean(before) !== Boolean(input.bannerId)) throw new BannerError('failed-precondition');
    if ((before?.revision ?? 0) !== input.expectedRevision) throw new BannerError('aborted');
    if (before?.status === 'ARCHIVED') throw new BannerError('failed-precondition');
    let after;
    if (action === 'SAVE') {
      const { operationId, bannerId, expectedRevision, ...fields } = input;
      after = { ...before, ...fields,
        startAt: fields.startAt ? Timestamp.fromDate(new Date(fields.startAt)) : null,
        endAt: fields.endAt ? Timestamp.fromDate(new Date(fields.endAt)) : null,
        schemaVersion: 2, status: before?.status ?? 'DRAFT',
        active: before?.active ?? false, revision: input.expectedRevision + 1,
        createdAt: before?.createdAt ?? Timestamp.now(), updatedAt: Timestamp.now(),
        createdBy: before?.createdBy ?? session.uid, updatedBy: session.uid };
      if (after.status === 'PUBLISHED') after.image = await publication(tx, db, bucket, id, after);
    } else if (action === 'PUBLISH') {
      if (before.status !== 'DRAFT') throw new BannerError('failed-precondition');
      const image = await publication(tx, db, bucket, id, { ...before, active: true });
      after = { ...before, image, status: 'PUBLISHED', active: true,
        revision: before.revision + 1, publishedAt: Timestamp.now(),
        updatedAt: Timestamp.now(), updatedBy: session.uid };
    } else if (action === 'SET_ACTIVE') {
      if (before.status !== 'PUBLISHED' || before.active === input.active) throw new BannerError('failed-precondition');
      const image = input.active ? await publication(tx, db, bucket, id, { ...before, active: true }) : before.image;
      after = { ...before, image, active: input.active, revision: before.revision + 1,
        updatedAt: Timestamp.now(), updatedBy: session.uid };
    } else {
      after = { ...before, status: 'ARCHIVED', active: false, revision: before.revision + 1,
        updatedAt: Timestamp.now(), updatedBy: session.uid };
    }
    const response = { banner: detail(id, after) };
    tx.set(ref, after);
    record(tx, db, session, action, input, open.requestHash, id, before, after, response);
    return response;
  });
}
async function reconcile(db, session, operationId) {
  const [audit, result] = await Promise.all([
    db.doc(`adminAuditLogs/${operationId}`).get(), db.doc(`marketingOperationResults/${operationId}`).get(),
  ]);
  if (!audit.exists && !result.exists) return { state: 'UNCONFIRMED', operationId };
  const data = audit.data();
  if (!audit.exists || data.kind !== 'MARKETING_BANNER_MUTATION'
      || data.actorUid !== session.uid || data.grantVersion !== session.grantVersion
      || !result.exists || result.data().actorUid !== session.uid
      || result.data().grantVersion !== session.grantVersion
      || result.data().requestHash !== data.requestHash || !result.data().response) {
    throw new BannerError('permission-denied');
  }
  return { state: 'COMMITTED', operationId, result: result.data().response };
}
async function destinationEligible(db, value, campaignIds = null, read = (ref) => ref.get()) {
  if (!value || typeof value !== 'object') return false;
  if (value.type === 'DISPLAY_ONLY') return value.id === undefined;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value.id ?? '')) return false;
  if (value.type === 'PROMOTION' && campaignIds) return campaignIds.has(value.id);
  const group = { PRODUCT: 'products', CATEGORY: 'categories', BRAND: 'brands',
    PROMOTION: 'marketingCampaigns' }[value.type];
  if (!group) return false;
  const target = await read(db.doc(`${group}/${value.id}`));
  if (!target.exists) return false;
  return group === 'marketingCampaigns'
    ? target.data().status === 'PUBLISHED' && target.data().active === true
      && (!target.data().startAt || target.data().startAt.toMillis() <= Date.now())
      && (!target.data().endAt || target.data().endAt.toMillis() > Date.now())
    : group === 'products'
    ? target.data().status === 'ACTIVE'
      && ['IN_STOCK', 'LOW_STOCK'].includes(target.data().availability)
    : target.data().active === true;
}
async function eligible(db, id, data, now, campaignIds = null, read = (ref) => ref.get()) {
  if (data.placement !== 'HOME_HERO' || data.active !== true
      || typeof data.title !== 'string' || data.title.length < 1 || data.title.length > 120
      || !Number.isSafeInteger(data.sortOrder) || data.sortOrder < 0 || data.sortOrder > 999) return null;
  if (data.schemaVersion !== 2) {
    const image = imageDTO(data.image);
    if (data.schemaVersion !== 1 || !image) return null;
    if (!['PRODUCT', 'CATEGORY', 'BRAND', 'DISPLAY_ONLY'].includes(data.actionType)) return null;
    const legacyType = data.actionType;
    const destination = legacyType === 'DISPLAY_ONLY' ? { type: legacyType }
      : { type: legacyType, id: data.actionValue };
    if (!await destinationEligible(db, destination, campaignIds, read)) return null;
    return { id, title: data.title, subtitle: data.subtitle ?? '', image,
      placement: 'HOME_HERO', sortOrder: data.sortOrder ?? 0,
      destination };
  }
  if (typeof data.subtitle !== 'string' || data.subtitle.length > 240
      || typeof data.altText !== 'string' || data.altText.length < 1
      || data.altText.length > 240 || typeof data.mediaAssetId !== 'string') return null;
  if (data.status !== 'PUBLISHED' || data.startAt?.toMillis?.() > now
      || (data.endAt && data.endAt.toMillis() <= now)) return null;
  const asset = await read(db.doc(`mediaAssets/${data.mediaAssetId}`));
  if (!asset.exists || asset.data().status !== 'APPROVED'
      || !asset.data().full?.storagePath || !asset.data().thumbnail?.storagePath) return null;
  const image = imageDTO(data.image);
  if (!image || image.storagePath !== asset.data().full.storagePath) return null;
  if (!await destinationEligible(db, data.destination, campaignIds, read)) return null;
  return { id, title: data.title, subtitle: data.subtitle, altText: data.altText,
    image, placement: data.placement, destination: data.destination,
    sortOrder: data.sortOrder };
}
async function publicHome(db, now = Date.now(), campaigns = null, read = (ref) => ref.get()) {
  const [legacy, modern] = await Promise.all([
    db.collection('banners').where('active', '==', true).limit(SOURCE_LIMIT + 1).get(),
    db.collection(collection).where('active', '==', true).limit(SOURCE_LIMIT + 1).get(),
  ]);
  if (legacy.size + modern.size > SOURCE_LIMIT) throw new BannerError('resource-exhausted');
  const campaignIds = campaigns ? new Set(campaigns.map((item) => item.id)) : null;
  const docs = [...modern.docs, ...legacy.docs];
  const items = await Promise.all(docs
    .map((doc) => eligible(db, doc.id, doc.data(), now, campaignIds, read)));
  const seen = new Set();
  const unique = items.filter((item) => {
    if (!item) return false;
    const key = JSON.stringify([item.image.storagePath, item.destination.type,
      item.destination.id ?? null]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { banners: unique.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    .slice(0, DISPLAY_LIMIT) };
}
module.exports = { SOURCE_LIMIT, DISPLAY_LIMIT, bannerIdFor, detail, list, get, mutate,
  reconcile, publicHome, eligible, overlaps };
