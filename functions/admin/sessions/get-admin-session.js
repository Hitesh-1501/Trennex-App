const { HttpsError } = require('firebase-functions/v2/https');
const { AdminAuthorizationError, requireAdminSession } = require('../../admin-authorization');

const messages = Object.freeze({
  'unauthenticated': 'Sign in again to continue.',
  'permission-denied': 'Administrator access is unavailable.',
  'unavailable': 'Authorization is temporarily unavailable. Try again later.',
});

// A read-only identity and grant check. The caller supplies no UID, role, or scopes.
async function getAdminSession(request, { auth, db, now = Date.now }) {
  const data = request?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)
      || Object.keys(data).length !== 0) {
    throw new HttpsError('invalid-argument', 'This request does not accept parameters.');
  }
  try {
    const session = await requireAdminSession(request, { auth, db });
    return {
      schemaVersion: 1,
      uid: session.uid,
      role: 'admin',
      scopes: session.scopes,
      grantVersion: session.grantVersion,
      verifiedAt: now(),
    };
  } catch (error) {
    const code = error instanceof AdminAuthorizationError ? error.code : 'unavailable';
    throw new HttpsError(code, messages[code]);
  }
}

module.exports = { getAdminSession };
