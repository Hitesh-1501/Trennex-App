# C7.7 trusted Admin review moderation — local implementation

## Repository state and scope

At preflight, backend/Android was `codex/trennex-development` at `9e0b0657024448be3c897a6f3f3574ce553aaaca` and Web Admin was `codex/trennex-admin-development` at `4f7dc5e8c57faf4ce351df5b85f8ddf1de7e8c4b`. The six unrelated untracked backend `.idea/*.xml` files were left untouched. C7.6 was committed. This work used local files and the `demo-trennex` Emulator Suite only; no Git mutation, deployment, live Firebase access, or C7.8 work was performed.

## Moderation policy and callable contracts

All four new callables are `asia-south1` Admin SDK Functions, require a current active administrator grant with exact `reviews` scope, and return `{schemaVersion:1,result}`. Mutations recheck the grant inside the Firestore transaction and recheck the session after the call. Errors use fixed public messages.

| Current state | Action and reason | Required current evidence | New state | Public and rating effect |
| --- | --- | --- | --- | --- |
| PENDING | `APPROVE_REVIEW`, `MEETS_POLICY` | Delivered purchased item; no active/completed return | APPROVED | Create allowlisted projection and one contribution; increment verified sum/count |
| PENDING | `REJECT_REVIEW`, one of SPAM/ABUSE/IRRELEVANT/POLICY_VIOLATION | Valid private review and expected revision | REJECTED | No public or rating effect |
| APPROVED | `HIDE_REVIEW`, one of SPAM/ABUSE/POLICY_VIOLATION/RETURN_STARTED | Existing projection and active contribution | HIDDEN | Remove projection and subtract exactly one contribution |

All other transitions, including repeated actions, fail. REJECTED and HIDDEN are terminal. Every Admin action writes the private revision/timestamp, immutable operation result and `adminAuditLogs` record atomically. Customer rating and text cannot be changed by moderators. Automatic return suspension uses `RETURN_STARTED` and a separate private `reviewModerationEvents` record in the order transaction.

| Callable | Strict request | Bounded result |
| --- | --- | --- |
| `listAdminReviews` | `{status?,productId?,rating?,limit:1..25,cursor?}` | Up to 25 summaries and a signed continuation cursor |
| `getAdminReview` | `{reviewId}` | Allowlisted detail, purchased product/variant names, delivery time, current eligibility, allowed actions |
| `moderateAdminReview` | `{reviewId,action,reasonCode,expectedRevision,operationId}` | Review ID, resulting moderation state and revision |
| `reconcileAdminReviewOperation` | `{operationId}` | Original COMMITTED result or UNCONFIRMED |

List order is descending trusted creation time then document ID. The 15 minute HMAC cursor binds administrator UID, grant version, filters, page size and query version. The existing local emulator override supplies `ORDER_CURSOR_HMAC_KEY`; its deployed binding is preserved for the new list callable. Detail excludes customer contact/address, raw order data, payment, operation hashes and private notes. Review content is treated as plain text.

## Purchase, return, projection and rating integrity

Approval calls the C7.6 purchase evidence validator using immutable order item, owner, delivery and bounded event data. A rejected return may remain eligible. Active/completed returns block approval. `REQUEST_RETURN` now reads at most the 50 validated purchased items, derives each deterministic review ID and atomically hides approved reviews before the order transition commits. This makes return/approval races serialize on their common order and review documents. A rejected return does not automatically republish a suspended review. Original private customer reviews remain.

Approved public documents are `products/{productId}/reviews/{reviewId}` with only `schemaVersion`, `reviewId`, `status:PUBLISHED`, integer rating, optional title, plain comment, `reviewerName:'Verified Customer'`, `verifiedPurchase:true` and original trusted creation timestamp. Pending/rejected/hidden trusted reviews have no readable projection. Legacy public PUBLISHED reviews retain their previous access contract and are never relabelled as verified without trusted evidence.

Legacy `ratingAverage`, `ratingCount` and `reviewCount` lack a proven exact historical rating sum. They are preserved, not reconstructed from a rounded average. New approvals instead maintain separate `verifiedReviewRating:{schemaVersion:1,sum,count,average}` plus `verifiedReviewRatingInitialized:true` on the product and per-review `verifiedReviewContributions` records with immutable identity/rating and ACTIVE/REMOVED state. Every adjustment validates safe integer bounds, sum/count/average consistency and matching contribution/projection evidence. Catalog edits preserve these fields. No staging legacy migration is performed. This separation is the integrity state for unverifiable legacy baseline: it prevents a fabricated combined total while allowing verified reviews to be moderated. C7.8 must survey actual staging legacy evidence before any combined aggregate or migration is proposed; no local historical records were manufactured.

