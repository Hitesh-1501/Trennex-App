# C7.8 owner acceptance checklist — pending

Use **Pass / Fail / Not tested** for each line and attach a screenshot, timestamp, fixture ID and observed result. Automated local evidence is recorded in `C7_8_FINAL_INTEGRATION_AND_VERIFICATION.md`; no browser/device or staging line below is implicitly passed by that evidence.

## Local setup

1. Use the `demo-trennex` Emulator Suite only. In a PowerShell process set `$env:JAVA_HOME='D:\Android\Android Studio\jbr'` and `$env:Path="$env:JAVA_HOME\bin;$env:Path"`.
2. Confirm `functions/.secret.local` exists with an ephemeral local `ORDER_CURSOR_HMAC_KEY`, is Git ignored and is never printed or committed. The guarded runner refuses a missing or tracked file. Use synthetic accounts only.
3. Start local Auth, Firestore, Functions and Storage emulators using the repository's guarded scripts and documented emulator configuration. The usual local Functions host is `127.0.0.1:5001`; read the actual startup output for other ports. Do not point the normal staging Web build at the demo emulators by assumption.
4. The normal Web Admin now has a reviewed local-only demo mode: `npm run dev:emulator` at `http://127.0.0.1:5173/login`. Require the visible `LOCAL EMULATOR` label and exact `demo-trennex` fixture before signing in. `demo-admin@example.test` and `demo-customer@example.test` use the fixture's local password `demo-local-password-123`. The synthetic grant includes `orders` and `reviews`. This is separate from the staging `.env.local` mode. Browser sign-in and empty protected Dashboard/Orders/Reviews routes were observed locally; the substantive owner workflows below remain untested.
5. Use synthetic active products, approved media and stock, a synthetic customer, one synthetic scoped Admin, and known COD orders. Create distinct fixtures for confirmed, shipped, delivered, cancelled and returned states. Use emulator reset/import only on local synthetic data; never delete live data.

## Customer and Android behavior

| Check | Expected result | Status | Evidence |
| --- | --- | --- | --- |
| Checkout with available inventory | One CONFIRMED order, one request identity, stock deducted once | Not tested | |
| Order history and detail | Purchased item/price snapshots remain stable | Not tested | |
| Packing, simulated shipment, transit, out for delivery, delivery | Canonical status and timeline match Admin; simulated reference is labelled simulated | Not tested | |
| Cancellation before shipping | Eligible order cancels once; stock restores once; coupon history remains | Not tested | |
| Cancellation after shipping | Trusted backend rejects it | Not tested | |
| Return request, approval, physical receipt | Correct windows, disposition and stock effects; no unproven cash refund claim | Not tested | |
| Review eligibility for delivered order | One bounded order-level callable covers up to 50 items; no cross-account data | Not tested | |
| Customer review submission | One PENDING private review per purchased item; ambiguous result uses original operation ID | Not tested | |
| Public review pagination | Only PUBLISHED reviews, verified label only for trusted projection, load more/retry/end state, no duplicates | Not tested | |
| Product and account switching during page load | Late response cannot populate the new context | Not tested | |
| Rating display | Verified-only aggregate clearly distinguished from legacy ratings | Not tested | |

## Web Admin and backend behavior

| Check | Expected result | Status | Evidence |
| --- | --- | --- | --- |
| Orders list/filter/detail | Scoped list and detail match backend; legacy nullable fields remain safe | Not tested | |
| Packing and shipment actions | Confirmation, revision and exact operation recovery; no duplicate effects | Not tested | |
| Cancellation and return actions | Correct reason, disposition, event order and simulated refund display | Not tested | |
| Reviews list/detail and approval | Exact `reviews` scope, safe public projection and verified rating increment | Not tested | |
| Review rejection/hiding | No public pending/rejected/hidden projection; verified aggregate decrements once on hide | Not tested | |
| Return after approved review | Review suspension and aggregate removal commit with the return | Not tested | |
| Dashboard | Placement and cancellation metrics show current/as-of/pending/incomplete states honestly; no fabricated revenue | Not tested | |
| Recovery journal | Reload, account switch, grant change, multi-tab, capacity and UNCONFIRMED fail closed | Not tested | |
| Security | Unauthenticated, disabled/revoked, wrong-scope and cross-account attempts fail; direct private Firestore and Storage access denied | Not tested | |
| Responsive and keyboard access | Narrow/wide Orders and Reviews layouts, focus order, dialog spacing and keyboard actions work | Not tested | |

## Release gates

| Gate | Status | Required evidence |
| --- | --- | --- |
| C7.8 complete local implementation and aggregate reconciliation | Not tested | Reviewed source and passing local tests |
| Verified old C6 writer barrier and drain | Not tested | Platform endpoint/IAM/revision and in-flight evidence |
| Trusted attestations and independent after-deployment collector | Not tested | Signed/release-bound verified evidence |
| Hosted Node 22 CI on exact master SHA | Not tested | GitHub Actions run IDs and checked SHA |
| Owner approval for Git changes, read-only preflight and staging mutations | Not tested | Separate explicit approvals |
| Staging rollout, metric migration and certification | Not tested | Durable operation/checkpoint and coverage records |
| Staging Android/Web acceptance and Scheduler delivery | Not tested | Owner screenshots, call traces and monitoring results |
| Final C7 acceptance | Not tested | Owner sign-off after every required gate passes |

Do not mark C7 complete from the current local results. Preserve unresolved journal entries and synthetic test evidence until the owner reviews them.

## Continuation evidence and remaining owner actions

Automated local verification now includes the normal Web SDK service call path, actual synthetic browser sign-in, a 26-review checkpointed reconciliation fixture and a 50-item repeated-product return transaction with poisoned rollback. These are technical checks, not acceptance of the user journeys above. Android `assembleDemo` passed with emulator flags and a distinct `.demo` package; `adb devices` showed no connected device or AVD. The owner should test on an AVD or a deliberately configured local device, then record screenshots and observed order/review IDs for each row. Do not use the primary staging app for demo credentials.

The guarded review callable suite also passed the approval-versus-return race, and remote metric checkpoint recovery passed restart, pointer-version, chunk-corruption and size-limit checks locally. A `STARTED` metric operator action that throws now remains `UNCONFIRMED`; it requires evidence-based assisted recovery and must not be retried with a new identity simply because the UI or workflow saw an error. These automated results do not complete the manual recovery row above.

The old C6 writer barrier, global review evidence coverage, independently sourced post-deployment artifact collector, trusted attestations, enabled Functions workflow, Node 22 hosted CI and staging migration are **open release blockers**. No release-gate row should be marked Pass on the basis of the local emulator evidence. The next proposed approval is narrowly scoped read-only staging preflight, after owner review of the local report; it is not approval for deployment or IAM changes.
