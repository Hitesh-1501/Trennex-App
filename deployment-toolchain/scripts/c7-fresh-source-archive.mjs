import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { canonicalSha } from './c5-artifact.mjs';

const manifest = JSON.parse(readFileSync(new URL('../c7-source-manifest.json', import.meta.url)));
const MAX_ARCHIVE = 32 * 1024 * 1024;
const MAX_FILE = 2 * 1024 * 1024;
const expected = new Map(Object.entries(manifest.files)
  .filter(([path]) => path.startsWith('functions/'))
  .map(([path, hash]) => [path.slice('functions/'.length), hash]));

/** Parse only bounded, ordinary ZIP entries. Firebase CLI packages the
 * reviewed Functions source as ZIP. Unsupported ZIP features fail closed. */
export function verifyReviewedSourceZip(bytes) {
  const zip = Buffer.from(bytes);
  if (zip.length < 22 || zip.length > MAX_ARCHIVE) throw Error('C7_FRESH_SOURCE_ZIP_INVALID');
  let end = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 65557); at -= 1) {
    if (zip.readUInt32LE(at) === 0x06054b50) { end = at; break; }
  }
  if (end < 0 || zip.readUInt16LE(end + 4) !== 0
      || zip.readUInt16LE(end + 6) !== 0
      || zip.readUInt16LE(end + 8) !== zip.readUInt16LE(end + 10)
      || zip.readUInt16LE(end + 10) !== expected.size
      || zip.readUInt16LE(end + 20) !== 0)
    throw Error('C7_FRESH_SOURCE_ZIP_INVENTORY');
  let cursor = zip.readUInt32LE(end + 16);
  const finish = cursor + zip.readUInt32LE(end + 12);
  if (finish !== end) throw Error('C7_FRESH_SOURCE_ZIP_INVALID');
  const seen = new Set();
  for (let i = 0; i < expected.size; i += 1) {
    if (cursor + 46 > finish || zip.readUInt32LE(cursor) !== 0x02014b50)
      throw Error('C7_FRESH_SOURCE_ZIP_INVALID');
    const flags = zip.readUInt16LE(cursor + 8);
    const method = zip.readUInt16LE(cursor + 10);
    const compressed = zip.readUInt32LE(cursor + 20);
    const size = zip.readUInt32LE(cursor + 24);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const attributes = zip.readUInt32LE(cursor + 38);
    const local = zip.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > finish || size > MAX_FILE || compressed > MAX_FILE
        || ![0, 8].includes(method) || flags & 1 || attributes >>> 16 & 0xf000 &&
          (attributes >>> 16 & 0xf000) !== 0x8000)
      throw Error('C7_FRESH_SOURCE_ZIP_UNSUPPORTED');
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    if (!expected.has(name) || seen.has(name) || name.includes('..')
        || name.startsWith('/') || name.includes('\\') || name.includes('\0'))
      throw Error('C7_FRESH_SOURCE_ZIP_INVENTORY');
    if (local + 30 > cursor || zip.readUInt32LE(local) !== 0x04034b50
        || zip.readUInt16LE(local + 8) !== method)
      throw Error('C7_FRESH_SOURCE_ZIP_INVALID');
    const dataAt = local + 30 + zip.readUInt16LE(local + 26)
      + zip.readUInt16LE(local + 28);
    if (dataAt + compressed > cursor) throw Error('C7_FRESH_SOURCE_ZIP_INVALID');
    const stored = zip.subarray(dataAt, dataAt + compressed);
    const content = method === 8 ? inflateRawSync(stored, { maxOutputLength: MAX_FILE }) : stored;
    if (content.length !== size
        || canonicalSha(content, `functions/${name}`) !== expected.get(name))
      throw Error('C7_FRESH_SOURCE_CONTENT_DRIFT');
    seen.add(name);
    cursor = next;
  }
  if (cursor !== finish || seen.size !== expected.size)
    throw Error('C7_FRESH_SOURCE_ZIP_INVENTORY');
  return createHash('sha256').update(zip).digest('hex');
}
