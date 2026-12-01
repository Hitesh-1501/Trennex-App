const { ADMIN_SCOPES } = require('./admin-roles');

class AdminAuthorizationError extends Error {
  constructor(code = 'permission-denied') {
    super('Administrator access is unavailable.');
    this.code = code;
  }
}

function validGrant(grant, uid, scope) {
  return grant && grant.targetUid === uid && grant.active === true
    && grant.operationState === 'SUCCEEDED'
    && Number.isSafeInteger(grant.version) && grant.version >= 1
    && Array.isArray(grant.scopes) && grant.scopes.length > 0
    && grant.scopes.every((item) => ADMIN_SCOPES.includes(item))
    && new Set(grant.scopes).size === grant.scopes.length
    && (scope === undefined || grant.scopes.includes(scope));
}

const invalidTokenCodes = new Set([
  'auth/id-token-revoked', 'auth/id-token-expired', 'auth/invalid-id-token',
  'auth/user-disabled', 'auth/user-not-found',
]);

async function verifyAdminGrant(request, { auth, db }, { scope, checkUser = false } = {}) {
  if (scope !== undefined && !ADMIN_SCOPES.includes(scope)) throw new AdminAuthorizationError();
  const uid = request?.auth?.uid;
  const header = request?.rawRequest?.headers?.authorization;
  if (typeof uid !== 'string' || typeof header !== 'string'
      || !/^Bearer [A-Za-z0-9._-]+$/.test(header)) {
    throw new AdminAuthorizationError('unauthenticated');
  }
  if (request.auth.token?.trennexRole !== 'admin') throw new AdminAuthorizationError();

  let decoded;
  try {
    decoded = await auth.verifyIdToken(header.slice(7), true);
  } catch (error) {
    throw new AdminAuthorizationError(invalidTokenCodes.has(error?.code)
      ? 'unauthenticated' : 'unavailable');
  }
  if (decoded.uid !== uid || decoded.trennexRole !== 'admin') {
    throw new AdminAuthorizationError();
  }
  if (checkUser) {
    let user;
    try {
      user = await auth.getUser(uid);
    } catch (error) {
      throw new AdminAuthorizationError(error?.code === 'auth/user-not-found'
        ? 'unauthenticated' : 'unavailable');
    }
    if (user.disabled) throw new AdminAuthorizationError('unauthenticated');
    if (user.customClaims?.trennexRole !== 'admin') throw new AdminAuthorizationError();
  }
  let snapshot;
  try {
    snapshot = await db.doc(`adminRoleGrants/${uid}`).get();
  } catch {
    throw new AdminAuthorizationError('unavailable');
  }
  if (!snapshot.exists || !validGrant(snapshot.data(), uid, scope)) {
    throw new AdminAuthorizationError();
  }
  return { uid, grant: snapshot.data() };
}

// For future onCall admin endpoints only. The Admin SDK bypasses security rules.
// request.auth must be supplied by Firebase Functions, never by caller data.
// For a privileged Firestore write, re-read the grant/version in that write's
// transaction; this earlier authorization result is not a permanent lease.
async function requireAdminScope(request, scope, { auth, db }) {
  try {
    const { uid, grant } = await verifyAdminGrant(request, { auth, db }, { scope });
    return { uid, scope, grantVersion: grant.version };
  } catch {
    throw new AdminAuthorizationError();
  }
}

async function requireAdminSession(request, services) {
  const { uid, grant } = await verifyAdminGrant(request, services, { checkUser: true });
  return { uid, scopes: ADMIN_SCOPES.filter((scope) => grant.scopes.includes(scope)),
    grantVersion: grant.version };
}

module.exports = { AdminAuthorizationError, validGrant, requireAdminScope, requireAdminSession };
