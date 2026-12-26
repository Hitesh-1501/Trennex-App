# C7.6 trusted customer reviews — local implementation and verification

## Scope and repository state

Backend/Android: `codex/trennex-development` at `44a244da806d162d99843d8b200bebdf72a66770`. Web Admin: `codex/trennex-admin-development` at `2359efa377b5b3e21f1384fc94b1a62316bc16a0`. C7.5 was committed at preflight; both working trees were otherwise clean except the six unrelated untracked backend `.idea/*.xml` files, which remain untouched. No Git mutation, live Firebase call, deployment or secret retrieval was performed.

## Existing architecture

`orders/{orderId}` is the authoritative C7.4/C7.5 status source, `items/{itemId}` is the immutable purchased snapshot, and a bounded `events` history carries delivery and return evidence. Checkout writes the historical `reviewStatus: NOT_ELIGIBLE` item field but no trusted review API previously existed. Android product detail displayed legacy `ProductResponse.reviews` values; no verified review submission path or customer media pipeline was present. Firestore already denied direct writes to `products/{productId}/reviews/{reviewId}` and allowed reads for legacy `PUBLISHED`, matching authors and review-scoped admins. Catalog rating fields `ratingAverage`, `ratingCount` and `reviewCount` existed, while new review counts were not authoritative. The existing C5 media path is administrator scoped; Storage has no customer review path.

## Eligibility and uniqueness

The server verifies a nonrevoked, enabled Firebase customer identity, exact order ownership, an existing order item, bounded full item snapshot validation, the C7 lifecycle event chain (maximum eight events), persisted DELIVERED status and delivery timestamp. It rejects cancelled, undelivered, malformed and active/completed-return orders. REJECTED returns remain eligible. There is one review for an order-item document regardless of quantity. Different order items remain separate entitlements. Product and variant IDs come only from the immutable purchase snapshot; client-provided association fields are rejected. A later return does not delete an existing review; C7.7 must recheck return state when deciding publication or continued visibility.

The review document ID is `vr_` plus 40 lowercase hexadecimal characters from SHA-256 of the canonical `{uid,orderId,itemId}` tuple. `submitCustomerReview` reads that exact document and an operation result in one Firestore transaction, then creates both or neither. Concurrent submissions and a different operation ID cannot create a second review. An order return competing with submission changes the read order document, forcing transactional retry against current eligibility.

## Callable contracts and recovery

Four `asia-south1` callables return `{schemaVersion:1,result}`:

| Callable | Request | Result |
| --- | --- | --- |
| `getCustomerReviewEligibility` | `{orderId,itemId}` | `{eligible,reason,review?}` plus server-derived product/variant IDs only when eligible |
| `getCustomerPurchasedItemReview` | `{orderId,itemId}` | `{review: ownReviewOrNull}` |
| `submitCustomerReview` | `{orderId,itemId,operationId,rating,title?,text}` | `{reviewId,orderId,itemId,moderationStatus:'PENDING',revision:1}` |
| `reconcileCustomerReviewSubmission` | `{operationId}` | `{outcome:'COMMITTED',result}` or `{outcome:'UNCONFIRMED',result:null}` |

IDs use the existing 1–128 character allowlist; operation IDs require 10–128 characters. Authentication is rechecked after reads and mutation, including revoked tokens and disabled users. The operation document stores actor, canonical normalized request hash, purchase identity and original result. Exact replay returns that original result after verifying the paired review still has the same immutable actor/order/item association. Conflicting actor, item, operation ID or normalized payload fails closed. A missing operation result is UNCONFIRMED, never proof that an in-flight request cannot commit. Fixed HttpsError messages hide private validation and infrastructure detail. The Android journal is project/actor/order/item bound, stores only the operation ID and purchase coordinates, and restored entries only reconcile. Review text is not persisted locally. An indefinitely UNCONFIRMED attempt blocks another submission for that item until trusted reconciliation or assisted resolution; it is not silently discarded.

## Content, media and privacy

Rating must be an integer 1–5. Optional title is at most 120 characters; required text is 1–2,000 characters after whitespace normalization. Control characters and angle brackets are rejected; text remains untrusted plain text. Unknown keys, HTML-like input, client verification/moderation fields and every media reference are rejected. No customer image upload or Storage change was made. Secure customer ownership, content validation, processing, private moderation storage and orphan cleanup are prerequisites before enabling review media.

`trustedCustomerReviews/{reviewId}` is private. It contains schema version, actor/order/item and product/variant evidence, delivery timestamp/order revision, `verifiedPurchase:true`, normalized content, `moderationStatus:PENDING`, `publicVisibility:false`, revision 1 and server timestamps. `customerReviewOperations/{operationId}` is a separate private durable recovery record. Firestore Rules deny all client reads and writes to both collections, including review-scoped Admin clients; trusted callables use Admin SDK. No customer UID, order ID, order number, purchased item ID, address, contact information, operation ID, moderator or note is projected to public product reviews. Existing legitimate legacy content is unchanged and is not reclassified as verified. New PENDING reviews do not appear in the product display, media, `ratingAverage`, `ratingCount` or `reviewCount`.

For C7.7, a reviewed moderation transaction must revalidate current return policy and revision, then atomically create/update/remove an allowlisted public `products/{productId}/reviews/{reviewId}` projection and idempotently adjust a trusted rating sum/count. Public fields should contain only safe display identity, rating, title/text, created time and a verified purchase label; no private purchase evidence. Rejection and hiding must remove public contribution exactly once. Historical legacy aggregates must be reconciled before mixing new counts. No moderation writer or UI is implemented here.

## Android and Web Admin

