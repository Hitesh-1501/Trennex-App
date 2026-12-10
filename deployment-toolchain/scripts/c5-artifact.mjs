import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
// Git stores these reviewed text files with LF. A Windows checkout may materialize
// the same committed content with CRLF; hash the Git-canonical text bytes instead.
export function canonicalSha(bytes, path) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw Error(`C5 manifest contains non-text bytes: ${path}`);
  const normalized = text.replaceAll('\r\n', '\n');
  if (normalized.includes('\r')) throw Error(`C5 manifest contains unsupported line endings: ${path}`);
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}
const exactFiles = ['firebase.json', 'firestore.rules', 'storage.rules',
  'firestore.indexes.json', 'functions/package.json', 'functions/package-lock.json',
  'deployment-toolchain/package.json', 'deployment-toolchain/package-lock.json',
  'deployment-toolchain/scripts/c5-artifact.mjs',
  'deployment-toolchain/scripts/c5-artifact.test.mjs',
  'deployment-toolchain/scripts/pack-clean.mjs',
  'deployment-toolchain/scripts/sharp-smoke.mjs',
  'deployment-toolchain/scripts/c5-retry-deploy-guard.mjs',
  'deployment-toolchain/scripts/c5-retry-deploy-guard.test.mjs',
  '.github/workflows/pr-validation.yml', '.github/workflows/deploy-staging.yml'];
function sourcePaths(repo) {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z',
    '--', 'functions'], { cwd: repo }).toString('utf8').split('\0').filter(Boolean)
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => !path.includes('/node_modules/') && !/\.log$/.test(path))
    .sort();
}
// Firestore automatically appends __name__ to ordered indexes. A definition
// with only one other field belongs to single-field controls and Cloud rejects
// it as an unnecessary composite, even though the emulator accepts its query.
export function validateCompositeIndexes(indexes) {
  if (!Array.isArray(indexes)) throw Error('C5 composite index inventory is invalid.');
  const seen = new Set();
  for (const index of indexes) {
    if (!index || typeof index.collectionGroup !== 'string'
        || !['COLLECTION', 'COLLECTION_GROUP'].includes(index.queryScope)
        || !Array.isArray(index.fields)) throw Error('C5 composite index shape is invalid.');
    const fields = index.fields;
    const paths = fields.map((field) => field?.fieldPath);
    if (paths.some((path) => typeof path !== 'string' || !path)
        || new Set(paths).size !== paths.length
        || (paths.includes('__name__') && paths.at(-1) !== '__name__')) {
      throw Error(`C5 composite index fields are invalid: ${index.collectionGroup}.`);
    }
    if (paths.filter((path) => path !== '__name__').length < 2) {
      throw Error(`C5 composite index is single-field-only: ${index.collectionGroup} (${paths.join(', ')}).`);
    }
    const key = JSON.stringify([index.collectionGroup, index.queryScope, fields]);
    if (seen.has(key)) throw Error(`Duplicate C5 composite index: ${index.collectionGroup}.`);
    seen.add(key);
  }
}
const C5_COLLECTIONS = new Set(['mediaUploadTickets', 'mediaAssets',
  'inventory', 'stockMovements']);
