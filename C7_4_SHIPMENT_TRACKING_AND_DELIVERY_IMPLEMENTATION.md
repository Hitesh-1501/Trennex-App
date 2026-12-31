# C7.4 — Shipment, tracking and delivery: local implementation

## Scope and repository state

This is a local implementation checkpoint, not staging acceptance. Backend/Android: `codex/trennex-development` at `7313d14b0b440219497cf4b20d847a2649fec67a`. Web Admin: `codex/trennex-admin-development` at `b983b8da9c6fd7c2ef0d71b7b9cdbfdfb03dc7b0`. Neither HEAD changed. The six pre-existing untracked backend `.idea` XML files were untouched. The Web `DEVELOPMENT_STATUS.md` had a pre-existing local staging-readiness addition; C7.4 notes were prepended without removing it. The C7 staging admission/operator infrastructure is committed at the backend baseline; its workflow jobs remain disabled.

## Lifecycle and trusted contracts

| Before | Action | After | Event summary |
| --- | --- | --- | --- |
| CONFIRMED | MARK_PACKED | PACKED | ORDER_PACKED |
| PACKED | MARK_SHIPPED | SHIPPED | ORDER_SHIPPED |
| SHIPPED | MARK_IN_TRANSIT | IN_TRANSIT | ORDER_IN_TRANSIT |
| IN_TRANSIT | MARK_OUT_FOR_DELIVERY | OUT_FOR_DELIVERY | ORDER_OUT_FOR_DELIVERY |
| OUT_FOR_DELIVERY | MARK_DELIVERED | DELIVERED | ORDER_DELIVERED |

The existing `transitionAdminOrder` request remains `{orderId, action, expectedRevision, operationId}`. Its response remains `{schemaVersion:1,result:{orderId,revision,status,eventId}}`; `reconcileAdminOrderOperation` returns the same committed result or UNCONFIRMED. The existing list, detail and events callables keep their versioned envelopes, signed cursors and 25-record page cap. The detail projection adds optional `shipment` only for valid progressed orders. The `allowedActions` array is advisory; the transaction is authoritative.

The backend centralizes the progression in `order-lifecycle.js`. Transactional mutation checks current grant, exact `orders` scope, actor, revision, order eligibility, bounded immutable event history and operation identity. It changes status and revision once and atomically creates the event, audit and durable result. It rejects skipped, backward, repeated and post-delivery actions. Existing MARK_PACKED result and audit shapes remain unchanged. Exact operation replay returns the committed result. Mismatched actor, grant, hash, action, target or result fails closed. The recorded event check reads at most six documents by ID and verifies all expected sequences, preventing malformed events that lack a `sequence` field from escaping an ordered query.

## Shipment, events, security and metrics

On MARK_SHIPPED the trusted transaction creates `shipment:{schemaVersion:1,simulated:true,reference:SIM-<16 uppercase hex>,status:SHIPPED,dispatchedAt:<server timestamp>,deliveredAt:null}`. Later transitions update its status; delivery sets server-owned `deliveredAt`. The reference is deterministic from the order ID and is **simulated**, not a carrier reference. No location is generated. Events remain in `orders/{orderId}/events` with `{schemaVersion:1,orderId,sequence,type,summaryCode,occurredAt}`. Public projections expose only these safe fields and the shipment summary. Legacy orders with absent or inconsistent shipment data remain readable, with no invented history and no unsafe action.

Existing Firestore Rules already allow the order owner to read their own order and events and deny direct client lifecycle and event writes. Admin uses scoped callables. Audit, recovery, admission and metric records remain private. No Rules or indexes changed. The Functions inventory remains 74 exports (72 callable, one existing trigger, one scheduled processor); indexes remain 40 composite, five field overrides, one TTL. The reviewed C7 source manifest hashes were updated for changed backend files only. C5/C6 manifests and workflows were not changed; the C7 staging workflow jobs remain fail closed.

Shipment and delivery transitions do not write `placedAt`, prices, payment, purchased items, inventory, coupon redemption or metric contribution data. Recent-order dashboard status allowlists and historical initialization allowlists now recognize IN_TRANSIT. Placement totals remain tied to checkout; delivery does not imply settlement or collected revenue.

## Web Admin and Android

Web Orders strict Zod contracts accept the six supported statuses, five actions, five corresponding events and the optional validated simulated shipment. List filters, labels, badges, order detail, confirmation and timeline use these values. The detail page renders only the action supplied by the trusted detail response, compares the displayed order/revision before submission and has a synchronous confirmation guard. The existing provider persists the exact operation identity before mutation, blocks storage failures, permits explicit exact retry only for eligible in-memory attempts, reconciles uncertain results, verifies the action's committed status, and refreshes authoritative detail, list and events. The v1 journal key and schema remain; existing MARK_PACKED entries are still accepted. Actor/grant isolation and separate read error messages remain. The backend rechecks the current revision and grant inside the mutation transaction.

Android's existing order detail now reads the signed-in owner's order and a server-backed, sequence-ordered page of at most 25 events. It shows a simulated reference only when validated, current status, recorded event timestamps, loading, empty, error/retry and legacy fallback. Authentication changes clear and reload tracking; the repository checks UID before and after reads in addition to Firestore Rules. The prior fabricated “Order is on the way” toast was removed. No Android lifecycle write was added. The screen currently shows the newest 25 events; this lifecycle produces at most five.

