'use strict';

const { CatalogError } = require('./catalog-validation');
const validation = require('./product-validation');
const { MIGRATION } = require('./catalog-repository');
const products = require('./product-repository');
const variants = require('./variant-repository');
const { trusted, sanitize } = require('./catalog-callables');

const definitions = Object.freeze({
  listAdminProducts: [validation.listProducts, (db, input, session) => products.listProducts(db, input, session), true],
  getAdminProduct: [validation.getProduct, (db, input) => products.getProduct(db, input), true],
  saveAdminProduct: [validation.saveProduct, (db, input, session, bucket) => products.mutateProduct(db, session, 'SAVE', input, bucket), false],
  publishAdminProduct: [validation.productTransition, (db, input, session) => products.mutateProduct(db, session, 'PUBLISH', input), false],
  archiveAdminProduct: [validation.productTransition, (db, input, session) => products.mutateProduct(db, session, 'ARCHIVE', input), false],
  listAdminVariants: [validation.listVariants, (db, input, session) => variants.listVariants(db, input, session), true],
  getAdminVariant: [validation.getVariant, (db, input) => variants.getVariant(db, input), true],
  saveAdminVariant: [validation.saveVariant, (db, input, session, bucket) => variants.mutateVariant(db, session, 'SAVE', input, bucket), false],
  setAdminVariantActive: [validation.variantActive, (db, input, session) => variants.mutateVariant(db, session, 'SET_ACTIVE', input), false],
});

async function invoke(name, request, services) {
  try {
    const [validate, execute, read] = definitions[name];
    const input = validate(request?.data);
    const first = await trusted(request, services);
    if (read) {
      const migration = await services.db.doc(MIGRATION).get();
      if (!migration.exists || migration.data().state !== 'READY'
          || migration.data().schemaVersion !== 1) throw new CatalogError('failed-precondition');
    }
    const result = await execute(services.db, input, first, services.bucket);
    if (read) {
      const last = await trusted(request, services);
      if (first.grantVersion !== last.grantVersion
          || JSON.stringify(first.scopes) !== JSON.stringify(last.scopes)) {
        throw new CatalogError('permission-denied');
      }
    }
    return { schemaVersion: 1, result };
  } catch (error) {
    throw sanitize(error);
  }
}

module.exports = Object.fromEntries(Object.keys(definitions)
  .map((name) => [name, (request, services) => invoke(name, request, services)]));
