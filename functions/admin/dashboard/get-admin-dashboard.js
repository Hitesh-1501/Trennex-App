const { HttpsError } = require('firebase-functions/v2/https');
const { AdminAuthorizationError, requireAdminSession } = require('../../admin-authorization');
const { parseDashboardRequest } = require('./dashboard-validation');
const { buildDashboard } = require('./dashboard-service');

const messages = Object.freeze({
  'unauthenticated': 'Sign in again to continue.',
  'permission-denied': 'Administrator access is unavailable.',
  'unavailable': 'Dashboard is temporarily unavailable. Try again later.',
});

async function getAdminDashboard(request, { auth, db, now = Date.now,
  load = buildDashboard }) {
  const options = parseDashboardRequest(request?.data);
  if (!options) throw new HttpsError('invalid-argument', 'Invalid dashboard options.');
  try {
    const first = await requireAdminSession(request, { auth, db });
    const generatedAt = now();
    const { sections, window } = await load(db, first.scopes, options, generatedAt);
    const last = await requireAdminSession(request, { auth, db });
    if (first.grantVersion !== last.grantVersion
        || JSON.stringify(first.scopes) !== JSON.stringify(last.scopes)) {
      throw new AdminAuthorizationError();
    }
    return { schemaVersion: 1, generatedAt, timezone: 'UTC', currency: 'INR',
      orderActivityRange: { start: window.start.toISOString(), endExclusive: window.end.toISOString() },
      sections };
  } catch (error) {
    const code = error instanceof AdminAuthorizationError ? error.code : 'unavailable';
    throw new HttpsError(code, messages[code]);
  }
}

module.exports = { getAdminDashboard };
