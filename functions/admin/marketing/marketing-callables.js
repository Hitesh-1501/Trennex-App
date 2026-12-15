'use strict';
const { HttpsError } = require('firebase-functions/v2/https');
const { requireAdminSession, AdminAuthorizationError } = require('../../admin-authorization');
const { BannerError } = require('./banner-validation');
const c = require('./marketing-core');
const campaignV = require('./campaign-validation');
const campaign = require('./campaign-repository');
const couponV = require('./coupon-validation');
const coupon = require('./coupon-repository');
const homeV = require('./home-section-validation');
const home = require('./home-section-repository');

const SAFE = new Set(['unauthenticated', 'permission-denied', 'invalid-argument',
  'not-found', 'already-exists', 'failed-precondition', 'aborted',
  'resource-exhausted', 'unavailable']);
function sanitize(error) {
  if (error instanceof BannerError && error.code === 'coupon-recovery-expired') {
    return new HttpsError('failed-precondition',
      'Coupon code recovery expired. The original operation remains committed; do not create a duplicate.',
      { reason: 'COUPON_RECOVERY_EXPIRED' });
  }
  const code = (error instanceof BannerError || error instanceof AdminAuthorizationError)
    && SAFE.has(error.code) ? error.code : 'unavailable';
  return new HttpsError(code, code === 'aborted'
    ? 'Marketing record changed. Reload and review it before retrying.'
    : code === 'resource-exhausted' ? 'Marketing limit has been reached.'
      : 'Marketing request could not be completed.');
}
async function trusted(request, services) {
  const session = await requireAdminSession(request, services);
  if (!session.scopes.includes('promotions')) throw new BannerError('permission-denied');
  return session;
}
function same(a, b) {
  return a.uid === b.uid && a.grantVersion === b.grantVersion
    && JSON.stringify(a.scopes) === JSON.stringify(b.scopes);
}
async function read(request, services, validate, perform) {
  try {
    const input = validate(request?.data);
    const first = await trusted(request, services);
    const result = await perform(first, input);
    if (!same(first, await trusted(request, services))) throw new BannerError('permission-denied');
    return { schemaVersion: 1, result };
  } catch (error) { throw sanitize(error); }
}
async function write(request, services, validate, repository, action) {
  try {
    const input = validate(request?.data);
    const session = await trusted(request, services);
    return { schemaVersion: 1,
      result: await repository.mutate(services.db, session, action, input) };
  } catch (error) { throw sanitize(error); }
}
const listAdminCampaigns = (r, s) => read(r, s, campaignV.list,
  (session, input) => campaign.list(s.db, session, input));
const getAdminCampaign = (r, s) => read(r, s, campaignV.get,
  (_, input) => campaign.get(s.db, input.campaignId));
const saveAdminCampaign = (r, s) => write(r, s, campaignV.save, campaign, 'SAVE');
const publishAdminCampaign = (r, s) => write(r, s, campaignV.transition, campaign, 'PUBLISH');
const setAdminCampaignActive = (r, s) => write(r, s,
  (value) => campaignV.transition(value, true), campaign, 'SET_ACTIVE');
const archiveAdminCampaign = (r, s) => write(r, s, campaignV.transition, campaign, 'ARCHIVE');
const listAdminCoupons = (r, s) => read(r, s, couponV.list,
  (session, input) => coupon.list(s.db, session, input));
const getAdminCoupon = (r, s) => read(r, s, (value) => {
  const data = c.object(value, ['couponId']); return { couponId: c.id(data.couponId) };
}, (_, input) => coupon.get(s.db, input.couponId));
const createAdminCoupon = (r, s) => write(r, s, couponV.create, coupon, 'CREATE');
const updateAdminCoupon = (r, s) => write(r, s, couponV.update, coupon, 'UPDATE');
const archiveAdminCoupon = (r, s) => write(r, s, couponV.archive, coupon, 'ARCHIVE');
const listAdminHomeSections = (r, s) => read(r, s, homeV.list,
  (session, input) => home.list(s.db, session, input));
const getAdminHomeSection = (r, s) => read(r, s, homeV.get,
  (_, input) => home.get(s.db, input.sectionId));
const saveAdminHomeSection = (r, s) => write(r, s, homeV.save, home, 'SAVE');
const publishAdminHomeSection = (r, s) => write(r, s, homeV.transition, home, 'PUBLISH');
const setAdminHomeSectionActive = (r, s) => write(r, s,
  (value) => homeV.transition(value, true), home, 'SET_ACTIVE');
const archiveAdminHomeSection = (r, s) => write(r, s, homeV.transition, home, 'ARCHIVE');
module.exports = { listAdminCampaigns, getAdminCampaign, saveAdminCampaign,
  publishAdminCampaign, setAdminCampaignActive, archiveAdminCampaign,
  listAdminCoupons, getAdminCoupon, createAdminCoupon, updateAdminCoupon,
  archiveAdminCoupon, listAdminHomeSections, getAdminHomeSection,
  saveAdminHomeSection, publishAdminHomeSection, setAdminHomeSectionActive,
  archiveAdminHomeSection, sanitize };
