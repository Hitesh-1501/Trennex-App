'use strict';
const { Timestamp, FieldValue } = require('firebase-admin/firestore');
const { BannerError } = require('./banner-validation');
const c = require('./marketing-core');
const pricing = require('./pricing');
const COLLECTION = 'marketingCampaigns';
const MAX_PUBLISHED = 20;
function dto(id, data) {
  return { id, schemaVersion: 2, label: data.label, kind: data.kind, status: data.status,
    active: data.active, target: data.target, discount: data.discount, priority: data.priority,
    minEligibleMinor: data.minEligibleMinor, maxDiscountMinor: data.maxDiscountMinor,
    startAt: c.date(data.startAt), endAt: c.date(data.endAt),
    revision: data.revision, createdAt: c.date(data.createdAt), updatedAt: c.date(data.updatedAt) };
}
const list = (db, session, input) => c.page(db, COLLECTION, session, input, dto);
async function get(db, id) {
  const snap = await db.doc(`${COLLECTION}/${id}`).get();
  if (!snap.exists) throw new BannerError('not-found');
  return { campaign: dto(id, snap.data()) };
}
async function targets(tx, db, value) {
  const group = { PRODUCT: 'products', CATEGORY: 'categories', BRAND: 'brands' }[value.type];
  const refs = value.ids.map((id) => db.doc(`${group}/${id}`));
  const docs = await Promise.all(refs.map((ref) => tx.get(ref)));
  if (docs.some((doc) => !doc.exists || (value.type === 'PRODUCT'
    ? doc.data().status !== 'ACTIVE' : doc.data().active !== true))) {
    throw new BannerError('failed-precondition');
  }
}
async function capacity(tx, db, campaignId) {
  const ref = db.doc('marketingCampaignCapacity/published');
  const [marker, published] = await Promise.all([
    tx.get(ref), tx.get(db.collection(COLLECTION).where('status', '==', 'PUBLISHED').limit(MAX_PUBLISHED + 1)),
  ]);
  if (published.size > MAX_PUBLISHED || (published.size >= MAX_PUBLISHED
      && !published.docs.some((doc) => doc.id === campaignId))) throw new BannerError('resource-exhausted');
  const revision = marker.exists ? marker.data().revision : 0;
  if (!Number.isSafeInteger(revision) || revision < 0) throw new BannerError('failed-precondition');
  // A fixed write serializes first-time publishers even when the collection query is empty.
  tx.set(ref, { revision: revision + 1, updatedAt: FieldValue.serverTimestamp() });
}
async function mutate(db, session, action, input) {
  const id = input.campaignId ?? c.deterministicId('cmp', session, input.operationId);
  return db.runTransaction(async (tx) => {
    const opened = await c.open(tx, db, session, 'MARKETING_CAMPAIGN_MUTATION', action, input);
    if (opened.replay) return opened.replay;
    const ref = db.doc(`${COLLECTION}/${id}`);
    const snap = await tx.get(ref);
    const before = snap.exists ? snap.data() : null;
    if (action === 'SAVE' ? Boolean(before) !== Boolean(input.campaignId) : !before) {
      throw new BannerError('failed-precondition');
    }
    if ((before?.revision ?? 0) !== input.expectedRevision) throw new BannerError('aborted');
    if (before?.status === 'ARCHIVED') throw new BannerError('failed-precondition');
    const now = Timestamp.now();
    let after;
    if (action === 'SAVE') {
      const { operationId, campaignId, expectedRevision, ...fields } = input;
      after = { ...before, ...fields,
        startAt: fields.startAt ? Timestamp.fromDate(new Date(fields.startAt)) : null,
        endAt: fields.endAt ? Timestamp.fromDate(new Date(fields.endAt)) : null,
        schemaVersion: 2, status: before?.status ?? 'DRAFT', active: before?.active ?? false,
        revision: input.expectedRevision + 1, createdAt: before?.createdAt ?? now,
        createdBy: before?.createdBy ?? session.uid, updatedAt: now, updatedBy: session.uid };
      if (after.status === 'PUBLISHED') await targets(tx, db, after.target);
    } else if (action === 'PUBLISH') {
      if (before.status !== 'DRAFT') throw new BannerError('failed-precondition');
      await targets(tx, db, before.target);
      await capacity(tx, db, id);
      after = { ...before, status: 'PUBLISHED', active: true,
        revision: before.revision + 1, publishedAt: now, updatedAt: now, updatedBy: session.uid };
    } else if (action === 'SET_ACTIVE') {
      if (before.status !== 'PUBLISHED' || before.active === input.active) throw new BannerError('failed-precondition');
      if (input.active) await targets(tx, db, before.target);
      after = { ...before, active: input.active, revision: before.revision + 1,
        updatedAt: now, updatedBy: session.uid };
    } else {
      // A published banner may not silently retain an archived campaign destination.
      const banners = await tx.get(db.collection('marketingBanners')
        .where('status', '==', 'PUBLISHED').limit(101));
      if (banners.size > 100) throw new BannerError('resource-exhausted');
      if (banners.docs.some((doc) => doc.data().active === true
          && doc.data().destination?.type === 'PROMOTION'
          && doc.data().destination.id === id)) throw new BannerError('failed-precondition');
      const sections = await tx.get(db.collection('marketingHomeSections')
        .where('campaignId', '==', id).limit(13));
      if (sections.size > 12 || sections.docs.some((doc) =>
        doc.data().status === 'PUBLISHED' && doc.data().active === true)) {
        throw new BannerError('failed-precondition');
      }
      after = { ...before, status: 'ARCHIVED', active: false, revision: before.revision + 1,
        updatedAt: now, updatedBy: session.uid };
    }
    const response = { campaign: dto(id, after) };
    tx.set(ref, after);
    c.record(tx, db, session, 'MARKETING_CAMPAIGN_MUTATION', action, input,
      opened.requestHash, 'campaign', id, before, after, response, { id, revision: after.revision });
    return response;
  });
}
async function active(db, now = Date.now()) {
  const snap = await db.collection(COLLECTION).where('status', '==', 'PUBLISHED').limit(MAX_PUBLISHED + 1).get();
  if (snap.size > MAX_PUBLISHED) throw new BannerError('resource-exhausted');
  return snap.docs.filter((doc) => doc.data().active === true && c.inSchedule(doc.data(), now)
    && (doc.data().kind !== 'FLASH_SALE'
      || (doc.data().startAt && doc.data().endAt)))
    .map((doc) => dto(doc.id, doc.data()));
}
async function publicActive(db, now = Date.now(), read = (ref) => ref.get(), product = null) {
  const candidates = (await active(db, now)).filter((item) =>
    !product || pricing.targetMatches(item.target, product));
  const pairs = candidates.flatMap((item) => {
    const group = { PRODUCT: 'products', CATEGORY: 'categories', BRAND: 'brands' }[item.target.type];
    return item.target.ids.map((id) => [item.id, db.doc(`${group}/${id}`)]);
  });
  if (pairs.length > MAX_PUBLISHED * 20) throw new BannerError('resource-exhausted');
  const snaps = await Promise.all(pairs.map(([, ref]) => read(ref)));
  const eligible = new Map(candidates.map((item) => [item.id, true]));
  snaps.forEach((snap, index) => {
    const item = candidates.find((candidate) => candidate.id === pairs[index][0]);
    if (!snap.exists || (item.target.type === 'PRODUCT'
      ? snap.data().status !== 'ACTIVE'
        || !['IN_STOCK', 'LOW_STOCK'].includes(snap.data().availability)
      : snap.data().active !== true)) eligible.set(item.id, false);
  });
  return candidates.filter((item) => eligible.get(item.id));
}
module.exports = { COLLECTION, MAX_PUBLISHED, dto, list, get, mutate, active,
  publicActive, targets };
