import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { canonicalSha, validateCompositeIndexes } from './c5-artifact.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const PROJECT = 'trennex-staging-ebbeb';
const TRIGGER = 'refreshInventoryAvailability';
const extraFiles = [
  'deployment-toolchain/scripts/c6-artifact.mjs',
  'deployment-toolchain/scripts/c6-artifact.test.mjs',
  '.github/workflows/deploy-c6-staging.yml',
];
// Each departure from the reviewed C5 file set is intentional. A new path or
// changed hash fails until this list, the full manifest and review all agree.
export const reviewedReasons = Object.freeze({
  'firestore.rules': 'C6 marketing and private coupon-recovery client denials',
  'firestore.indexes.json': 'C6 private coupon-recovery TTL override; composite indexes unchanged',
  'functions/package.json': 'C6 marketing syntax checks; runtime dependencies unchanged',
  '.github/workflows/pr-validation.yml': 'C6 validation and marketing emulator coverage',
  'functions/admin/catalog/catalog-repository.js': 'C6 marketing reference protection',
  'functions/admin/catalog/product-repository.js': 'C6 marketing reference protection',
  'functions/admin/inventory/inventory-integration-test.js': 'C6 checkout inventory regression',
  'functions/admin/media/media-callables.js': 'C6 promotions-scoped approved banner media',
  'functions/admin/media/media-repository.js': 'C6 banner media reference protection',
  'functions/index.js': 'C6 callable inventory and trusted checkout integration',
  'functions/integration-test.js': 'C6 trusted checkout integration regression',
  'functions/admin/catalog/banner-destinations.js': 'C6 bounded marketing target API',
  'functions/admin/catalog/banner-destinations.test.js': 'C6 marketing target regression',
  'functions/admin/marketing/banner-callables.js': 'C6 trusted banner and public Home API',
  'functions/admin/marketing/banner-integration-test.js': 'C6 banner emulator regression',
  'functions/admin/marketing/banner-references.js': 'C6 banner publication reference checks',
  'functions/admin/marketing/banner-references.test.js': 'C6 banner reference regression',
  'functions/admin/marketing/banner-repository.js': 'C6 trusted banner persistence',
  'functions/admin/marketing/banner-validation.js': 'C6 banner input validation',
  'functions/admin/marketing/banner-validation.test.js': 'C6 banner validation regression',
  'functions/admin/marketing/campaign-repository.js': 'C6 campaign eligibility and target checks',
  'functions/admin/marketing/campaign-validation.js': 'C6 campaign input validation',
  'functions/admin/marketing/checkout-pricing.js': 'C6 shared transactional checkout pricing selection',
  'functions/admin/marketing/coupon-recovery.test.js': 'C6 coupon recovery expiry regression',
  'functions/admin/marketing/coupon-repository.js': 'C6 private coupon and recovery persistence',
  'functions/admin/marketing/coupon-validation.js': 'C6 coupon input validation',
  'functions/admin/marketing/home-section-repository.js': 'C6 bounded Home sections',
  'functions/admin/marketing/home-section-repository.test.js': 'Managed Featured product selection regression',
  'functions/admin/marketing/home-section-validation.js': 'C6 Home section input validation',
  'functions/admin/marketing/marketing-callables.js': 'C6 trusted campaign and coupon API',
  'functions/admin/marketing/marketing-core.js': 'C6 operation idempotency and recovery',
  'functions/admin/marketing/marketing-integration-test.js': 'C6 marketing emulator regression',
  'functions/admin/marketing/marketing-validation.test.js': 'C6 marketing validation regression',
  'functions/admin/marketing/pricing.js': 'C6 shared integer-minor-unit pricing engine',
  'functions/admin/marketing/pricing.test.js': 'C6 pricing regression',
  'functions/admin/marketing/public-card-pricing.js': 'C6 bounded guest card pricing',
  'functions/admin/marketing/public-card-pricing.test.js': 'C6 public card pricing regression',
  'functions/admin/marketing/public-marketing.js': 'C6 public pricing and authenticated checkout quotes',
  'deployment-toolchain/scripts/c6-artifact.mjs': 'C6 separate exact manifest and live inventory guard',
  'deployment-toolchain/scripts/c6-artifact.test.mjs': 'C6 fail-closed manifest and deployment guard tests',
  '.github/workflows/deploy-c6-staging.yml': 'C6 staging-only reviewed deployment path',
});

function paths(repo) {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z',
    '--', 'functions'], { cwd: repo }).toString('utf8').split('\0').filter(Boolean)
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => !path.includes('/node_modules/') && !/\.log$/.test(path)).sort();
}
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const indexKey = (item) => JSON.stringify([item.collectionGroup, item.queryScope,
  item.fields.map((field) => ({ fieldPath: field.fieldPath,
    ...(field.order ? { order: field.order } : { arrayConfig: field.arrayConfig }) }))]);
const overrideKey = (item) => JSON.stringify([item.collectionGroup,
  item.fieldPath, item.indexes, item.ttl === true]);

