import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { canonicalSha, validateCompositeIndexes } from './c5-artifact.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const manifestPath = 'deployment-toolchain/c7-source-manifest.json';
const fixedFiles = [
  'firebase.json', 'firestore.rules', 'firestore.indexes.json', 'storage.rules',
  'functions/package.json', 'functions/package-lock.json',
  'deployment-toolchain/package.json', 'deployment-toolchain/package-lock.json',
  'deployment-toolchain/c5-reviewed-manifest.json',
  'deployment-toolchain/c6-reviewed-manifest.json',
  'deployment-toolchain/scripts/c5-artifact.mjs',
  'deployment-toolchain/scripts/c5-artifact.test.mjs',
  'deployment-toolchain/scripts/c6-artifact.mjs',
  'deployment-toolchain/scripts/c6-artifact.test.mjs',
  'deployment-toolchain/scripts/c7-artifact.mjs',
  'deployment-toolchain/scripts/c7-artifact.test.mjs',
  'deployment-toolchain/scripts/c7-live-artifact.mjs',
  'deployment-toolchain/scripts/c7-live-artifact.test.mjs',
  'deployment-toolchain/scripts/c7-remote-checkpoint.mjs',
  'deployment-toolchain/scripts/c7-staging-identity.mjs',
  'deployment-toolchain/scripts/c7-staging-admission.mjs',
  'deployment-toolchain/scripts/c7-staging-metrics.mjs',
  'deployment-toolchain/scripts/c7-staging-operator.test.mjs',
  'deployment-toolchain/c7-fresh-environment.json',
  'deployment-toolchain/scripts/c7-fresh-identity.mjs',
  'deployment-toolchain/scripts/c7-fresh-identity.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-collector.mjs',
  'deployment-toolchain/scripts/c7-fresh-collector.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-release-state.mjs',
  'deployment-toolchain/scripts/c7-fresh-release-state.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-bootstrap.mjs',
  'deployment-toolchain/scripts/c7-fresh-preflight-receipt.mjs',
  'deployment-toolchain/scripts/c7-fresh-preflight-receipt.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-bootstrap-emulator-test.mjs',
  'deployment-toolchain/scripts/c7-fresh-synthetic-fixture.mjs',
  'deployment-toolchain/scripts/c7-fresh-synthetic-fixture.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-deploy-receipt.mjs',
  'deployment-toolchain/scripts/c7-fresh-deployed.mjs',
  'deployment-toolchain/scripts/c7-fresh-deployed.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-source-archive.mjs',
  'deployment-toolchain/scripts/c7-fresh-source-archive.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-package-safety.mjs',
  'deployment-toolchain/scripts/c7-fresh-package-safety.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-source-provenance.mjs',
  'deployment-toolchain/scripts/c7-fresh-source-provenance.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-artifact-evidence.mjs',
  'deployment-toolchain/scripts/c7-fresh-artifact-evidence.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-open.mjs',
  'deployment-toolchain/scripts/c7-fresh-open.test.mjs',
  'deployment-toolchain/scripts/c7-fresh-project-provenance.mjs',
  'deployment-toolchain/scripts/c7-fresh-project-provenance.test.mjs',
  '.github/workflows/open-c7-fresh-staging.yml',
  'deployment-toolchain/scripts/c7-fresh-ready.mjs',
  'deployment-toolchain/scripts/security.test.mjs',
  'deployment-toolchain/fixtures/deploy-c4-controlled-staging.reviewed.yml',
  'firebase-tests/tests/firestore.rules.test.mjs',
  '.github/workflows/pr-validation.yml',
  '.github/workflows/deploy-staging.yml',
  '.github/workflows/deploy-c6-staging.yml',
  '.github/workflows/deploy-c7-fresh-staging.yml',
];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const canonical = (value) => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
    : value;
const normalized = (value) => canonical(JSON.parse(JSON.stringify(value)));

function sourcePaths(repo, directory) {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z',
    '--', directory], { cwd: repo }).toString('utf8').split('\0').filter(Boolean)
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => !path.includes('/node_modules/') && !/\.log$/.test(path));
}

