# C6 Firebase staging pre-deployment readiness audit

**Audit date:** 15 December 2026 (Asia/Kolkata)

**Decision:** **NOT READY — BLOCKERS REMAIN**

**Scope:** repository, workflow, manifest, hosted CI, and existing evidence review only. No Firebase or GCP staging/production resource was read or changed in this audit. No deployment workflow was dispatched.

## 1. Executive summary

The C6 backend/Android and Web Admin pull requests are merged into `master`. Their remote master Git tree hashes match the exact development trees that passed PR validation. Backend post-merge CI passed all five jobs on its actual master commit. Web Admin PR CI passed on the same file tree now in master, but its workflow has no push-to-master trigger and no separate post-merge master run exists.

The reviewed local C6 artifact validator passes for 68 Functions exports, 36 Firestore composite indexes, five field overrides, and 105 protected paths. All 36 C5 exports remain. The C5 validator rejects C6 source. The C6 workflow is constrained to the staging project and protected GitHub environment.

**Deployment remains blocked** until an authorized staging-only read identity supplies a *current* live baseline (including actual index `READY` states and released Rules), effective WIF/IAM permissions are verified, current C5 checkout health and the backup/recovery plan receive owner review, and the owner separately authorizes deployment. Dated owner-supplied Phase 3 output is valuable evidence but is not a fresh cloud inspection on this audit date. No C6 live deployment or acceptance is claimed.

### Follow-up gate check, 15 December 2026

The owner requested sequential verification before deployment. Remote `master` hashes and trees were reread and still match Section 2. The GitHub `staging` environment still has one required reviewer, no admin bypass, and a master-only branch policy. Its WIF provider identifier names staging project number `1022979690987`, and its deployment service-account identifier uses the staging project domain; values were not printed. This confirms GitHub configuration alignment, **not** effective GCP IAM.

Local `gcloud auth list` and named-configuration inspection found only `badgujarhitesh1501@gmail.com` active on `trennex-staging-ebbeb`, no impersonation setting, and no second account or configuration. The owner identified that Gmail account as the purported read-only identity, but prior project evidence identifies it as a broad owner/operator account. It therefore does **not** meet this audit's staging-only read-only identity condition. No live Functions, indexes, Rules, bucket, IAM, or checkout query was run under it. The known backup directory contains no previously accepted C5 APK; the local `app-staging.apk` is a build from current C6 source and is not proof of an accepted fallback binary.

| Sequential gate | Status | Current outcome |
| --- | --- | --- |
| 1. Repository and merge | **PASS** | Both remote master commits and exact trees confirmed. |
| 2. C5/C6 workflows | **PASS** | Static boundaries and fail-closed C5 validator confirmed; effective IAM remains separate. |
| 3. Live Functions | **NOT VERIFIED** | No eligible read-only cloud identity. Dated owner output is recorded below. |
| 4. Live index READY states | **NOT VERIFIED** | No eligible read-only cloud identity. |
| 5. Current released Rules | **NOT VERIFIED** | No eligible read-only cloud identity. |
| 6. WIF/IAM | **NOT VERIFIED** | GitHub protection and staging-aligned identifiers pass; effective GCP permission scope is unknown. |
| 7. Backup/recovery current state | **NOT VERIFIED** | Dated export evidence passes; current bucket state, restore and accepted fallback artifact remain unverified. |
| 8. Hosted CI | **NOT VERIFIED** | Backend PR and master runs and Web PR run passed on exact trees; a separate Web master push run does not exist. If required by release policy, that part of the gate remains open. |
| 9. Android/Web source gates | **PASS** | Reviewed source and hosted checks pass; live feature activation remains pending. |
| 10. Deployment approval | **BLOCKED** | Current live baseline, effective IAM, recovery acceptance and separate owner authorization are missing. |

## 2. Repository and merge verification

