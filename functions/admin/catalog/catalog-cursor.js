'use strict';

const { CatalogError, identifier } = require('./catalog-validation');

function binding(kind, options, session) {
  return JSON.stringify({ kind, active: options.active ?? null,
    parentId: options.parentId === undefined ? '@all' : options.parentId,
    productId: options.productId ?? null,
    status: options.status ?? null,
    categoryId: options.categoryId ?? null,
    brandId: options.brandId ?? null,
    order: options.order ?? null,
    searchPrefix: options.searchPrefix ?? null,
    uid: session.uid, grantVersion: session.grantVersion });
}

function encodeCursor(kind, options, session, last) {
  if (kind === 'product' || kind === 'variant') {
    return Buffer.from(JSON.stringify({ v: 2, b: binding(kind, options, session),
      position: last.position, id: last.id }), 'utf8').toString('base64url');
  }
  return Buffer.from(JSON.stringify({ v: 1, b: binding(kind, options, session),
    sortOrder: last.sortOrder, id: last.id }), 'utf8').toString('base64url');
}

function decodeCursor(kind, options, session) {
  if (!options.cursor) return null;
  try {
    const raw = Buffer.from(options.cursor, 'base64url');
    if (raw.toString('base64url') !== options.cursor || raw.length > 1500) throw Error();
    const parsed = JSON.parse(raw.toString('utf8'));
    if (kind === 'product' || kind === 'variant') {
      if (Object.keys(parsed).sort().join(',') !== 'b,id,position,v'
          || parsed.v !== 2 || parsed.b !== binding(kind, options, session)
          || !((typeof parsed.position === 'string' && parsed.position.length <= 120)
            || (Number.isSafeInteger(parsed.position) && parsed.position >= 0))) throw Error();
      identifier(parsed.id);
      return parsed;
    }
    if (Object.keys(parsed).sort().join(',') !== 'b,id,sortOrder,v'
        || parsed.v !== 1 || parsed.b !== binding(kind, options, session)
        || !Number.isSafeInteger(parsed.sortOrder) || parsed.sortOrder < 0
        || parsed.sortOrder > 1000000) throw Error();
    identifier(parsed.id);
    return parsed;
  } catch {
    throw new CatalogError('invalid-argument');
  }
}

module.exports = { encodeCursor, decodeCursor };
