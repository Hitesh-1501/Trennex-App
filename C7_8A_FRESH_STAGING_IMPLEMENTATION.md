# C7.8A fresh staging local implementation

## Scope and result

This is a separate path for a proposed `trennex-c7-staging` project. It does not migrate or modify the existing `trennex-staging-ebbeb` project. The project does not exist in this local verification, so no live bootstrap, deployed artifact attestation or release opening is claimed. The in-place C6 migration tools remain fail closed and unchanged.

The fresh workflow is deliberately disabled. It must remain disabled until every release blocker below is implemented and reviewed. No owner-entered JSON, source label or zero-result query is release authority.

## Implemented local structure

- `deployment-toolchain/c7-fresh-environment.json` is the reviewed, provisional project mapping. The identity guard rejects all other live projects, demo execution in live CLI, the wrong GitHub repository/ref/SHA and emulator variables.
- `c7-fresh-collector.mjs` makes authenticated read-only allowlisted requests for the project, database, Functions and Cloud Run inventory. It requires a recently created, exact project, a database in `asia-south1`, no Functions and no Run services. A root-collection check rejects business data and unknown collections. This is a provisional bootstrap signal, not conclusive proof against deleted prior data or unlisted writers.
- `c7-fresh-release-state.mjs` stores a transactional compare-and-set release state and operation receipt. The exact operation request can replay; conflicting identities and revisions fail. State sequence is `BOOTSTRAP_VERIFIED`, `ADMISSION_CLOSED`, `ARTIFACTS_DEPLOYED`, `ARTIFACTS_VERIFIED`, `DATA_VERIFIED`, `READY_TO_OPEN`, `OPEN`.
- `c7-fresh-bootstrap.mjs` closes checkout through the trusted admission operator. It reuses the existing 16-lane metric initializer, reconciliation and certification and the global review reconciler. It rejects data outside known control collections and preserves partial state for restart.
- A distinct Android `c7Staging` application ID and Web `c7-staging` mode reject missing or wrong Firebase configuration. Web caches and recovery journals use the active project identity. C6 and demo configurations remain separate.
- `.github/workflows/deploy-c7-fresh-staging.yml` is a disabled manual workflow with source check, Node 22, WIF, protected environment, shared deployment lock, preflight, admission closure, deploy and verification steps. It cannot be enabled yet.

## Release blockers requiring further engineering or future live evidence

1. `c7-fresh-deployed.mjs` validates exact Function and index inventory but currently rejects release because independent deployed source-content provenance, effective IAM, Rules/TTL, Scheduler and secret evidence are not collected. Its explicit false evidence must never be changed to true without an independent collector and negative tests.
2. The workflow records `ARTIFACTS_DEPLOYED` only after the Firebase deploy command succeeds. It cannot transition `ARTIFACTS_VERIFIED`; consequently metric initialization remains blocked. Add independently collected artifact proof before enabling.
3. `c7-fresh-ready.mjs` intentionally rejects final readiness. An admission-opening operator and separate approved action do not yet exist.
4. Project creation, billing, location, identities, IAM, secret versions, app registration and actual deployed evidence require a future owner-approved provisioning cycle. No credentials or configuration were invented.
5. A deterministic synthetic live dataset fixture and complete fresh-bootstrap-to-first-checkout integration remain to be built and tested. The existing local emulator test verifies empty bootstrap and closed admission, not the full lifecycle.
6. Root collection scans and recent project metadata alone do not prove absence of deleted/imported business data or writers with IAM access. A trustworthy project-creation/provenance and effective IAM protocol is required.

These are functional release blockers, not optional polish. C7.8A local preparation is partial; C7 staging is not deployable or accepted.

## Verification record

Executed locally:

| Command | Result |
| --- | --- |
| `node deployment-toolchain/scripts/c7-artifact.mjs` | Exit 0; 88 exports, 48 indexes, five overrides, one TTL |
| `node --test deployment-toolchain/scripts/c7-artifact.test.mjs deployment-toolchain/scripts/c7-fresh-*.test.mjs` | Exit 0; 12/12, including old C6 guard rejection |
| `npm run check` and `npm test` in `functions` | Exit 0; 131/131 tests |
| `node deployment-toolchain/node_modules/firebase-tools/lib/bin/firebase.js emulators:exec --only firestore --project demo-trennex 'node deployment-toolchain/scripts/c7-fresh-bootstrap-emulator-test.mjs'` with process-only JBR, `GCLOUD_PROJECT=demo-trennex`, `FIREBASE_PROJECT_ID=demo-trennex` and isolated CLI config | Exit 0; fresh empty metric/review initialization and admission closure |
| `npm test` in `firebase-tests`, demo Firestore/Storage | Exit 0; 49/49 Rules tests |
| Android `:app:testStagingUnitTest :app:assembleStaging :app:assembleDemo :app:lintStaging --offline` with process-only JBR | Exit 0; 41 unit tests, zero failures; both existing builds and lint passed |
| Android `:app:assembleC7Staging --offline` | Expected exit 1: genuine private `app/src/c7Staging/google-services.json` is absent; no fake config created |
| `node --test deployment-toolchain/scripts/*.test.mjs` | Exit 1; historical `security.test.mjs` assertions fail on obsolete lockfile hash/workflow paths. Fresh and C7-specific tests pass. No historical security assertion changed. |
| `git diff --check` in both repositories | Exit 0 |

Local Node is 24.15.0, so hosted Node 22 remains a separate CI gate. Web Admin final suite results are recorded in its `DEVELOPMENT_STATUS.md`. These tests do not establish live deployment readiness. Existing C6 data and historical reports were not touched by this path.

## Next safe implementation

Complete independently collected provenance and effective IAM verification, the artifact stage transitions, Rules/TTL/Scheduler/secret attestation, an explicit final readiness/opening operator, and demo-only deterministic fixture/lifecycle tests. Then rerun every source and emulator guard before requesting a separate provisioning decision.

## Corrections and owner decisions

During this local batch, the read-only collector URL policy was narrowed to exact reviewed GET paths; a synthetic test rejects a Secret Manager version-access URL. The deployed Function validator now parses the Cloud Functions seconds format and checks concurrency; mocked exact-inventory and drift tests pass. The Web Storage test now declares its C6 environment explicitly. These changes preserve strict rejection of uncertain evidence.

Owner decisions still required: exact globally available project ID, billing/budget, irreversible Firestore and Storage locations, app registrations, App Check provider setup, dedicated runtime/metric/Scheduler identities, deployment roles and GitHub protection. The proposed project ID and `asia-south1` are provisional. Do not provision them from this report.

## Working-tree inventory

Backend additions from this batch: `.github/workflows/deploy-c7-fresh-staging.yml`; `deployment-toolchain/c7-fresh-environment.json`; `deployment-toolchain/scripts/c7-fresh-{identity,collector,release-state,bootstrap,bootstrap-emulator-test,deploy-receipt,deployed,ready}.mjs` and the identity/collector/release-state/deployed focused `.test.mjs` files; the four `C7_8*FRESH_STAGING*.md` reports. Backend modified in this batch: `app/build.gradle.kts`, `app/src/main/java/com/example/trennex/TrenNexApp.kt`, `app/src/main/java/com/example/trennex/appcheck/AppCheckPolicy.kt`, its unit test, `deployment-toolchain/scripts/c7-artifact.mjs`, `deployment-toolchain/c7-source-manifest.json`, and the three status documents. The pre-existing modified C7.8 reports and `C7_8_READ_ONLY_STAGING_PREFLIGHT.md` were preserved. Six untracked `.idea/*.xml` files remain unrelated and untouched.

Web additions: `.env.c7-staging.example`. Web modifications: `.gitignore`, `package.json`, `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`, `src/config/environment.ts`, `src/app/App.tsx`, `src/layouts/{AdminLayout,AuthLayout}.tsx`, `src/lib/firebase/{app,storage,storage.test}.ts`, `src/lib/firebase/app-check/app-check.config.ts`, `src/tests/firebase-foundation.test.ts`; project namespace replacements in `src/features/{brands,categories,dashboard,inventory,media,orders,products,reviews}` and `src/features/marketing/{banners,shared}`. No ignored Firebase config or secret file was added.