| Check | Status | Evidence |
| --- | --- | --- |
| Backend/Android master integration | **PASS** | Remote `Hitesh-1501/Trennex-App` `master` is `1e5a9f7798e83196bff111d7b0b049fecfcc4118`, the merge of `f894a830379b7f61dd6a171230d0eca69eb33ede` and C6 development `1eb483a20ff2653e4c39ba0a6ebf9b68fa4cd9fe`. Remote master tree `c718a577892b729b1009a50995c42faef011e714` equals the inspected development tree. PR #31 is merged. |
| Web Admin master integration | **PASS** | Remote `Hitesh-1501/TrenNex-Admin` `master` is `930591f9727e0588a84cc0e432cff41e92c983c8`, the merge of `3c6ccd5c165a1f08162fd321f53f7625e14bc4c8` and C6 development `f15fe6da7671597752b7a6c0e320ab647c9d6a4c`. Remote master tree `f9e8bc557cfcd030a9f9acd6837eb6335eb5b8c3` equals the inspected development tree. PR #7 is merged. |
| Local checkouts | **PASS** | Backend checkout remains `codex/trennex-development` at `1eb483a`; Web checkout remains `codex/trennex-admin-development` at `f15fe6d`. No branch was switched or fetched for this audit. Web has no working-tree changes. Backend has only six pre-existing untracked `.idea` files; none is in the master tree or this audit. |
| Source identity and diff hygiene | **PASS** | The master merge trees above match the reviewed source; `git diff --check` passed. No missing or conflicting tracked file was found by tree comparison. The backend's existing local `origin/master` matches remote master; the Web remote master was checked through GitHub without silently updating its local remote-tracking ref. |

The only new repository file from this audit is this report. It is intentionally uncommitted. The six unrelated `.idea` files remain untouched.

## 3. C5 deployment workflow security

| Check | Status | Evidence |
| --- | --- | --- |
| Original C5 files preserved | **PASS** | No diff from pre-C6 `f894a83` to current reviewed C6 tree for `.github/workflows/deploy-staging.yml`, `deployment-toolchain/c5-reviewed-manifest.json`, `deployment-toolchain/scripts/c5-artifact.mjs`, or `deployment-toolchain/scripts/c5-retry-deploy-guard.mjs`. |
| C5 manifest rejects C6 | **PASS** | `node deployment-toolchain/scripts/c5-artifact.mjs` exited 1 with `C5 Functions export inventory changed.` It was an expected fail-closed result; no deployment was attempted. |
| C5 deployment boundary | **PASS** | The workflow requires a `master` dispatch, literal `trennex-staging-ebbeb`, protected `staging` environment, strict Functions/deployment audits, and the C5 validator before WIF. Its existing `--force` is confined to a guarded first creation of `refreshInventoryAvailability`; the full C5 deploy command has no `--force`. Because the C5 validator fails on C6 master, this workflow cannot advance to deployment with the current C6 tree. |

The C5 workflow contains two **unexecuted** deployment commands: the conditional scoped `functions:refreshInventoryAvailability --force` command would create that one retry-enabled trigger; the subsequent `--only functions,firestore,storage` command would deploy Functions, Firestore Rules/index configuration, and Storage Rules. Neither is authorized for C6.

## 4. C6 deployment workflow security and effects

| Check | Status | Evidence |
| --- | --- | --- |
| Project and branch restriction | **PASS** | `.github/workflows/deploy-c6-staging.yml` runs only by `workflow_dispatch`; the deploy job requires `refs/heads/master` and literal `confirm_project == 'trennex-staging-ebbeb'`. Its Firebase command also supplies `--project trennex-staging-ebbeb`. `.firebaserc` has a production alias, but the C6 command never uses it. |
| Protected approval | **PASS** | Deploy job names environment `staging`. GitHub environment API showed one required reviewer, no admin bypass, and one custom deployment-branch policy named `master`. |
| WIF and credential sequence | **NOT VERIFIED** | The deploy job grants `contents: read` and `id-token: write`, checks out with `persist-credentials: false`, runs strict lockfile and installed-graph audits plus manifest tests, then calls `google-github-actions/auth@v3` using the configured `STAGING_WIF_PROVIDER` and `STAGING_DEPLOY_SERVICE_ACCOUNT` variable names. No permanent key is tracked. Actual provider trust, service-account scopes, and effective IAM were not revalidated with a read-only cloud identity. The job-level OIDC permission exists before dependency installation; scripts are disabled, but this remains a supply-chain exposure for security review. |
| Exact source and drift checks | **PASS** | The C6 manifest includes the C6 workflow, PR workflow, `firebase.json`, Rules/indexes, both lockfiles, Functions entry point, and other reviewed paths. Before/after live guards reject unknown, duplicate or missing C5 Functions, wrong project/region/runtime/state/trigger identity, unexpected index definitions and overrides. The function guard checks presence of a source hash, not equality to a historical deployed hash; current live revision inspection is still required. |
| Hidden deployment activity | **PASS** | `firebase.json` has no predeploy/postdeploy hooks, Hosting target, or migration command. The C6 workflow has no `--force` and no Android feature activation. |

