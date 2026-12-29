# C7.8 local integration and release readiness

## Final outstanding-blocker work, 2026-12-29

**Decision:** C7.8 is **awaiting read-only staging investigation and a provable C6 writer cutoff**. It is not locally complete or staging ready. No live Firebase call, secret-value access, deployment, workflow execution, Git history operation, or attestation write occurred. Prior checkpoint counts later in this file remain historical; the measurements in this section are the latest.

### Implementation and actual limits

- Global review reconciliation now uses a 16-shard transactional fence across trusted review submission/moderation/return and product/variant writers, a bounded 25-document page size, a durable single-run CAS checkpoint, per-product aggregate validation, and separate full scans of private reviews, collection-group public projections and verified contributions. It detects malformed, orphan and legacy records, changed fences and stale operator state. It certifies `VERIFIED_AS_OF` only after all phases. It performs no aggregate repair, legacy sum fabrication or maintenance lock on customer returns. Direct privileged writes outside these reviewed writer paths remain an operational boundary; stage certification requires restricting them and confirming collection-group query index behavior against live metadata.
- A read-only staging API collector now implements strict project/HTTPS allowlists, bounded pagination and response size/time limits, WIF/ADC token use without printing tokens, exact C6 writer baseline inventory, and C7 Functions/Run/revision/direct-IAM/Scheduler/secret-metadata/index/TTL/Rules checks. It rejects drift and wrong Scheduler target/IAM. The C7 `collect` entrypoint requires exact master SHA, project and explicit staging confirmation. It has **mocked local evidence only**. Deployed artifact provenance, inherited/effective IAM and execution drain are explicitly `UNVERIFIED`; the existing `after` guard still rejects operator JSON.
- The old-writer route controller inventories callable, Run and tag paths and **always refuses** to certify the C6 cutoff from route metadata, timeout or a manually asserted drain flag. The barrier-attestation producer reads from the fixed C6 API adapter, verifies staging workflow identity and contains a CAS/server-timestamp write path, but cannot reach that write until independent provenance and authoritative drain exist. Version-2 barrier/release validators bind project, SHA, run, gate revision, execution identity, fresh digest and validity; the admission, metric and review operators reject old schema-1 documents and require independent recollection. A trusted release-attestation producer cannot yet be activated because metric/review completion and provenance cannot be proved from current APIs. No mocked evidence can reach a live workflow because both jobs remain disabled.
- The disabled C7 workflow now checks exact master ref/SHA and staging project before credentials and includes focused source/collector/barrier/attestation tests. It still has **no executable Functions deployment phase**. Leaving it disabled prevents a partial release. C5/C6 manifests and deployment workflows were not changed. Two historical test failures were test-fixture errors: they compared the 36-index C5/C6 baseline against the current 48-index C7 tree. Their tests now use the immutable historical manifests and assert that the C6 source observer rejects C7; no guard or baseline was weakened.

### Exact local verification

| Command or check | Exit and result |
| --- | --- |
| `npm run check` then `npm test` in `functions` | 0; 131 passed, 0 failed/skipped |
| `npm test` in `firebase-tests`, `demo-trennex` | 0; 49 passed, 0 failed/skipped |
| Direct `demo-trennex` Firestore `emulators:exec` of `review-global-reconciliation-emulator-test.js` | 0; two products, restart, competing run, changed fence, malformed private, orphan public/contribution, legacy evidence and successful 81-record multi-page scan |
| Direct `demo-trennex` Firestore `emulators:exec` of `review-reconciliation-emulator-test.js` | 0; per-product reconciliation |
| Direct `demo-trennex` Firestore `emulators:exec` of `review-return-load-emulator-test.js` | 0; 50 repeated-product items, poisoned rollback, measured 1,781 ms transaction; 203 reads/writes are source estimates, not billing telemetry |
| Direct `demo-trennex` Firestore `emulators:exec` of `checkout-admission-race-emulator-test.js` | 0; a gate closure racing with a checkout-style gate-read transaction preserves commit ordering and rejects every post-closure transaction; this is gate-level, not a full callable race |
| Direct `demo-trennex` Firestore `emulators:exec` of `metric-overlap-emulator-test.js` and `metric-backlog-emulator-test.js` | 0 each; concurrent processors made one logical application/receipt; 81 synthetic contributions recovered across the 80-item run cap with contiguous watermarks |
| Guarded `run-order-callable-emulator.js --reviews`, `--load`, `--metric`, `--recovery-processor` | 0 each; review/Web SDK and approval-return race, 6/6 concurrent checkout load, metric smoke and poisoned-contribution recovery; no Secret Manager lookup observed. Load counted 531 dashboard document reads; retry count was not exposed. |
| `node deployment-toolchain/scripts/c7-artifact.mjs --record-for-review` then source guard | 0; 88 exports, 48 indexes, five field overrides and one TTL; source review only, no deployment authorization |
| Combined C5/C6/C7 source/live/collector/barrier/attestation/operator tests | 0 after historical fixture correction; 32 passed, 0 failed/skipped |
| `:app:testStagingUnitTest :app:assembleStaging :app:lintStaging :app:assembleDemo --offline --console=plain` with process-only JBR | 0; 40 unit tests, 0 failures/skips; builds and lint passed. The first sandboxed invocation could not write the existing Gradle cache lock; the authorized local rerun exited 0. |
| Web `npm run typecheck`, `npm run lint`, `npm run format`, `npm test -- --no-file-parallelism --reporter=dot`, `npm run build` | 0 each; 370 passed, 4 skipped, 0 failed; existing large-chunk build warning |
| `git diff --check` in both repositories | 0; backend line-ending notices only |

