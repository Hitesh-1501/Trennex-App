'use strict';

const { HttpsError } = require('firebase-functions/v2/https');
const { AdminAuthorizationError, requireAdminSession } = require('../../admin-authorization');
const v = require('./media-validation');
const repository = require('./media-repository');

const messages = Object.freeze({
  'unauthenticated': 'Sign in again to continue.',
  'permission-denied': 'Administrator access is unavailable.',
  'invalid-argument': 'Invalid media request or image.',
  'not-found': 'Media record was not found.',
  'already-exists': 'Media operation is already in use.',
  'failed-precondition': 'Media operation prerequisites are not met.',
  'aborted': 'Media operation is still processing or changed. Retry the same operation.',
  'resource-exhausted': 'Media processing is busy. Try again shortly.',
  'unavailable': 'Media service is temporarily unavailable. Try again later.',
});

function sanitize(error) {
  const code = (error instanceof v.MediaError || error instanceof AdminAuthorizationError)
    && messages[error.code] ? error.code : 'unavailable';
  return new HttpsError(code, messages[code]);
}

async function trusted(request, services, scope) {
  const session = await requireAdminSession(request, services);
  if (!session.scopes.includes(scope)) throw new v.MediaError('permission-denied');
  return session;
}

async function read(request, services, scope, validate, execute) {
  try {
    const input = validate(request?.data);
    const first = await trusted(request, services, scope);
    const result = await execute(first, input);
    const last = await trusted(request, services, scope);
    if (first.uid !== last.uid || first.grantVersion !== last.grantVersion
        || JSON.stringify(first.scopes) !== JSON.stringify(last.scopes)) {
      throw new v.MediaError('permission-denied');
    }
    return { schemaVersion: 1, result };
  } catch (error) { throw sanitize(error); }
}

async function mutate(request, services, validate, execute) {
  try {
    const input = validate(request?.data);
    const session = await trusted(request, services, 'media');
    const result = await execute(session, input);
    return { schemaVersion: 1, result };
  } catch (error) { throw sanitize(error); }
}

const beginAdminMediaUpload = (request, services) => mutate(request, services, v.beginInput,
  (session, input) => repository.begin(services.db, session, input));
const finalizeAdminMediaUpload = (request, services) => mutate(request, services, v.finalizeInput,
  (session, input) => repository.finalize(services.db, services.bucket, session, input));
const archiveAdminMedia = (request, services) => mutate(request, services, v.archiveInput,
  (session, input) => repository.archive(services.db, session, input));
const listAdminMedia = (request, services) => read(request, services, 'media',
  (data) => v.listInput(data),
  (session, input) => repository.list(services.db, session, input));
const listAdminApprovedMedia = (request, services) => read(request, services, 'catalog',
  (data) => v.listInput(data, true),
  (session, input) => repository.list(services.db, session, input, true));
const listAdminApprovedBannerMedia = (request, services) => read(request, services, 'promotions',
  (data) => v.listInput(data, true),
  (session, input) => repository.list(services.db, session, input, true));
const getAdminMedia = (request, services) => read(request, services, 'media', v.getInput,
  (_, input) => repository.get(services.db, input.assetId));
const listAdminPendingMediaUploads = (request, services) => read(request, services,
  'media', v.pendingInput,
  (session, input) => repository.pending(services.db, services.bucket, session, input));
const getAdminMediaOperationStatus = (request, services) => read(request, services,
  'media', v.operationInput,
  (session, input) => repository.operationStatus(services.db, session, input.operationId));

module.exports = { beginAdminMediaUpload, finalizeAdminMediaUpload, listAdminMedia,
  listAdminApprovedMedia, listAdminApprovedBannerMedia, getAdminMedia, archiveAdminMedia,
  listAdminPendingMediaUploads, getAdminMediaOperationStatus,
  trusted, sanitize };