## Verification

All commands were local; Firebase runners used `demo-trennex`, a process-only Android Studio JBR at `D:\Android\Android Studio\jbr`, and an ignored local emulator secret override. No Secret Manager lookup appeared in guarded runner output.

| Command/check | Result |
| --- | --- |
| `cd functions; npm run check; npm test` | exit 0; 111 passed, 0 failed/skipped |
| `node functions/admin/orders/run-order-callable-emulator.js --mutations` | exit 0; full lifecycle, replay, malformed history, concurrent packing and shipping, stale revision, audit/atomicity and immutable order value checks passed |
| `node functions/admin/orders/run-order-callable-emulator.js` | exit 0; five-callable Auth/Firestore/Functions integration passed |
| `node functions/admin/orders/run-order-callable-emulator.js --web-orders` | exit 0; actual Web SDK service/Zod test passed across shipment through delivery; one authorized and one revoked-grant test executed in separate phases |
| `cd firebase-tests; npm test` with isolated local CLI config | exit 0; 47 passed, 0 failed/skipped across Firestore and Storage; own-order reads and direct-write denial covered |
| `node deployment-toolchain/scripts/c7-artifact.mjs` | exit 0; exact reviewed inventory passed; no deployment authorization |
| C7 artifact/live/operator test files | exit 0; 10 passed, 0 failed/skipped; includes C6 deployment lockout and disabled C7 workflow jobs |
| Web `npm test -- --no-file-parallelism --reporter=dot` | final exit 0; 360 passed, 2 emulator-only skipped, 0 failed across 54 files |
| Web `npm run typecheck`, `npm run lint`, `npm run format`, `npm run build` | each exit 0 |
| Android `:app:compileStagingKotlin`, `:app:testStagingUnitTest` | exit 0; 31 unit tests passed, 0 failed/skipped |
| Android `:app:testStagingUnitTest :app:assembleStaging :app:lintStaging --offline` | final exit 0; 31 unit tests passed; lint 0 errors, 1139 project-wide warnings |
| `git diff --check` in both repositories | exit 0 |

The combined historical C5/C6/C7 toolchain test invocation returned exit 1: 16 passed and two historical C5/C6 source-shape tests failed because they expect 36 composites while the reviewed C7 source has 40. C7-only guards passed separately. The C5/C6 deployment protections were not weakened. An initial Rules run passed its 28 assertions but the Firebase CLI exited during a local update-config check; rerunning with isolated CLI config exited 0. Hosted Node 22, authenticated browser/device acceptance and production-scale load are pending C7.8.

## Changed-file inventory

Backend/Android modified: `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`, `app/src/main/java/com/example/trennex/repository/user/UserRepository.kt`, `app/src/main/java/com/example/trennex/ui/profile/OrderDetailsFragment.kt`, `app/src/main/res/layout/fragment_order_details.xml`, `app/src/main/res/values/strings.xml`, `deployment-toolchain/c7-source-manifest.json`, `functions/admin/dashboard/dashboard-validation.js`, `functions/admin/dashboard/order-metrics/metric-initialization.js`, `functions/admin/orders/order-callable-integration-test.js`, `order-lifecycle.js`, `order-mutation-integration-test.js`, `order-recovery.js`, `order-recovery.test.js`, `order-validation.js`, `order-validation.test.js`, `run-order-callable-emulator.js`. Added: this report, `app/src/main/java/com/example/trennex/ui/profile/model/OrderTracking.kt`, `app/src/main/java/com/example/trennex/viewmodel/order/OrderTrackingViewModel.kt`, `app/src/test/java/com/example/trennex/ui/profile/OrderTrackingContractTest.kt`.

Web modified: `ARCHITECTURE.md`, `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`, `src/features/dashboard/schemas/dashboard.schema.ts`, `src/features/orders/context/OrderOperationProvider.tsx`, `order-operation-context.ts`, `src/features/orders/pages/OrderDetailPage.tsx`, `OrdersPage.tsx`, `src/features/orders/schemas/orders.schema.ts`, `src/features/orders/tests/orders-contract.test.ts`, `orders-pages.test.tsx`, `orders-web-emulator.test.ts`, `src/features/orders/utils/order-attempt.ts`, `order-recovery-journal.ts`, `order-view.ts`.

## Remaining gates and recommendation

No live staging or production environment was accessed and no commit, push, branch change or deployment occurred. C7.4 is ready for owner review as a local implementation; it is **not** staging accepted. Android tracking mapping has JVM unit coverage and the screen passes staging build/lint; loading, error, retry and account-switch presentation have not been instrumented on a device. C7.8 retains manual authenticated browser and Android device testing, hosted Node 22 CI, historical C5/C6 test debt disposition, the old-writer barrier, live attestations, Functions deployment phase, metric initialization/certification and approved staging release. C7.5–C7.7 remain unimplemented. Suggested backend commit: `feat(c7.4): add trusted simulated shipment lifecycle and Android tracking`. Suggested Web commit: `feat(c7.4): extend admin orders through delivery`.
