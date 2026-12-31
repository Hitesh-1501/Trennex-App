import { createRequire } from 'node:module';
import { verifyReviewedSourceZip } from './c7-fresh-source-archive.mjs';
import { FRESH_PROJECT, REGION } from './c7-fresh-identity.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const { GoogleAuth } = require('google-auth-library');
const MAX_ARCHIVE = 32 * 1024 * 1024;

export function resolvedSource(functions, projectNumber) {
  if (!Array.isArray(functions) || functions.length !== 88
      || !/^[1-9][0-9]+$/.test(projectNumber || ''))
    throw Error('C7_FRESH_SOURCE_PROVENANCE_UNVERIFIED');
  const sources = functions.map((fn) => fn.buildConfig?.sourceProvenance?.resolvedStorageSource);
  const first = sources[0];
  const bucket = `gcf-v2-sources-${projectNumber}-${REGION}`;
  if (!first || sources.some((source) => !source
      || source.bucket !== first.bucket || source.object !== first.object
      || source.generation !== first.generation)
      || first.bucket !== bucket || !/^[A-Za-z0-9_./-]{1,200}$/.test(first.object || '')
      || first.object.includes('..') || !/^[1-9][0-9]*$/.test(first.generation || ''))
    throw Error('C7_FRESH_SOURCE_PROVENANCE_UNVERIFIED');
  return first;
}

export function authenticatedFreshSourceMedia({ fetchImpl = fetch,
  auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform.read-only'] }) } = {}) {
  return async (source, projectNumber) => {
    if (source?.bucket !== `gcf-v2-sources-${projectNumber}-${REGION}`
        || !/^[A-Za-z0-9_./-]{1,200}$/.test(source.object || '')
        || source.object.includes('..')
        || !/^[1-9][0-9]*$/.test(source.generation || ''))
      throw Error('C7_FRESH_SOURCE_URL_DENIED');
    const token = (await (await auth.getClient()).getAccessToken()).token;
    if (!token) throw Error('C7_FRESH_SOURCE_AUTH_UNAVAILABLE');
    const url = `https://storage.googleapis.com/storage/v1/b/${source.bucket}/o/${encodeURIComponent(source.object)}?alt=media&generation=${source.generation}`;
    const response = await fetchImpl(url, { method: 'GET', redirect: 'error',
      headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) });
    if (!response.ok || Number(response.headers.get('content-length') || 0) > MAX_ARCHIVE
        || !response.body) throw Error('C7_FRESH_SOURCE_MEDIA_UNAVAILABLE');
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > MAX_ARCHIVE) throw Error('C7_FRESH_SOURCE_MEDIA_TOO_LARGE');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  };
}

export async function verifyFreshSourceProvenance(functions, projectNumber, media) {
  const source = resolvedSource(functions, projectNumber);
  const archiveDigest = verifyReviewedSourceZip(await media(source, projectNumber));
  return { source, archiveDigest, project: FRESH_PROJECT };
}