export async function observed(repo = root) {
  const c5Bytes = await readFile(join(repo, 'deployment-toolchain/c5-reviewed-manifest.json'));
  const c5 = JSON.parse(c5Bytes);
  if (c5.target !== PROJECT || c5.exports?.length !== 36 || c5.indexes?.length !== 36
      || c5.fieldOverrides?.length !== 4) throw Error('Reviewed C5 baseline changed.');
  const indexes = JSON.parse(await readFile(join(repo, 'firestore.indexes.json'), 'utf8'));
  if (indexes.indexes?.length !== 36 || indexes.fieldOverrides?.length !== 5
      || !same(indexes.indexes, c5.indexes)) throw Error('C6 index inventory differs from C5 composites or reviewed override count.');
  validateCompositeIndexes(indexes.indexes);
  const baselineOverrides = new Set(c5.fieldOverrides.map(overrideKey));
  const additions = indexes.fieldOverrides.filter((item) => !baselineOverrides.has(overrideKey(item)));
  if (additions.length !== 1 || !same(additions[0], {
    collectionGroup: 'marketingCouponRecoveryCodes', fieldPath: 'couponCodeExpiresAt',
    ttl: true, indexes: [],
  }) || c5.fieldOverrides.some((item) =>
    !indexes.fieldOverrides.some((next) => overrideKey(item) === overrideKey(next)))) {
    throw Error('C6 single-field overrides differ from reviewed C5 plus private recovery TTL.');
  }
  const require = createRequire(join(repo, 'functions/index.js'));
  const names = Object.keys(require(join(repo, 'functions/index.js'))).sort();
  if (names.length !== 68 || c5.exports.some((name) => !names.includes(name))) {
    throw Error('C6 68-export inventory or C5 preservation changed.');
  }
  const files = {};
  const filePaths = [...new Set([...Object.keys(c5.files), ...paths(repo), ...extraFiles])].sort();
  for (const path of filePaths) files[path] = canonicalSha(await readFile(join(repo, path)), path);
  const changed = filePaths.filter((path) => files[path] !== c5.files[path]);
  if (!same(changed, Object.keys(reviewedReasons).sort())) {
    throw Error(`Unreviewed C6 protected paths: ${changed.filter((path) => !reviewedReasons[path]).join(', ') || 'none'}; missing reviewed paths: ${Object.keys(reviewedReasons).filter((path) => !changed.includes(path)).join(', ') || 'none'}.`);
  }
  const lock = JSON.parse(await readFile(join(repo, 'functions/package-lock.json'), 'utf8'));
  if (lock.packages?.['node_modules/sharp']?.version !== '0.35.6'
      || files['functions/package-lock.json'] !== c5.files['functions/package-lock.json']) {
    throw Error('C6 Functions runtime lockfile or Sharp changed.');
  }
  return { schemaVersion: 2, target: PROJECT,
    c5BaselineSha256: canonicalSha(c5Bytes, 'c5-reviewed-manifest.json'),
    exports: names, indexes: indexes.indexes, fieldOverrides: indexes.fieldOverrides,
    sharpVersion: '0.35.6', files,
    reviewedDeltas: changed.map((path) => ({ path, fromC5: c5.files[path] ?? null,
      toC6: files[path], reason: reviewedReasons[path] })) };
}

export function compare(actual, reviewed) {
  if (!reviewed || reviewed.schemaVersion !== 2 || reviewed.target !== PROJECT
      || actual.schemaVersion !== 2 || actual.target !== PROJECT
      || actual.c5BaselineSha256 !== reviewed.c5BaselineSha256
      || !same(actual.exports, reviewed.exports)
      || !same(actual.indexes, reviewed.indexes)
      || !same(actual.fieldOverrides, reviewed.fieldOverrides)
      || actual.sharpVersion !== reviewed.sharpVersion
      || !same(actual.reviewedDeltas, reviewed.reviewedDeltas)
      || !same(actual.files, reviewed.files)) {
    throw Error('C6 exact reviewed manifest, export inventory, source hash or C5 baseline changed.');
  }
}

