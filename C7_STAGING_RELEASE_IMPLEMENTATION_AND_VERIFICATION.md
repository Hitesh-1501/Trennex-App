# C7 staging release — local implementation and verification

> **Later owner strategy revision:** C7.4–C7.7 functional milestones now precede the C7.8 release. Both incomplete C7 staging workflow jobs have been disabled. The workflow description below records the earlier implementation state; it does not authorize or describe an executable current deployment path. See the current `PLAN.md` and `DEVELOPMENT_STATUS.md`.

## Scope and result

Owner authorized local source implementation only. The checkout admission gate, operator CLIs, durable metric checkpoint adapter, source/live guards, manual staging workflows, Rules, and tests are implemented. **This is not an executable C7 staging cutover yet.** No staging or production request, deployment, live secret read, Git write, or workflow execution occurred. All emulator work used `demo-trennex`.

Baseline: backend branch `codex/trennex-development`, HEAD `d6360350cd3c5e9dbc1fcb8ab050de7f771bb071`; Web branch `codex/trennex-admin-development`, HEAD `b983b8da9c6fd7c2ef0d71b7b9cdbfdfb03dc7b0`. Web has a pre-existing `DEVELOPMENT_STATUS.md` modification, which was not edited. Six unrelated untracked backend `.idea/*.xml` files were not touched. Nothing was committed or pushed.

## Implemented behavior

- `createOrder` now reads `checkoutAdmission/staging` inside its transaction before new order writes. Missing, malformed, or CLOSED admission fails closed. Previously PROCESSED request replay remains available. The order, inventory, coupon, request state, and metric contribution transaction is unchanged.
- A staging-only admission operator uses revision compare-and-set and durable operation identities to initialize CLOSED, close, or open the gate. OPEN requires exact release attestation and initialized metric issuer/applied ledgers for the active generation; a failed or conflicting operation cannot silently open checkout. A certified candidate generation can be reopened after activation.
- A separate bounded metric operator wraps the existing historical scan, drain, reconciliation, certification, and generation activation logic. Sensitive phases require a CLOSED gate and release-bound barrier attestation. A remote Firestore checkpoint adapter stores immutable digest-checked chunks and atomically advances a versioned pointer. The operator records STARTED, SUCCEEDED, and FAILED outcomes; ambiguous STARTED outcomes require investigation, not automatic retry.
- Client Rules deny the new private admission, operator, and attestation records. The C7 source manifest hashes the new scripts, tests, workflows, and affected Rules/source; the source guard still verifies 74 Functions exports, 40 composite indexes, five field overrides, and one TTL override. Existing C5/C6 manifests and deployment workflows were not changed. The C6 source guard still rejects the C7 artifact.
- The new manual C7 workflow is pinned to reviewed master SHA, exact staging project, Node 22 checks, staging environment, WIF, and shared deployment concurrency. It supports only preflight and reviewed Rules/index/Storage configuration; it contains no Functions deployment step. The separate manual operator workflow requires the same identity checks. No workflow was run.
- The read-only C7 live guard validates exact Function identities and selected configuration, index definitions/READY state, and field overrides. It requires an external reviewed endpoint-details report for its `after` mode; no such report was fabricated.

## Verification commands and outcomes

| Command or guarded runner | Exit | Result |
| --- | ---: | --- |
| `node deployment-toolchain/scripts/c7-artifact.mjs` | 0 | 74 exports, 40 indexes, five overrides, one TTL; source matches reviewed manifest. |
| `node --test deployment-toolchain/scripts/c7-artifact.test.mjs deployment-toolchain/scripts/c7-live-artifact.test.mjs deployment-toolchain/scripts/c7-staging-operator.test.mjs` | 0 | 9 passed, 0 skipped, 0 failed; includes drift and wrong-project negatives. |
| `npm run check` in `functions` | 0 | Syntax checks passed. |
| `npm test` in `functions` | 0 | 110 passed, 0 skipped, 0 failed, including four new admission tests. |
| `npm test` in `firebase-tests`, with process-only Android Studio JBR and isolated CLI config | 0 | 47 passed, 0 skipped, 0 failed; new private Rules paths denied. |
| `node functions/admin/orders/run-order-callable-emulator.js`, guarded demo project | 0 | Five-callable integration passed; CLOSED gate rejected new checkout and PROCESSED replay remained available. No Secret Manager lookup observed. |
| `node functions/admin/orders/run-order-callable-emulator.js --checkpoint`, guarded demo project | 0 | Remote checkpoint resume, version conflict, and wrong-generation checks passed. No Secret Manager lookup observed. |
| `node functions/admin/orders/run-order-callable-emulator.js --web-orders`, guarded demo project | 0 | Actual Web SDK Orders test: one passed, one skipped, zero failed. No Secret Manager lookup observed. |
| `python -c ... yaml.BaseLoader ...` on both new workflows | 0 | Both YAML files parsed locally. No hosted workflow validation was run. |
| `git diff --check` in backend | 0 | No whitespace errors; Git emitted line-ending conversion notices. |

