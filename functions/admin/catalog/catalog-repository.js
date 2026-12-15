'use strict';

const { createHash } = require('node:crypto');
const { FieldPath, FieldValue } = require('firebase-admin/firestore');
const { validGrant } = require('../../admin-authorization');
const { CatalogError, normalizedName, slugFromName } = require('./catalog-validation');
const { categoryKeys, brandKeys, reserve } = require('./catalog-keys');
const { encodeCursor, decodeCursor } = require('./catalog-cursor');
const { resolveApproved } = require('../media/media-repository');
const { hasActiveDestination } = require('../marketing/banner-references');

const MIGRATION = 'catalogMigration/c4';

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function hashRequest(action, kind, input) {
  return createHash('sha256').update(canonical({ action, kind, input })).digest('hex');
}

function publicDescription(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > 2000) {
    throw new CatalogError('failed-precondition');
  }
  return value;
}

function approvedCategoryIcon(value) {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || typeof value.storagePath !== 'string'
      || value.storagePath.length > 512
      || !(/^(?:catalog\/categories\/[A-Za-z0-9_./-]+\.(?:png|jpe?g|webp)|catalog\/media\/med_[a-f0-9]{24}\/thumb\.webp)$/i.test(value.storagePath))
      || value.storagePath.split('/').some((part) => !part || part === '.' || part === '..')
      || typeof value.url !== 'string' || value.url.length > 2048
      || !value.url.startsWith('https://')) {
    return null;
  }
  try { new URL(value.url); } catch { return null; }
  return { storagePath: value.storagePath, url: value.url,
    ...(typeof value.altText === 'string' && value.altText.length <= 200
      ? { altText: value.altText } : {}) };
}

function entitySummary(kind, id, data) {
  const common = { id, slug: data.slug, name: data.name, active: data.active,
    sortOrder: data.sortOrder, revision: data.revision,
    description: publicDescription(data.description) };
  if (kind === 'category') {
    return { ...common, parentId: data.parentId ?? null, level: data.level,
      icon: approvedCategoryIcon(data.icon) };
  }
  return { ...common, logo: approvedCategoryIcon(data.logo) };
}

function entityDetail(kind, id, data) {
  return { ...entitySummary(kind, id, data),
    ...(kind === 'category' ? { path: data.path } : {}) };
}

function validRevision(data) {
  if (!Number.isSafeInteger(data?.revision) || data.revision < 1) {
    throw new CatalogError('failed-precondition');
  }
}

async function ready(tx, db) {
  const snap = await tx.get(db.doc(MIGRATION));
  if (!snap.exists || snap.data().state !== 'READY' || snap.data().schemaVersion !== 1) {
    throw new CatalogError('failed-precondition');
  }
}

async function grantInTransaction(tx, db, session) {
  const snapshot = await tx.get(db.doc(`adminRoleGrants/${session.uid}`));
  if (!snapshot.exists || !validGrant(snapshot.data(), session.uid, 'catalog')
      || snapshot.data().version !== session.grantVersion) {
    throw new CatalogError('permission-denied');
  }
}

async function openMutation(tx, db, session, kind, action, input, targetId) {
  await ready(tx, db);
  await grantInTransaction(tx, db, session);
  const requestHash = hashRequest(action, kind, input);
  const audit = await tx.get(db.doc(`adminAuditLogs/${input.operationId}`));
  if (!audit.exists) return { requestHash };
  const previous = audit.data();
  if (previous.kind !== 'CATALOG_MUTATION' || previous.actorUid !== session.uid
      || previous.grantVersion !== session.grantVersion
      || previous.action !== action || previous.targetType !== kind
      || (targetId && previous.targetId !== targetId)
      || previous.requestHash !== requestHash || !previous.result) {
    throw new CatalogError('already-exists');
  }
  const replay = await tx.get(db.doc(`catalogOperationResults/${input.operationId}`));
  if (!replay.exists || replay.data().requestHash !== requestHash
      || replay.data().actorUid !== session.uid || !replay.data().response) {
    throw new CatalogError('failed-precondition');
  }
  return { requestHash, replay: replay.data().response };
}

