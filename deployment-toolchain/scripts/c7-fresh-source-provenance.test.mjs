import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvedSource, authenticatedFreshSourceMedia }
  from './c7-fresh-source-provenance.mjs';

const source = { bucket: 'gcf-v2-sources-123456789-asia-south1',
  object: 'uploads/reviewed-source.zip', generation: '1234567890123456' };
const functions = Array.from({ length: 88 }, () => ({
  buildConfig: { sourceProvenance: { resolvedStorageSource: { ...source } } },
}));

test('all 88 deployed Functions must resolve to one immutable source object', () => {
  assert.deepEqual(resolvedSource(functions, '123456789'), source);
  functions[10].buildConfig.sourceProvenance.resolvedStorageSource.generation = '4';
  assert.throws(() => resolvedSource(functions, '123456789'), /UNVERIFIED/);
  delete functions[10].buildConfig.sourceProvenance;
  assert.throws(() => resolvedSource(functions, '123456789'), /UNVERIFIED/);
});

test('source downloader refuses wrong bucket before requesting credentials', async () => {
  const media = authenticatedFreshSourceMedia({ auth: {
    getClient: () => { throw Error('CREDENTIALS_REQUESTED'); },
  } });
  await assert.rejects(media({ ...source, bucket: 'other' }, '123456789'), /URL_DENIED/);
  await assert.rejects(media({ ...source, object: '../secret' }, '123456789'), /URL_DENIED/);
});
