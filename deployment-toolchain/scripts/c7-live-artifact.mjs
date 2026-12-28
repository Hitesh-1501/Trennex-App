import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare, observed } from './c7-artifact.mjs';
import { validateFunctions as validateC6Functions,
  validateIndexes as validateC6Indexes } from './c6-artifact.mjs';
import { PROJECT } from './c7-staging-identity.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, 'deployment-toolchain/c7-source-manifest.json')));
const c5 = JSON.parse(readFileSync(join(root, 'deployment-toolchain/c5-reviewed-manifest.json')));
const c6 = JSON.parse(readFileSync(join(root, 'deployment-toolchain/c6-reviewed-manifest.json')));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const indexKey = (item) => JSON.stringify([item.collectionGroup, item.queryScope,
  item.fields.map((field) => ({ fieldPath: field.fieldPath,
    ...(field.order ? { order: field.order } : { arrayConfig: field.arrayConfig }) }))]);
const overrideKey = (item) => JSON.stringify([item.collectionGroup,
  item.fieldPath, item.indexes, item.ttl === true]);

export function validateC7Functions(report, details = null) {
  if (report?.status !== 'success' || !Array.isArray(report.result)
      || !details || details.project !== PROJECT) throw Error('C7_LIVE_FUNCTION_REPORT_UNAVAILABLE');
  const names = report.result.map((item) => item?.id).sort();
  const expected = Object.keys(manifest.functions).sort();
  if (!same(names, expected) || new Set(names).size !== expected.length)
    throw Error('C7_LIVE_FUNCTION_INVENTORY_DRIFT');
  for (const item of report.result) {
    if (item.project !== PROJECT || item.region !== 'asia-south1'
        || item.platform !== 'gcfv2' || item.runtime !== 'nodejs22'
        || item.state !== 'ACTIVE' || typeof item.hash !== 'string' || !item.hash)
      throw Error('C7_LIVE_FUNCTION_CONFIGURATION_DRIFT');
  }
  if (!same(details.endpoints, manifest.functions)
      || !same(details.cursorSecretBindings,
        ['listAdminOrders', 'listAdminOrderEvents', 'listAdminReviews'])
      || details.scheduler?.schedule !== 'every 5 minutes'
      || details.scheduler?.maxInstances !== 1
      || details.scheduler?.timeoutSeconds !== 60)
    throw Error('C7_LIVE_ENDPOINT_OR_SCHEDULER_DRIFT');
  return expected.length;
}

export function validateC7Indexes(report) {
  if (report?.status !== 'success' || !Array.isArray(report.result?.indexes)
      || !Array.isArray(report.result?.fieldOverrides))
    throw Error('C7_LIVE_INDEX_REPORT_UNAVAILABLE');
  const expected = manifest.indexes.map((item) => indexKey({ ...item,
    fields: item.fields.at(-1)?.fieldPath === '__name__' ? item.fields
      : [...item.fields, { fieldPath: '__name__',
        order: item.fields.at(-1)?.order ?? 'ASCENDING' }] })).sort();
  const actual = report.result.indexes.map((item) => indexKey(item)).sort();
  if (!same(actual, expected) || new Set(actual).size !== 48
      || report.result.indexes.some((item) => item.state && item.state !== 'READY'))
    throw Error('C7_LIVE_INDEX_DRIFT_OR_NOT_READY');
  if (!same(report.result.fieldOverrides.map(overrideKey).sort(),
    manifest.fieldOverrides.map(overrideKey).sort()))
    throw Error('C7_LIVE_OVERRIDE_DRIFT');
  return actual.length;
}

function cli(command) {
  const path = join(root, 'deployment-toolchain/node_modules/firebase-tools/lib/bin/firebase.js');
  const result = spawnSync(process.execPath,
    [path, command, '--json', '--project', PROJECT],
    { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0 || result.error) throw Error('READ_ONLY_LIVE_INVENTORY_UNAVAILABLE');
  return JSON.parse(result.stdout);
}

async function main() {
  const mode = process.argv[2];
  if (!['before', 'after'].includes(mode) || process.argv.length !== 3)
    throw Error('Use before or after; no deployment mode exists.');
  compare(await observed(), manifest);
  // A local JSON file is not authoritative evidence of deployed endpoint, IAM,
  // Scheduler, Rules or release identity. Keep post-release validation closed
  // until a trusted read-only collector and reviewed evidence protocol exist.
  if (mode === 'after') throw Error('C7_TRUSTED_LIVE_EVIDENCE_COLLECTOR_REQUIRED');
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/master'
      || process.env.GCLOUD_PROJECT !== PROJECT || process.env.FIRESTORE_EMULATOR_HOST)
    throw Error('UNTRUSTED_LIVE_VALIDATION');
  const functions = cli('functions:list');
  const indexes = cli('firestore:indexes');
  validateC6Functions(functions, c5, c6, 'before');
  validateC6Indexes(indexes, c5, c6, 'before');
  console.log(`C7 ${mode} live inventory validated without deployment.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
