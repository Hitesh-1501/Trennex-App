'use strict';

const { laneFor, contribution, safe, add, VERSION } = require('./metric-policy');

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
module.exports = { readRegistration, writeRegistration };
