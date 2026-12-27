'use strict';

const { createHash } = require('node:crypto');

const ACTION_STATE = Object.freeze({
  APPROVE_REVIEW: ['PENDING', 'APPROVED'],
  REJECT_REVIEW: ['PENDING', 'REJECTED'],
  HIDE_REVIEW: ['APPROVED', 'HIDDEN'],
});
const REASONS = Object.freeze({
  APPROVE_REVIEW: ['MEETS_POLICY'],
  REJECT_REVIEW: ['SPAM', 'ABUSE', 'IRRELEVANT', 'POLICY_VIOLATION'],
  HIDE_REVIEW: ['SPAM', 'ABUSE', 'POLICY_VIOLATION', 'RETURN_STARTED'],
});
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const OPERATION = /^[A-Za-z0-9_-]{10,128}$/;
const canonical = (value) => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort()
    .map((key) => [key, canonical(value[key])])) : value;
const hash = (value) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
function parseMutation(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).sort().join(',') !== 'action,expectedRevision,operationId,reasonCode,reviewId'
      || !ACTION_STATE[input.action] || !REASONS[input.action].includes(input.reasonCode)
      || !ID.test(input.reviewId ?? '') || !OPERATION.test(input.operationId ?? '')
      || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
    throw new TypeError('Invalid moderation request');
  }
  return input;
}
function next(state, action) {
  const pair = ACTION_STATE[action];
  if (!pair || state !== pair[0]) throw new TypeError('Unsupported moderation transition');
  return pair[1];
}
function aggregate(current, rating, delta) {
  if (!Number.isSafeInteger(rating) || rating < 1 || rating > 5 || ![-1, 1].includes(delta))
    throw new TypeError('Invalid rating contribution');
  const value = current ?? { schemaVersion: 1, sum: 0, count: 0, average: 0 };
  if (value.schemaVersion !== 1 || !Number.isSafeInteger(value.sum)
      || !Number.isSafeInteger(value.count) || value.count < 0 || value.sum < 0
      || value.count > Math.floor(Number.MAX_SAFE_INTEGER / 5)
      || value.sum > value.count * 5 || value.sum < value.count
      || value.average !== (value.count ? value.sum / value.count : 0))
    throw new TypeError('Rating aggregate integrity failure');
  const count = value.count + delta;
  const sum = value.sum + rating * delta;
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(sum) || count < 0
      || count > Math.floor(Number.MAX_SAFE_INTEGER / 5)
      || sum < count || sum > count * 5) throw new TypeError('Rating aggregate overflow');
  return { schemaVersion: 1, sum, count, average: count ? sum / count : 0 };
}
function projection(review, reviewId) {
  if (!ID.test(reviewId) || review.verifiedPurchase !== true
      || !Number.isInteger(review.rating) || review.rating < 1 || review.rating > 5
      || typeof review.text !== 'string' || review.text.length > 2000
      || typeof review.title !== 'string' || review.title.length > 120)
    throw new TypeError('Invalid verified review');
  return { schemaVersion: 1, reviewId, status: 'PUBLISHED', rating: review.rating,
    title: review.title, comment: review.text, reviewerName: 'Verified Customer',
    verifiedPurchase: true, createdAt: review.createdAt };
}
module.exports = { ACTION_STATE, REASONS, ID, OPERATION, hash, parseMutation, next,
  aggregate, projection };
