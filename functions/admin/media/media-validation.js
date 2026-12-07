'use strict';

const { createHash } = require('node:crypto');

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_DIMENSION = 8192;
const MAX_PIXELS = 24_000_000;
const TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);
const STATUSES = Object.freeze(['APPROVED', 'ARCHIVED', 'REJECTED']);

class MediaError extends Error {
  constructor(code = 'invalid-argument') {
    super(code);
    this.code = code;
  }
}

function object(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !fields.includes(key))) {
    throw new MediaError();
  }
  return value;
}

function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{10,128}$/.test(value)) {
    throw new MediaError();
  }
  return value;
}

function generation(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value)) {
    throw new MediaError();
  }
  return value;
}

function label(value, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()
      || value.length > max || /[\u0000-\u001f\\/]/.test(value)) throw new MediaError();
  return value;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function requestHash(action, input) {
  return createHash('sha256').update(canonical({ action, input })).digest('hex');
}

function beginInput(value) {
  const data = object(value, ['operationId', 'contentType', 'byteLength', 'displayName', 'sha256']);
  id(data.operationId);
  if (!TYPES.includes(data.contentType) || !Number.isSafeInteger(data.byteLength)
      || data.byteLength < 1 || data.byteLength > MAX_BYTES) throw new MediaError();
  if (data.displayName !== undefined) label(data.displayName);
  if (typeof data.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(data.sha256)) {
    throw new MediaError();
  }
  return data;
}

function finalizeInput(value) {
  const data = object(value, ['operationId', 'uploadId', 'objectGeneration', 'altText']);
  id(data.operationId);
  id(data.uploadId);
  generation(data.objectGeneration);
  label(data.altText, 200);
  return data;
}

function archiveInput(value) {
  const data = object(value, ['operationId', 'assetId', 'expectedRevision']);
  id(data.operationId);
  id(data.assetId);
  if (!Number.isSafeInteger(data.expectedRevision) || data.expectedRevision < 1) throw new MediaError();
  return data;
}

function listInput(value, approvedOnly = false) {
  const data = object(value, ['status', 'contentType', 'searchPrefix', 'limit', 'cursor']);
  if (approvedOnly && data.status !== undefined && data.status !== 'APPROVED') throw new MediaError();
  if (data.status !== undefined && !STATUSES.includes(data.status)) throw new MediaError();
  if (data.contentType !== undefined && !TYPES.includes(data.contentType)) throw new MediaError();
  if (data.searchPrefix !== undefined && (typeof data.searchPrefix !== 'string'
      || !/^[a-z0-9][a-z0-9 -]{0,79}$/.test(data.searchPrefix))) throw new MediaError();
  const limit = data.limit ?? 25;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) throw new MediaError();
  if (data.cursor !== undefined && (typeof data.cursor !== 'string'
      || data.cursor.length > 2048 || !data.cursor.length)) throw new MediaError();
  return { ...data, status: approvedOnly ? 'APPROVED' : data.status, limit };
}

function getInput(value) {
  const data = object(value, ['assetId']);
  id(data.assetId);
  return data;
}

function operationInput(value) {
  const data = object(value, ['operationId']);
  id(data.operationId);
  return data;
}

function pendingInput(value) {
  const data = object(value, ['limit', 'cursor']);
  const limit = data.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new MediaError();
  if (data.cursor !== undefined && (typeof data.cursor !== 'string'
      || data.cursor.length > 2048 || !data.cursor.length)) throw new MediaError();
  return { limit, cursor: data.cursor };
}

module.exports = { MAX_BYTES, MAX_DIMENSION, MAX_PIXELS, TYPES, MediaError, object, id,
  generation, label, canonical, requestHash, beginInput, finalizeInput,
  archiveInput, listInput, getInput, operationInput, pendingInput };