function recordMutation(tx, db, session, kind, action, input, requestHash,
  id, before, after, response) {
  const summary = (data) => data ? { name: data.name,
    ...(typeof data.active === 'boolean' ? { active: data.active } : {}),
    ...(data.status ? { status: data.status } : {}),
    ...(data.sku ? { sku: data.sku } : {}),
    ...(Number.isSafeInteger(data.legacyId) ? { legacyId: data.legacyId } : {}),
    ...(Number.isSafeInteger(data.priceMinor) ? { priceMinor: data.priceMinor } : {}),
    ...(Number.isSafeInteger(data.mrpMinor) ? { mrpMinor: data.mrpMinor } : {}),
    ...(data.categoryId ? { categoryId: data.categoryId } : {}),
    ...(data.brandId ? { brandId: data.brandId } : {}),
    ...(Number.isSafeInteger(data.sortOrder) ? { sortOrder: data.sortOrder } : {}),
    revision: data.revision } : null;
  const now = FieldValue.serverTimestamp();
  tx.create(db.doc(`adminAuditLogs/${input.operationId}`), {
    schemaVersion: 1, kind: 'CATALOG_MUTATION', operationId: input.operationId,
    actorUid: session.uid, action, targetType: kind, targetId: id,
    grantVersion: session.grantVersion, requestHash, createdAt: now,
    before: summary(before), after: summary(after), result: { id, revision: after.revision,
      ...(kind === 'variant' ? { productId: input.productId,
        productRevision: response.productRevision } : {}) },
  });
  tx.create(db.doc(`catalogOperationResults/${input.operationId}`), {
    schemaVersion: 1, actorUid: session.uid, requestHash, response, createdAt: now,
  });
}

async function hasMatch(tx, query) {
  const snap = await tx.get(query.limit(1));
  return !snap.empty;
}

async function checkDependencies(tx, db, kind, id) {
  if (kind === 'category') {
    const [product, relatedCategories, banner, marketingBanner] = await Promise.all([
      hasMatch(tx, db.collection('products').where('status', '==', 'ACTIVE').where('categoryId', '==', id)),
      tx.get(db.collection('categories').where('active', '==', true)
        .where('path', 'array-contains', id).limit(2)),
      hasMatch(tx, db.collection('banners').where('active', '==', true)
        .where('actionType', '==', 'CATEGORY').where('actionValue', '==', id)),
      hasActiveDestination(tx, db, 'CATEGORY', id),
    ]);
    const activeDescendant = relatedCategories.docs.some((category) => category.id !== id);
    if (product || activeDescendant || banner || marketingBanner) throw new CatalogError('failed-precondition');
  } else if (await hasMatch(tx, db.collection('products').where('status', '==', 'ACTIVE')
    .where('brandId', '==', id)) || await hasActiveDestination(tx, db, 'BRAND', id)) {
    throw new CatalogError('failed-precondition');
  }
}

