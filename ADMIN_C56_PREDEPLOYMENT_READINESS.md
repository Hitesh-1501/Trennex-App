# C5.6.1 consolidated pre-deployment readiness

**Historical preparation snapshot.** The 38-index, 12-addition and 73-file counts below describe the 8 December plan and are superseded by `C5_INDEX_COMPATIBILITY.md` and the current `DEVELOPMENT_STATUS.md`. The current reviewed plan has **36 indexes, 10 C5 additions and 76 protected files**. A partial staging deployment already created the retry-enabled inventory trigger and one media index; use the current guarded resume procedure, not the initial-deployment assumptions below.

**Prepared 2026-12-08.** C5.5 is locally technically accepted. This is preparation for C5.6.2 repository integration, not authorization to deploy or migrate. Target: `trennex-staging-ebbeb` only. Major milestone C remains open. The original 17 owner requirements, A+B deferrals and earlier conditional limitations retain their recorded status.

## Source, history and security boundary

The backend development branch is `codex/trennex-development`; after fetching, it is **4 commits behind and 7 ahead** of `origin/master`. Master-only commits include PR #24/#25 merges and two documentation commits. The Web Admin `codex/trennex-admin-development` branch is **1 merge commit behind and 7 ahead** of `origin/master`. C5.1–C5.5 implementation and the C4 Sports asset correction are on the development branches; the exact branch differences must be reviewed before merging master. Six unrelated backend `.idea` files remain untracked and excluded. `.env.local`, dependencies and generated output are ignored. No runtime dependency, lockfile, Android feature or Web feature was changed in C5.6.1.

Feature-first ownership remains: backend `admin/media` owns upload, processing, registry and legacy backfill; `admin/inventory` owns quantity, movement, revision migration and projection recovery; catalog owns assignments; the Web Admin retains services/hooks/presentation separation. All protected writes remain trusted server operations. The existing COD stock decrement, unchanged `reserved`, revision checks, grant checks, audit records and exact operation replay remain in place. Obsidian & Copper UI code was not changed.

The current `.github/workflows/deploy-staging.yml` retains **strict zero-finding audits before and after installation** for Functions and the Firebase CLI toolchain, with short-lived staging WIF after checks. The retired C4 controlled workflow is absent from the active workflow directory. Its C4-only exception policy and historical documents were neither extended nor reactivated; the default deployment gate remains strict. No predeploy hook is present in `firebase.json`.

## Exact artifact and Linux packaging gate

`deployment-toolchain/c5-reviewed-manifest.json` contains the exact **36 export names**, all **38 composite index definitions** plus field overrides, pinned Sharp version, and SHA-256 of 73 Functions/config/rules/workflow/toolchain/lockfile files. C4 had 26 indexes; the 12 additions comprise nine media and three inventory indexes. `scripts/c5-artifact.mjs` compares the entire reviewed structure, not counts alone. Its test rejects export, index, source hash and target drift. `pack-clean.mjs` checks the actual Firebase CLI ZIP against the complete nonignored Functions source file set. The manifest is a PR review baseline, not a substitute for a protected-branch commit and immutable deployment artifact digest. Regenerate the manifest for review after **any** further source change; CI never records it automatically.

The hosted PR `deployment-toolchain` job now performs credential-free Node 22 clean installation of production Functions dependencies with lifecycle scripts disabled, strict audits of both installed graphs, the exact manifest test, real Sharp PNG decode and full/thumbnail WebP generation, and Firebase ZIP packaging. The Functions job independently checks syntax, units and runtime audit. On isolated local Node **22.23.5**, `npm ci` completed for Functions (212 packages), deployment tooling (587) and firebase-tests (760); Sharp 0.35.6 decoded and generated both renditions on **Windows x64**, and CLI 15.38.1 ZIP packaging matched 62 Functions source files. Hosted Linux x64 native packages and packaging remain **unverified until PR CI runs**. Some firebase-tests SDK packages declare Node >=24.12 despite a successful Node 22 installation and demo integration; hosted Node 22 rules/integration remain an explicit compatibility check. No system-wide Node installation changed.

## Legacy media registry migration

