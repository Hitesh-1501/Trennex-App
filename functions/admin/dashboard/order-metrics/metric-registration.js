'use strict';

const { laneFor, contribution, cancellationId, cancellation,
  checkContribution, safe, add, VERSION } = require('./metric-policy');

async function readRegistration(tx, db, orderId) {
  const lane = laneFor(orderId);
  const registrationRef = db.doc(`orderMetricIssued/${lane}`);
  const contributionRef = db.doc(`orderMetricContributions/${orderId}`);
  const [registration, existing] = await Promise.all([
    tx.get(registrationRef), tx.get(contributionRef),
  ]);
  if (existing.exists) throw new Error('CONTRIBUTION_ALREADY_EXISTS');
  const issued = registration.exists ? registration.data() : null;
  // A lane can be initialized to zero only by a separately verified local
  // initialization. Never infer an absent registration record means empty.
  if (!issued || issued.schemaVersion !== VERSION || issued.lane !== lane
      || !safe(issued.issued) || issued.issued >= Number.MAX_SAFE_INTEGER)
    throw new Error('OUTBOX_REGISTRATION_UNAVAILABLE');
  return { lane, registrationRef, contributionRef, sequence: add(issued.issued, 1) };
}
function writeRegistration(tx, registration, fields) {
  const item = contribution({ ...fields, lane: registration.lane,
    sequence: registration.sequence });
  tx.create(registration.contributionRef, item);
  tx.update(registration.registrationRef, { issued: registration.sequence });
  return item;
}
async function readCancellationRegistration(tx, db, orderId) {
  const placementRef = db.doc(`orderMetricContributions/${orderId}`);
  const deltaRef = db.doc(`orderMetricContributions/${cancellationId(orderId)}`);
  const lane = laneFor(orderId);
  const issuedRef = db.doc(`orderMetricIssued/${lane}`);
  const [placementSnap, deltaSnap, issuedSnap] = await Promise.all([
    tx.get(placementRef), tx.get(deltaRef), tx.get(issuedRef),
  ]);
  if (!placementSnap.exists) throw new Error('MISSING_PLACEMENT_CONTRIBUTION');
  if (deltaSnap.exists) throw new Error('CANCELLATION_ALREADY_REGISTERED');
  const placement = checkContribution(placementSnap.data(), orderId);
  if (placement.cancelled) throw new Error('CANCELLATION_ALREADY_REGISTERED');
  const issued = issuedSnap.data();
  if (!issuedSnap.exists || issued.schemaVersion !== VERSION || issued.lane !== lane
      || !safe(issued.issued) || issued.issued >= Number.MAX_SAFE_INTEGER
      || issued.issued < placement.sequence) throw new Error('OUTBOX_REGISTRATION_UNAVAILABLE');
  return { placement, lane, issuedRef, deltaRef, sequence: add(issued.issued, 1) };
}
function writeCancellationRegistration(tx, registration, fields) {
  if (registration.placement.totalMinor !== fields.totalMinor
      || registration.placement.currency !== fields.currency
      || !registration.placement.placedAt.isEqual(fields.placedAt))
    throw new Error('PLACEMENT_EVIDENCE_MISMATCH');
  const item = cancellation({ ...fields,
    placementDigest: registration.placement.digest,
    lane: registration.lane, sequence: registration.sequence });
  tx.create(registration.deltaRef, item);
  tx.update(registration.issuedRef, { issued: registration.sequence });
  return item;
}
module.exports = { readRegistration, writeRegistration,
  readCancellationRegistration, writeCancellationRegistration };
