'use strict';

const { CatalogError, object, identifier, operationId } = require('./catalog-validation');
const { MIGRATION, entitySummary, validRevision } = require('./catalog-repository');
const { trusted, sanitize } = require('./catalog-callables');
const { mediaFromProduct } = require('./catalog-lifecycle');
const { MAX_VARIANTS } = require('./product-repository');

const READINESS_CODES = Object.freeze([
  'DRAFT_STATUS', 'PRODUCT_NAME', 'SHORT_DESCRIPTION', 'DESCRIPTION',
  'SHIPPING', 'RETURNS', 'ACTIVE_ROOT_CATEGORY', 'ACTIVE_BRAND',
  'APPROVED_PRODUCT_MEDIA', 'ACTIVE_VARIANT', 'VARIANT_PRICING',
  'INVENTORY_CONSISTENCY', 'VARIANT_LIMIT',
]);

function referenceRequest(data) {
  object(data, ['categoryIds', 'brandIds']);
  const categories = data.categoryIds ?? [];
  const brands = data.brandIds ?? [];
  if (!Array.isArray(categories) || !Array.isArray(brands)
      || categories.length + brands.length < 1 || categories.length + brands.length > 50
      || new Set(categories).size !== categories.length
      || new Set(brands).size !== brands.length) throw new CatalogError('invalid-argument');
  categories.forEach(identifier);
  brands.forEach(identifier);
  return { categories, brands };
}

async function checkedRead(request, services, read) {
  try {
    const first = await trusted(request, services);
    const marker = await services.db.doc(MIGRATION).get();
    if (!marker.exists || marker.data().state !== 'READY'
        || marker.data().schemaVersion !== 1) throw new CatalogError('failed-precondition');
    const result = await read(first);
    const last = await trusted(request, services);
    if (first.uid !== last.uid || first.grantVersion !== last.grantVersion
        || JSON.stringify(first.scopes) !== JSON.stringify(last.scopes)) {
      throw new CatalogError('permission-denied');
    }
    return { schemaVersion: 1, result };
  } catch (error) {
    throw sanitize(error);
  }
}

function getAdminCatalogReferences(request, services) {
  return checkedRead(request, services, async () => {
    const input = referenceRequest(request?.data);
    const refs = [...input.categories.map((id) => services.db.doc(`categories/${id}`)),
      ...input.brands.map((id) => services.db.doc(`brands/${id}`))];
    const snapshots = await services.db.getAll(...refs);
    const categories = [];
    const brands = [];
    snapshots.forEach((snap, index) => {
      if (!snap.exists) return;
      validRevision(snap.data());
      const kind = index < input.categories.length ? 'category' : 'brand';
      (kind === 'category' ? categories : brands)
        .push(entitySummary(kind, snap.id, snap.data()));
    });
    return { categories, brands };
  });
}

function reconcileAdminCatalogOperation(request, services) {
  return checkedRead(request, services, async (session) => {
    object(request?.data, ['operationId']);
    const id = operationId(request.data.operationId);
    const audit = await services.db.doc(`adminAuditLogs/${id}`).get();
    if (!audit.exists) return { state: 'UNCONFIRMED' };
    const data = audit.data();
    if (data.kind !== 'CATALOG_MUTATION' || data.actorUid !== session.uid
        || data.grantVersion !== session.grantVersion) {
      throw new CatalogError('permission-denied');
    }
    const replay = await services.db.doc(`catalogOperationResults/${id}`).get();
    if (!replay.exists || replay.data().actorUid !== session.uid
        || replay.data().requestHash !== data.requestHash) {
      throw new CatalogError('failed-precondition');
    }
    return { state: 'COMMITTED', targetType: data.targetType,
      action: data.action, targetId: data.targetId,
      ...(data.result?.productId ? { productId: data.result.productId } : {}) };
  });
}

function getAdminProductReadiness(request, services) {
  return checkedRead(request, services, async () => {
    object(request?.data, ['productId']);
    const productId = identifier(request.data.productId);
    const ref = services.db.doc(`products/${productId}`);
    const snap = await ref.get();
    if (!snap.exists) throw new CatalogError('not-found');
    const product = snap.data();
    validRevision(product);
    const [category, brand, variants] = await Promise.all([
      product.categoryId ? services.db.doc(`categories/${product.categoryId}`).get() : null,
      product.brandId ? services.db.doc(`brands/${product.brandId}`).get() : null,
      ref.collection('variants').limit(MAX_VARIANTS + 1).get(),
    ]);
    const active = variants.docs.filter((doc) => doc.data().active === true);
    const stock = active.length
      ? await services.db.getAll(...active.map((doc) => services.db.doc(`inventory/${doc.id}`)))
      : [];
    const imageValid = (() => {
      try { mediaFromProduct(product); return true; } catch { return false; }
    })();
    const validPrice = (data) => Number.isSafeInteger(data.priceMinor)
      && data.priceMinor > 0 && data.priceMinor <= 1_000_000_000_000
      && Number.isSafeInteger(data.mrpMinor) && data.mrpMinor >= data.priceMinor
      && data.mrpMinor <= 1_000_000_000_000;
    const values = [
      product.status === 'DRAFT', Boolean(product.name?.trim()),
      Boolean(product.shortDescription?.trim()), Boolean(product.description?.trim()),
      Boolean(product.shippingInformation?.trim()), Boolean(product.returnPolicy?.trim()),
      Boolean(category?.exists && category.data().active && category.data().parentId === null),
      Boolean(brand?.exists && brand.data().active), imageValid,
      product.productType === 'SIMPLE'
        ? active.length === 1 && variants.size === 1
          && active[0].id === product.defaultVariantId
        : active.length > 0,
      active.every((doc) => validPrice(doc.data())),
      active.every((doc, index) => {
        const item = stock[index]?.data();
        return item && item.productId === productId && item.variantId === doc.id
          && Number.isSafeInteger(item.onHand) && item.onHand >= 0
          && Number.isSafeInteger(item.reserved) && item.reserved >= 0
          && Number.isSafeInteger(item.available) && item.available >= 0
          && item.onHand - item.reserved === item.available;
      }),
      variants.size <= MAX_VARIANTS,
    ];
    const checks = READINESS_CODES.map((code, index) => ({
      code, status: values[index] ? 'SATISFIED' : 'MISSING',
    }));
    return { productId, revision: product.revision,
      ready: checks.every((check) => check.status === 'SATISFIED'), checks };
  });
}

module.exports = { referenceRequest, getAdminCatalogReferences,
  reconcileAdminCatalogOperation, getAdminProductReadiness };