`functions/admin/media/legacy-media-inspect.js` now distinguishes malformed references, already-modern references, verified legacy objects and exact registered identities. It validates approved staging/demo URL shape, byte length, MIME, dimensions, generation and SHA-256. The new `legacy-media-backfill.js` requires a separately reviewed manifest containing every source-field descriptor and its exact evidence; IDs derive from the source path and field. Pages are bounded to 25 source documents, one at a time. A changed source, object, manifest, identity or registry record holds the page. Writes create only `LEGACY_APPROVED` registry documents and a checkpoint with the last page's IDs; they do **not** alter existing catalog references, URLs or Storage objects. A crash before checkpoint repeats safely because IDs and record comparisons are deterministic. An initial `inspect` is write-free; `dry-run` compares a reviewed manifest; `apply` requires exact staging project, environment, SHA-256 and confirmation, then resumes only from its checkpoint. `verify` reads all bounded pages and confirms registration. A catalog assignment can reuse the verified legacy descriptor while preserving its original URL. Unknown assets never gain approval from a URL alone.

For staging, store the reviewed JSON outside Git. In an authorized, isolated PowerShell session, set `$env:GCLOUD_PROJECT='trennex-staging-ebbeb'`; ensure `FIRESTORE_EMULATOR_HOST` and `FIREBASE_STORAGE_EMULATOR_HOST` are unset; use short-lived staging-only ADC. Run each source and repeat with returned `nextCursor` until null:

```powershell
node functions/admin/media/migrate-legacy-media.js inspect trennex-staging-ebbeb categories
node functions/admin/media/migrate-legacy-media.js inspect trennex-staging-ebbeb brands
node functions/admin/media/migrate-legacy-media.js inspect trennex-staging-ebbeb products
node functions/admin/media/migrate-legacy-media.js inspect trennex-staging-ebbeb variants
```

Review all records and build a private manifest from exact eligible inspection entries. Hold on any invalid, missing, conflicting or unreviewed descriptor. Compute its file SHA-256 with `Get-FileHash -Algorithm SHA256 -LiteralPath <manifest-path>` and pass the lowercase hex as `<sha>`:

```powershell
node functions/admin/media/migrate-legacy-media.js dry-run trennex-staging-ebbeb <manifest-path> <sha>
node functions/admin/media/migrate-legacy-media.js apply trennex-staging-ebbeb <manifest-path> <sha> BACKFILL-LEGACY-MEDIA:trennex-staging-ebbeb
node functions/admin/media/migrate-legacy-media.js verify trennex-staging-ebbeb <manifest-path> <sha>
```

Run `dry-run` for each returned `next` position (JSON as the final argument) before approval; repeat `apply` one page at a time until `next:null`, then `verify` **before** allowing new catalog edits. Apply requires separate owner authorization and verified backups. Demo emulator integration passed malformed-reference hold, changed-reference hold, manifest mismatch, interrupted-page replay, post-migration verification and legacy catalog reuse. Storage object replacement during the brief verify/write interval is not atomically locked with Firestore; freeze legacy object edits, retain object generations/backups and hold on any drift.

## Inventory revision and availability

`migrate-inventory.js` retains revision-zero reads, validates `onHand >= reserved`, `available = onHand - reserved`, variant relationships and bounded 50-document pages. The transactional writer adds only missing `revision:1`, never changes quantities, and uses `inventoryMigration/c5` for restart. Checkout and adjustments serialize on the same inventory document and advance revision. Before live apply, review every `nextCursor` page and reconcile invalid records against a Firestore backup:

```powershell
node functions/admin/inventory/migrate-inventory.js inspect trennex-staging-ebbeb
node functions/admin/inventory/migrate-inventory.js dry-run trennex-staging-ebbeb
node functions/admin/inventory/migrate-inventory.js apply trennex-staging-ebbeb BACKFILL-INVENTORY-REVISION:trennex-staging-ebbeb
```

Repeat `apply` until its returned `nextCursor:null` and checkpoint `complete:true`; reinspect all pages, confirm no missing revisions/issues and preserved stock totals. A crash before checkpoint may reprocess a page but cannot bump already revised records again. No live migration ran here.

The inventory trigger has `retry:true` and recomputes from **current** inventory inside a transaction, so duplicate or delayed events do not reapply stale event payloads. Invalid stock/missing inventory or more than 50 active variants is logged by code and held rather than retried forever. The catalog allows at most 50 total variants, matching the projection bound. Checkout reads actual stock, never the eventually consistent product hint. The operator-only `reconcile-availability.js` can inspect one product and, after separate approval, transactionally repair that one projection with exact staging project and product confirmation. Inspect first, compare the product and inventory revisions, stop on malformed records or unexplained stock, apply only after approval, then inspect again:

