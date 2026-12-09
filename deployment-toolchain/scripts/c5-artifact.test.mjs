import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { canonicalSha, compare } from './c5-artifact.mjs';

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