async function mutate(db, session, kind, action, input, bucket) {
  const collection = kind === 'category' ? 'categories' : 'brands';
  const id = input.id || slugFromName(input.patch.name);
  const targetPath = `${collection}/${id}`;
  return db.runTransaction(async (tx) => {
    const opened = await openMutation(tx, db, session, kind, action, input, id);
    if (opened.replay) return opened.replay;

    const ref = db.doc(targetPath);
    const snapshot = await tx.get(ref);
    const before = snapshot.exists ? snapshot.data() : null;
    const isCreate = action === 'SAVE' && input.id === undefined;
    if (isCreate ? snapshot.exists : !snapshot.exists) {
      throw new CatalogError(isCreate ? 'already-exists' : 'not-found');
    }
    if (before) {
      validRevision(before);
      if (before.revision !== input.expectedRevision) throw new CatalogError('aborted');
    }

    const now = FieldValue.serverTimestamp();
    let after;
    const reservations = [];
    if (action === 'SAVE') {
      const patch = input.patch;
      if (patch.parentId !== undefined && before && patch.parentId !== before.parentId) {
        throw new CatalogError('failed-precondition');
      }
      const nextName = patch.name ?? before?.name;
      const normalized = normalizedName(nextName);
      const slug = before?.slug || id;
      const parentId = kind === 'category' ? (patch.parentId ?? before?.parentId ?? null) : null;
      let path;
      let level;
      let icon = before?.icon || null;
      if (kind === 'category') {
        if (parentId === id) throw new CatalogError('failed-precondition');
        if (parentId) {
          const parent = await tx.get(db.doc(`categories/${parentId}`));
          if (!parent.exists || !Array.isArray(parent.data().path)
              || parent.data().path.includes(id) || parent.data().level >= 2) {
            throw new CatalogError('failed-precondition');
          }
          path = [...parent.data().path, id];
          level = parent.data().level + 1;
        } else {
          path = [id];
          level = 0;
        }
        if (patch.iconSourceCategoryId) {
          const source = await tx.get(db.doc(`categories/${patch.iconSourceCategoryId}`));
          const selected = source.exists ? approvedCategoryIcon(source.data().icon) : null;
          if (!selected) {
            throw new CatalogError('failed-precondition');
          }
          icon = selected;
        }
        if (patch.iconMediaAssetId) {
          try {
            icon = await resolveApproved(tx, db, bucket, patch.iconMediaAssetId,
              nextName, 1, 'thumbnail');
          } catch { throw new CatalogError('failed-precondition'); }
        }
      }
      let logo = before?.logo ?? null;
      if (kind === 'brand' && patch.logoMediaAssetId) {
        try {
          logo = await resolveApproved(tx, db, bucket, patch.logoMediaAssetId,
            nextName, 1, 'thumbnail');
        } catch { throw new CatalogError('failed-precondition'); }
      }
      const keys = kind === 'category' ? categoryKeys(slug, normalized, parentId)
        : brandKeys(slug, normalized);
      for (const [keyKind, value] of keys) {
        const planned = await reserve(tx, db, keyKind, value, targetPath, now);
        if (planned) reservations.push(planned);
      }
      after = { ...(before || {}), schemaVersion: 1, slug, name: nextName,
        normalizedName: normalized, description: patch.description ?? before?.description ?? '',
        active: before?.active ?? false, sortOrder: patch.sortOrder ?? before?.sortOrder,
        revision: (before?.revision || 0) + 1,
        createdAt: before?.createdAt ?? now, updatedAt: now,
        ...(kind === 'category' ? { parentId, path, level, icon } : { logo }) };
    } else {
      if (before.active === input.active) throw new CatalogError('failed-precondition');
      if (kind === 'category' && input.active) {
        if (before.parentId !== null) throw new CatalogError('failed-precondition');
        if (!approvedCategoryIcon(before.icon)) {
          throw new CatalogError('failed-precondition');
        }
      }
      if (!input.active) await checkDependencies(tx, db, kind, id);
      after = { ...before, active: input.active, revision: before.revision + 1, updatedAt: now };
    }
    const result = { [kind]: entityDetail(kind, id, after) };
    for (const planned of reservations) tx.create(planned.ref, planned.data);
    tx.set(ref, after);
    recordMutation(tx, db, session, kind, action, input, opened.requestHash,
      id, before, after, result);
    return result;
  });
}

async function list(db, kind, options, session) {
  const collection = kind === 'category' ? 'categories' : 'brands';
  let query = db.collection(collection);
  if (options.active !== undefined) query = query.where('active', '==', options.active);
  if (kind === 'category' && options.parentId !== undefined) {
    query = query.where('parentId', '==', options.parentId);
  }
  query = query.orderBy('sortOrder').orderBy(FieldPath.documentId());
  const cursor = decodeCursor(kind, options, session);
  if (cursor) {
    const position = await db.doc(`${collection}/${cursor.id}`).get();
    const data = position.data();
    if (!position.exists || data.sortOrder !== cursor.sortOrder
        || (options.active !== undefined && data.active !== options.active)
        || (kind === 'category' && options.parentId !== undefined
          && (data.parentId ?? null) !== options.parentId)) {
      throw new CatalogError('invalid-argument');
    }
    query = query.startAfter(cursor.sortOrder, cursor.id);
  }
  const snapshot = await query.limit(options.limit + 1).get();
  const docs = snapshot.docs.slice(0, options.limit);
  const items = docs.map((doc) => {
    validRevision(doc.data());
    return entitySummary(kind, doc.id, doc.data());
  });
  const result = { items };
  if (snapshot.docs.length > options.limit && docs.length) {
    const last = docs.at(-1);
    result.nextCursor = encodeCursor(kind, options, session,
      { sortOrder: last.get('sortOrder'), id: last.id });
  }
  return result;
}

module.exports = { MIGRATION, canonical, hashRequest, entitySummary, entityDetail,
  publicDescription, approvedCategoryIcon,
  mutate, list, ready, validRevision, grantInTransaction, checkDependencies,
  openMutation, recordMutation };