export async function observed(repo = root) {
  const c5Bytes = await readFile(join(repo, 'deployment-toolchain/c5-reviewed-manifest.json'));
  const c6Bytes = await readFile(join(repo, 'deployment-toolchain/c6-reviewed-manifest.json'));
  const c5 = JSON.parse(c5Bytes);
  const c6 = JSON.parse(c6Bytes);
  if (c5.schemaVersion !== 1 || c5.exports?.length !== 36 || c5.indexes?.length !== 36
      || c5.fieldOverrides?.length !== 4 || c6.schemaVersion !== 2
      || c6.exports?.length !== 68 || c6.indexes?.length !== 36
      || c6.fieldOverrides?.length !== 5
      || c6.c5BaselineSha256 !== canonicalSha(c5Bytes, 'c5-reviewed-manifest.json')) {
    throw Error('C5 or C6 reviewed baseline changed.');
  }
  const indexes = JSON.parse(await readFile(join(repo, 'firestore.indexes.json'), 'utf8'));
  validateCompositeIndexes(indexes.indexes);
  const c7IndexKeys = new Set(indexes.indexes.map((item) => JSON.stringify(item)));
  if (indexes.indexes?.length !== 48 || indexes.fieldOverrides?.length !== 5
      || indexes.fieldOverrides.filter((item) => item.ttl === true).length !== 1
      || c7IndexKeys.size !== 48
      || c6.indexes.some((item) => !c7IndexKeys.has(JSON.stringify(item)))
      || !same(indexes.fieldOverrides, c6.fieldOverrides)) {
    throw Error('C7 index inventory or C5/C6 index baseline changed.');
  }
  const require = createRequire(join(repo, 'functions/index.js'));
  // This manifest records the project-neutral C7 source baseline. The fresh
  // deployment's explicit runtime identities are validated separately.
  const priorProject = process.env.GCLOUD_PROJECT;
  delete process.env.GCLOUD_PROJECT;
  let exports;
  try { exports = require(join(repo, 'functions/index.js')); }
  finally {
    if (priorProject === undefined) delete process.env.GCLOUD_PROJECT;
    else process.env.GCLOUD_PROJECT = priorProject;
  }
  const names = Object.keys(exports).sort();
  if (names.length !== 88 || c6.exports.some((name) => !names.includes(name))) {
    throw Error('C7 export inventory or C5/C6 export baseline changed.');
  }
  const functions = Object.fromEntries(names.map((name) => {
    const endpoint = exports[name]?.__endpoint;
    if (!endpoint || endpoint.platform !== 'gcfv2'
        || !same(endpoint.region, ['asia-south1'])) throw Error(`Invalid C7 function: ${name}.`);
    const kind = endpoint.callableTrigger ? 'callable'
      : endpoint.eventTrigger ? 'event'
        : endpoint.scheduleTrigger ? 'schedule' : 'unknown';
    return [name, { kind, endpoint: normalized(endpoint) }];
  }));
  const kinds = Object.values(functions).map((item) => item.kind);
  if (kinds.filter((kind) => kind === 'callable').length !== 86
      || kinds.filter((kind) => kind === 'event').length !== 1
      || kinds.filter((kind) => kind === 'schedule').length !== 1
      || functions.processOrderMetricContributions?.kind !== 'schedule'
      || functions.refreshInventoryAvailability?.kind !== 'event') {
    throw Error('C7 function trigger inventory changed.');
  }
  const schedule = functions.processOrderMetricContributions.endpoint;
  if (schedule.scheduleTrigger?.schedule !== 'every 5 minutes'
      || !same(schedule.scheduleTrigger.retryConfig, {})
      || schedule.maxInstances !== 1 || schedule.timeoutSeconds !== 60) {
    throw Error('C7 metric processor schedule or limits changed.');
  }
  for (const [name, item] of Object.entries(functions)) {
    const secrets = item.endpoint.secretEnvironmentVariables ?? [];
    const expected = ['listAdminOrders', 'listAdminOrderEvents', 'listAdminReviews'].includes(name)
      ? [{ key: 'ORDER_CURSOR_HMAC_KEY' }] : [];
    if (!same(secrets, expected)) throw Error(`C7 secret binding changed: ${name}.`);
  }
  const files = {};
  for (const path of [...new Set([...fixedFiles,
    ...sourcePaths(repo, 'functions'), ...sourcePaths(repo, '.github/workflows')])].sort()) {
    files[path] = canonicalSha(await readFile(join(repo, path)), path);
  }
  return { schemaVersion: 1, purpose: 'C7 source validation only; not deployment authorization',
    c5BaselineSha256: canonicalSha(c5Bytes, 'c5-reviewed-manifest.json'),
    c6BaselineSha256: canonicalSha(c6Bytes, 'c6-reviewed-manifest.json'),
    functions, indexes: indexes.indexes, fieldOverrides: indexes.fieldOverrides, files };
}

export function compare(actual, reviewed) {
  if (!reviewed || reviewed.schemaVersion !== 1 || actual.schemaVersion !== 1
      || reviewed.purpose !== 'C7 source validation only; not deployment authorization'
      || !same(actual, reviewed)) throw Error('C7 reviewed source manifest differs from local source.');
}

async function main() {
  const actual = await observed();
  if (process.argv[2] === '--record-for-review') {
    await writeFile(join(root, manifestPath), `${JSON.stringify(actual, null, 2)}\n`);
    console.log('C7 source manifest recorded locally for review; this does not authorize deployment.');
    return;
  }
  if (process.argv[2]) throw Error('C7 guard supports source validation only.');
  compare(actual, JSON.parse(await readFile(join(root, manifestPath), 'utf8')));
  console.log(`C7 reviewed source verified: ${Object.keys(actual.functions).length} exports, ${actual.indexes.length} indexes, ${actual.fieldOverrides.length} overrides, 1 TTL. No deployment authorization.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => { console.error(`C7 source validation failed: ${error.message}`); process.exitCode = 1; });
}
