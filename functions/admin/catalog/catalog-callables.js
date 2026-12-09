'use strict';

const { HttpsError } = require('firebase-functions/v2/https');
const { AdminAuthorizationError, requireAdminSession } = require('../../admin-authorization');
const { CatalogError, page, save, setActive } = require('./catalog-validation');
const { MIGRATION, list, mutate } = require('./catalog-repository');

const messages = Object.freeze({
  'unauthenticated': 'Sign in again to continue.',
  'permission-denied': 'Administrator access is unavailable.',
  'invalid-argument': 'Invalid catalog request.',
  'not-found': 'Catalog record was not found.',
  'already-exists': 'Catalog value or operation is already in use.',
  'failed-precondition': 'Catalog change is unavailable until its prerequisites are met.',
  'aborted': 'Catalog record changed. Reload and review it before retrying.',
  'resource-exhausted': 'Catalog request exceeds the supported limit.',
  'unavailable': 'Catalog service is temporarily unavailable. Try again later.',
});

function sanitize(error) {
  const code = (error instanceof CatalogError || error instanceof AdminAuthorizationError)
    && messages[error.code] ? error.code : 'unavailable';
  return new HttpsError(code, messages[code]);
}

async function trusted(request, { auth, db }) {
  const session = await requireAdminSession(request, { auth, db });
  if (!session.scopes.includes('catalog')) throw new CatalogError('permission-denied');
  return session;
}

async function invoke(request, services, kind, operation) {
  try {
    const input = operation === 'LIST' ? page(request?.data, kind)
      : operation === 'SAVE' ? save(request?.data, kind)
        : setActive(request?.data, kind);
    const first = await trusted(request, services);
    if (operation === 'LIST') {
      const migration = await services.db.doc(MIGRATION).get();
      if (!migration.exists || migration.data().state !== 'READY'
          || migration.data().schemaVersion !== 1) throw new CatalogError('failed-precondition');
      const result = await list(services.db, kind, input, first);
      const last = await trusted(request, services);
      if (first.grantVersion !== last.grantVersion
          || JSON.stringify(first.scopes) !== JSON.stringify(last.scopes)) {
        throw new CatalogError('permission-denied');
      }
      return { schemaVersion: 1, result };
    }
    const result = await mutate(services.db, first, kind, operation, input, services.bucket);
    return { schemaVersion: 1, result };
  } catch (error) {
    throw sanitize(error);
  }
}

const listAdminCategories = (request, services) => invoke(request, services, 'category', 'LIST');
const saveAdminCategory = (request, services) => invoke(request, services, 'category', 'SAVE');
const setAdminCategoryActive = (request, services) => invoke(request, services, 'category', 'SET_ACTIVE');
const listAdminBrands = (request, services) => invoke(request, services, 'brand', 'LIST');
const saveAdminBrand = (request, services) => invoke(request, services, 'brand', 'SAVE');
const setAdminBrandActive = (request, services) => invoke(request, services, 'brand', 'SET_ACTIVE');

module.exports = { listAdminCategories, saveAdminCategory, setAdminCategoryActive,
  listAdminBrands, saveAdminBrand, setAdminBrandActive, trusted, sanitize };
