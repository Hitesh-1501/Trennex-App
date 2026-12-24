'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const { OrderError } = require('./order-validation');

const KEY_ID = 'order-cursor-v1';
const TTL_MS = 15 * 60 * 1000;

function key(secret) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new OrderError('unavailable');
  }
  return secret;
}
function binding(kind, input, session) {
  return { kind, uid: session.uid, grantVersion: session.grantVersion,
    status: input.status ?? null, returnState: input.returnState ?? null,
    placedFrom: input.placedFrom ?? null,
    placedBefore: input.placedBefore ?? null, orderId: input.orderId ?? null,
    limit: input.limit };
}
function signature(body, secret) {
  return createHmac('sha256', key(secret)).update(body).digest('base64url');
}
function encode(kind, input, session, last, secret, now = Date.now()) {
  const payload = { v: 1, kid: KEY_ID, bind: binding(kind, input, session),
    last, iat: now, exp: now + TTL_MS };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${signature(body, secret)}`;
}
function decode(kind, input, session, secret, now = Date.now()) {
  if (!input.cursor) return null;
  try {
    const [body, mac, extra] = input.cursor.split('.');
    if (!body || !mac || extra !== undefined || input.cursor.length > 2048) throw Error();
    const bytes = Buffer.from(body, 'base64url');
    if (bytes.length > 1400 || bytes.toString('base64url') !== body) throw Error();
    const expected = Buffer.from(signature(body, secret), 'base64url');
    const actual = Buffer.from(mac, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw Error();
    const payload = JSON.parse(bytes.toString('utf8'));
    if (Object.keys(payload).sort().join(',') !== 'bind,exp,iat,kid,last,v'
        || payload.v !== 1 || payload.kid !== KEY_ID
        || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp)
        || payload.exp !== payload.iat + TTL_MS || payload.iat > now
        || payload.exp <= now || !payload.last || typeof payload.last !== 'object'
        || Object.keys(payload.last).sort().join(',') !== (kind === 'orders'
          ? 'id,nanoseconds,seconds' : 'id,sequence')
        || typeof payload.last.id !== 'string'
        || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.last.id)
        || (kind === 'orders' && (!Number.isSafeInteger(payload.last.seconds)
          || !Number.isSafeInteger(payload.last.nanoseconds)
          || payload.last.nanoseconds < 0 || payload.last.nanoseconds >= 1e9))
        || (kind === 'events' && (!Number.isSafeInteger(payload.last.sequence)
          || payload.last.sequence < 1))) throw Error();
    const old = payload.bind;
    const current = binding(kind, input, session);
    if (old?.uid !== current.uid || old?.grantVersion !== current.grantVersion) {
      throw new OrderError('permission-denied');
    }
    if (JSON.stringify(old) !== JSON.stringify(current)) throw Error();
    return payload.last;
  } catch (error) {
    if (error instanceof OrderError) throw error;
    throw new OrderError('invalid-argument');
  }
}
module.exports = { KEY_ID, TTL_MS, encode, decode, binding, key };
