# C7.5 cancellation, returns and simulated refunds — local implementation

## Scope and status

The owner approved the versioned cancellation delta architecture after the original blocked preflight. C7.5 is implemented locally across the trusted Functions backend, Web Admin and Android. This report records local verification only. C7.8 retains authenticated manual browser and device acceptance, hosted Node 22 CI, metric migration, release infrastructure and staging deployment. No live Firebase resource, payment gateway or deployment workflow was accessed.

The current local branches and HEADs are backend `codex/trennex-development` at `632b34e19d45e748d5532a5c1f47ae7f0f14cbf0` and Web `codex/trennex-admin-development` at `60d7c09a92e4d50647839c9cfe2e63762d343585`. C7.5 commits appeared in both repositories while this work was in progress; no Git mutation was run by this assistant. Six unrelated backend `.idea` XML files remain untracked and untouched.

## Trusted lifecycle and business policy

| Current state | Action and actor | Result | Business effect |
| --- | --- | --- | --- |
| CONFIRMED or PACKED | CANCEL_ORDER, owner or scoped Admin | CANCELLED, terminal | Atomically restore purchased quantities, append event, register cancellation delta and durable result; Admin action also records audit evidence |
| DELIVERED within recognized item return window | REQUEST_RETURN, owner | REQUESTED | Event and durable result; stock unchanged |
| REQUESTED | APPROVE_RETURN or REJECT_RETURN, scoped Admin | APPROVED or REJECTED | Event, audit and durable result; rejection is terminal; stock unchanged |
| APPROVED | CONFIRM_RETURN, scoped Admin | RECEIVED | Event, audit and durable result; stock restored only for RESTOCKABLE disposition |

All operations validate current ownership or exact Admin orders grant, order revision, bounded event history, purchased item snapshots and exact operation identity. Reasons and disposition are finite codes, included in canonical request hashes. Replays return the committed result; conflicting operation identities fail closed. Direct client business writes remain denied. Admin audit and operation result collections are private. The trusted detail validity gate is also applied to cancellation/return mutations; malformed orders expose no customer resolution actions.

Cancellation is unavailable after shipment. The full-order return window is the minimum recognized `N-day return` policy across purchased items, at most 30 days. Unknown policy text fails closed. A rejected request cannot be resubmitted. The original coupon redemption stays consumed and all original prices, discounts and purchased items stay immutable. Missing or inactive product, variant or inventory targets block restoration. Physical receipt marked NON_RESTOCKABLE never increases sellable stock.

The simulated refund record has a deterministic order identity, server-derived eligible minor amount, INR currency, trusted event/time and zero processed amount. Unpaid COD cancellation is NOT_APPLICABLE_UNPAID_COD. Delivered returns without trusted collection evidence are UNAVAILABLE_COLLECTION_UNVERIFIED. Neither state claims an actual refund, payment collection or financial settlement. There is no real refund execution or separate financial processing action.

The event history is limited to eight transitions and read with a nine-document bound. Sequence, type and final status/return state must agree; malformed, missing or excess events fail closed. The new return-state list index is the only added composite index.

## Versioned metric contract

Checkout placement remains the immutable v1 contribution `orderMetricContributions/{orderId}`, with its original digest, placement day and payable value. Cancellation creates one deterministic `cnl_<SHA-256(orderId) prefix>` contribution in the same issuer lane, schema v2/type CANCELLATION. It stores the original placement digest, timestamp, value and currency plus a separate actual cancellation timestamp. The delta and issuer position commit in the same Firestore transaction as the order cancellation, inventory movements, event, operation result and Admin audit where applicable. If registration fails, the transaction fails.

The processor validates the delta digest and corresponding immutable placement evidence and requires that generation's placement receipt before applying the delta. It writes the v2 cancellation receipt, all-time/day shards and applied ledger atomically; duplicate or concurrent deliveries are logical no-ops. The original placement day remains the dashboard cohort even when cancellation occurs after UTC midnight. Placement counts and values never change during cancellation; cancellation counts and values rise once, making non-cancelled values fall by derivation. Pending issuer positions prevent a false current verified certificate.

