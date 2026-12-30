# C7.8 owner acceptance checklist — pending

## Current staging metadata continuation

Read-only gcloud verification now confirms the exact historical C6 68-Function/36-READY-index/five-override/one-TTL baseline, public `createorder` service, 100% traffic on `createorder-00012-ven`, zero Scheduler jobs and no cursor secret. Both APIs are enabled. Rules release metadata returned HTTP 403. This is **not** acceptance of old-writer drain, C7 deployment provenance, metrics migration, review reconciliation or checkout reopening. The C7 source manifest was corrected for three committed emulator fixtures, and local guard/tests pass; this does not authorize deployment. See the preflight report and blocked runbook. All staging mutation and owner UI acceptance rows remain **Not tested**.

## Historical first preflight attempt

The owner authorized metadata-only staging investigation, but an approved short-lived identity was not established locally. No staging API request was made; all deployed-state and old-writer drain gates remain **Not tested**. See `C7_8_READ_ONLY_STAGING_PREFLIGHT.md`. The December 29 table below is a historical local checkpoint, not staging acceptance. The attestation/migration dependency identified in the new preflight also blocks release until a trusted pre-rollout barrier can remain verifiable after C7 rollout.

## Latest local checkpoint, 2026-12-29

| Gate | Current evidence | Release decision |
| --- | --- | --- |
| Global verified-review inventory | Bounded global checkpoint, 16-shard writer fence, 2-product/81-record pagination and interruption fixture passed in `demo-trennex`; malformed, orphan and legacy evidence rejected | Local technical pass only; no staging certification |
| Live evidence collector | Authenticated, allowlisted GET collector and C6 writer preflight adapter have mocked tests; no staging call performed | Missing reviewed-SHA artifact provenance and effective inherited IAM proof |
| Old C6 writer barrier | Route-inspection unit tests passed; controller rejects metadata and timeout as drain evidence | **Blocked:** no authoritative old-invocation/transaction drain proof |
| Barrier/release attestations | Version-2 validators reject wrong project/SHA/run/revision/digest, stale and incomplete records; barrier producer is fail-closed pending independent proof | Neither live attestation produced; release producer and activation remain blocked |
| C7 workflow | Exact master SHA and staging project checks added; both live jobs remain `if: false` | No Functions rollout or staging migration authorized |
| Automated regressions | Functions 131/131, Rules 49/49, C5/C6/C7 guard tests 32/32, Web 370 passed/4 skipped, Android 40 unit tests plus builds/lint; guarded review, gate-closure race, metric overlap/81-item backlog, metric recovery and 6-checkout load passed | Hosted Node 22, device/browser acceptance, staging and large-scale load untested |

Do not convert any release-gate row below to **Pass** from the historical local results. The subsequent read-only staging checks verified C6 metadata but not old-writer drain, Rules release identity, artifact provenance or effective ancestor IAM. They grant no mutation, deployment or secret-value access. The old-writer drain guarantee may require a new migration design.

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
| Owner approval for Git changes, read-only preflight and staging mutations | Not tested | Read-only metadata preflight approved but blocked on identity; Git changes and staging mutations require separate explicit approvals |
| Staging rollout, metric migration and certification | Not tested | Durable operation/checkpoint and coverage records |
| Staging Android/Web acceptance and Scheduler delivery | Not tested | Owner screenshots, call traces and monitoring results |
| Final C7 acceptance | Not tested | Owner sign-off after every required gate passes |

Do not mark C7 complete from the current local results. Preserve unresolved journal entries and synthetic test evidence until the owner reviews them.

## Continuation evidence and remaining owner actions

Automated local verification now includes the normal Web SDK service call path, actual synthetic browser sign-in, a 26-review checkpointed reconciliation fixture and a 50-item repeated-product return transaction with poisoned rollback. These are technical checks, not acceptance of the user journeys above. Android `assembleDemo` passed with emulator flags and a distinct `.demo` package; `adb devices` showed no connected device or AVD. The owner should test on an AVD or a deliberately configured local device, then record screenshots and observed order/review IDs for each row. Do not use the primary staging app for demo credentials.

The guarded review callable suite also passed the approval-versus-return race, and remote metric checkpoint recovery passed restart, pointer-version, chunk-corruption and size-limit checks locally. A `STARTED` metric operator action that throws now remains `UNCONFIRMED`; it requires evidence-based assisted recovery and must not be retried with a new identity simply because the UI or workflow saw an error. These automated results do not complete the manual recovery row above.

The old C6 writer barrier, staging global review coverage, deployed-artifact provenance, effective ancestor IAM evidence, trusted attestations, enabled Functions workflow, Node 22 hosted CI and staging migration are **open release blockers**. No release-gate row should be marked Pass on the basis of the local emulator or metadata evidence. Rules release metadata also requires an authorized read path after HTTP 403. Read-only checks are not approval for deployment or IAM changes.
