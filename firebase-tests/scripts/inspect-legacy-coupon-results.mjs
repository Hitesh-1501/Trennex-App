import { pathToFileURL } from 'node:url';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';

export function classifyLegacyCouponResult(operationId, result, audit) {
  if (result?.kind !== 'MARKETING_COUPON_MUTATION'
      || typeof result?.response?.code !== 'string') return 'not-plaintext-coupon';
  if (!/^TN[A-F0-9]{32}$/.test(result.response.code)) return 'requires-review';
  if (!audit || audit.kind !== 'MARKETING_COUPON_MUTATION'
      || audit.action !== 'CREATE' || audit.operationId !== operationId
      || audit.actorUid !== result.actorUid || audit.grantVersion !== result.grantVersion
      || audit.requestHash !== result.requestHash || audit.targetType !== 'coupon'
      || audit.targetId !== result.response?.coupon?.id) return 'requires-review';
  return 'verified-legacy-plaintext';
}

async function main() {
  if (process.argv.length !== 5 || process.argv[2] !== '--project'
      || process.argv[3] !== 'trennex-staging-ebbeb' || process.argv[4] !== '--dry-run') {
    throw new Error('Read-only usage: node inspect-legacy-coupon-results.mjs --project trennex-staging-ebbeb --dry-run');
  }
  const projectId = process.argv[3];
  initializeApp({ credential: applicationDefault(), projectId });
  const db = getFirestore();
  const counts = { scanned: 0, plaintextCoupon: 0, verified: 0, requiresReview: 0 };
  const operationIds = [];
  let last = null;
  while (true) {
    let query = db.collection('marketingOperationResults')
      .orderBy(FieldPath.documentId()).limit(200);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    if (page.empty) break;
    for (const doc of page.docs) {
      counts.scanned += 1;
      const data = doc.data();
      if (data.kind !== 'MARKETING_COUPON_MUTATION'
          || typeof data.response?.code !== 'string') continue;
      counts.plaintextCoupon += 1;
      const audit = await db.doc(`adminAuditLogs/${doc.id}`).get();
      const classification = classifyLegacyCouponResult(doc.id, data,
        audit.exists ? audit.data() : null);
      if (classification === 'verified-legacy-plaintext') counts.verified += 1;
      else counts.requiresReview += 1;
      operationIds.push({ operationId: doc.id, classification });
    }
    last = page.docs.at(-1);
    if (page.size < 200) break;
  }
  process.stdout.write(`${JSON.stringify({ projectId, mode: 'dry-run', counts, operationIds })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    // Never print Firestore documents, code values, or infrastructure error payloads.
    process.stderr.write('Historical coupon inspection failed; no data was changed.\n');
    process.exitCode = 1;
  });
}