The first direct global emulator invocation completed its test but Firebase CLI exited 1 while trying to write a user config/update-check outside the workspace. A rerun with a temporary isolated `XDG_CONFIG_HOME` and `CI=1` exited 0. This was a CLI environment issue, not a failing global test. Host Node is 24; hosted Node 22 CI was not run. No Android device or manual staging browser acceptance was performed.

### Current worktree inventory

Backend branch `codex/trennex-development` at `e256c38177bea8a7295f80cc2a1f7930621d6fea`; Web branch `codex/trennex-admin-development` at `f3b4160b8c53410d79a4916eda89a876c9b96cd0`. All changes in this checkpoint are uncommitted in the backend. Web working tree is clean. Six unrelated backend `.idea/*.xml` remain untracked and untouched.

Modified backend files: `.github/workflows/{deploy-c7-staging.yml,c7-staging-metrics.yml}`, `deployment-toolchain/{package.json,package-lock.json,c7-source-manifest.json}`, `deployment-toolchain/scripts/{c5-artifact.test.mjs,c6-artifact.test.mjs,c7-staging-admission.mjs,c7-staging-metrics.mjs,c7-staging-review-reconciliation.mjs,c7-staging-review-reconciliation.test.mjs}`, `functions/{package.json,admin/catalog/product-repository.js,admin/catalog/variant-repository.js,admin/reviews/review-fence.js}`, `firestore.rules`, `firebase-tests/tests/firestore.rules.test.mjs`, and these three C7.8 reports. Added backend files: `deployment-toolchain/scripts/{c7-live-collector.mjs,c7-live-collector.test.mjs,c7-old-writer-barrier.mjs,c7-old-writer-barrier.test.mjs,c7-release-attestation.mjs,c7-release-attestation.test.mjs}`, `functions/admin/{checkout-admission-race-emulator-test.js,reviews/review-global-reconciliation.js,reviews/review-global-reconciliation.test.js,reviews/review-global-reconciliation-emulator-test.js,dashboard/order-metrics/metric-overlap-emulator-test.js,dashboard/order-metrics/metric-backlog-emulator-test.js}`. No Android or Web functional source changed in this checkpoint.

### Open release gates and exact next action

