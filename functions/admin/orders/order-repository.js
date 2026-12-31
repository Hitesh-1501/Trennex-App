'use strict';

const { FieldPath, Timestamp } = require('firebase-admin/firestore');
const { OrderError, row, detailProjection, event } = require('./order-validation');
const cursor = require('./order-cursor');

function orderQuery(db, input) {
  let query = db.collection('orders');
  if (input.status) query = query.where('status', '==', input.status);
  if (input.returnState) query = query.where('returnState', '==', input.returnState);
  if (input.placedFrom) query = query.where('placedAt', '>=', Timestamp.fromDate(new Date(input.placedFrom)))
    .where('placedAt', '<', Timestamp.fromDate(new Date(input.placedBefore)));
  return query.orderBy('placedAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
}
async function list(db, input, session, secret, now = Date.now()) {
  const last = cursor.decode('orders', input, session, secret, now);
  let query = orderQuery(db, input).limit(input.limit + 1);
  if (last) query = query.startAfter(new Timestamp(last.seconds, last.nanoseconds), last.id);
  const snapshot = await query.get();
  const docs = snapshot.docs.slice(0, input.limit);
  const items = docs.map(row);
  const tail = docs.at(-1);
  return { items, nextCursor: snapshot.size > input.limit && tail
    ? cursor.encode('orders', input, session,
      { seconds: tail.get('placedAt').seconds,
        nanoseconds: tail.get('placedAt').nanoseconds, id: tail.id }, secret, now) : null };
}
function version(doc) {
  const d = doc.data();
  const stamp = d.updatedAt;
  return JSON.stringify([d.status, d.revision ?? 0,
    stamp instanceof Timestamp ? [stamp.seconds, stamp.nanoseconds] : null]);
}
async function get(db, orderId) {
  const ref = db.doc(`orders/${orderId}`);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const first = await ref.get();
    if (!first.exists) throw new OrderError('not-found');
    const items = await ref.collection('items').orderBy(FieldPath.documentId()).limit(51).get();
    if (items.size > 50) throw new OrderError('failed-precondition');
    const second = await ref.get();
    if (!second.exists) throw new OrderError('aborted');
    if (version(first) !== version(second)) continue;
    const { validForMutation: _validForMutation, ...publicDetail } =
      detailProjection(second, items.docs);
    return publicDetail;
  }
  throw new OrderError('aborted');
}
async function events(db, input, session, secret, now = Date.now()) {
  const ref = db.doc(`orders/${input.orderId}`);
  row(await ref.get());
  const last = cursor.decode('events', input, session, secret, now);
  let query = ref.collection('events').orderBy('sequence', 'desc')
    .orderBy(FieldPath.documentId(), 'desc').limit(input.limit + 1);
  if (last) query = query.startAfter(last.sequence, last.id);
  const snapshot = await query.get();
  const docs = snapshot.docs.slice(0, input.limit);
  const projected = docs.map((doc) => event(doc, input.orderId));
  const tail = docs.at(-1);
  return { events: projected, nextCursor: snapshot.size > input.limit && tail
    ? cursor.encode('events', input, session,
      { sequence: tail.get('sequence'), id: tail.id }, secret, now) : null };
}
module.exports = { orderQuery, list, get, events };
