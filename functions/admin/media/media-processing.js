'use strict';

const { createHash } = require('node:crypto');
const sharp = require('sharp');
const { MAX_BYTES, MAX_DIMENSION, MAX_PIXELS, TYPES, MediaError } = require('./media-validation');

sharp.cache(false);
sharp.concurrency(1);

const signatures = {
  'image/jpeg': (bytes) => bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8,
  'image/png': (bytes) => bytes.length >= 8
    && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/webp': (bytes) => bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF'
    && bytes.toString('ascii', 8, 12) === 'WEBP',
};
const formats = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' };
let active = 0;

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function processImage(bytes, contentType) {
  if (!TYPES.includes(contentType) || !Buffer.isBuffer(bytes)
      || bytes.length < 1 || bytes.length > MAX_BYTES
      || !signatures[contentType](bytes)) throw new MediaError('invalid-argument');
  if (active >= 2) throw new MediaError('resource-exhausted');
  active += 1;
  try {
    const source = sharp(bytes, { failOn: 'warning', limitInputPixels: MAX_PIXELS,
      animated: false, pages: 1 });
    const metadata = await source.metadata();
    if (metadata.format !== formats[contentType] || metadata.pages > 1
        || !Number.isSafeInteger(metadata.width) || !Number.isSafeInteger(metadata.height)
        || metadata.width < 1 || metadata.height < 1
        || metadata.width > MAX_DIMENSION || metadata.height > MAX_DIMENSION
        || metadata.width * metadata.height > MAX_PIXELS) throw new MediaError();
    // rotate() applies EXIF orientation. Default WebP output omits source EXIF/GPS/ICC metadata.
    const full = await sharp(bytes, { failOn: 'warning', limitInputPixels: MAX_PIXELS })
      .rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82, effort: 4 }).toBuffer();
    const thumb = await sharp(bytes, { failOn: 'warning', limitInputPixels: MAX_PIXELS })
      .rotate().resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78, effort: 4 }).toBuffer();
    const output = await sharp(full).metadata();
    return { full, thumb, sha256: sha256(bytes), fullHash: sha256(full),
      thumbHash: sha256(thumb), width: output.width, height: output.height,
      byteLength: bytes.length };
  } catch (error) {
    if (error instanceof MediaError) throw error;
    throw new MediaError('invalid-argument');
  } finally {
    active -= 1;
  }
}

module.exports = { processImage, sha256 };
