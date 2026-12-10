import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const PROJECT = 'trennex-staging-ebbeb';
const REGION = 'asia-south1';
const RETRY_FUNCTION = 'refreshInventoryAvailability';
export const BASELINE = Object.freeze([
  'archiveAdminProduct', 'askShoppingAssistant', 'createOrder',
  'getAdminCatalogReferences', 'getAdminDashboard', 'getAdminProduct',
  'getAdminProductReadiness', 'getAdminSession', 'getAdminVariant',
  'listAdminBrands', 'listAdminCategories', 'listAdminProducts',
  'listAdminVariants', 'publishAdminProduct', 'reconcileAdminCatalogOperation',
  'saveAdminBrand', 'saveAdminCategory', 'saveAdminProduct', 'saveAdminVariant',
  'setAdminBrandActive', 'setAdminCategoryActive', 'setAdminVariantActive',
].sort());

function exactNames(actual, expected) {
  return actual.length === expected.length
    && actual.every((name, index) => name === expected[index]);
}

export function validateInventory(report, reviewed, phase) {
  if (!reviewed || reviewed.target !== PROJECT || !Array.isArray(reviewed.exports)
      || reviewed.exports.length !== 36 || !reviewed.exports.includes(RETRY_FUNCTION)
      || !BASELINE.every((name) => reviewed.exports.includes(name))) {
    throw Error('Reviewed C5 function inventory is invalid.');
  }
  if (!report || report.status !== 'success' || !Array.isArray(report.result)) {
    throw Error('Firebase function inventory is unavailable or malformed.');
  }
  const functions = report.result;
  for (const item of functions) {
    if (!item || typeof item.id !== 'string' || item.project !== PROJECT
        || item.region !== REGION || item.codebase !== 'default'
        || item.platform !== 'gcfv2' || item.state !== 'ACTIVE'
        || typeof item.hash !== 'string' || !item.hash) {
      throw Error('Live function identity, region, codebase, state or hash changed.');
    }
  }
  const names = functions.map((item) => item.id).sort();
  if (new Set(names).size !== names.length) throw Error('Duplicate live function identity.');
  if (phase === 'final') {
    if (!exactNames(names, [...reviewed.exports].sort())) {
      throw Error('Final live function inventory differs from 36 reviewed exports.');
    }
  } else if (!exactNames(names, BASELINE)
      && !exactNames(names, [...BASELINE, RETRY_FUNCTION].sort())) {
    throw Error('Live function inventory differs from the reviewed C4 baseline or scoped retry addition.');
  }
  const trigger = functions.find((item) => item.id === RETRY_FUNCTION);
  if (trigger && trigger.eventTrigger?.retry !== true) {
    throw Error('Inventory projection retry policy is not enabled.');
  }
  if ((phase === 'after' || phase === 'final') && !trigger) {
    throw Error('Retry-enabled inventory projection is missing.');
  }
  return { functions, triggerPresent: Boolean(trigger) };
}

const fingerprint = (item) => ({ id: item.id, hash: item.hash,
  runtime: item.runtime, runServiceId: item.runServiceId,
  serviceAccount: item.serviceAccount });

export function assertScopedChange(before, after) {
  if (!before || before.project !== PROJECT || !Array.isArray(before.baseline)
      || before.baseline.length !== BASELINE.length || !after.triggerPresent) {
    throw Error('Scoped deployment snapshot is missing or invalid.');
  }
  const prior = new Map(before.baseline.map((item) => [item.id, item]));
  if (prior.size !== BASELINE.length || !exactNames([...prior.keys()].sort(), BASELINE)) {
    throw Error('Scoped deployment snapshot has unexpected function names.');
  }
  for (const item of after.functions.filter((value) => value.id !== RETRY_FUNCTION)) {
    if (JSON.stringify(prior.get(item.id)) !== JSON.stringify(fingerprint(item))) {
      throw Error(`Scoped retry deployment changed an existing function: ${item.id}.`);
    }
  }
}

function liveInventory() {
  const cli = join(root, 'deployment-toolchain', 'node_modules', 'firebase-tools',
    'lib', 'bin', 'firebase.js');
  const result = spawnSync(process.execPath,
    [cli, 'functions:list', '--json', '--project', PROJECT],
    { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  if (result.error || result.status !== 0 || result.signal) {
    throw Error('Read-only Firebase function inventory command failed.');
  }
  try { return JSON.parse(result.stdout); }
  catch { throw Error('Firebase function inventory JSON could not be parsed.'); }
}

function main() {
  const phase = process.argv[2];
  if (!['before', 'after', 'final'].includes(phase) || !process.env.RUNNER_TEMP) {
    throw Error('Use before, after or final with a private runner temp directory.');
  }
  const reviewed = JSON.parse(readFileSync(join(root, 'deployment-toolchain',
    'c5-reviewed-manifest.json'), 'utf8'));
  const observed = validateInventory(liveInventory(), reviewed, phase);
  const snapshotPath = join(process.env.RUNNER_TEMP, 'c5-retry-deploy-baseline.json');
  if (phase === 'before') {
    const baseline = observed.functions.filter((item) => item.id !== RETRY_FUNCTION)
      .map(fingerprint).sort((a, b) => a.id.localeCompare(b.id));
    writeFileSync(snapshotPath, JSON.stringify({ project: PROJECT, baseline }),
      { flag: 'wx', mode: 0o600 });
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
      `needs_retry_creation=${!observed.triggerPresent}\n`);
    console.log(`Reviewed staging baseline verified: ${observed.functions.length} active functions; scoped retry creation ${observed.triggerPresent ? 'already complete' : 'required'}.`);
  } else if (phase === 'after') {
    const before = JSON.parse(readFileSync(snapshotPath, 'utf8'));
    assertScopedChange(before, observed);
    console.log('Scoped retry deployment verified: 23 active functions; all 22 existing functions unchanged.');
  } else {
    console.log('Final staging function inventory verified: 36 active reviewed exports and retry-enabled inventory projection.');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try { main(); }
  catch (error) { console.error(`C5 deployment guard failed: ${error.message}`); process.exitCode = 1; }
}
