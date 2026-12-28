'use strict';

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
  const snapshot = await tx.get(target);
  return { target, revision: nextRevision(snapshot) };
}
function bump(tx, fence) {
  tx.set(fence.target, { schemaVersion: 1, revision: fence.revision });
}
module.exports = { ref, revision, nextRevision, read, bump };