Historical scanning registers an already-cancelled order as a single v1 cancelled baseline when it has no placement contribution. An existing uncancelled placement requires a matching v2 delta if the order is now cancelled. A baseline and delta together are rejected. Existing immutable v1 contributions and receipts are not rewritten. Reconciliation compares placement and cancellation evidence independently, validates lane coverage and totals without depending on document ID order, and candidate generation activation requires complete scan, processed positions, reconciliation and a matching certificate. Interrupted scans retain durable checkpoints. Live C6-to-C7 migration and staging metric operator acceptance remain C7.8 work.

## Verification

| Check | Local result |
| --- | --- |
| Functions `npm run check`; `npm test` | Exit 0; 115 passed, 0 failed |
| Guarded `demo-trennex` resolution emulator | Exit 0 after latest correction; real five C7.5 callables, replay, ownership, inventory, metric processing, reconciliation and candidate activation passed; no Secret Manager lookup observed |
| C7.5 resolution and metric cases in emulator | Placement then delta, replay and different operation ID, pending certificate, UTC day, invalid digest, missing placement, pre-receipt delta, concurrent processing, receipt mismatch, failed inventory/registration rollback, already-cancelled historical baseline, cancellation during initialization, missing/duplicate cancellation reconciliation, candidate rebuild and unsafe activation passed. Return approval, rejection, non-restockable receipt and exactly-once restockable receipt also passed |
| Existing metric smoke, recovery and checkpoint emulators | `--metric`, `--recovery-initialization`, `--recovery-processor`, `--recovery-certificate` and `--checkpoint` each exited 0 with no Secret Manager lookup |
| Firestore Rules emulator | Exit 0; 47 passed, 0 failed (private result paths included) |
| Web full unit/component suite | 363 passed, 2 emulator-only skipped, 0 failed before final emulator-only test update |
| Web `typecheck`, `lint`, `format`, `build` | Exit 0 after source and status-document updates |
| Android staging unit tests | Exit 0; 32 passed, 0 failed, 0 skipped in JUnit XML |
| Android staging build and lint | Exit 0; APK assembled and lint report produced after final actor-isolation fix |
| C7 source guard | Exit 0: 79 exports (77 callables, one trigger, one scheduler), 41 composites, five field overrides, one TTL; exact endpoint, schedule and secret bindings validated |
| C6 guard | Rejects C7 source as intended; no deployment authorization |
| Actual Web SDK to emulator | Exit 0; authorized and revoked-grant runs each passed one applicable case, including new cancellation/reconciliation and strict list/detail service responses; no Secret Manager lookup observed |

Exact verification commands: `npm run check` and `npm test` in `functions`; `npm test` in `firebase-tests` using isolated local CLI configuration; `node functions/admin/orders/run-order-callable-emulator.js --resolution`, `--web-orders`, `--metric`, `--recovery-initialization`, `--recovery-processor`, `--recovery-certificate` and `--checkpoint` from the backend root with process-only Android Studio JBR 21; `node deployment-toolchain/scripts/c7-artifact.mjs --record-for-review`, `node deployment-toolchain/scripts/c7-artifact.mjs`, `node --test deployment-toolchain/scripts/c7-artifact.test.mjs deployment-toolchain/scripts/c7-live-artifact.test.mjs`; Web `npm test -- --no-file-parallelism --reporter=dot`, `npm run typecheck`, `npm run lint`, `npm run format`, `npm run build`; Android `.\\gradlew.bat :app:testStagingUnitTest :app:assembleStaging :app:lintStaging --offline --console=plain`; `git diff --check` in both repositories. All listed validation commands exited 0. The deliberate bare C6 guard run exited 1 because it rejects the C7 index inventory; its negative regression test passed.