The C6 workflow has one **unexecuted** deployment command: `firebase.js deploy --config firebase.json --project trennex-staging-ebbeb --only functions,firestore,storage --non-interactive`. If approved, it may update existing C5 Functions, add 32 C6 callables, deploy Firestore Rules and index/field-override configuration, and redeploy Storage Rules. The fifth override enables TTL on `marketingCouponRecoveryCodes.couponCodeExpiresAt`; TTL cleanup is eventual and is not the backend's 24-hour disclosure boundary. The workflow does not migrate Firestore documents, upload/delete Storage objects, deploy Hosting, or enable Android C6.

## 5. Reviewed C6 artifact and inventory

| Check | Status | Evidence |
| --- | --- | --- |
| Exact artifact manifest | **PASS** | `node deployment-toolchain/scripts/c6-artifact.mjs` exited 0: `68 exports, 36 indexes, 105 files`. The local source tree is identical to backend master tree `c718a577…`. The validator compares exact canonical hashes and the C5 baseline digest `e3e74a4e9aaba731cf498eaef15e69590746260ff2b7ed4127107b08c9385c29`. No manifest was regenerated. |
| Export preservation | **PASS** | The reviewed C5 manifest has 36 exports; all 36 occur in C6, with exactly 32 additions. `functions/package.json` specifies Node `22`, Firebase Admin `^14.5.1`, Firebase Functions `^7.4.0`, and pinned Sharp `0.35.6`. The live guard requires Gen2 `nodejs22` in `asia-south1`. |
| Index definitions | **PASS** | C5 and C6 each declare the same 36 composite definitions. The four C5 overrides remain: `products.description`, `products.specifications`, `products.images`, and `categories.description`. The fifth reviewed C6 override is the coupon recovery TTL field. |
| Guard regression tests | **PASS** | `node --test deployment-toolchain/scripts/c6-artifact.test.mjs deployment-toolchain/scripts/c5-artifact.test.mjs deployment-toolchain/scripts/c5-retry-deploy-guard.test.mjs`: 13/13 passed. These tests reject unreviewed source/resource drift; they are not a live inventory read. |
| Live resource additions/deletions | **NOT VERIFIED** | No current staging-only read identity was used. Workflow before/after checks are configured but have not run for C6 deployment. |

## 6. Firebase staging environment

| Required check | Status | Evidence and limit |
| --- | --- | --- |
| Current project identity, 36 C5 Functions, names, Gen2 runtime, region and ACTIVE states | **NOT VERIFIED** | Owner's earlier Phase 3 output reported 36 active C5 Functions and one `createOrder` Gen2 Node 22 function in `asia-south1`. It is dated evidence, not a current read on 15 December. No C6 deployment is claimed; 32 additions remain expected. |
| Current trigger identity and retry | **NOT VERIFIED** | Source guard requires `refreshInventoryAvailability` with Firestore written event, `inventory/{variantId}`, `nam5`, retry enabled, and reviewed service identity. The current live trigger was not reread. |
| Current 36 indexes and each `READY` state | **NOT VERIFIED** | Earlier owner output reported 36 READY composites and four C5 overrides. `firebase firestore:indexes --json` does not show actual READY state. A fresh read using `gcloud firestore indexes composite list --project=trennex-staging-ebbeb --database='(default)' --format=json` is required. |
| Current Firestore and Storage Rules releases | **NOT VERIFIED** | Earlier owner read-only Rules API output identified Firestore ruleset `6eca72ab-7f2b-4454-abd7-63997018d4df` and Storage ruleset `1b5b691e-cb5b-4b5a-b4d9-8ac4dba80657`, with canonical source hashes matching reviewed C5 files. Current released IDs/source were not reread. |
| Current WIF/IAM scope and backup bucket state | **NOT VERIFIED** | GitHub environment variable names and approvals are present, but effective cloud permissions and present bucket policy were not inspected with an authorized read-only staging identity. |

This audit deliberately did not use the previously known broad operator credential for a cloud read. The task permits live inspection only when an authorized read-only staging identity is already available. No production resource was accessed.

## 7. Backup and recovery

