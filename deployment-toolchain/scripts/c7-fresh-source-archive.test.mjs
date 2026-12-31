import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { verifyReviewedSourceZip } from './c7-fresh-source-archive.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, 'deployment-toolchain/c7-source-manifest.json')));
const require = createRequire(join(root,
  'deployment-toolchain/node_modules/firebase-tools/lib/deploy/functions/prepareFunctionsUpload.js'));
const archiver = require('archiver');

async function archive({ omit, tamper, extra } = {}) {
  const zip = archiver('zip');
  const sink = new PassThrough();
  const chunks = [];
  sink.on('data', (chunk) => chunks.push(chunk));
  zip.pipe(sink);
  for (const name of Object.keys(manifest.files).filter((path) => path.startsWith('functions/'))) {
    const relative = name.slice('functions/'.length);
    if (relative === omit) continue;
    const bytes = relative === tamper ? Buffer.from('tampered') : readFileSync(join(root, name));
    zip.append(bytes, { name: relative });
  }
  if (extra) zip.append('unreviewed', { name: extra });
  const ended = new Promise((done, fail) => {
    sink.on('end', done); sink.on('error', fail); zip.on('error', fail);
  });
  await zip.finalize();
  await ended;
  return Buffer.concat(chunks);
}

test('independent deployed ZIP contents match every reviewed Functions file', async () => {
  assert.match(verifyReviewedSourceZip(await archive()), /^[0-9a-f]{64}$/);
});

test('deployed source drift, missing files and secret files fail closed', async () => {
  for (const zip of [
    await archive({ tamper: 'index.js' }),
    await archive({ omit: 'index.js' }),
    await archive({ extra: '.secret.local' }),
  ]) assert.throws(() => verifyReviewedSourceZip(zip), /SOURCE_(CONTENT_DRIFT|ZIP_INVENTORY)/);
});
