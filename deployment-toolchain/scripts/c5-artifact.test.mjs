import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { canonicalSha, compare, compareLiveIndexes,
  validateCompositeIndexes } from './c5-artifact.mjs';

test('Sharp native addon uses its exported subpath, not the package root', () => {
  if (!['win32', 'linux'].includes(process.platform) || process.arch !== 'x64') return;
  const require = createRequire(new URL('../../functions/package.json', import.meta.url));
  const name = `@img/sharp-${process.platform}-x64`;
  assert.throws(() => require.resolve(name), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  assert.ok(require.resolve(`${name}/sharp.node`));
  assert.equal(require(`${name}/package`).version, '0.35.6');
  if (process.platform === 'linux') {
    assert.ok(require.resolve('@img/sharp-libvips-linux-x64/binary'));
    assert.equal(require('@img/sharp-libvips-linux-x64/package').version, '1.3.5');
  }
});

test('Git LF and Windows CRLF checkout bytes have one reviewed text digest', () => {
  const lf = Buffer.from('const value = 1;\nconst next = 2;\n');
  const crlf = Buffer.from('const value = 1;\r\nconst next = 2;\r\n');
  assert.equal(canonicalSha(lf, 'functions/index.js'), canonicalSha(crlf, 'functions/index.js'));
  assert.notEqual(canonicalSha(lf, 'functions/index.js'),
    canonicalSha(Buffer.from('const value = 1;\nconst next = 3;\n'), 'functions/index.js'));
  assert.throws(() => canonicalSha(Buffer.from('a\rb'), 'functions/index.js'), /unsupported line endings/);
  assert.throws(() => canonicalSha(Buffer.from([0xff]), 'functions/index.js'));
  assert.throws(() => canonicalSha(Buffer.from([0]), 'functions/index.js'), /non-text bytes/);
});

test('reviewed C5 manifest rejects export, index and source drift', () => {
  const base = { schemaVersion: 1, target: 'trennex-staging-ebbeb',
    exports: ['a'], indexes: [{ collectionGroup: 'x' }], fieldOverrides: [],
    sharpVersion: '0.35.6', files: { 'functions/index.js': 'a'.repeat(64) } };
  compare(base, structuredClone(base));
  for (const changed of [
    { ...base, exports: ['b'] },
    { ...base, indexes: [{ collectionGroup: 'y' }] },
    { ...base, fieldOverrides: [{ collectionGroup: 'x' }] },
    { ...base, sharpVersion: '0.35.7' },
    { ...base, files: { 'functions/index.js': 'b'.repeat(64) } },
    { ...base, files: {} },
    { ...base, files: { ...base.files, 'functions/extra.js': 'a'.repeat(64) } },
    { ...base, target: 'trennex-production' },
  ]) assert.throws(() => compare(changed, base));
  assert.throws(() => compare({ ...base, files: { 'functions/index.js': 'b'.repeat(64) } }, base),
    /Hash mismatch: functions\/index\.js/);
});

test('C5 cloud composite indexes exclude single-field-plus-document-name definitions', () => {
  // This is the historical reviewed C5/C6 fixture. Current C7 source has
  // additional indexes and is checked by the separate C7 source guard.
  const indexes = JSON.parse(readFileSync(new URL('../c5-reviewed-manifest.json',
    import.meta.url), 'utf8'));
  assert.equal(indexes.indexes.length, 36);
  validateCompositeIndexes(indexes.indexes);
  const c5 = indexes.indexes.filter((item) => ['mediaUploadTickets', 'mediaAssets',
    'inventory', 'stockMovements'].includes(item.collectionGroup));
  assert.equal(c5.length, 10);
  const signature = (item) => `${item.collectionGroup}:${item.fields.map((field) =>
    `${field.fieldPath}:${field.order ?? field.arrayConfig}`).join(',')}`;
  assert.deepEqual(c5.map(signature).sort(), [
    'mediaUploadTickets:uid:ASCENDING,state:ASCENDING,createdAt:DESCENDING',
    'mediaAssets:status:ASCENDING,createdAt:DESCENDING',
    'mediaAssets:contentType:ASCENDING,createdAt:DESCENDING',
    'mediaAssets:status:ASCENDING,contentType:ASCENDING,createdAt:DESCENDING',
    'mediaAssets:status:ASCENDING,normalizedName:ASCENDING',
    'mediaAssets:contentType:ASCENDING,normalizedName:ASCENDING',
    'mediaAssets:status:ASCENDING,contentType:ASCENDING,normalizedName:ASCENDING',
    'mediaAssets:sha256:ASCENDING,status:ASCENDING',
    'inventory:productId:ASCENDING,available:ASCENDING,__name__:ASCENDING',
    'stockMovements:variantId:ASCENDING,createdAt:DESCENDING,__name__:DESCENDING',
  ].sort());
  for (const [collectionGroup, fieldPath] of [
    ['mediaUploadTickets', 'expiresAt'], ['inventory', 'productId'],
  ]) {
    assert.equal(indexes.fieldOverrides.some((item) => item.collectionGroup === collectionGroup
      && item.fieldPath === fieldPath && item.indexes?.length === 0), false);
    assert.throws(() => validateCompositeIndexes([{ collectionGroup,
      queryScope: 'COLLECTION', fields: [{ fieldPath, order: 'ASCENDING' },
        { fieldPath: '__name__', order: 'ASCENDING' }] }]), /single-field-only/);
  }
  assert.throws(() => validateCompositeIndexes([c5[0], c5[0]]), /Duplicate/);
  assert.throws(() => validateCompositeIndexes([{ ...c5[0], fields: [
    { fieldPath: '__name__', order: 'ASCENDING' }, ...c5[0].fields] }]), /invalid/);
});

test('partial live C4 plus C5 indexes can resume without deleting existing indexes', () => {
  const reviewed = JSON.parse(readFileSync(new URL('../c5-reviewed-manifest.json',
    import.meta.url), 'utf8'));
  const c5Groups = new Set(['mediaUploadTickets', 'mediaAssets',
    'inventory', 'stockMovements']);
  const liveEntry = (item) => ({ ...item, density: 'SPARSE_ALL',
    fields: item.fields.at(-1).fieldPath === '__name__' ? item.fields
      : [...item.fields, { fieldPath: '__name__',
        order: item.fields.at(-1).order ?? 'ASCENDING' }] });
  const baseline = reviewed.indexes.filter((item) => !c5Groups.has(item.collectionGroup))
    .map(liveEntry);
  const oneC5 = reviewed.indexes.find((item) =>
    item.collectionGroup === 'mediaUploadTickets');
  const report = (items) => ({ status: 'success', result: {
    indexes: items, fieldOverrides: reviewed.fieldOverrides.map((item) =>
      ({ ...item, ttl: false })) } });
  assert.deepEqual(compareLiveIndexes(report([...baseline, liveEntry(oneC5)]),
    reviewed, 'before'), { liveCount: 27, remaining: 9 });
  assert.deepEqual(compareLiveIndexes(report(reviewed.indexes.map(liveEntry)),
    reviewed, 'after'), { liveCount: 36, remaining: 0 });
  assert.throws(() => compareLiveIndexes(report(baseline.slice(1)), reviewed, 'before'),
    /nondeleting plan/);
  assert.throws(() => compareLiveIndexes(report([...baseline,
    liveEntry({ collectionGroup: 'unreviewed', queryScope: 'COLLECTION',
      fields: [{ fieldPath: 'a', order: 'ASCENDING' },
        { fieldPath: 'b', order: 'ASCENDING' }] })]), reviewed, 'before'),
  /nondeleting plan/);
  assert.throws(() => compareLiveIndexes(report(baseline), reviewed, 'after'),
    /nondeleting plan/);
  assert.throws(() => compareLiveIndexes({ status: 'error' }, reviewed, 'before'),
    /unavailable or malformed/);
  const changedOverrides = report(baseline);
  changedOverrides.result.fieldOverrides = [];
  assert.throws(() => compareLiveIndexes(changedOverrides, reviewed, 'before'),
    /single-field overrides/);
});