| Check | Status | Evidence and limit |
| --- | --- | --- |
| Fresh pre-C6 export evidence | **PASS** | Firestore operation `projects/trennex-staging-ebbeb/databases/(default)/operations/ASA4MGQ1YzhiYTUwYjEtOTFkOC1kYWY0LWE4MDYtMmM1MDUyY2YkGnNlbmlsZXBpcAkKMxI` completed `SUCCESSFUL` on 14 December 2026 with 363 documents at `gs://trennex-staging-ebbeb-backups-us/C6/pre-deployment-20261214T122846Z/firestore`. Output includes overall metadata, collection metadata, and two nonempty data objects. |
| Object integrity evidence | **PASS** | Owner compared each object's `gcloud storage hash` CRC32C/MD5 output with object listing: overall metadata `9IhUUw==` / `ITjjcb8mLZXi0E7UBotoYQ==`; collection metadata `c3/gNg==` / `vsgxiJ2S9P9P2RaRs9dpOg==`; `output-0` `HAkNIA==` / `JUKevLFp+4V3UfZEF1r3vA==`; `output-1` `eJg0SQ==` / `uEtDJEFQGR92nJhvCeqpqA==`. This checks reported object hashes, not an import. |
| Bucket protection and recovery permissions | **NOT VERIFIED** | Earlier output showed uniform bucket access, public-access prevention, seven-day soft delete, Firestore service agent `service-1022979690987@gcp-sa-firestore.iam.gserviceaccount.com` with its project role, and operator export/import permissions. No present-day recheck or actual import was performed. |
| Nondeleting partial-deployment plan | **BLOCKED** | `C6.7_STEP6_STAGING_READINESS.md` instructs hold and read-only inspection after a partial failure, preservation of logs/artifact digest, and separately reviewed idempotent C6 resume. It forbids deletion or blind migration. C5 backend rollback is not automatic because the strict C5 workflow rejects the C6 inventory. The owner has not yet explicitly accepted this limitation for the current release. |
| Restore, image recovery and immutable retention | **NOT VERIFIED** | No isolated Firestore restoration, Storage image recovery drill, or immutable retention evidence exists. The reviewed scope treats these as optional improvements because the workflow does not migrate or overwrite Storage objects. Seven-day soft delete does not prove immutability or long-term recovery. If the release scope changes, reclassify these gates. |

## 8. Hosted CI and dependency security

