'use strict';

const { createHash } = require('node:crypto');
const { Timestamp } = require('firebase-admin/firestore');

const LANES = 16;
const VERSION = 1;
const GENERATION = 'g1';
const ID = /^[A-Za-z0-9_-]{1,128}$/;

function safe(value) { return Number.isSafeInteger(value) && value >= 0; }
function add(a, b) {
  if (!safe(a) || !safe(b) || !safe(a + b)) throw new Error('INVALID_METRIC_INTEGER');
  return a + b;
}
function laneFor(orderId) {
  if (typeof orderId !== 'string' || !ID.test(orderId)) throw new Error('INVALID_ORDER_ID');
  return createHash('sha256').update(orderId).digest().readUInt32BE(0) % LANES;
}
function dayFor(placedAt) {
  if (!(placedAt instanceof Timestamp)) throw new Error('INVALID_PLACEMENT_TIME');
  const date = placedAt.toDate();
  if (!Number.isFinite(date.getTime())) throw new Error('INVALID_PLACEMENT_TIME');
  return date.toISOString().slice(0, 10);
}
function digest(fields) {
  return createHash('sha256').update(JSON.stringify([
    fields.orderId, fields.placedAt.seconds, fields.placedAt.nanoseconds,
    fields.day, fields.totalMinor, fields.currency, fields.sourceSchemaVersion,
    fields.cancelled, fields.lane, fields.sequence,
  ])).digest('hex');
}
function contribution(fields) {
  const { orderId, placedAt, totalMinor, currency, sourceSchemaVersion,
    cancelled = false, lane, sequence } = fields;
  if (!ID.test(orderId ?? '') || lane !== laneFor(orderId)
      || !safe(sequence) || sequence < 1 || !safe(totalMinor)
      || currency !== 'INR' || ![1, 2].includes(sourceSchemaVersion)
      || typeof cancelled !== 'boolean') throw new Error('INVALID_CONTRIBUTION');
  const day = dayFor(placedAt);
  if (fields.day !== undefined && fields.day !== day) throw new Error('INVALID_DAY');
  const result = { schemaVersion: VERSION, orderId, placedAt, day,
    totalMinor, currency, sourceSchemaVersion, cancelled, lane, sequence };
  return { ...result, digest: digest(result) };
}
function checkContribution(value, orderId) {
  if (!value || value.schemaVersion !== VERSION || value.orderId !== orderId)
    throw new Error('INVALID_CONTRIBUTION');
  const checked = contribution(value);
  if (value.digest !== checked.digest) throw new Error('CONTRIBUTION_DIGEST_MISMATCH');
  return checked;
}
function zero() { return { placedCount: 0, placedValueMinor: 0,
  cancelledCount: 0, cancelledValueMinor: 0 }; }
function validateTotals(value) {
  if (!value || !['placedCount', 'placedValueMinor', 'cancelledCount',
    'cancelledValueMinor'].every((key) => safe(value[key]))
      || value.cancelledCount > value.placedCount
      || value.cancelledValueMinor > value.placedValueMinor)
    throw new Error('INVALID_METRIC_TOTALS');
  return value;
}
function applyTotals(before, item) {
  validateTotals(before);
  return validateTotals({
    placedCount: add(before.placedCount, 1),
    placedValueMinor: add(before.placedValueMinor, item.totalMinor),
    cancelledCount: add(before.cancelledCount, item.cancelled ? 1 : 0),
    cancelledValueMinor: add(before.cancelledValueMinor, item.cancelled ? item.totalMinor : 0),
  });
}
function receiptId(generation, lane, sequence) {
  if (!/^g[1-9][0-9]{0,5}$/.test(generation) || !safe(lane) || lane >= LANES
      || !safe(sequence) || sequence < 1) throw new Error('INVALID_RECEIPT_ID');
  return `${generation}_${String(lane).padStart(2, '0')}_${String(sequence).padStart(16, '0')}`;
}

module.exports = { LANES, VERSION, GENERATION, safe, add, laneFor, dayFor,
  contribution, checkContribution, zero, validateTotals, applyTotals, receiptId };
