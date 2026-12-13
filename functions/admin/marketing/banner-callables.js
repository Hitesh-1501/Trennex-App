'use strict';

const { HttpsError } = require('firebase-functions/v2/https');
const { AdminAuthorizationError, requireAdminSession } = require('../../admin-authorization');
const v = require('./banner-validation');
const repository = require('./banner-repository');
const marketing = require('./marketing-core');
const campaigns = require('./campaign-repository');
const sections = require('./home-section-repository');
const cardPricing = require('./public-card-pricing');

const messages = Object.freeze({
  'unauthenticated': 'Sign in again to continue.',
  'permission-denied': 'Administrator access is unavailable.',
  'invalid-argument': 'Invalid banner request.',
  'not-found': 'Banner was not found.',
  'already-exists': 'Marketing operation is already in use.',
  'failed-precondition': 'Banner prerequisites are not met.',
  'aborted': 'Banner changed. Reload and review it before retrying.',
  'resource-exhausted': 'Banner limit has been reached.',
  'unavailable': 'Banner service is temporarily unavailable.',
});
function sanitize(error) {
  const code = (error instanceof v.BannerError || error instanceof AdminAuthorizationError)
    && messages[error.code] ? error.code : 'unavailable';
  return new HttpsError(code, messages[code]);
}
async function trusted(request, services) {
  const session = await requireAdminSession(request, services);
  if (!session.scopes.includes('promotions')) throw new v.BannerError('permission-denied');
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
      throw new v.BannerError('permission-denied');
    }
    return { schemaVersion: 1, result };
  } catch (error) { throw sanitize(error); }
}
async function write(request, services, validate, action) {
  try {
    const input = validate(request?.data);
    const session = await trusted(request, services);
    const result = await repository.mutate(services.db, services.bucket, session, action, input);
    return { schemaVersion: 1, result };
  } catch (error) { throw sanitize(error); }
}
const listAdminBanners = (request, services) => read(request, services, v.list,
  (session, input) => repository.list(services.db, session, input));
const getAdminBanner = (request, services) => read(request, services, v.get,
  (_, input) => repository.get(services.db, input.bannerId));
const saveAdminBanner = (request, services) => write(request, services, v.save, 'SAVE');
const publishAdminBanner = (request, services) => write(request, services,
  (data) => v.transition(data), 'PUBLISH');
const setAdminBannerActive = (request, services) => write(request, services,
  (data) => v.transition(data, true), 'SET_ACTIVE');
const archiveAdminBanner = (request, services) => write(request, services,
  (data) => v.transition(data), 'ARCHIVE');
const reconcileAdminMarketingOperation = (request, services) => read(request, services, v.reconcile,
  (session, input) => marketing.reconcile(services.db, session, input.operationId));
async function getHomeMarketing(request, services) {
  let requested;
  try { requested = cardPricing.requestedProductIds(request?.data ?? {}); }
  catch { throw new HttpsError('invalid-argument', 'Invalid Home product request.'); }
  try {
    const now = Date.now();
    const snapshots = new Map();
    const read = (ref) => {
      if (!snapshots.has(ref.path)) snapshots.set(ref.path, ref.get());
      return snapshots.get(ref.path);
    };
    const eligibleCampaigns = await campaigns.publicActive(services.db, now, read);
    const [banners, homeSections] = await Promise.all([
      repository.publicHome(services.db, now, eligibleCampaigns, read),
      sections.publicSections(services.db, now, eligibleCampaigns, read),
    ]);
    const prices = await cardPricing.forHome(services.db, homeSections,
      eligibleCampaigns, now, read, requested);
    return { schemaVersion: 1, result: { ...banners, homeSections,
      prices,
      serverTime: new Date(now).toISOString(),
      campaigns: eligibleCampaigns.map((item) => ({ id: item.id, label: item.label,
        kind: item.kind, priority: item.priority, startAt: item.startAt,
        endAt: item.endAt })) } };
  } catch (error) { throw sanitize(error); }
}
module.exports = { listAdminBanners, getAdminBanner, saveAdminBanner, publishAdminBanner,
  setAdminBannerActive, archiveAdminBanner, reconcileAdminMarketingOperation,
  getHomeMarketing, sanitize };
