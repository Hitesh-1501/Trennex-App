'use strict';

const { HttpsError } = require('firebase-functions/v2/https');
const { AdminAuthorizationError, requireAdminSession } = require('../../admin-authorization');
const v = require('./inventory-validation');
const repository = require('./inventory-repository');

const messages = Object.freeze({
  'unauthenticated': 'Sign in again to continue.',
  'permission-denied': 'Administrator access is unavailable.',
  'invalid-argument': 'Invalid inventory request.',
  'not-found': 'Inventory record was not found.',
  'already-exists': 'Inventory operation ID is already in use.',
  'failed-precondition': 'Inventory prerequisites or quantities are invalid.',
  'aborted': 'Inventory changed. Refresh before adjusting stock.',
  'resource-exhausted': 'Inventory request exceeds its supported limit.',
  'unavailable': 'Inventory service is temporarily unavailable.',
});
function sanitize(error) {
  const code = (error instanceof v.InventoryError || error instanceof AdminAuthorizationError)
    && messages[error.code] ? error.code : 'unavailable';
  return new HttpsError(code, messages[code]);
}
async function trusted(request, services) {
  const session = await requireAdminSession(request, services);
  if (!session.scopes.includes('inventory')) throw new v.InventoryError('permission-denied');
  return session;
}
async function read(request, services, validate, execute) {
  try {
    const input = validate(request?.data);
    const first = await trusted(request, services);
    const result = await execute(first, input);
    const last = await trusted(request, services);
    if (first.uid !== last.uid || first.grantVersion !== last.grantVersion
        || JSON.stringify(first.scopes) !== JSON.stringify(last.scopes)) {
      throw new v.InventoryError('permission-denied');
    }
    return { schemaVersion: 1, result };
  } catch (error) { throw sanitize(error); }
}
async function mutate(request, services, validate, execute) {
  try {
    const input = validate(request?.data);
    const session = await trusted(request, services);
    const result = await execute(session, input);
    return { schemaVersion: 1, result };
  } catch (error) { throw sanitize(error); }
}
const listAdminInventory = (request, services) => read(request, services, v.listInput,
  (session, input) => repository.list(services.db, input, session));
const getAdminInventory = (request, services) => read(request, services, v.getInput,
  (_, input) => repository.get(services.db, input));
const listAdminStockMovements = (request, services) => read(request, services, v.movementInput,
  (session, input) => repository.movements(services.db, input, session));
const adjustAdminStock = (request, services) => mutate(request, services, v.adjustInput,
  (session, input) => repository.mutate(services.db, input, session));
const reconcileAdminInventoryOperation = (request, services) => read(request, services,
  v.operationInput, (session, input) => repository.operationStatus(services.db, input, session));

module.exports = { listAdminInventory, getAdminInventory, listAdminStockMovements,
  adjustAdminStock, reconcileAdminInventoryOperation, sanitize, trusted };