The first standalone checkpoint emulator command passed its child test but its Firebase CLI wrapper exited 2 during local emulator shutdown/configuration. The guarded `--checkpoint` runner subsequently completed with exit 0. A first attempt to parse workflow YAML through Node exited 1 because the optional `yaml` module was absent at repository root; the installed Python PyYAML parser succeeded. An initial C7 source test failed after a source edit because its reviewed hash was stale; after refreshing only the affected script hashes, the nine-test guard suite passed. These were local verification issues, not staging observations. Local Node is v24.15.0; hosted Node 22 remains unverified.

## Changed file inventory

New: `.github/workflows/c7-staging-metrics.yml`, `.github/workflows/deploy-c7-staging.yml`, `deployment-toolchain/scripts/c7-live-artifact.mjs`, `c7-live-artifact.test.mjs`, `c7-remote-checkpoint.mjs`, `c7-staging-admission.mjs`, `c7-staging-identity.mjs`, `c7-staging-metrics.mjs`, `c7-staging-operator.test.mjs`, `functions/admin/checkout-admission-test-helper.js`, `checkout-admission.js`, `checkout-admission.test.js`, `functions/admin/dashboard/order-metrics/staging-checkpoint-emulator-test.js`, and this report.

Modified: `.github/workflows/pr-validation.yml`, `deployment-toolchain/c7-source-manifest.json`, `deployment-toolchain/scripts/c7-artifact.mjs`, `firebase-tests/tests/firestore.rules.test.mjs`, `firestore.rules`, `functions/index.js`, `functions/package.json`, `functions/integration-test.js`, `functions/admin/dashboard/order-metrics/metric-recovery-emulator-test.js`, `functions/admin/inventory/inventory-integration-test.js`, `functions/admin/orders/order-callable-integration-test.js`, `run-order-callable-emulator.js`, `web-order-service-emulator-test.js`, `PLAN.md`, `DEVELOPMENT_STATUS.md`, and `TRENNEX_FEATURE_ROADMAP.md`. No Web file was changed by this work.

## Unresolved release blockers and limits

1. The deployed C6 `createOrder` writer does not read the new admission document. Local C7 source cannot prove that old C6 writer requests are denied or drained. A trusted server-side old-writer barrier, in-flight drain proof, and release-bound attestation producer are still required before issuer initialization or C7 Functions rollout. The new workflow intentionally has no Functions phase.
2. No trusted producer currently writes `c7BarrierAttestations/{sha}` or `c7ReleaseAttestations/{sha}`. Sensitive metric phases and admission OPEN fail closed until these have independently verified evidence. Do not hand-create them to bypass the barrier.
3. The post-deployment guard has no trusted generator for its endpoint-details report and does not yet verify live Rules revision, Scheduler invocation IAM, or secret existence without value retrieval. These are staging gates; exact source validation alone cannot certify a deployed release.
4. The metric operator's remote checkpoint covers reconciliation state; historical scan position remains in the existing generation document. Failed/STARTED operator records and immutable checkpoint chunks require an explicit retention/recovery runbook. Neither is silently deleted.
5. Hosted Node 22 CI, actual staging inventory, index READY state, secret binding/existence, Scheduler behavior/cost, browser acceptance, checkout availability, and dashboard coverage have not been tested. The 531-read dashboard measurement and 40-contribution/five-minute backlog limit remain relevant. No production-scale performance claim is made.

**Recommendation:** retain checkout closed at any future C7 cutover until the old-writer barrier and attestation producer, complete live artifact guard, and independently reviewed Functions deployment phase are implemented and verified. Do not use the C6 deployment workflow for C7. Owner review is required before staging operations.