function indexKey(index) {
  const fields = index.fields.map((field) => ({ fieldPath: field.fieldPath,
    ...(field.order ? { order: field.order } : { arrayConfig: field.arrayConfig }) }));
  if (fields.at(-1)?.fieldPath !== '__name__') {
    fields.push({ fieldPath: '__name__',
      order: fields.at(-1)?.order ?? 'ASCENDING' });
  }
  return JSON.stringify([index.collectionGroup, index.queryScope, fields]);
}
export function compareLiveIndexes(report, reviewed, phase) {
  if (!['before', 'after'].includes(phase) || !reviewed
      || reviewed.target !== 'trennex-staging-ebbeb'
      || !Array.isArray(reviewed.indexes) || reviewed.indexes.length !== 36
      || !Array.isArray(reviewed.fieldOverrides)) {
    throw Error('Reviewed C5 index plan or comparison phase is invalid.');
  }
  if (!report || report.status !== 'success'
      || !Array.isArray(report.result?.indexes)
      || !Array.isArray(report.result?.fieldOverrides)) {
    throw Error('Live Firestore index inventory is unavailable or malformed.');
  }
  const expected = new Set(reviewed.indexes.map(indexKey));
  const baseline = new Set(reviewed.indexes.filter((item) =>
    !C5_COLLECTIONS.has(item.collectionGroup)).map(indexKey));
  if (expected.size !== 36 || baseline.size !== 26) {
    throw Error('Reviewed C4/C5 index baseline changed.');
  }
  const live = report.result.indexes.map(indexKey);
  if (new Set(live).size !== live.length || live.some((key) => !expected.has(key))
      || [...baseline].some((key) => !live.includes(key))
      || (phase === 'after' && live.length !== expected.size)) {
    throw Error('Live Firestore index inventory differs from the reviewed nondeleting plan.');
  }
  const overrideKey = (item) => JSON.stringify([item.collectionGroup,
    item.fieldPath, item.indexes]);
  const expectedOverrides = reviewed.fieldOverrides.map(overrideKey).sort();
  const liveOverrides = report.result.fieldOverrides.map(overrideKey).sort();
  if (JSON.stringify(expectedOverrides) !== JSON.stringify(liveOverrides)) {
    throw Error('Live Firestore single-field overrides changed.');
  }
  return { liveCount: live.length, remaining: expected.size - live.length };
}
function liveIndexInventory() {
  const cli = join(root, 'deployment-toolchain', 'node_modules',
    'firebase-tools', 'lib', 'bin', 'firebase.js');
  const result = spawnSync(process.execPath,
    [cli, 'firestore:indexes', '--json', '--project', 'trennex-staging-ebbeb'],
    { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  if (result.error || result.status !== 0 || result.signal) {
    throw Error('Read-only Firestore index inventory command failed.');
  }
  try { return JSON.parse(result.stdout); }
  catch { throw Error('Live Firestore index JSON could not be parsed.'); }
}
export async function observed(repo = root) {
  const indexes = JSON.parse(await readFile(join(repo, 'firestore.indexes.json'), 'utf8'));
  if (!Array.isArray(indexes.indexes) || indexes.indexes.length !== 36
      || !Array.isArray(indexes.fieldOverrides)) throw Error('C5 index inventory changed.');
  validateCompositeIndexes(indexes.indexes);
  const require = createRequire(join(repo, 'functions', 'index.js'));
  const names = Object.keys(require(join(repo, 'functions', 'index.js'))).sort();
  if (names.length !== 36) throw Error('C5 Functions export inventory changed.');
  const files = {};
  for (const path of [...new Set([...exactFiles, ...sourcePaths(repo)])]) {
    files[path] = canonicalSha(await readFile(join(repo, path)), path);
  }
  const runtimeLock = JSON.parse(await readFile(join(repo, 'functions/package-lock.json'), 'utf8'));
  const sharpVersion = runtimeLock.packages?.['node_modules/sharp']?.version;
  if (sharpVersion !== '0.35.6' || !runtimeLock.packages?.['node_modules/@img/sharp-linux-x64']
      || !runtimeLock.packages?.['node_modules/@img/sharp-libvips-linux-x64']) {
    throw Error('Reviewed Sharp/Linux dependency graph changed.');
  }
  return { schemaVersion: 1, target: 'trennex-staging-ebbeb', exports: names,
    indexes: indexes.indexes, fieldOverrides: indexes.fieldOverrides,
    sharpVersion, files };
}
export function compare(actual, reviewed) {
  if (!reviewed || reviewed.schemaVersion !== 1 || reviewed.target !== 'trennex-staging-ebbeb')
    throw Error('C5 reviewed manifest schema or staging target changed.');
  if (actual.schemaVersion !== reviewed.schemaVersion || actual.target !== reviewed.target)
    throw Error('C5 observed manifest schema or staging target changed.');
  if (JSON.stringify(actual.exports) !== JSON.stringify(reviewed.exports))
    throw Error('C5 reviewed Functions export names changed.');
  if (JSON.stringify(actual.indexes) !== JSON.stringify(reviewed.indexes))
    throw Error('C5 reviewed composite index definitions changed.');
  if (JSON.stringify(actual.fieldOverrides) !== JSON.stringify(reviewed.fieldOverrides))
    throw Error('C5 reviewed field overrides changed.');
  if (actual.sharpVersion !== reviewed.sharpVersion)
    throw Error('C5 reviewed Sharp version changed.');
  const expected = reviewed.files ?? {};
  const found = actual.files ?? {};
  const missing = Object.keys(expected).filter((path) => !(path in found)).sort();
  const added = Object.keys(found).filter((path) => !(path in expected)).sort();
  const changed = Object.keys(expected).filter((path) => path in found && found[path] !== expected[path]).sort();
  if (missing.length || added.length || changed.length)
    throw Error(`C5 reviewed file manifest changed. Missing: ${missing.join(', ') || 'none'}. Added: ${added.join(', ') || 'none'}. Hash mismatch: ${changed.join(', ') || 'none'}.`);
}
async function main() {
  const manifest = join(root, 'deployment-toolchain', 'c5-reviewed-manifest.json');
  const actual = await observed();
  if (process.argv[2] === '--record') {
    await writeFile(manifest, `${JSON.stringify(actual, null, 2)}\n`);
    console.log('C5 manifest recorded for review.');
  } else {
    const reviewed = JSON.parse(await readFile(manifest, 'utf8'));
    compare(actual, reviewed);
    if (process.argv[2] === '--live-indexes') {
      const result = compareLiveIndexes(liveIndexInventory(), reviewed, process.argv[3]);
      console.log(`Live staging index plan verified: ${result.liveCount} present, ${result.remaining} reviewed additions remaining.`);
      return;
    }
    if (process.argv[2]) throw Error('Unknown C5 artifact validation mode.');
    console.log(`C5 exact manifest verified: ${actual.exports.length} exports, ${actual.indexes.length} indexes, ${Object.keys(actual.files).length} files.`);
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