export function validateFunctions(report, c5, c6, phase) {
  if (!['before', 'after'].includes(phase) || c5?.exports?.length !== 36
      || c6?.exports?.length !== 68 || c6.target !== PROJECT
      || c5.exports.some((name) => !c6.exports.includes(name))) {
    throw Error('Reviewed C5/C6 function plan changed.');
  }
  if (report?.status !== 'success' || !Array.isArray(report.result)) {
    throw Error('Live function inventory is unavailable.');
  }
  const names = report.result.map((item) => item?.id).sort();
  const allowed = new Set(c6.exports);
  if (new Set(names).size !== names.length
      || names.some((name) => !allowed.has(name))
      || c5.exports.some((name) => !names.includes(name))
      || (phase === 'after' && !same(names, c6.exports))) {
    throw Error('Live function inventory has missing, unexpected or duplicate exports.');
  }
  for (const item of report.result) {
    if (item.project !== PROJECT || item.region !== 'asia-south1'
        || item.codebase !== 'default' || item.platform !== 'gcfv2'
        || item.runtime !== 'nodejs22' || item.state !== 'ACTIVE'
        || typeof item.hash !== 'string' || !item.hash) {
      throw Error('Live function identity, runtime, state or source hash changed.');
    }
    if (item.id === TRIGGER) {
      const event = item.eventTrigger;
      if (event?.retry !== true
          || event.eventType !== 'google.cloud.firestore.document.v1.written'
          || event.region !== 'nam5'
          || event.eventFilters?.database !== '(default)'
          || event.eventFilters?.namespace !== '(default)'
          || event.eventFilterPathPatterns?.document !== 'inventory/{variantId}'
          || item.runServiceId !== 'refreshinventoryavailability'
          || item.serviceAccount !== '1022979690987-compute@developer.gserviceaccount.com') {
        throw Error('Inventory projection trigger or retry policy changed.');
      }
    } else if (item.eventTrigger) throw Error('Unexpected non-callable event trigger.');
  }
  return { present: names.length, remaining: c6.exports.length - names.length };
}

export function validateIndexes(report, c5, c6, phase) {
  if (!['before', 'after'].includes(phase) || c5?.indexes?.length !== 36
      || c6?.indexes?.length !== 36 || !same(c5.indexes, c6.indexes)) {
    throw Error('Reviewed C5/C6 index plan changed.');
  }
  if (report?.status !== 'success' || !Array.isArray(report.result?.indexes)
      || !Array.isArray(report.result?.fieldOverrides)) {
    throw Error('Live Firestore index inventory is unavailable.');
  }
  const expected = new Set(c6.indexes.map(indexKey));
  const actual = report.result.indexes.map((item) => indexKey({ ...item,
    fields: item.fields.at(-1)?.fieldPath === '__name__' ? item.fields
      : [...item.fields, { fieldPath: '__name__',
        order: item.fields.at(-1)?.order ?? 'ASCENDING' }] }));
  const expectedWithName = new Set(c6.indexes.map((item) => indexKey({ ...item,
    fields: item.fields.at(-1)?.fieldPath === '__name__' ? item.fields
      : [...item.fields, { fieldPath: '__name__',
        order: item.fields.at(-1)?.order ?? 'ASCENDING' }] })));
  if (expected.size !== 36 || actual.length !== 36 || new Set(actual).size !== 36
      || actual.some((item) => !expectedWithName.has(item))) {
    throw Error('Live composite index inventory differs from 36 reviewed definitions.');
  }
  const keys = report.result.fieldOverrides.map(overrideKey).sort();
  const c5Keys = c5.fieldOverrides.map(overrideKey).sort();
  const c6Keys = c6.fieldOverrides.map(overrideKey).sort();
  if (!(phase === 'before' && same(keys, c5Keys)) && !same(keys, c6Keys)) {
    throw Error('Live field overrides differ from C5 baseline or C6 reviewed TTL.');
  }
  return { indexes: actual.length, overrides: keys.length };
}

function live(command) {
  const cli = join(root, 'deployment-toolchain/node_modules/firebase-tools/lib/bin/firebase.js');
  const result = spawnSync(process.execPath,
    [cli, command, '--json', '--project', PROJECT],
    { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  if (result.error || result.status !== 0 || result.signal) {
    throw Error('Read-only Firebase inventory command failed.');
  }
  try { return JSON.parse(result.stdout); }
  catch { throw Error('Read-only Firebase inventory is malformed.'); }
}

async function main() {
  const manifestPath = join(root, 'deployment-toolchain/c6-reviewed-manifest.json');
  const c5 = JSON.parse(await readFile(join(root, 'deployment-toolchain/c5-reviewed-manifest.json')));
  const actual = await observed();
  if (process.argv[2] === '--record-for-review') {
    await writeFile(manifestPath, `${JSON.stringify(actual, null, 2)}\n`);
    console.log('C6 allowlisted manifest recorded; review every delta and digest before integration.');
    return;
  }
  const reviewed = JSON.parse(await readFile(manifestPath, 'utf8'));
  compare(actual, reviewed);
  if (process.argv[2] === '--live-functions') {
    const result = validateFunctions(live('functions:list'), c5, reviewed, process.argv[3]);
    console.log(`C6 live function plan verified: ${result.present} active, ${result.remaining} remaining.`);
  } else if (process.argv[2] === '--live-indexes') {
    const result = validateIndexes(live('firestore:indexes'), c5, reviewed, process.argv[3]);
    console.log(`C6 live index plan verified: ${result.indexes} composites, ${result.overrides} overrides.`);
  } else if (!process.argv[2]) {
    console.log(`C6 exact manifest verified: ${actual.exports.length} exports, ${actual.indexes.length} indexes, ${Object.keys(actual.files).length} files.`);
  } else throw Error('Unknown C6 validation mode.');
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => { console.error(`C6 deployment validation failed: ${error.message}`); process.exitCode = 1; });
}