Before staging moderation is enabled in C7.8, the operator must take a bounded, checkpointed inventory of legacy public review documents and product aggregate fields, classify complete versus incomplete rating evidence, compute exact legacy sums only from complete source records, and retain separate labels for incomplete data. It must also reconcile each verified contribution with private state, public projection and product verified sum/count before accepting new moderation traffic. Interruption must resume from a durable checkpoint and cannot certify an incomplete scan. Any future combined baseline requires a separate reviewed migration and owner approval; the current verified-only contract needs no fabricated legacy initialization.

The current Admin dashboard has no review count card or review status metric. C7.7 does not invent an exact count or perform an interactive private-review scan. A future dashboard indicator needs its own bounded, certified accounting contract.

## Client integration and access boundaries

Rules keep private reviews, customer/Admin operation records, contributions, moderation events and audit data inaccessible to direct clients. Public reads require PUBLISHED status under the existing product review path; direct public writes and client aggregate writes remain denied. Seven review-list composite indexes were added for the supported filter combinations. Storage Rules and customer review media remain unchanged.

Web Admin adds a scoped Reviews navigation item, protected list/detail routes, strict Zod DTOs, bounded filters/pagination, trusted action buttons and confirmation reasons. The feature exports only its two route pages. TanStack Query keys bind project, actor and grant. The feature-specific 20-entry local journal stores only project/actor/grant plus exact operation coordinates and reason code. Submission writes the journal first, restored entries reconcile only, and uncertain operations never receive a replacement identity automatically. Exact in-session retry is explicit. Unresolved entries can consume all 20 slots indefinitely and then block new moderation; assisted recovery is required. The global backend audit ID collision check still applies across Admin features.

Android product detail now fetches at most 25 PUBLISHED review documents through its actual product repository path. It maps verified labels only from trusted-shaped projections, keeps legacy display identities distinct and displays the separate verified aggregate when present. Its existing own-review callable flow continues to report current moderation status. The bounded detail fetch has no page-two UI yet; broader review pagination and authenticated device acceptance remain C7.8 gates. The C7.6 order screen still makes up to 50 eligibility callables, each revalidating a bounded order; batch optimization and measured read cost remain C7.8 tasks.

## Source inventory and release safety

The reviewed local C7 source contains **87 Functions exports: 85 callables, one existing Firestore trigger and one existing scheduled metric processor; 48 composite indexes, five field overrides and one TTL override**. Four new exports are the review callables above; seven new indexes support review list filters. The C7 source manifest records exact identities, endpoint configuration, source hashes and the new list secret binding. C5/C6 baseline manifests and deployment workflows remain unchanged. Both older guards reject the current C7 inventory as intended. The incomplete C7 deployment workflows remain fail closed; source validation is not release authorization.

## Verification record

| Check | Result |
| --- | --- |
| Functions `npm run check` | exit 0 |
| Functions `npm test` | exit 0; 122 passed, zero failed/skipped |
| Guarded `node functions/admin/orders/run-order-callable-emulator.js --reviews`, process-only JBR | final isolated rerun exit 0; actual Auth/Firestore/Functions C7.6 and C7.7 calls plus Web SDK list/detail/reject/reconcile, concurrency, corrupt aggregate rollback and grant revocation; no external Secret Manager lookup |
| `node deployment-toolchain/scripts/c7-artifact.mjs` | exit 0; exact 87/48/5/1 source inventory |
| C7 source/live guard tests | exit 0; 7 passed |
| C5 and C6 source guards against current C7 tree | exit 1 as expected: inventory drift rejected |
| Android `:app:testStagingUnitTest :app:assembleStaging :app:lintStaging --offline --console=plain`, process-only JBR | exit 0; 38 unit tests, zero failed/skipped; staging build and lint passed |
| Firestore/Storage Rules `npm test` with process-only JBR and isolated CLI configuration | exit 0; 49 tests passed, zero failed/skipped; Firebase CLI shutdown completed |
| Web `npm run build` | exit 0; bundle-size warning only |
| Web `npm run typecheck`, `npm run lint`, `npm run format`, `npm run build` | exit 0 each; bundle-size warning only |
| Web final `npm test -- --no-file-parallelism --reporter=dot` | exit 0; 367 passed, three emulator-only skips, zero failed across 56 files |
| Guarded `node functions/admin/orders/run-order-callable-emulator.js --resolution` | first startup attempt exit 1 before assertions; isolated local rerun exit 0 for C7.5 return/cancellation regression, no Secret Manager lookup |
| Guarded `node functions/admin/orders/run-order-callable-emulator.js --metric` | exit 0; C7.2.5 metric smoke passed; no Secret Manager lookup |
| `git diff --check` in both repositories | exit 0; backend emitted only LF-to-CRLF notices |

