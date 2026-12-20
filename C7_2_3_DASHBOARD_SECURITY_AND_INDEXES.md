# C7.2.3 dashboard, order security and indexes — local implementation

## Scope and decision

The dashboard previously queried only schema v1, `CONFIRMED`, INR orders. Packing therefore removed an otherwise valid order from its historical placement cohort. The C7.2.3 query now matches top-level schema v1/v2, recognized lifecycle statuses, INR, COD and an indexed `placedAt` field. It uses `placedAt` for the existing UTC 7/30-day chart windows and an all-time count. A separate count identifies `CANCELLED` orders. `totalPlacedOrders`, `cancelledOrders` and `nonCancelledOrders` are **query matches, not individually validated order counts**; the v2 response carries `cohortIntegrity: QUERY_MATCHED_UNVERIFIED`. Future statuses in the recognized list are metric vocabulary only; the only enabled transition remains `MARK_PACKED`.

Indexed aggregates cannot verify each historical order's ID, item snapshots, v1/v2 price arithmetic, safe-integer money or missing timestamps. A nonempty cohort therefore returns `UNVERIFIED_ORDER_INTEGRITY` for both placed and non-cancelled monetary values. The proven empty cohort returns zero. Collected payment remains `NO_SETTLEMENT_LEDGER`. This avoids asserting an unverified sum or revenue. A trusted materialized write path or a separately approved bounded historical validation policy is required for exact validated monetary totals. No unrestricted order download or aggregate writer was added. Missing `placedAt` is excluded by Firestore ordering; unsupported schema/status/currency/payment method is excluded by filters. Their exact diagnostic count is unavailable. The recent ten documents fail closed on invalid ID/timestamp; bad money displays unavailable.

The dashboard performs one all-time count, one cancelled count, 7 or 30 daily counts and one ten-document recent query: 10 or 33 order queries. Aggregate query read billing grows with index entries; only ten full order documents are read. The counts are separate non-transactional snapshots and can temporarily disagree under concurrent writes; inconsistent cancelled/daily totals throw an unavailable error. The HMAC order cursor contract is unchanged.

The Web Admin strict schema now accepts response schema v2, the explicit integrity marker, all recognized status labels and unavailable monetary reason. Placed/cancelled/non-cancelled labels replace confirmed-only labels. Dashboard query keys and grant isolation are unchanged. This backend and Web response change must be released compatibly; an older Web build rejects v2. The `/orders` placeholder is untouched.

## Security

Firestore Rules now permit top-level order, purchased item and customer-safe event reads only to the authenticated owner established by the parent order's `userId`. Scoped administrators must use trusted callables for cross-customer data. Direct writes remain denied. Checkout request creation, customer legacy order reads, private operation results and audit permissions are unchanged. Rules overlap review found no broader recursive order grant. An administrator who is the owner retains ordinary owner reads.

## Index mapping

Existing `userId ASC, placedAt DESC` supports the Android owner query. Existing dashboard composites and TTL overrides are preserved. Added `status ASC, placedAt DESC` for the bounded `listAdminOrders` status filter (also status plus date); the unspecialized `placedAt DESC, __name__ DESC` uses Firestore's single-field index and implicit document-ID tie-break. Added `schemaVersion ASC, status ASC, currency ASC, payment.method ASC, placedAt DESC` for dashboard counts/recent and date-window queries, including the cancelled subset. The dashboard's two `in` clauses yield 14 disjunctions, below Firestore's 30-disjunction limit. The events `sequence DESC, __name__ DESC` query uses the parent collection's single-field index and implicit descending document-ID order. `getAdminOrder` is a document lookup; items use document ID order. Emulator success does not prove staging indexes are READY. Future protected staging deployment must check each index state and execute a real scoped query before use.

## Historical records

Legacy user-subcollection orders remain outside these aggregates. `listAdminOrders` still fails closed if a selected page contains a malformed top-level order; silently dropping it would break the signed page/DTO contract. No migration, repair or staging census was performed.

## Local verification and remaining limit

Run `cd functions; npm test` and `node --test admin/dashboard/*.test.js`; run `cd firebase-tests; npm test` for Firestore Rules. The guarded five-callable runner is `node functions/admin/orders/run-order-callable-emulator.js` from the backend root with an ignored local `.secret.local`. These tests and the integration result are recorded in the consolidated report. Query-matched counts are provisional analytics, not exact validated cohort totals. This does not satisfy the owner-approved exact-value dashboard contract and remains a release blocker pending an approved scalable validation design.

Firestore reference: [index ordering and implicit document ID](https://firebase.google.com/docs/firestore/query-data/index-overview); [30-disjunction query limit](https://firebase.google.com/docs/firestore/query-data/queries).