| Check | Status | Evidence |
| --- | --- | --- |
| Backend PR merge tree | **PASS** | PR #31 run [49507904855](https://github.com/Hitesh-1501/Trennex-App/actions/runs/49507904855) completed `success` for head `1eb483a`; GitHub's computed PR merge tree equals reviewed tree `c718a577…`. All five jobs passed. |
| Backend post-merge master | **PASS** | Push run [49509911341](https://github.com/Hitesh-1501/Trennex-App/actions/runs/49509911341) completed `success` on actual master `1e5a9f7`; `functions`, `deployment-toolchain`, `firebase-emulators`, `android-staging`, and `catalog` all passed, with no non-success mandatory steps. |
| Backend critical steps | **PASS** | Node 22 setup is configured. Post-merge steps passed Functions check/test/audit, strict deployment lockfile and installed audits, exact C6/C5 manifest guards, Linux Sharp processing, ZIP packaging, Firestore/Storage Rules tests, checkout/catalog/media/inventory/banner/marketing demo emulator integrations, and Android staging build/unit/lint. |
| Web Admin PR merge tree | **PASS** | PR #7 run [49507962138](https://github.com/Hitesh-1501/TrenNex-Admin/actions/runs/49507962138) completed `success` for head `f15fe6d`; GitHub's computed PR merge tree equals actual Web master tree `f9e8bc55…`. Node 22, clean install, typecheck, lint, non-writing format, full tests, production build, and `npm audit --audit-level=low` passed. No mandatory step was skipped. |
| Separate Web master push CI | **NOT VERIFIED** | No Actions run exists for Web master `930591f`. `.github/workflows/pr-validation.yml` triggers only `pull_request`, not `push`. The passed PR tested the identical final file tree, but it is not a post-merge run. Do not claim one. If policy requires a separate master run, add/review a push trigger and obtain its result before deployment approval. |

The hosted audits passed at `--audit-level=low`; no exception or audit suppression is used by the privileged C6 workflow. Its own lockfile and installed dependency audits will run again before WIF during a separately approved dispatch.

## 9. Android, Web Admin and C5 checkout readiness

| Check | Status | Evidence and limit |
| --- | --- | --- |
| Android staging gate | **PASS** | `app/build.gradle.kts` defaults staging C6 to false; `-PenableC6MarketingStaging=true` requires no Firebase emulator flags and private `app/src/staging/google-services.json` with exact project `trennex-staging-ebbeb` and package `com.example.trennex`. Release hardcodes C6 false. The opt-in was built/tested locally in C6.7; hosted ordinary staging build/test/lint passed. No C6-enabled APK was distributed. |
| C5 Android fallback | **NOT VERIFIED** | Runbook identifies the previously accepted C5 staging APK or a reviewed C6-off build as fallback. This disables customer C6 presentation but does not roll back backend Functions/data. The retained binary's current accessibility was not checked. |
| Web Admin code and environment | **PASS** | Web master contains C6 marketing routes behind `promotions` permission gates, feature-owned schemas/services/hooks, and staging project validation in `src/config/environment.ts`. The CI build uses disconnected local preview, read-only repo permission and no Firebase credentials. No automatic Hosting deployment workflow is present. Actual authenticated staging Web behavior and installed staging configuration remain **NOT VERIFIED**. |
| C5 checkout regression tests | **PASS** | Backend post-merge emulator checkout/inventory integration and Functions unit tests passed. Trusted `createOrder` remains in `functions/index.js`, with server-side pricing/stock checks, order ownership, atomic inventory/order/coupon writes, idempotent replay and v1 compatibility covered by existing tests. |
| Current live C5 checkout health | **NOT VERIFIED** | Owner's earlier read-only check showed `createOrder` ACTIVE/Node 22 and a POST HTTP 200 on 11 December with no error log result then; owner also accepted C5 COD checkout. No fresh authenticated staging checkout or current logs were accessed in this audit. Cart preservation and order history after a future C6 deployment remain acceptance checks, not pre-proven live behavior. |
| C6 pricing/coupon compatibility | **PASS** | Hosted marketing/checkout demo integrations passed; real staging publication, quote, coupon validation/redemption, failed-checkout cart preservation and order history still require post-deployment acceptance. |

## 10. Missing evidence, blockers and next steps

1. **BLOCKED — current cloud baseline.** With an explicitly authorized staging-only read identity, rerun the documented `node deployment-toolchain/scripts/c6-artifact.mjs --live-functions before` and `--live-indexes before` guards. Independently list all Gen2 Functions and verify 36 C5 names, `ACTIVE`, Node 22, `asia-south1`, and the inventory trigger's event/retry/identity. Use `gcloud firestore indexes composite list --project=trennex-staging-ebbeb --database='(default)' --format=json` to prove all 36 composites are actually `READY`, plus field overrides. Compare released immutable Rules sources with the reviewed C5 baseline. Stop on any mismatch; do not repair live resources during preflight.
2. **BLOCKED — deployment authority.** Confirm effective staging-only WIF provider trust and least-privilege service-account IAM, with no production access. GitHub environment approval and variable *names* are verified; cloud permissions are not. Security review should explicitly accept or change the job-level OIDC-before-install exposure. Do not change IAM in this audit.
3. **BLOCKED — recovery and checkout owner review.** Reconfirm the dated export and bucket settings, inspect current C5 checkout health read-only, confirm the C5 fallback APK is retained, and obtain owner review of the documented nondeleting partial-deployment plan and absence of automatic C5 backend rollback. No import or recovery drill is authorized by this report.
4. **NOT VERIFIED — Web post-merge run.** Web PR CI passed on an identical tree. If separate master CI is a mandatory organizational gate, configure and validate it in a separately authorized change; otherwise document explicit acceptance of the equivalent-tree PR result. Do not represent the absent run as success.
5. **BLOCKED — owner release authorization.** Once all mandatory evidence is current and reviewed, the owner may separately authorize the C6 staging workflow. Do not dispatch it from this audit. After any approved deployment, verify 68 active Functions, 36 READY indexes, five overrides, released Rules, trigger health, C5 checkout/order history, and authenticated C6 Admin/Android pricing and coupon flows before activating customer C6.

**Final decision: NOT READY — BLOCKERS REMAIN.** Local and hosted source checks are strong, but current staging state, effective deployment authority, and release-specific owner acceptance are not yet evidenced. No C6 deployment, migration, feature activation, or production operation occurred.