The backend source guard remains distinct from deployment authorization. No C7 staging workflow was executed. The old C5/C6 baseline and deployment restrictions remain in place.

The focused emulator suite initially caught a stale-revision expectation in its negative fixture and then a fixed stock-count expectation after adding the during-initialization cancellation. Both fixtures were corrected to assert the intended business behavior; the final runs exited 0. Review also found and corrected a trusted detail validity gap for malformed delivered orders, plus an Android sign-out race in the customer action path. No unresolved functional failure remains in the local checks above.

## Changed file inventory

Backend and Android: `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`, this report; `app/src/main/java/com/example/trennex/repository/user/UserRepository.kt`, `app/src/main/java/com/example/trennex/ui/profile/OrderDetailsFragment.kt`, `app/src/main/java/com/example/trennex/ui/profile/model/OrderTracking.kt`, new `OrderResolutionJournal.kt`, `app/src/main/java/com/example/trennex/viewmodel/order/OrderTrackingViewModel.kt`, `app/src/main/res/layout/fragment_order_details.xml`, `app/src/main/res/values/strings.xml`, `app/src/test/java/com/example/trennex/ui/profile/OrderTrackingContractTest.kt`; `deployment-toolchain/c7-source-manifest.json`, `scripts/c7-artifact.mjs`, `scripts/c7-artifact.test.mjs`, `scripts/c7-live-artifact.mjs`, `scripts/c7-live-artifact.test.mjs`; `firebase-tests/tests/firestore.rules.test.mjs`, `firestore.indexes.json`, `firestore.rules`; `functions/admin/dashboard/order-metrics/metric-initialization.js`, `metric-policy.js`, `metric-policy.test.js`, `metric-processor.js`, `metric-reconciliation.js`, `metric-registration.js`; `functions/admin/orders/order-callable-integration-test.js`, `order-callables.js`, `order-cursor.js`, `order-integration-test.js`, `order-lifecycle.js`, `order-mutation-integration-test.js`, `order-recovery.js`, `order-repository.js`, new `order-resolution-integration-test.js`, new `order-resolution.js`, new `order-resolution.test.js`, `order-validation.js`, `order-validation.test.js`, `run-order-callable-emulator.js`, `web-order-service-emulator-test.js`, `functions/index.js`, `functions/package.json`.

Web Admin: `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`; `src/features/orders/context/OrderOperationProvider.tsx`, `order-operation-context.ts`; `pages/OrderDetailPage.tsx`, `pages/OrdersPage.tsx`; `schemas/orders.schema.ts`; `services/orders.service.ts`; `tests/orders-contract.test.ts`, `tests/orders-web-emulator.test.ts`; `utils/order-attempt.ts`, `utils/order-recovery-journal.ts`, `utils/order-view.ts`.

## Open gates

Authenticated manual UI/device testing, hosted Node 22 CI, real scheduled delivery, higher-load processor measurements, C6 writer barrier and attestation, historical staging migration, complete live validation and owner-approved staging deployment remain C7.8 gates. Local Node 24 ran Functions emulation. C7.6 has not begun.

## Local closure recommendation

Recommend C7.5 local technical closure for owner review, with the C7.8 acceptance and release gates still open. At final review the backend working tree has six modified follow-up files: this report, `PLAN.md`, `DEVELOPMENT_STATUS.md`, `app/src/main/java/com/example/trennex/viewmodel/order/OrderTrackingViewModel.kt`, `deployment-toolchain/c7-source-manifest.json` and `functions/admin/orders/order-resolution-integration-test.js`, plus the six unrelated untracked `.idea` XML files. Web has two modified follow-up files: `PLAN.md` and `DEVELOPMENT_STATUS.md`. `git diff --check` and the committed C7.5 range diff checks exited 0 in both repositories; Web `npm run format` exited 0 after its final documentation edit. Suggested later commit message, only if the owner authorizes Git operations: `test(c7.5): finish resolution recovery and local verification`.
