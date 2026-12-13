import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { observed, compare, validateFunctions, validateIndexes,
  reviewedReasons } from './c6-artifact.mjs';

const c5 = JSON.parse(readFileSync(new URL('../c5-reviewed-manifest.json', import.meta.url)));
const c6 = JSON.parse(readFileSync(new URL('../c6-reviewed-manifest.json', import.meta.url)));
const TRIGGER = 'refreshInventoryAvailability';
function functionEntry(id) {
  return { id, project: 'trennex-staging-ebbeb', region: 'asia-south1',
    codebase: 'default', platform: 'gcfv2', runtime: 'nodejs22',
    state: 'ACTIVE', hash: `reviewed-${id}`,
    ...(id === TRIGGER ? { runServiceId: 'refreshinventoryavailability',
      serviceAccount: '1022979690987-compute@developer.gserviceaccount.com',
      eventTrigger: { retry: true, eventType: 'google.cloud.firestore.document.v1.written',
        region: 'nam5', eventFilters: { database: '(default)', namespace: '(default)' },
        eventFilterPathPatterns: { document: 'inventory/{variantId}' } } } : {}) };
}
const functions = (names) => ({ status: 'success', result: names.map(functionEntry) });
const indexes = (overrides) => ({ status: 'success', result: {
  indexes: c6.indexes.map((item) => ({ ...item, fields: item.fields.at(-1)?.fieldPath === '__name__'
    ? item.fields : [...item.fields, { fieldPath: '__name__',
      order: item.fields.at(-1)?.order ?? 'ASCENDING' }] })),
  fieldOverrides: overrides,
} });

test('exact C6 source, C5 preservation and explicit delta hashes match', async () => {
  const current = await observed();
  compare(current, c6);
  assert.equal(current.exports.length, 68);
  assert.equal(current.indexes.length, 36);
  assert.equal(current.fieldOverrides.length, 5);
  assert.equal(current.reviewedDeltas.length, Object.keys(reviewedReasons).length);
  assert.equal(c5.exports.every((name) => current.exports.includes(name)), true);
  assert.throws(() => compare({ ...current, files: {
    ...current.files, 'firestore.rules': '0'.repeat(64) } }, c6), /manifest/);
  assert.throws(() => compare({ ...current, exports: current.exports.slice(1) }, c6), /manifest/);
  assert.throws(() => compare({ ...current, c5BaselineSha256: '0'.repeat(64) }, c6), /manifest/);
  assert.throws(() => compare({ ...current, files: {
    ...current.files, unexpected: '0'.repeat(64) } }, c6), /manifest/);
});

test('C5 or partial C6 staging functions may resume; missing, unknown and drift fail', () => {
  assert.equal(validateFunctions(functions(c5.exports), c5, c6, 'before').remaining, 32);
  const partial = [...c5.exports, ...c6.exports.filter((id) => !c5.exports.includes(id)).slice(0, 4)];
  assert.equal(validateFunctions(functions(partial), c5, c6, 'before').remaining, 28);
  assert.equal(validateFunctions(functions(c6.exports), c5, c6, 'after').remaining, 0);
  assert.throws(() => validateFunctions(functions(c5.exports), c5, c6, 'after'));
  assert.throws(() => validateFunctions(functions(c5.exports.slice(1)), c5, c6, 'before'));
  assert.throws(() => validateFunctions(functions([...c5.exports, 'unreviewed']), c5, c6, 'before'));
  assert.throws(() => validateFunctions(functions([...c5.exports, c5.exports[0]]), c5, c6, 'before'));
  for (const drift of [{ project: 'production' }, { region: 'us-central1' },
    { runtime: 'nodejs20' }, { hash: '' }, { state: 'FAILED' }]) {
    const report = functions(c6.exports);
    Object.assign(report.result[0], drift);
    assert.throws(() => validateFunctions(report, c5, c6, 'after'));
  }
  const trigger = functions(c6.exports);
  trigger.result.find((item) => item.id === TRIGGER).eventTrigger.retry = false;
  assert.throws(() => validateFunctions(trigger, c5, c6, 'after'), /retry policy/);
  assert.throws(() => validateFunctions({ status: 'error' }, c5, c6, 'before'));
});

test('C5 index baseline and reviewed C6 TTL are permitted only in intended phase', () => {
  assert.equal(validateIndexes(indexes(c5.fieldOverrides), c5, c6, 'before').overrides, 4);
  assert.equal(validateIndexes(indexes(c6.fieldOverrides), c5, c6, 'before').overrides, 5);
  assert.equal(validateIndexes(indexes(c6.fieldOverrides), c5, c6, 'after').indexes, 36);
  assert.throws(() => validateIndexes(indexes(c5.fieldOverrides), c5, c6, 'after'));
  assert.throws(() => validateIndexes(indexes([]), c5, c6, 'before'));
  const unknown = indexes(c6.fieldOverrides);
  unknown.result.indexes[0].collectionGroup = 'unreviewed';
  assert.throws(() => validateIndexes(unknown, c5, c6, 'after'));
});
