import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(fileURLToPath(new URL('../../functions/package.json', import.meta.url)));
const sharp = require('sharp');
const { processImage } = require('./admin/media/media-processing.js');
assert.equal(sharp.versions.sharp, '0.35.6');
assert.ok(sharp.versions.vips);
if (process.platform === 'linux' && process.arch === 'x64') {
  // Sharp 0.35.6 exports these subpaths, not either package root.
  const addon = require.resolve('@img/sharp-linux-x64/sharp.node');
  const libvips = require.resolve('@img/sharp-libvips-linux-x64/binary');
  assert.equal(require('@img/sharp-linux-x64/package').version, '0.35.6');
  assert.equal(require('@img/sharp-libvips-linux-x64/package').version, '1.3.5');
  for (const path of [addon, libvips]) {
    const file = await stat(path);
    assert.ok(file.isFile() && file.size > 0);
  }
}
const original = await sharp({ create: { width: 640, height: 480, channels: 4,
  background: '#b66b42' } }).png().toBuffer();
const output = await processImage(original, 'image/png');
const full = await sharp(output.full).metadata();
const thumb = await sharp(output.thumb).metadata();
assert.equal(full.format, 'webp');
assert.equal(thumb.format, 'webp');
assert.equal(full.width, 640);
assert.equal(full.height, 480);
assert.ok(thumb.width > 0 && thumb.width <= 320);
assert.ok(thumb.height > 0 && thumb.height <= 320);
assert.equal(output.fullHash, createHash('sha256').update(output.full).digest('hex'));
assert.equal(output.thumbHash, createHash('sha256').update(output.thumb).digest('hex'));
console.log(`Sharp ${sharp.versions.sharp} ${process.platform}/${process.arch} full and thumbnail processing passed.`);
