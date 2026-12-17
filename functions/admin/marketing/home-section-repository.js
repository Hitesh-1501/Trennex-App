'use strict';
const { Timestamp, FieldValue } = require('firebase-admin/firestore');
const { BannerError } = require('./banner-validation');
const c = require('./marketing-core');
const campaign = require('./campaign-repository');
const { targetMatches } = require('./pricing');
const COLLECTION = 'marketingHomeSections';
const MAX_SECTIONS = 12;
const MAX_ITEMS = 12;
function dto(id, data) {
  return { id, schemaVersion: 2, title: data.title, type: data.type,
    productIds: data.productIds, campaignId: data.campaignId ?? null,
    sortOrder: data.sortOrder, status: data.status, active: data.active,
    startAt: c.date(data.startAt), endAt: c.date(data.endAt),
    revision: data.revision, createdAt: c.date(data.createdAt), updatedAt: c.date(data.updatedAt) };
}
function legacyDto(id, data, productIds = []) {
  return { id, schemaVersion: 1, title: data.title ?? '', type: data.type ?? '',
    active: data.active === true, status: data.active === true ? 'LEGACY_ACTIVE' : 'LEGACY_INACTIVE',
    sortOrder: Number.isSafeInteger(data.sortOrder) ? data.sortOrder : 0,
    productIds, legacy: true };
}
async function list(db, session, input) {
  const result = await c.page(db, COLLECTION, session, input, dto);
  if (!input.cursor && (input.status === undefined || input.status.startsWith('LEGACY_'))) {
    const legacy = await db.collection('homeSections').limit(MAX_SECTIONS + 1).get();
    if (legacy.size > MAX_SECTIONS) throw new BannerError('resource-exhausted');
    result.legacyItems = legacy.docs.filter((doc) =>
      (input.active === undefined || doc.data().active === input.active)
      && (input.status === undefined || (doc.data().active === true
        ? 'LEGACY_ACTIVE' : 'LEGACY_INACTIVE') === input.status))
      .map((doc) => legacyDto(doc.id, doc.data()));
  }
  return result;
}
async function get(db, id) {
  let snap = await db.doc(`${COLLECTION}/${id}`).get();
  if (!snap.exists) snap = await db.doc(`homeSections/${id}`).get();
  if (!snap.exists) throw new BannerError('not-found');
  if (snap.data().schemaVersion === 2) return { section: dto(id, snap.data()) };
  const items = await snap.ref.collection('items').limit(MAX_ITEMS + 1).get();
  if (items.size > MAX_ITEMS) throw new BannerError('resource-exhausted');
  const ids = items.docs.filter((doc) => doc.data().active === true
    && c.ID.test(doc.data().productId ?? ''))
    .sort((a, b) => (a.data().sortOrder ?? 0) - (b.data().sortOrder ?? 0)
      || a.id.localeCompare(b.id)).map((doc) => doc.data().productId);
  return { section: legacyDto(id, snap.data(), ids) };
}
async function references(tx, db, value) {
  if (value.productIds.length > MAX_ITEMS) throw new BannerError('resource-exhausted');
  const refs = value.productIds.map((id) => db.doc(`products/${id}`));
  const docs = await Promise.all(refs.map((ref) => tx.get(ref)));
  if (docs.some((snap) => !snap.exists || snap.data().status !== 'ACTIVE'
      || !['IN_STOCK', 'LOW_STOCK'].includes(snap.data().availability))) {
    throw new BannerError('failed-precondition');
  }
  if (value.campaignId) {
    const snap = await tx.get(db.doc(`marketingCampaigns/${value.campaignId}`));
    if (!snap.exists || snap.data().status !== 'PUBLISHED' || snap.data().active !== true) {
      throw new BannerError('failed-precondition');
    }
    if (docs.some((doc) => !targetMatches(snap.data().target,
      { id: doc.id, categoryId: doc.data().categoryId, brandId: doc.data().brandId }))) {
      throw new BannerError('failed-precondition');
    }
  }
}
async function capacity(tx, db, id) {
  const ref = db.doc('marketingHomeCapacity/published');
  const [marker, modern, legacy] = await Promise.all([
    tx.get(ref),
    tx.get(db.collection(COLLECTION).where('status', '==', 'PUBLISHED').limit(MAX_SECTIONS + 1)),
    tx.get(db.collection('homeSections').where('active', '==', true).limit(MAX_SECTIONS + 1)),
  ]);
  if (modern.size + legacy.size > MAX_SECTIONS
      || (modern.size + legacy.size >= MAX_SECTIONS
        && !modern.docs.some((doc) => doc.id === id))) throw new BannerError('resource-exhausted');
  const revision = marker.exists ? marker.data().revision : 0;
  if (!Number.isSafeInteger(revision) || revision < 0) throw new BannerError('failed-precondition');
  tx.set(ref, { revision: revision + 1, updatedAt: FieldValue.serverTimestamp() });
}
async function mutate(db, session, action, input) {
  const id = input.sectionId ?? c.deterministicId('sec', session, input.operationId);
  return db.runTransaction(async (tx) => {
    const opened = await c.open(tx, db, session, 'MARKETING_HOME_SECTION_MUTATION', action, input);
    if (opened.replay) return opened.replay;
    const ref = db.doc(`${COLLECTION}/${id}`);
    const snap = await tx.get(ref);
    const before = snap.exists ? snap.data() : null;
    if (action === 'SAVE' ? Boolean(before) !== Boolean(input.sectionId) : !before) {
      throw new BannerError('failed-precondition');
    }
    if ((before?.revision ?? 0) !== input.expectedRevision) throw new BannerError('aborted');
    if (before?.status === 'ARCHIVED') throw new BannerError('failed-precondition');
    const now = Timestamp.now();
    let after;
    if (action === 'SAVE') {
      const { operationId, sectionId, expectedRevision, ...fields } = input;
      after = { ...before, ...fields,
        startAt: fields.startAt ? Timestamp.fromDate(new Date(fields.startAt)) : null,
        endAt: fields.endAt ? Timestamp.fromDate(new Date(fields.endAt)) : null,
        schemaVersion: 2, status: before?.status ?? 'DRAFT', active: before?.active ?? false,
        revision: input.expectedRevision + 1, createdAt: before?.createdAt ?? now,
        createdBy: before?.createdBy ?? session.uid, updatedAt: now, updatedBy: session.uid };
      if (after.status === 'PUBLISHED') await references(tx, db, after);
    } else if (action === 'PUBLISH') {
      if (before.status !== 'DRAFT') throw new BannerError('failed-precondition');
      await references(tx, db, before);
      await capacity(tx, db, id);
      after = { ...before, status: 'PUBLISHED', active: true,
        revision: before.revision + 1, publishedAt: now, updatedAt: now, updatedBy: session.uid };
    } else if (action === 'SET_ACTIVE') {
      if (before.status !== 'PUBLISHED' || before.active === input.active) throw new BannerError('failed-precondition');
      if (input.active) await references(tx, db, before);
      after = { ...before, active: input.active, revision: before.revision + 1,
        updatedAt: now, updatedBy: session.uid };
    } else {
      after = { ...before, status: 'ARCHIVED', active: false,
        revision: before.revision + 1, updatedAt: now, updatedBy: session.uid };
    }
    const response = { section: dto(id, after) };
    tx.set(ref, after);
    c.record(tx, db, session, 'MARKETING_HOME_SECTION_MUTATION', action, input,
      opened.requestHash, 'homeSection', id, before, after, response,
      { id, revision: after.revision });
    return response;
  });
}
async function publicSections(db, now = Date.now(), activeCampaignInput = null,
  read = (ref) => ref.get()) {
  const [modern, legacy] = await Promise.all([
    db.collection(COLLECTION).where('active', '==', true).limit(MAX_SECTIONS + 1).get(),
    db.collection('homeSections').where('active', '==', true).limit(MAX_SECTIONS + 1).get(),
  ]);
  if (modern.size + legacy.size > MAX_SECTIONS) throw new BannerError('resource-exhausted');
  const candidates = modern.docs.filter((doc) => doc.data().status === 'PUBLISHED'
    && c.inSchedule(doc.data(), now));
  const ids = [...new Set(candidates.flatMap((doc) => doc.data().productIds ?? []))];
  if (ids.length > MAX_SECTIONS * MAX_ITEMS) throw new BannerError('resource-exhausted');
  const products = new Map((await Promise.all(ids.map((id) => read(db.doc(`products/${id}`)))))
    .filter((doc) => doc.exists).map((doc) => [doc.id, doc.data()]));
  const [featured, arrivals] = await Promise.all([
    db.collection('products').where('featured', '==', true).limit(MAX_ITEMS + 1).get(),
    db.collection('products').where('newArrival', '==', true).limit(MAX_ITEMS + 1).get(),
  ]);
  for (const doc of [...featured.docs, ...arrivals.docs]) products.set(doc.id, doc.data());
  const campaigns = activeCampaignInput ?? await campaign.publicActive(db, now);
  const activeCampaigns = new Map(campaigns.map((entry) => [entry.id, entry]));
  const items = candidates.filter((doc) => !doc.data().campaignId
      || activeCampaigns.has(doc.data().campaignId)).map((doc) => {
    const data = doc.data();
    const selected = data.productIds.length ? data.productIds
      : data.type === 'FEATURED_PRODUCTS' ? featured.docs.map((item) => item.id)
        : data.type === 'NEW_ARRIVALS' ? arrivals.docs.map((item) => item.id) : [];
    const productIds = selected.filter((id) => {
      const product = products.get(id);
      return product?.status === 'ACTIVE'
        && ['IN_STOCK', 'LOW_STOCK'].includes(product.availability)
        && (!data.campaignId || targetMatches(activeCampaigns.get(data.campaignId).target,
          { id, categoryId: product.categoryId, brandId: product.brandId }));
    }).slice(0, MAX_ITEMS);
    return { id: doc.id, title: data.title, type: data.type, sortOrder: data.sortOrder,
      productIds, campaignId: data.campaignId ?? null };
  });
  // Legacy section details remain on their current Android-readable contract. Public
  // marketing supplies an allowlisted summary; it does not rewrite legacy documents.
  for (const doc of legacy.docs) {
    const data = doc.data();
    if (typeof data.title === 'string' && ['FEATURED_PRODUCTS', 'NEW_ARRIVALS', 'CURATED_PRODUCTS'].includes(data.type)) {
      const curated = data.type === 'CURATED_PRODUCTS'
        ? await doc.ref.collection('items').where('active', '==', true).limit(MAX_ITEMS + 1).get()
        : null;
      const source = data.type === 'FEATURED_PRODUCTS' ? featured.docs.map((item) => item.id)
        : data.type === 'NEW_ARRIVALS' ? arrivals.docs.map((item) => item.id)
          : curated.docs.sort((a, b) => (a.data().sortOrder ?? 0) - (b.data().sortOrder ?? 0)
            || a.id.localeCompare(b.id)).map((item) => item.data().productId);
      const missing = source.filter((id) => !products.has(id) && c.ID.test(id ?? ''));
      const fetched = await Promise.all(missing.slice(0, MAX_ITEMS).map((id) => read(db.doc(`products/${id}`))));
      for (const product of fetched) if (product.exists) products.set(product.id, product.data());
      items.push({ id: doc.id, title: data.title, type: data.type,
        sortOrder: Number.isSafeInteger(data.sortOrder) ? data.sortOrder : 0,
        productIds: source.filter((id) => {
          const product = products.get(id);
          return product?.status === 'ACTIVE'
            && ['IN_STOCK', 'LOW_STOCK'].includes(product.availability);
        }).slice(0, MAX_ITEMS), campaignId: null, legacy: true });
    }
  }
  return items.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id)).slice(0, MAX_SECTIONS);
}
module.exports = { COLLECTION, MAX_SECTIONS, MAX_ITEMS, dto, legacyDto,
  list, get, mutate, publicSections };
