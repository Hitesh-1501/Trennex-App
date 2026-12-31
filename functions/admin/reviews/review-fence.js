'use strict';

const { createHash } = require('node:crypto');

const SHARDS = 16;
function globalShard(productId) {
  return createHash('sha256').update(productId).digest()[0] % SHARDS;
}
function globalRef(db, productId) {
  return db.doc(`reviewGlobalEvidenceFences/${globalShard(productId)}`);
}
function globalRefs(db) {
  return Array.from({ length: SHARDS }, (_, shard) =>
    db.doc(`reviewGlobalEvidenceFences/${shard}`));
}

function ref(db, productId) { return db.doc(`reviewEvidenceFences/${productId}`); }
function revision(snapshot) {
  if (snapshot.exists && snapshot.get('schemaVersion') !== 1)
    throw new TypeError('Review evidence fence is invalid');
  const current = snapshot.exists ? snapshot.get('revision') : 0;
  if (!Number.isSafeInteger(current) || current < 0)
    throw new TypeError('Review evidence fence is invalid');
  return current;
}
function nextRevision(snapshot) {
  const current = revision(snapshot);
  if (current === Number.MAX_SAFE_INTEGER) throw new TypeError('Review evidence fence overflow');
  return current + 1;
}

async function read(tx, db, productId) {
  const target = ref(db, productId);
  const [snapshot, global] = await Promise.all([
    tx.get(target), tx.get(globalRef(db, productId))]);
  return { target, revision: nextRevision(snapshot),
    globalTarget: global.ref, globalRevision: nextRevision(global) };
}
function bump(tx, fence) {
  tx.set(fence.target, { schemaVersion: 1, revision: fence.revision });
  tx.set(fence.globalTarget, { schemaVersion: 1, revision: fence.globalRevision });
}
async function readGlobal(tx, db, productId) {
  const snapshot = await tx.get(globalRef(db, productId));
  return { globalTarget: snapshot.ref, globalRevision: nextRevision(snapshot) };
}
function bumpGlobal(tx, fence) {
  tx.set(fence.globalTarget, { schemaVersion: 1, revision: fence.globalRevision });
}
function vector(snapshots) {
  if (snapshots.length !== SHARDS) throw Error('GLOBAL_REVIEW_FENCE_INCOMPLETE');
  return snapshots.map(revision);
}
module.exports = { SHARDS, ref, revision, nextRevision, read, bump,
  globalRef, globalRefs, readGlobal, bumpGlobal, vector };