```powershell
node functions/admin/inventory/reconcile-availability.js inspect trennex-staging-ebbeb <product-id>
node functions/admin/inventory/reconcile-availability.js apply trennex-staging-ebbeb <product-id> RECONCILE-AVAILABILITY:<product-id>
```

## IAM, indexes and cost

Storage Rules read two Firestore documents per pending upload: `mediaUploadTickets/{id}` and `adminRoleGrants/{uid}`. Firebase documents a maximum of two documents per Rules evaluation and bills those reads. The staging Storage service agent is `service-<PROJECT_NUMBER>@gcp-sa-firebasestorage.iam.gserviceaccount.com`; verify its effective `roles/firebaserules.firestoreServiceAgent` binding using `gcloud projects describe trennex-staging-ebbeb --format='value(projectNumber)'` and `gcloud projects get-iam-policy trennex-staging-ebbeb --format=json`, including Google-provided grants. Earlier owner-reported IAM evidence is historical; reverify before deploy. If absent, **hold** and request separate IAM approval. The supported service-agent role would be granted to that agent on the staging project only, never to a human or production identity. See [Firebase cross-service Rules guidance](https://firebase.google.com/docs/rules/manage-deploy) and [Storage Rules document limits](https://firebase.google.com/docs/storage/security/rules-conditions).

Back up the current index specification with `node deployment-toolchain/node_modules/firebase-tools/lib/bin/firebase.js firestore:indexes --project trennex-staging-ebbeb > <private-backup-file>`. Compare each of the 12 new definitions in `c5-reviewed-manifest.json` against the staging listing after deploy and require all composite indexes `READY` before enabling C5 traffic or migration. No index was deployed here.

Planning assumptions, **not a bill quote**: 100 uploads/month at up to 10 MiB can temporarily hold up to about 1 GiB of source bytes plus immutable derivatives and backups; each upload adds ticket/grant Rules reads, registry/ticket/quota writes, processing CPU/memory and Storage operations. 1,000 stock changes/month add at least 1,000 trigger invocations, movement/audit/replay writes and up to 50 variant/inventory reads per product projection. Twelve indexes add storage and index build usage. Costs depend on actual source sizes, retained quarantine, region, Firestore document counts, traffic and free-tier eligibility. Capture staging counts, retention and billing alerts before approval. See [Firebase pricing](https://firebase.google.com/pricing) and [Firestore billing](https://firebase.google.com/docs/firestore/pricing).

## Consolidated staging sequence and holds

1. Integrate both development branches with their current `origin/master` histories through reviewed PRs. Exclude `.idea`, private env, credentials, debug logs and build output. Require all hosted CI, especially Linux Node 22/Sharp and strict audits, to pass. Record reviewed commit, exact manifest and deployment package digest. No current hosted C5 result is claimed.
2. Separately authorize **read-only staging preflight**. Verify project ID/number, deployed Functions revision and export set, current Firestore/Storage Rules release IDs, index inventory, Storage bucket/generation inventory, IAM, catalog/checkout health, quotas and current data counts. Stop on unknown baseline or production access.
3. After separate backup authorization, run a managed Firestore export to the protected staging backup bucket, copy relevant existing Storage objects with versions/generation/hash manifest, and preserve current Rules/index JSON and restore instructions outside Git. Verify export completion and sample restore feasibility. Do not overwrite newer orders or inventory with a blanket rollback after migration.
4. Obtain any separate cross-service Rules IAM approval. Reverify service-agent principal and role. Inspect/dry-run both migrations against fresh staging state and reviewed manifests. Hold on collisions, changed object generations, invalid stock, missing references or index drift.
5. Only after explicit deployment approval, dispatch the existing **strict** `Deploy Firebase staging` workflow from protected master with `confirm_project=trennex-staging-ebbeb`. It runs checks and zero-finding audits before short-lived staging WIF, then deploys Functions, Firestore Rules/indexes and Storage Rules together. Do not use retired C4 controlled exception or deploy to production. Do not deploy Web Hosting (C9).
6. Verify all 36 exports, all 38 indexes READY, rule releases, upload service-agent permission and Android checkout/catalog baseline. Keep new C5 writes closed on any mismatch.
7. With separate migration approvals, run the exact media and inventory inspect/dry-run/apply/verify commands above, one bounded page at a time. Record checkpoints and audit evidence privately. Do **not** rerun C4 catalog migration or seed publisher.
8. Start Web Admin locally against the approved staging configuration. Perform one combined live acceptance pass: authorized/unauthorized media upload and assignment, pending recovery and archive, inventory adjustment/revision conflict/movement/reconciliation, Android image/catalog/stock/checkout and actual App Check monitoring. Review browser widths 1440, 1024, 768, 390 and 320 px. Preserve earlier deferrals as deferred.
9. Stop and investigate on strict audit failure, new dependency drift, failed hosted packaging, IAM/index/rule mismatch, incomplete backup, migration hold, stale projection without reviewed recovery, unauthorized access or checkout regression. Before migration, redeploy only a previously reviewed baseline if safe; after migration, use targeted recovery under separate approval. Existing references and approved objects are not automatically deleted.

## Browser acceptance checklist and evidence limit

The disconnected Vite server started locally, but computer-use failed **before navigation** because the local CUA runtime could not resolve `_virtual/Hashing.js`. No browser screenshot, viewport result or browser-to-demo Firebase Web SDK transfer was obtained. A demo emulator script exercising the trusted media and catalog services is useful backend evidence, but is not a browser SDK test. The current Web Firebase initialization has no demo-emulator connector; add a test-only connector in a separate reviewed change if automated browser-to-demo coverage is required. Do not point the staging application at a demo project by changing private environment files. At C5.6.2 or live acceptance, the owner should verify at 1440, 1024, 768, 390 and 320 pixels: upload ticket → exact Storage path → generation-based finalize → approved media selection → saved catalog reference; inventory adjustment → movement/revision → operation recovery; authorization revocation and narrow-screen access. Capture browser/network evidence without tokens or sensitive payloads.

## Git integration preparation

The following commands stage **only this C5.6.1 batch**. Already committed C4/C5 branch changes require normal reviewed branch integration, not restaging. Run from each named repository and review `git diff --cached --name-status` before any commit. The six `.idea` files, private configuration, generated outputs and logs must remain excluded.

```powershell
Set-Location 'D:\AndroidStudioProjects\TrenNex'
git add -- .github/workflows/pr-validation.yml ADMIN_C56_PREDEPLOYMENT_READINESS.md DEVELOPMENT_STATUS.md deployment-toolchain/c5-reviewed-manifest.json deployment-toolchain/scripts/c5-artifact.mjs deployment-toolchain/scripts/c5-artifact.test.mjs deployment-toolchain/scripts/sharp-smoke.mjs deployment-toolchain/scripts/pack-clean.mjs functions/admin/inventory/inventory-integration-test.js functions/admin/inventory/reconcile-availability.js functions/admin/media/legacy-media-backfill.js functions/admin/media/legacy-media-inspect.js functions/admin/media/legacy-media-inspect.test.js functions/admin/media/media-integration-test.js functions/admin/media/media-repository.js functions/admin/media/migrate-legacy-media.js functions/package.json
git diff --cached --check
git diff --cached --name-status

Set-Location 'D:\web projects\TrenNex-Admin'
git add -- DEVELOPMENT_STATUS.md
git diff --cached --check
git diff --cached --name-status
```

Recommended backend commit: `feat: prepare consolidated C5 staging validation and backfills`. Recommended Web Admin documentation commit: `docs: record C5 predeployment verification`. No commit or push is authorized by this plan. Before PR creation, fetch each repository's master, merge it into the existing development branch without rewriting history, review conflicts and regenerated manifest hashes, then run affected checks. Open separate backend and Web Admin PRs to `master`; require hosted CI and review before any staging authorization.

**Readiness:** C5.6.2 PR integration is **conditionally GO** after the exact manifest is updated for the final reviewed source and hosted checks are prepared. **Staging deployment is NO-GO** until branch integration, hosted Linux packaging, IAM, baseline, backups, migration evidence, browser/Web SDK acceptance plan and separate owner approvals are complete. No live Firebase access, deployment, IAM change, migration, commit, push or merge occurred in C5.6.1.