Android order detail now loads at most 50 own purchased items, obtains each item's trusted eligibility and presents a rating/title/text dialog only when eligible. It shows pending and already-reviewed status, loading/error retry, and explicit recovery. The service checks current Firebase actor after each asynchronous response; the ViewModel clears state on account change. No client verified-review Firestore write occurs. The product detail legacy review display is unchanged. Manual device acceptance remains in C7.8.

Web Admin has documentation-only compatibility changes. Its `reviews` grant remains a scope, not a direct private-data permission. C7.7 will need separately reviewed scoped moderation callables, private DTOs, authorization and audit, public projection and aggregate transactions. No moderation route or direct private read was added.

## Security, indexes and deployment inventory

Firestore Rules add two explicit private collections. Storage Rules are unchanged; no review-media path is allowed. The new APIs read exact order/item/review/operation documents and bounded order item/event collections; no new composite index is needed. Source inventory is **83 Functions exports: 81 callables, one existing Firestore trigger and one scheduled processor; 41 composites, five field overrides, one TTL**. Four reviewed customer callables account for the increase from C7.5. The C7 source manifest was refreshed for the exact source and endpoint identities; C5/C6 baselines and fail-closed deployment workflows remain unchanged. Passing source validation does not authorize staging release.

## Local verification

| Command | Result |
| --- | --- |
| `npm run check` and `npm run check:reviews` in `functions` | exit 0 |
| `npm test` in `functions` | exit 0; 117 passed, 0 failed/skipped |
| `node functions/admin/orders/run-order-callable-emulator.js --reviews` with process-only JBR | exit 0; actual Auth/Firestore/Functions callables on `demo-trennex`, no Secret Manager lookup |
| `node functions/admin/orders/run-order-callable-emulator.js --resolution` and `--metric` | exit 0 for both; C7.5 guarded resolution/cancellation metric integration and C7.2.5 metric smoke passed, no Secret Manager lookup |
| Firestore/Storage Rules emulator tests | 48 passed, 0 failed assertions; Firebase CLI shutdown returned exit 1 with `An unexpected error has occurred` on two runs |
| `node deployment-toolchain/scripts/c7-artifact.mjs` | exit 0; exact 83/41/5/1 inventory |
| C7 source and live-artifact guard tests | exit 0; 7 passed, 0 failed |
| Android `:app:testStagingUnitTest :app:assembleStaging :app:lintStaging --offline --console=plain` with process-only JBR | exit 0; 34 unit tests, 0 failed/skipped; build and lint passed |
| Web `npm run typecheck`, `npm run lint`, `npm run format`, `npm run build` | exit 0 with temporary writable npm cache |
| Web `npm test -- --no-file-parallelism --reporter=dot` | first sandboxed run: exit 1 from Windows `EPERM` reads of existing `node_modules`; final rerun with local filesystem access: exit 0, 363 passed, 2 skipped, 0 failed across 54 files |
| `git diff --check` in both repositories | exit 0; backend reports only CRLF conversion warnings |

The review emulator test covers delivered ownership, cross-account denial, strict payloads, exact replay, duplicate operation and purchased-item protection, concurrent submissions, undelivered/return policies, malformed items, rollback after denied submission, original-customer reconciliation and unconfirmed status. The Rules suite checks callable-only private collections and preserves the pre-existing public legacy-review test. Android unit tests cover content, DTO and moderation-status parsing. An intermediate unprivileged review-emulator rerun failed before its assertions when Windows denied reading an existing `node_modules` file; the final guarded local rerun exited 0. This is local automated evidence; it does not constitute hosted Node 22, authenticated browser, device, staging or production acceptance. The local Functions emulator used host Node 24 despite the Node 22 declaration. Full network egress isolation was not established.

## Remaining gates and decisions

The Rules assertions passed but their CLI wrapper did not cleanly exit; this remains an environmental verification limitation. Android currently makes one eligibility callable per purchased item, with a 50-item cap; each callable revalidates a bounded full order, so higher-load cost must be measured before broad release. Higher-load review submission, account-switch device instrumentation and authenticated browser visual acceptance remain for C7.8. C7.7 must decide public display identity and how legacy aggregate reconciliation will precede approval. Review media remains disabled until a secure customer pipeline is designed. C7.8 retains Node 22 CI, old-writer barrier, attestation, Functions deployment phase, metric initialization and approved staging release. No C7.7 implementation began.

## Changed files and suggested messages

Backend/Android: `functions/customer/reviews/{review-service.js,review-service.test.js,review-emulator-test.js}`, `functions/index.js`, `functions/package.json`, `functions/admin/orders/run-order-callable-emulator.js`, `firestore.rules`, `firebase-tests/tests/firestore.rules.test.mjs`, `deployment-toolchain/{c7-source-manifest.json,scripts/c7-artifact.mjs,scripts/c7-artifact.test.mjs,scripts/c7-live-artifact.test.mjs}`, `app/src/main/java/com/example/trennex/{repository/user/CustomerReviewRepository.kt,ui/profile/model/CustomerReview.kt,ui/profile/model/CustomerReviewJournal.kt,viewmodel/order/CustomerReviewViewModel.kt,ui/profile/OrderDetailsFragment.kt}`, `app/src/main/res/layout/fragment_order_details.xml`, `app/src/test/java/com/example/trennex/ui/profile/CustomerReviewContractTest.kt`, this report, `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`.

Web Admin: `ARCHITECTURE.md`, `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`. Six unrelated backend `.idea` XML files remain untracked and untouched.

Suggested later commits, only on owner authorization: backend `feat(c7.6): add trusted customer purchase reviews and Android review flow`; Web `docs(c7.6): record review moderation compatibility contract`.