The guarded emulator covered approved projection/privacy, exact replay, stale revision, global collision, hiding, active return rejection and later return suspension. A corrupted projection blocks hiding and leaves the private revision/operation unchanged. The final guarded review run also exercises competing approval/rejection, duplicate approval and concurrent hiding. Unit coverage checks terminal transitions, reason validation, integer aggregates and signed cursor binding. The Web contract tests cover strict allowlists and journal actor/grant/capacity isolation. The actual Web SDK test exercised a live emulator-backed read and mutation, not an authenticated browser visual session. These checks do not prove every requested corruption, recovery or legacy-data scenario; untested scenarios are listed below rather than marked passed.

## Changed-file inventory

Backend/Android: `functions/admin/reviews/{review-policy.js,review-service.js,review-return.js,review-policy.test.js}`, `functions/index.js`, `functions/package.json`, `functions/customer/reviews/review-emulator-test.js`, `functions/admin/orders/order-resolution.js`, `functions/admin/catalog/catalog-lifecycle.js`, `firestore.rules`, `firestore.indexes.json`, `firebase-tests/tests/firestore.rules.test.mjs`, `deployment-toolchain/c7-source-manifest.json`, `deployment-toolchain/scripts/{c7-artifact.mjs,c7-artifact.test.mjs,c7-live-artifact.mjs,c7-live-artifact.test.mjs}`, Android `ProductResponse.kt`, `ReviewResponse.kt`, `ProductRepository.kt`, `PublicReviewMapper.kt`, `ProductDetailFragment.kt`, `PublicReviewMapperTest.kt`, this report and the three status documents.

Web Admin: `src/features/reviews/{index.ts,schemas/reviews.schema.ts,services/reviews.service.ts,hooks/useReviews.ts,utils/review-journal.ts,pages/ReviewsPage.tsx,pages/ReviewDetailPage.tsx,tests/reviews-contract.test.ts,tests/reviews-web-emulator.test.ts}`, `src/config/navigation.ts`, `src/routes/AuthorizationGate.tsx` and the three status documents. No unrelated owner file was edited.

## Open verification and C7.8 handover

The first Rules run failed before Firestore assertions because a newly added test had an extra closing parenthesis. The syntax was corrected; the isolated rerun passed all 49 Rules tests and exited 0. A guarded Web SDK run timed out at Vitest's default five-second limit under parallel local verification; its dedicated timeout was raised to 30 seconds and the final guarded run passed. One C7.5 resolution attempt exited during emulator startup, before assertions; its isolated rerun passed. One final review attempt likewise failed during Functions startup with a header timeout; the isolated rerun passed the expanded assertions. The final review run proves corrupt verified aggregate approval rolls back without a projection, contribution or operation result, and a revoked grant denies listing. The automated suite does not yet demonstrate a disabled administrator identity, complete historical legacy reconciliation, or authenticated browser component interaction. Legacy baseline reconciliation was deliberately not run because exact source evidence is not established; the separated verified aggregate remains the safe contract. Higher-load performance, review list pagination beyond 25 on Android, authenticated browser and device acceptance, hosted Node 22 CI and full network egress isolation remain unverified. Local verification used JBR OpenJDK 21.0.10 and host Node 24.15.0.

C7.8 still owns staging old-writer barrier, trusted attestations, live artifact validation, Functions deployment phase, metric initialization/reconciliation/certification, reviewed index/Rules/secret rollout, consolidated browser/device/security/performance acceptance and explicit owner staging approval. Neither C7.7 local source validation nor this report authorizes deployment.

Recommendation: accept C7.7 as a locally implemented and locally verified functional milestone for owner review, while retaining the named untested cases as explicit C7.8 acceptance gates. No staging or production claim is made.

Recommended later commits, only with owner authorization: backend `feat(c7.7): add trusted review moderation and verified rating projections`; Web `feat(c7.7): add protected review moderation and recovery`.