1. Obtain separate owner approval for the **read-only** C6 staging metadata preflight in the runbook. This can establish route and configuration facts; it cannot prove an old invocation has drained. No staging request was made during this checkpoint.
2. Establish an authoritative platform cutoff/drain guarantee or obtain owner approval for a new migration boundary. An intermediate gate-aware C6 release alone does not prove old ungated invocations are gone. Cloud Run may continue processing after a 504, and disabling a service URL does not close traffic-tag-only revisions. [Request timeout](https://docs.cloud.google.com/run/docs/configuring/request-timeout), [service/tag behavior](https://docs.cloud.google.com/run/docs/managing/services).
3. Add independently verifiable deployed SHA provenance and effective IAM evidence; finish trustworthy barrier/release producers, full guarded rollout and live validation. Keep both jobs disabled until reviewed. Run hosted Node 22 CI after a separately approved Git release process.
4. Extend the passed gate-level race, metric overlap/backlog and 50-item return fixtures to full callable, production-size request, sustained contention and staging collection-group index verification. The review callable suite already covers approval-versus-return and duplicate moderation races. The local six-checkout and 50-item return runs are bounded samples, not production-scale proof. Complete Android device, owner browser and staging acceptance separately.


## Current continuation decision

C7.8 is **not complete or staging ready**. The normal Web Admin now has a strict demo-only emulator mode, the Android demo variant builds with synthetic Firebase identity, and bounded verified-review reconciliation has local emulator evidence. The C6 checkout writer barrier, independently collected live evidence, trusted attestation producers, controlled Functions rollout, and full release-scale verification remain open. Both C7 staging jobs remain disabled. No live Firebase resource was accessed; no Git commit, push, fetch, pull, merge or branch switch occurred.

## Continuation implementation and measured evidence

### Normal application demo mode

The Web app's `npm run dev:emulator` selects `VITE_PREVIEW_MODE=emulator` and exact `demo-trennex` during Vite development only. Auth, Functions, Firestore where used by the app, and Storage connect to fixed loopback emulators before service requests. A wrong project, production build, App Check debug/live flag, or non-loopback browser origin fails closed; the app has no staging fallback. The existing Auth and scoped grant checks remain in force. The header and sign-in view show `LOCAL EMULATOR`. The ignored `.env.local` staging configuration is not used by this mode. `.env.emulator` contains only public synthetic identity and is deliberately Git-visible.

The synthetic fixture creates `demo-admin@example.test` and `demo-customer@example.test`, each with local-only password `demo-local-password-123`; it sets the admin's trusted synthetic grant, initializes empty metric ledgers and opens demo checkout admission. It refuses non-demo project, missing/non-loopback Auth or Firestore emulator and ambient credentials. It does not seed real orders or products. A normal in-app browser session signed in with the synthetic admin and displayed the protected dashboard's dashboard v3 verified zero totals, `/orders` empty state and `/reviews` empty state. This is browser observation on local empty fixtures, not full owner workflow acceptance. The actual Web SDK service integration for Auth, authorization, dashboard, Orders and Reviews also passed independently against demo emulators.

Android `demo` uses a public synthetic `google-services.json`, separate `.demo` application ID, local cleartext manifest, emulator flags, no staging App Check provider, and fixed host `10.0.2.2` by default. The `demoEmulatorHost` Gradle property accepts only `10.0.2.2` or `127.0.0.1`. `assembleDemo` passed and generated BuildConfig confirms both emulator flags true. No device or AVD was connected, so actual Android UI acceptance remains pending. Staging/release identities and providers were not changed.

### Verified rating reconciliation

Every trusted review submission, admin moderation and return-triggered review suspension now increments a per-product `reviewEvidenceFences/{productId}` revision in the same transaction. Return suspension does not acquire a maintenance lock or wait for the operator. The existing catalog mutation copies the product record, including verified-only aggregate fields; product `updateTime` is a second reconciliation boundary so catalog changes invalidate an in-progress scan. The new bounded operator scans at most 25 records per step across private reviews, public projections and contribution records. It verifies deterministic review identity, status, ACTIVE/REMOVED contribution state, visibility, sum/count/average and product ownership. A durable per-product checkpoint records phase, cursor, counts, run identity, version and initial product/fence boundary. CAS advancement rejects a competing run and stale checkpoint. A changed fence or product snapshot and malformed/orphaned evidence records a reconciliation-required failure. Successful output is explicitly `VERIFIED_AS_OF` its product snapshot, not proof of an eternally current counter. No repair operation exists.

The guarded staging wrapper accepts only `start` or `step` for an exact product ID, and requires the exact staging execution identity plus a CLOSED admission gate and matching barrier attestation. The wrapper was not run against staging. A separate 25-item-page legacy inventory helper reports legacy fields and incomplete verified aggregates without converting legacy averages into verified sums. It does not certify global historical completeness. The current per-product scan cannot certify that every legacy product and malformed global record has been inventoried; a complete staging inventory and an independent attestation of that coverage remain release gates.

The Firestore emulator reconciliation fixture passed 26 approved reviews over multiple pages, restart from checkpoint, competing run rejection, orphan public projection detection, changed writer fence rejection and wrong aggregate failure. The 50-item return fixture passed with all items referencing one product. The successful suspension transaction took **1,687 ms** in the local emulator. The explicit code path uses an estimated **203 document reads and 203 writes**, including the synthetic order update; request bytes and billed reads were not measured. A poisoned 50th contribution caused rollback with the order, reviews, aggregate and fence unchanged. This is not production latency or transaction-size evidence. The full review callable integration has been rerun after an added approval-versus-return race assertion; its result is recorded in the final verification update below.

### Remote metric recovery correction

The staging metric operator previously marked every exception after `STARTED` as `FAILED`. A lost response or later checkpoint write can follow an already committed metric operation, so this state was unsafe. It now records `UNCONFIRMED` with a bounded error code. Reuse of the same operation ID remains blocked unless a `SUCCEEDED` record with the exact fingerprint exists. An operator must reconcile durable state; a replacement operation identity is not a safe automatic retry. The checkpoint adapter now validates the schema and size of each chunk on load. Focused tests cover this ambiguous result and interrupted chunk publication, restart, version conflict, old chunk retention, current chunk corruption and size rejection. The adapter intentionally does not prune old chunks without an approved retention policy.

The pre-existing six-checkout load fixture had a false success condition: with no demo admission document, all six callables returned `UNAVAILABLE`, yet zero orders equalled zero processed contributions and the fixture exited 0. The fixture now explicitly opens demo admission and asserts six successful orders and six applied contributions. Its corrected emulator run succeeded 6/6 in 14,671 ms wall time, across six issuer lanes; one drain applied all six in 2,245 ms, and the dashboard path used 531 source-counted document reads in 175 ms. Individual checkout latencies were 11,341–11,518 ms. These are local emulator observations for six distinct products, not production throughput or a backlog capacity test. The invalid initial zero-success measurement is excluded.

### Release infrastructure status

The original C6 `createOrder` does not read C7 checkout admission. Cloud Run request timeout is not proof execution has stopped after an HTTP timeout, and disabling a service URL does not close tagged revision URLs. Without read-only evidence of exact live callable, service, tag, IAM/ingress and in-flight state, a safe old-writer boundary cannot be established locally. No platform barrier controller, trusted live collector, barrier/release attestation producer or Functions deployment phase is claimed complete. Adding a mock-only attestation producer would create a false trust signal. `c7-live-artifact.mjs after` still rejects operator-supplied JSON, and `deploy-c7-staging.yml` plus `c7-staging-metrics.yml` retain `if: false`. The C6 deployment guard rejects C7 source. See the runbook for the required read-only preflight and safe alternative release sequence.

| Previous blocker | Current disposition |
| --- | --- |
| Normal protected Web app on demo emulators | Resolved and locally verified for synthetic sign-in and empty Dashboard, Orders and Reviews routes. Substantive owner flows remain pending. |
| Android local emulator configuration | Implemented and build verified; device/AVD behavior remains unverified. |
| Verified review aggregate reconciliation | Bounded per-product operator and transactional writer fence implemented and emulator verified; global legacy/product inventory and live certification remain open. |
| Old C6 writer barrier | Not implemented: no local proof covers every Cloud Run/tag route or post-timeout execution and transaction drain. Requires narrowly scoped read-only staging metadata and possibly an intermediate gate-aware writer design. |
| Independent live artifact collector | Not implemented: the deployed release provenance, effective service/Scheduler IAM and Rules identities cannot be verified from local source or caller JSON. Current `after` path fails closed. |
| Barrier and release attestation producers | Not implemented until independent platform evidence and original-writer closure can be proven. Current operators' minimal attestation fields are insufficient to authorize reopening. |
| C7 Functions deployment phase | Not implemented; both manual staging jobs remain disabled. No C7 deployment authorization exists. |
| Load and transaction limits | 50-item repeated-product return and six-checkout fixture tested locally; actual Firestore transaction request bytes, retries, production contention, backlog saturation and platform limits remain unverified. |
| Metric operator uncertain outcome | Corrected locally to remain `UNCONFIRMED`; checkpoint restart and corruption checks pass. Retention policy for old chunks requires an owner decision. |
| Historical C5/C6 fixture failures | Still verification debt: two tests assert the historical 36-index source tree while the current C7 tree has 48. Original baselines and deployment guards remain unchanged. |

## Baseline and scope

The sections from this baseline through the first source-inventory paragraph preserve the prior C7.8 checkpoint. The continuation implementation and final verification log above and below supersede earlier statements that the Web functional source was unchanged or that verified aggregate reconciliation had not been started.

- Backend/Android branch: `codex/trennex-development`, HEAD `55f92482e9e51562a587ed5bcdca23a4831e43b0`.
- Web Admin branch: `codex/trennex-admin-development`, HEAD `09e77a5e3535c27035e15ff25a57e9a1e11605c8`.
- C7.7 is committed locally in both branches. The six unrelated untracked backend `.idea/*.xml` files were not touched. Web Admin was clean at preflight.
- The locally available `origin/master` references are not a verified remote snapshot. No fetch or merge was authorized. Backend master advanced independently during this local cycle; recheck ancestry before a later Git operation.
- At final local read, backend `origin/master` was `f1d5578dbb19e796ff88e962283f991c31b9a1ab` (development branch 24 ahead, 14 behind), and Web `origin/master` was `547edc7a048724e47bfd4185c643556eb29185db` (17 ahead, 0 behind). These are local references only; the backend reference changed without an action in this task.
- The Android/backend and Web contracts for the C7.1–C7.7 lifecycle, cancellation, return, outbox metrics and review flows remain as recorded in their milestone reports. This cycle did not rewrite them or change Rules, indexes, Storage Rules, secret bindings, admission policy, or the disabled workflows.

## Corrections made

### Bounded order review eligibility

`getCustomerOrderReviewEligibility` is a new `asia-south1` callable using the existing authenticated and rechecked customer identity guard. It accepts exactly one order ID. Within one read transaction, it verifies order ownership, at most 50 validated purchased items, bounded event history, delivery and return eligibility, and deterministic existing review records. The response contains at most 50 item statuses; cross-account and malformed requests fail closed. The original item-level callable remains for compatibility. Android performs one order-level eligibility call instead of up to 50 item-level calls and rejects missing, duplicate or mismatched response items before rendering. Existing journal entries still block a new review attempt until reconciled.

The emulator exercised 1, 10, 25 and 50 item delivered orders with repeated product IDs. The first measurement run produced the following local observations. These are **emulator timings**, and document reads are counts derived from the explicit service read path, not billed Firestore telemetry:

| Items | Calls before → after | Latency before → after | Response bytes before → after | Estimated document reads before → after |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 1 → 1 | 143 ms → 133 ms | 149 → 125 | 8 → 8 |
| 10 | 10 → 1 | 901 ms → 220 ms | 1,481 → 792 | 170 → 26 |
| 25 | 25 → 1 | 2,288 ms → 435 ms | 3,701 → 1,917 | 800 → 56 |
| 50 | 50 → 1 | 4,994 ms → 858 ms | 7,401 → 3,792 | 2,850 → 106 |

The first measurement run passed all batch assertions but failed at a newly added disabled-admin assertion because it expected `PERMISSION_DENIED`; the existing authorization contract returns `UNAUTHENTICATED` for a disabled identity. The assertion was corrected. The final guarded rerun exited 0 and covered the disabled identity, revoked grant, moderation races and actual Web SDK integration.

The above read counts exclude Android's separate bounded purchased-item list read (one order document plus up to 50 item documents). For an illustrative 100 daily views of 50-item delivered orders, the explicit eligibility read path falls from approximately 285,000 document reads to 10,600; actual billed reads depend on Firestore query accounting, retries and cache behavior. Earlier dashboard verification measured 531 document reads per request. At an illustrative 10 administrators refreshing 60 times per day, that alone would be 318,600 document reads per day. The scheduled metric worker is configured for 40 contributions every five minutes across sixteen issuer lanes; the ideal ceiling is 480 per hour before retry, contention and certification overhead. These are workload assumptions, **not** staging cost or throughput measurements; pricing and actual traffic must be reviewed before release.

For a preliminary daily staging cost model, let `R` be measured billable reads, `W` writes, `D` deletes and `S` storage/network/Scheduler/Functions charges. Then estimate `R × regional read unit price + W × regional write unit price + D × regional delete unit price + S`, after applicable free quota and pricing terms. The illustrative dashboard plus 100 large-order eligibility views above is **329,200 explicit reads/day**, before retries, checkout, product paging and worker activity. This is unsuitable as a budget until the actual staging region, billing model, traffic, transaction retries and billable operation counts are measured. [Cloud Firestore pricing](https://cloud.google.com/firestore/pricing), [Firestore billing rules](https://firebase.google.com/docs/firestore/pricing).

### Bounded Android public review paging

Catalog product detail now reads published review documents in deterministic document-ID order, 25 at a time with a 26th-document end check. The UI can load later pages, indicates loading and retry, deduplicates review IDs and rejects a late page after product or account switching. The initial four-row collapsed view remains. Legacy published reviews retain their unverified display; new verified labels require the trusted-shaped projection. Verified rating aggregate remains separate from legacy ratings. Kotlin staging compilation and unit tests passed. Authenticated device interaction and a Firestore-backed page-two UI test remain pending.

### Release evidence fail-closed correction

The old `c7-live-artifact.mjs after` path trusted `C7_REVIEWED_LIVE_DETAILS_PATH`, a caller-supplied JSON file. Local validation of that file cannot establish deployed endpoint, Scheduler, IAM, Rules or release identity. The `after` command now fails before any live CLI call with `C7_TRUSTED_LIVE_EVIDENCE_COLLECTOR_REQUIRED`. A negative test proves the environment variable cannot authorize it. The `before` C6 inventory path and C5/C6 baselines are unchanged. This is an intentional release blocker until a trusted read-only collector and attestation protocol are implemented and reviewed.

## Consolidated audit position

The existing lifecycle is `CONFIRMED → PACKED → SHIPPED → IN_TRANSIT → OUT_FOR_DELIVERY → DELIVERED`; C7.5 cancellation is restricted before shipment and returns begin after delivery. Simulated shipment and refund records do not establish carrier tracking or monetary settlement. Checkout placement metrics remain immutable; cancellation uses a separate contribution. The C7.2.5 generation, receipt, watermark and certificate design remains unchanged. Existing C7.7 moderation keeps private review state, public PUBLISHED projection and separate verified rating accounting; return-start suspension is transactional. These are source and prior local-test findings, **not** a new staging or production acceptance claim.

The C7.7 review test covers moderation conflicts, replay, grant revocation and corrupt aggregate rollback. The C7.8 test adds a disabled-admin identity case. Remaining requested audits are **not yet verified** at the required depth: 50-item return suspension resource limits, complete verified aggregate reconciliation with a consistent admission boundary, full concurrent load matrix, actual browser/device acceptance, and independent post-release platform evidence. No aggregate repair or legacy rating merge was introduced.

## Release blocker: old C6 writer

The deployed C6 `createOrder` does not read `checkoutAdmission/staging`. The current C7 workflow has `if: false`, and source inspection cannot establish every live callable URL, underlying Cloud Run endpoint, alternate revision tag, IAM route, and already admitted request. Cloud Run documentation states that disabling a service URL allows in-flight requests to finish and does not disable revisions reachable solely through traffic tags. A closure proof therefore needs verified endpoint and IAM inventory plus a bounded in-flight drain based on actual configured timeouts and platform evidence; a fixed sleep or operator assertion is insufficient. No such producer exists locally. The release must remain closed. [Cloud Run service behavior](https://docs.cloud.google.com/run/docs/managing/services), [Cloud Run ingress paths](https://docs.cloud.google.com/run/docs/securing/ingress), [second-generation invocation IAM](https://docs.cloud.google.com/iam/docs/roles-permissions/cloudfunctions).

## Local verification

| Command | Result |
| --- | --- |
| `npm run check` in `functions` | Exit 0 |
| `npm test` in `functions` | Exit 0; 123 passed, 0 failed/skipped |
| `npm test` in `firebase-tests`, `demo-trennex` | Exit 0; 49 passed, 0 failed/skipped |
| Android `:app:testStagingUnitTest :app:assembleStaging --offline` with process-only JBR | Exit 0; 40 passed, 0 failed/skipped in final rerun; APK assembled. Final incremental `:app:assembleStaging --offline --console=plain` exit 0. |
| Android `:app:testStagingUnitTest :app:lintStaging --offline --console=plain` | Exit 0; 40 passed, 0 failed/skipped; lint passed after correcting two indentation findings |
| `node deployment-toolchain/scripts/c7-artifact.mjs` | Exit 0; 88 exports, 48 composites, 5 overrides, 1 TTL; source validation only |
| C7 source/live/operator guard tests | Exit 0; 11 passed, 0 failed/skipped |
| Combined C5/C6/C7 operator tests | Exit 1; 17 passed, 2 historical C5/C6 tests expect 36 indexes in the current 48-index C7 tree. Their current-source guards still reject C7. No baseline was changed. |
| Guarded `--reviews` Auth/Firestore/Functions emulator | Final corrected rerun exit 0; 1/10/25/50-item batch, disabled Admin, moderation and Web SDK integration passed; no Secret Manager lookup observed |
| Guarded order and metric emulator modes | Exit 0 for default five-callable, `--mutations`, `--resolution`, `--metric`, `--recovery-initialization`, `--recovery-processor`, `--recovery-certificate`, `--checkpoint` and `--web-orders`; each observed no Secret Manager lookup. These are focused local regressions, not the unimplemented full load matrix. |
| Web `npm run typecheck`, `npm run lint`, `npm run format`, `npm run build` | Exit 0 each; build reports existing large-chunk warning |
| Web `npm test -- --no-file-parallelism --reporter=dot` | Initial sandboxed run had 356 passes, 3 skips and one suite import `EPERM`; local rerun exited 0 with 367 passed, 3 skipped, 0 failed across 56 files |
| `adb devices` | Exit 0; no connected devices, so instrumentation and actual device UI tests were unavailable |
| `git diff --check` in both repositories | Exit 0; backend Git printed line-ending notices only |

Host Node is 24; hosted Node 22 CI remains unverified. The final `--reviews` rerun completed after the strict stored-review validation correction and passed. An initial emulator attempt in a new shell failed before tests because Java was absent from that process's `PATH`; setting the existing Android Studio JBR in that process resolved it. Test counts above are local automated evidence, not owner browser/device or live staging evidence.

## Source inventory and changes

Current local source: **88 Functions exports: 86 callables, one Firestore trigger, one scheduled metric processor; 48 composite indexes, five field overrides, one TTL override.** The sole added callable is `getCustomerOrderReviewEligibility` in `asia-south1` with the existing 30-second, two-instance, concurrency-10 customer review configuration. No trigger, scheduled function, index, override, Rules match, secret binding, workflow permission or operator permission was added. The C7 source manifest was refreshed for this local change only; it does not authorize deployment.

Modified backend/Android files: `functions/index.js`, `functions/customer/reviews/{review-service.js,review-service.test.js,review-emulator-test.js}`, `deployment-toolchain/c7-source-manifest.json`, `deployment-toolchain/scripts/{c7-artifact.mjs,c7-artifact.test.mjs,c7-live-artifact.mjs,c7-live-artifact.test.mjs}`, Android `data/model/{ProductResponse.kt,ReviewResponse.kt}`, `repository/product/{ProductRepository.kt,PublicReviewMapper.kt}`, `repository/user/CustomerReviewRepository.kt`, `ui/product/ProductDetailFragment.kt`, `ui/profile/model/CustomerReview.kt`, `viewmodel/{order/CustomerReviewViewModel.kt,product/ProductDetailViewModel.kt}`, tests `ui/profile/CustomerReviewContractTest.kt` and `repository/product/PublicReviewMapperTest.kt`, plus this report, runbook, checklist and three status documents. Web Admin functional source is unchanged; only its three status documents will reflect this checkpoint.

## Remaining gates

1. Implement and verify a staging-only old-writer barrier covering callable, Cloud Run service and tagged revisions, with authoritative closure and drain evidence.
2. Implement trusted barrier and release attestation producers, independent live artifact collection (including Scheduler IAM, Rules, secrets metadata and exact release), and the reviewed fail-closed Functions deployment phase. Keep the existing disabled jobs disabled until all are proven.
3. Review the bounded verified aggregate reconciliation operator and complete **global** legacy/product evidence inventory and staging coverage certification. The per-product 26-record emulator fixture and 50-item return transaction passed; no live reconciliation or migration occurred.
4. Measure metric/backlog/checkout concurrency and Firestore transaction request size under controlled load. Complete real order/review browser workflows, Android device acceptance and staging tests. The normal Web Admin's demo-only browser mode passed sign-in and empty protected route checks; that is not owner acceptance.
5. Verify exact release SHA in hosted Node 22 CI, obtain explicit Git and read-only staging approvals, then separate owner approval for staging mutations. Do not run the C6 deployment workflow for C7.

Recommended future commits after owner review: `feat(c7.8): batch review eligibility and page public reviews`; `fix(c7.8): reject untrusted live artifact detail files`. These local changes should be reviewed as an incomplete C7.8 checkpoint, **not** merged as a staging-ready release.

## Continuation verification log and inventory

The earlier verification table and changed-file paragraph above describe the prior checkpoint. This continuation's exact local commands/results are:

| Command | Exit/result |
| --- | --- |
| `node functions/admin/orders/demo-app-fixture.js` with `GCLOUD_PROJECT=demo-trennex` and local Auth/Firestore hosts | 0; synthetic identities, grant, metric ledgers and admission ready |
| Normal Web browser at `http://127.0.0.1:5173` after `npm run dev:emulator` | Synthetic login, protected dashboard, Orders and Reviews empty states observed; no live services |
| `TRENNEX_DEMO_WEB_INTEGRATION=1 npm test -- --run src/tests/demo-normal-app-emulator.test.ts --no-file-parallelism` | 0; one actual Web SDK/service integration pass |
| `npm run check` in `functions` | Exit 0 in final rerun |
| `npm test` in `functions` | Exit 0; 129 passed, 0 failed/skipped after correcting the new fence test fixture |
| `node functions/customer/reviews/review-emulator-test.js` with demo Auth/Firestore/Functions | 0 before final approval/return race assertion; batch and moderation flow passed |
| `node functions/admin/reviews/review-reconciliation-emulator-test.js` under demo Firestore emulator | 0; multi-page restart, stale fence, orphan and aggregate corruption cases passed |
| `node functions/admin/reviews/review-return-load-emulator-test.js` under demo Firestore emulator | 0; 50-item repeated product success and poisoned rollback; 1,687 ms measured |
| Direct `demo-trennex` `emulators:exec` for `functions/customer/reviews/review-emulator-test.js`, with isolated local CLI config and process-only JBR | Exit 0; batch eligibility, review moderation, approval-versus-return race and actual Web SDK integration passed; no Secret Manager lookup appeared in output |
| Guarded `node functions/admin/orders/run-order-callable-emulator.js --checkpoint` using process-only JBR | Exit 0; interrupted chunks, restart, version conflict, corrupt current chunk and size rejection passed; no Secret Manager lookup observed |
| Guarded `node functions/admin/orders/run-order-callable-emulator.js --load` using process-only JBR | Exit 0 after correcting explicit demo admission and false-success assertion; six concurrent checkouts succeeded, six contributions applied, 531 source-counted dashboard reads; no Secret Manager lookup observed |
| `npm test` in `firebase-tests`, isolated CLI config and process-only JBR | 0; 49 passed, 0 failed/skipped, including private reconciliation paths |
| `node deployment-toolchain/scripts/c7-artifact.mjs` and focused C7 guard/operator tests | Exit 0; 88 exports, 48 indexes, 5 overrides, 1 TTL; 14 passed after metric recovery correction |
| `:app:testStagingUnitTest :app:assembleStaging :app:lintStaging :app:assembleDemo --offline --console=plain` using process-only JBR | 0; build and lint passed, staging unit task up-to-date; no connected device |
| Web `npm run typecheck`, `npm run lint`, `npm run format`, `npm run build` | Exit 0 each; existing large-chunk build warning remains |
| Web `npm test -- --no-file-parallelism --reporter=dot` | Exit 0; 370 passed, 4 skipped, 0 failed. The initial three incomplete staging test fixtures were corrected. |
| `git diff --check` in each repository | Exit 0 in both; backend printed line-ending notices only |
| `git check-ignore -q functions/.secret.local` and negative `git ls-files --error-unmatch` | Exit 0 for combined verification: local secret file is ignored and untracked |

The final checkpoint and load guarded runners completed with exit 0 and reported no Secret Manager lookup. The first buffered `--reviews` attempt was interrupted after producing no visible result; a direct `demo-trennex` `emulators:exec` rerun of the same actual review integration completed with exit 0 and no Secret Manager lookup line was observed. This is not a full network-egress proof. Firebase Rules 49/49 and Android staging build/lint/demo assembly are retained from the earlier local rerun; they were not repeated after these toolchain-only recovery changes. No device was connected. Hosted Node 22 and actual Pub/Sub delivery remain unverified.

The current tracked/untracked change set (excluding the six preserved unrelated `.idea` files) is: backend `.gitignore`, `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`, `app/build.gradle.kts`, `app/src/demo/{AndroidManifest.xml,google-services.json,java/com/example/trennex/appcheck/VariantAppCheckProvider.kt}`, the Android model/repository/product-detail/viewmodel/test files listed in the earlier C7.8 checkpoint, `functions/index.js`, `functions/package.json`, `functions/customer/reviews/{review-service.js,review-service.test.js,review-emulator-test.js}`, `functions/admin/orders/{demo-app-fixture.js,demo-app-fixture.test.js}`, `functions/admin/reviews/{review-service.js,review-return.js,review-fence.js,review-reconciliation.js,review-reconciliation.test.js,review-reconciliation-emulator-test.js,review-legacy-inventory.js,review-legacy-inventory.test.js,review-return-load-emulator-test.js}`, `functions/admin/dashboard/order-metrics/{metric-load-emulator-test.js,staging-checkpoint-emulator-test.js}`, `firestore.rules`, `firebase-tests/tests/firestore.rules.test.mjs`, `deployment-toolchain/c7-source-manifest.json`, `deployment-toolchain/scripts/{c7-artifact.mjs,c7-artifact.test.mjs,c7-live-artifact.mjs,c7-live-artifact.test.mjs,c7-staging-review-reconciliation.mjs,c7-staging-review-reconciliation.test.mjs,c7-remote-checkpoint.mjs,c7-staging-metrics.mjs,c7-staging-operator.test.mjs}`, and these three C7.8 reports. Web: `.gitignore`, `.env.emulator`, `package.json`, `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`, `src/app/App.tsx`, `src/config/environment.ts`, `src/layouts/{AdminLayout.tsx,AuthLayout.tsx}`, `src/lib/firebase/{app.ts,auth.ts,functions.ts,storage.ts,app-check/app-check.config.ts}`, `src/tests/{firebase-foundation.test.ts,app-check-order.test.ts,auth-service.test.ts,demo-emulator-security.test.ts,demo-normal-app-emulator.test.ts}`. The ignored `functions/.secret.local` was never printed or added. A generated local CLI config directory was removed; six unrelated backend `.idea/*.xml` remain untouched.

Suggested separate commit messages after owner review: `feat(c7.8): add local demo app integration and verified review reconciliation`; `test(c7.8): cover bounded return suspension and release guards`. These are recommendations only. Hosted Node 22 CI, platform load/performance, live artifact evidence, browser workflow acceptance and staging release remain pending.
