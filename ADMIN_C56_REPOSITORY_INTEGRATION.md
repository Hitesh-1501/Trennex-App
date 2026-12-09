# C5.6.2 repository integration and hosted CI preparation

**Prepared 2026-12-09.** This record covers local integration preparation for Milestone C, development phase C5, execution step C5.6.2. It is not staging deployment or C5 live acceptance. The original 17 owner requirements, A+B deferrals and C2–C4 conditional limits retain their documented status. C6 remains on hold.

## Current PR #26 Linux Sharp and packaging correction — 2026-12-09

[Backend PR #26](https://github.com/Hitesh-1501/Trennex-App/pull/26) at head `3b118134f04c1d290b9b3cdbf055b2b99c5c7107` ran [PR validation 48344211912](https://github.com/Hitesh-1501/Trennex-App/actions/runs/48344211912). Android staging, Functions, Firebase emulators and catalog passed. In `deployment-toolchain`, clean installs, strict zero-finding audits, exact 36-export/38-index/73-file manifest and drift tests **2/2** passed. The Linux Sharp step failed before image processing at `sharp-smoke.mjs:9`: `require.resolve('@img/sharp-linux-x64')` raised `ERR_PACKAGE_PATH_NOT_EXPORTED`. ZIP packaging was skipped. Node was **22.23.5**.

**Confirmed package contract:** pinned `@img/sharp-linux-x64@0.35.6` exports `./sharp.node`, `./package` and `./versions`, but no root. Pinned `@img/sharp-libvips-linux-x64@1.3.5` exports `./binary`, `./package`, `./lib` and `./versions`, but no root. The installed Windows native package has the same root restriction; the regression test reproduces it locally. Both Linux packages are present as optional entries with integrity digests in the unchanged `functions/package-lock.json`; the hosted failure path proves the native Sharp package was installed. The smoke script now resolves only supported subpaths, checks package versions and nonempty native files, loads Sharp, decodes PNG, generates full and thumbnail WebP, verifies dimensions and independently checks both output SHA-256 values. It does not skip processing or relax the native check.

**Remaining workflow review:** `npm ci --prefix functions --omit=dev --ignore-scripts` installs pinned production dependencies and platform-selected optional binaries before Sharp executes; `require('sharp')` itself loaded in the failed hosted run. The current Ubuntu packaging step uses Python 3 standard-library `zipfile` to inspect Firebase CLI 15.38.1's ZIP, with no credentials or deployment authority. A concrete integrity gap was found: `pack-clean.mjs` previously compared ZIP entry names only. It now also compares SHA-256 of every archived file byte-for-byte with the reviewed Functions source, including `package.json` and `package-lock.json`. The dependency graph is not shipped inside this ZIP; the lockfile, npm integrity fields, clean install and strict audits govern dependency selection. No workflow, lockfile, runtime dependency, application feature or deployment approval gate changed.

Only **two** reviewed C5 manifest digests changed after exact field/path review: `deployment-toolchain/scripts/sharp-smoke.mjs` and `deployment-toolchain/scripts/pack-clean.mjs`. Exports, indexes, overrides, Sharp pin, target and all other 71 file hashes remained identical. The manifest and test scripts remain separate from application code; feature-first boundaries and strict staging WIF/audit policy remain unchanged.

**Targeted results on Windows Node 22.23.5:** exact C5 manifest **36/38/73** passed; native-export/line-ending/drift tests **3/3** passed; Sharp decoded PNG and produced validated full/thumbnail WebP; Firebase CLI ZIP matched **62/62 names and byte hashes**. A temporary clean LF Git archive with the reviewed correction files overlaid passed the manifest, tests **3/3** and Sharp smoke, then was removed. A separate execution of the same Python `zipfile` digest expression used on Linux matched all **62** files. Deployment-toolchain lockfile, installed deployment graph and Functions production audits each found **zero vulnerabilities**. PR and deployment workflow YAML, Node 22 step ordering, credential-free preparation and the unchanged strict staging gate were verified; `git diff --check` passed. Docker's Linux engine is not running and WSL has no usable Linux Node distribution, so genuine Linux execution remains **pending the hosted PR rerun**. The reviewed package export metadata and local Python ZIP path reduce, but do not replace, that hosted evidence.

**Current owner-side staging commands** (review and execute separately; not run here):

```powershell
Set-Location 'D:\AndroidStudioProjects\TrenNex'
git status --short
git add -- deployment-toolchain/scripts/sharp-smoke.mjs deployment-toolchain/scripts/pack-clean.mjs deployment-toolchain/scripts/c5-artifact.test.mjs deployment-toolchain/c5-reviewed-manifest.json ADMIN_C56_REPOSITORY_INTEGRATION.md DEVELOPMENT_STATUS.md
git diff --cached --check
git diff --cached --name-status
git commit -m 'fix: verify exported Sharp binaries and packaged source in CI'
git push origin codex/trennex-development
```

Leave the six unrelated `.idea` files untracked. The existing PR #26 will rerun on a reviewed push. Do not merge or begin staging preflight until **all five jobs** pass and the deployment-toolchain log shows Linux Sharp image generation plus 62-file byte-verified ZIP packaging. Successful hosted CI is not authorization to deploy, change IAM, migrate or access production.

## Historical PR #26 manifest correction — 2026-12-09

[Backend PR #26](https://github.com/Hitesh-1501/Trennex-App/pull/26) at head `300cb62522a0e5f02404570c596297525e708b7d` failed [PR validation run 48340947377](https://github.com/Hitesh-1501/Trennex-App/actions/runs/48340947377) in `deployment-toolchain` at the exact C5 manifest step. Android staging, Functions, Firebase emulators and catalog jobs passed. The deployment-toolchain lockfile/install/runtime audits passed with **zero vulnerabilities**; drift tests, Linux Sharp and ZIP packaging were skipped after the manifest failure. GitHub's synthetic PR merge commit `9f6b987919157409105403294883707f88cb8cc6` has **no file differences** from the PR head according to the commit comparison, so repository integration did not cause the mismatch.

**Confirmed cause:** Local Git has `core.autocrlf=true`, `.gitattributes` pins only `gradlew` to LF, and `git ls-files --eol` shows Git-index LF versus Windows-worktree CRLF for protected files. The C5.6.1 manifest recorded SHA-256 of the raw Windows worktree bytes. On Linux, `actions/checkout` materialized the committed LF bytes. Comparing all 73 reviewed paths with `git show HEAD:<path>` found **49 mismatches, all exactly CRLF-to-LF conversions**, zero other byte differences. The other 24 paths matched. The 49 paths were:

```text
.github/workflows/deploy-staging.yml
.github/workflows/pr-validation.yml
deployment-toolchain/package-lock.json
deployment-toolchain/package.json
deployment-toolchain/scripts/pack-clean.mjs
firebase.json
firestore.indexes.json
firestore.rules
functions/admin-authorization.js
functions/admin-authorization.test.js
functions/admin-roles.js
functions/admin-roles.test.js
functions/admin/catalog/catalog-callables.js
functions/admin/catalog/catalog-cursor.js
functions/admin/catalog/catalog-integration-test.js
functions/admin/catalog/catalog-keys.js
functions/admin/catalog/catalog-lifecycle.js
functions/admin/catalog/catalog-migration.js
functions/admin/catalog/catalog-repository.js
functions/admin/catalog/catalog-response.test.js
functions/admin/catalog/catalog-support.js
functions/admin/catalog/catalog-support.test.js
functions/admin/catalog/catalog-validation.js
functions/admin/catalog/catalog-validation.test.js
functions/admin/catalog/migrate-catalog.js
functions/admin/catalog/product-callables.js
functions/admin/catalog/product-integration-test.js
functions/admin/catalog/product-repository.js
functions/admin/catalog/product-validation.js
functions/admin/catalog/product-validation.test.js
functions/admin/catalog/variant-repository.js
functions/admin/dashboard/dashboard-metrics.js
functions/admin/dashboard/dashboard-metrics.test.js
functions/admin/dashboard/dashboard-repository.js
functions/admin/dashboard/dashboard-repository.test.js
functions/admin/dashboard/dashboard-service.js
functions/admin/dashboard/dashboard-validation.js
functions/admin/dashboard/get-admin-dashboard.js
functions/admin/dashboard/get-admin-dashboard.test.js
functions/admin/sessions/get-admin-session.js
functions/admin/sessions/get-admin-session.test.js
functions/assistant-core.js
functions/assistant-core.test.js
functions/index.js
functions/integration-test.js
functions/manage-staging-admin.js
functions/package-lock.json
functions/package.json
storage.rules
```

Exports, all 38 index definitions, field overrides, target and Sharp version were identical. No protected file was missing or ignored, path separator or sort order differed, and the PR merge tree added no content. The hosted job ran `npm ci` before comparison; the local lockfile still matches the committed LF blob after line-ending normalization, and the hosted log reports no lockfile rewrite. Thus there is no evidence of dependency-installation drift.

The validator now hashes strict UTF-8 text after normalizing only CRLF to LF, the canonical Git form. It rejects invalid UTF-8, NUL and lone CR. It still compares exact file paths and SHA-256 values, export names, index definitions, field overrides, staging target and pinned Sharp. Diagnostics identify missing, added and changed file paths separately, without printing file contents or secrets. The reviewed manifest changed **50 hashes** only: the 49 proven line-ending equivalences above and the validator's own reviewed source hash. Every unchanged field and file path was asserted before recording those new hashes. The drift tests now cover LF/CRLF equivalence, actual content drift, missing/extra paths, index/field/export/Sharp/target drift and invalid bytes.

**Targeted verification:** Windows Node 22.23.5 exact validation passed (36 exports, 38 indexes, 73 files); drift tests **2/2** passed; Firebase CLI 15.38.1 ZIP matched **62** Functions files. A temporary clean `git archive HEAD` checkout with the three reviewed correction files overlaid, LF bytes and its own minimal Git index passed exact validation and tests **2/2**. That temporary tree was removed. `git diff --check` passed. WSL exposes only the Docker Desktop utility distribution; a usable local Linux Node 22 environment was unavailable. Hosted Linux validation remains pending a PR rerun. The strict deployment workflow, security audits, credential isolation, application source and lockfiles were not changed.

**Current staging and commit instructions** (owner review only; not executed here):

```powershell
Set-Location 'D:\AndroidStudioProjects\TrenNex'
git status --short
git add -- deployment-toolchain/scripts/c5-artifact.mjs deployment-toolchain/scripts/c5-artifact.test.mjs deployment-toolchain/c5-reviewed-manifest.json ADMIN_C56_REPOSITORY_INTEGRATION.md DEVELOPMENT_STATUS.md
git diff --cached --check
git diff --cached --name-status
git commit -m 'fix: make C5 manifest validation line-ending independent'
git push origin codex/trennex-development
```

Do not stage the six unrelated `.idea` files. PR #26 already exists; pushing the reviewed commit would rerun its five jobs. Do not create another PR. Merge or staging preflight remains **NO-GO** until the deployment-toolchain job completes its Linux manifest, Sharp and ZIP steps and all required jobs pass on the reviewed head. A successful PR run does not authorize Firebase deployment, IAM changes or migrations.

## Historical pre-PR C5.6.2 preparation snapshot

The remaining sections record the state before PR #26 and its hosted failure. The current correction and staging commands above supersede their older PR creation and validation instructions.

## Repository position and conflict review

| Repository | Existing development branch | Refreshed `origin/master` | Local merge commit | Master behind / development ahead |
| --- | --- | --- | --- | --- |
| Android / Firebase backend | `codex/trennex-development` | `9919f236c2237a772fbbd83cb396bf6ae8c6e992` | `2ccf9428a8a08bc98e3fc2a49753aa67075fa464` | 0 / 9 |
| Web Admin | `codex/trennex-admin-development` | `bd12b68a8f5f82b158f68cf6ba92a2d3c476cc40` | `04636be181f74de9d77c525e0bab2290bc753a60` | 0 / 9 |

Both development branches matched their remote development refs before integration. `git fetch` refreshed master and development refs. The backend master-only tree difference from the common base was a six-line `README.md` removal; Web master had no tree difference. Normal `git merge --no-edit origin/master` completed in both branches without conflicts, rebasing, forced updates or source overwrites. Compared with the pre-merge development tips, backend changed **only `README.md`** and Web changed **no files**. The C4 Sports correction, C5.1–C5.6.1 implementation, all application functionality, rules, lockfiles and workflow source remain present. The backend's six unrelated `.idea` files remain untracked; they must not be staged. Neither merge was pushed.

The backend PR diff against current master includes the committed C4 asset correction and C5 media, inventory, catalog, checkout, rules, indexes, tests, CI and documentation changes listed by `git diff --name-status origin/master...HEAD`. The Web PR diff includes media/inventory features and catalog integration within `src/features`, shared schemas and Firebase initialization within `src/lib`, route composition, design-system styles, tests and documentation. Feature-first ownership remains intact: backend trusted media and inventory modules own privileged operations; catalog validates references; checkout retains actual-stock authority; Web services invoke SDK callables, hooks coordinate data, components render, and shared modules do not import feature internals. The Web architecture test checks feature boundaries and cycles. No new runtime dependency, production configuration, direct Web privileged write or Obsidian & Copper change was introduced in C5.6.2.

## Deployment artifact and security

After both merges, `node deployment-toolchain/scripts/c5-artifact.mjs` verified the unchanged exact reviewed set: **36 Cloud Function exports, 38 composite index definitions, field overrides and 73 hashed source/config/toolchain files**. `functions/package.json` and lockfile pin Sharp **0.35.6**. The Firebase CLI **15.38.1** ZIP check matched **62** Functions source files. The backend PR workflow has a credential-free Ubuntu/Node 22 deployment-toolchain job: clean production install with lifecycle scripts disabled, strict installed and lockfile audits, exact manifest drift tests, native Linux Sharp decode/full-size/thumbnail processing and actual Firebase ZIP packaging. Its emulator job runs rules and media, inventory, catalog, checkout/assistant regressions on demo resources. The Android job builds staging and runs unit tests; catalog validation runs separately. The workflow YAML parsed locally.

The active `deploy-staging.yml` remains master-only, staging-environment protected and explicitly targets `trennex-staging-ebbeb`. It runs strict zero-finding Functions and deployment-toolchain audits before short-lived WIF authentication. The retired C4 controlled exception/workflow remains inactive and its expiry was not extended. The Web PR workflow uses Node 22, `npm ci`, local preview, App Check disabled, read-only checkout, no Firebase credentials, and typecheck/lint/non-writing format/tests/build/audit. No hosted C5 job has run yet. The C5 manifest must be regenerated **only after reviewing any covered file diff** introduced by further integration work; CI never updates the baseline automatically.

The `firebase-tests` lockfile contains ten Firebase JS entries declaring Node `>=24.12.0`: `@firebase/ai`, `app`, `app-compat`, `auth`, `auth-compat`, `firestore`, `firestore-compat`, `rules-unit-testing`, `storage` and `storage-compat`. Local Node **22.23.5** clean installation and demo emulator execution succeeded in C5.6.1 despite those engine warnings. This is a declared-support mismatch, not proof of hosted Node 22 compatibility. Do not upgrade or override them blindly. Hosted Ubuntu Node 22 emulator and Sharp jobs are the compatibility gate. Hold integration if clean installation, emulator discovery, rules, Sharp native processing or package verification fails.

## Verification and evidence boundary

New on the merged tree: Functions syntax and **65/65** unit tests passed on isolated Node 22.23.5; exact C5 artifact validation, manifest drift test **1/1**, Windows Sharp full/thumbnail smoke and CLI ZIP packaging passed. Functions, deployment-toolchain, firebase-tests and Web Admin npm audits each reported **zero vulnerabilities** after read-only registry access. Backend and Web workflow YAML parsed. Web Admin Node 22 typecheck, lint, non-writing format, **221/221 tests across 36 files** (including architecture boundaries), and production build passed. The first sandbox Vitest attempt produced no result and was stopped; the outside-sandbox rerun completed successfully with local fixtures and no live Firebase access. Final `git diff --check` passed in both repositories. No credential, environment, generated-output or `.idea` path appears in either proposed PR diff.

C5.6.1 full applicable tests remain valid for the final merged application source because the backend merge changed only `README.md` and Web merge changed no tree files: Firestore/Storage rules **43/43**, demo media/inventory/catalog/checkout/assistant/admin/dashboard integrations, Android `assembleStaging testStagingUnitTest lintStaging` with **23/23** unit tests, Web typecheck/lint/non-writing format/**221/221** tests/build and zero-finding audits. These are **prior local evidence on identical application source**, not newly rerun emulator, Android or browser tests in C5.6.2. No hosted CI success, staging C5 deployment, migration, visual acceptance or live Web SDK behavior is claimed. Browser control failed before navigation in C5.6.1; the owner checklist remains in `ADMIN_C56_PREDEPLOYMENT_READINESS.md`.

## Exact owner-side Git and PR sequence

The current uncommitted C5.6.2 batch is **documentation only**. Review it first, then stage exactly these paths. Keep all six backend `.idea` files, private `.env.local`, credentials, debug logs, `node_modules`, build outputs and generated artifacts out of commits.

```powershell
Set-Location 'D:\AndroidStudioProjects\TrenNex'
git status --short
git add -- ADMIN_C56_REPOSITORY_INTEGRATION.md DEVELOPMENT_STATUS.md
git diff --cached --check
git diff --cached --name-status
git commit -m 'docs: record C5 repository integration and CI readiness'
git push origin codex/trennex-development

Set-Location 'D:\web projects\TrenNex-Admin'
git status --short
git add -- DEVELOPMENT_STATUS.md
git diff --cached --check
git diff --cached --name-status
git commit -m 'docs: record C5 integration and validation status'
git push origin codex/trennex-admin-development
```

The normal master merges are already local. Before pushing, re-fetch and compare `git rev-list --left-right --count origin/master...HEAD` and the remote development refs; if either moved, review and merge the new master history normally, then revalidate any covered artifact changes. Do not force-push. No commit or push in the commands above was executed by this preparation step.

Proposed backend PR title: **Integrate C5 media, inventory and staging validation**. Proposed description: C4 Sports correction; C5 trusted media/catalog integration and inventory/checkout compatibility; guarded backfills; 36-export/38-index exact manifest; Node 22/Sharp/ZIP CI; local Functions 65/65, rules 43/43, demo integrations, Android 23/23; zero-finding audits; hosted and staging acceptance pending. Proposed Web PR title: **Integrate C5 media and inventory admin workflows**. Proposed description: media upload/approval and inventory adjustment/history UI with trusted callable, recovery and grant boundaries; Obsidian & Copper preserved; Node 22 typecheck/lint/format/tests/build/audit evidence; live browser and staging acceptance pending. Create both as draft PRs targeting `master` after the explicit push. Review exact GitHub diff and excluded files before requesting final review. Example commands after pushing:

```powershell
Set-Location 'D:\AndroidStudioProjects\TrenNex'
gh pr create --draft --base master --head codex/trennex-development --title 'Integrate C5 media, inventory and staging validation' --body 'Integrates the reviewed C4 correction and C5 media, inventory, catalog and checkout work. Includes guarded migrations, exact deployment manifest and Node 22 CI. Local tests and zero-finding audits passed; hosted CI and staging acceptance remain pending. See ADMIN_C56_REPOSITORY_INTEGRATION.md.'
Set-Location 'D:\web projects\TrenNex-Admin'
gh pr create --draft --base master --head codex/trennex-admin-development --title 'Integrate C5 media and inventory admin workflows' --body 'Integrates C5 media and inventory admin UI with trusted callable, recovery and grant boundaries. Local typecheck, lint, format, 221 tests, build and zero-finding audit passed; hosted CI and live acceptance remain pending. See DEVELOPMENT_STATUS.md.'
```

Expected backend jobs: `android-staging`, `functions`, `firebase-emulators`, `catalog`, `deployment-toolchain`. Expected Web job: `validate`. Merge only after all required jobs pass on the exact proposed commits, security audits remain zero, native Linux Sharp/ZIP evidence passes, no unexpected diff or secret appears, and reviewers approve both PRs. Hosted PR success is not deployment approval.

## Decision and next gate

**C5.6.2 local repository integration: GO for owner-reviewed documentation commits, pushes and draft PRs.** Both branches contain current master history without conflicts; the reviewed C5 artifact remains valid. **C5 staging preflight: NO-GO until hosted CI and PR review pass.** Then seek separate authorization for read-only staging baseline inspection, IAM verification and backup planning. Actual deployment, index build, legacy media and inventory migrations, live combined acceptance and C6 remain separately gated by `ADMIN_C56_PREDEPLOYMENT_READINESS.md` and owner approval.
