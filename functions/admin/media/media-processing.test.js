'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { processImage, sha256 } = require('./media-processing');
const { MAX_BYTES, MediaError } = require('./media-validation');

test('PNG transparency and JPEG/WebP signatures yield sanitized WebP derivatives', async () => {
  const transparent = await sharp({ create: { width: 8, height: 8, channels: 4,
    background: { r: 255, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const image = await processImage(transparent, 'image/png');
  assert.equal(image.sha256, sha256(transparent));
  assert.equal((await sharp(image.full).metadata()).format, 'webp');
  assert.equal((await sharp(image.full).metadata()).hasAlpha, true);
  assert.ok(image.thumb.length > 0);
  for (const [type, bytes] of [
    ['image/jpeg', await sharp(transparent).jpeg().toBuffer()],
    ['image/webp', await sharp(transparent).webp().toBuffer()],
  ]) assert.equal((await processImage(bytes, type)).width, 8);
});

test('misleading MIME, truncated content and oversized/decompression inputs fail', async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 3,
    background: '#ffffff' } }).png().toBuffer();
  await assert.rejects(processImage(png, 'image/jpeg'), MediaError);
  await assert.rejects(processImage(png.subarray(0, 16), 'image/png'), MediaError);
  await assert.rejects(processImage(Buffer.alloc(MAX_BYTES + 1), 'image/png'), MediaError);
  const huge = await sharp({ create: { width: 8192, height: 4096, channels: 3,
    background: '#ffffff' } }).png().toBuffer();
  await assert.rejects(processImage(huge, 'image/png'), MediaError);
});
