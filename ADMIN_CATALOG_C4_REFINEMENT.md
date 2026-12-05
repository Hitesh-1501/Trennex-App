# C4 consolidated pre-deployment refinement — 2026-12-04

**Status:** C4.1–C4.5 are locally implemented. This is a local quality gate within major milestone C, development phase C4; C4.6 staging deployment and live acceptance have not begun. This report supersedes earlier *current status* statements in the C4.1–C4.5 implementation records, which remain dated history. No live Firebase, production, IAM, grant, App Check enforcement or Android application source change occurred.

## Targeted dependency security check — 2026-12-04

The earlier **nine moderate** result below is historical. A fresh pre-upgrade `npm audit --json` listed the following **nine package entries** while its metadata counted **eight moderate vulnerabilities**; npm's package-entry and summary counts differ. The single disclosed root advisory was [GHSA-w5hq-g745-h8pq / CVE-2026-41907](https://github.com/advisories/GHSA-w5hq-g745-h8pq): `uuid` versions below 11.1.1 (including installed 9.0.1) can silently partially write a caller-supplied short/out-of-range buffer in the `v3`, `v5` or `v6` **API methods**. The other eight entries were npm metavulnerabilities inherited through dependency paths, with no separate advisory ID in this report.

| Affected installed package | Runtime dependency path before upgrade | Direct use and fix |
| --- | --- | --- |
| `uuid@9.0.1` | `firebase-admin` → Firestore/Storage transport → `google-gax`, `gaxios` or `teeny-request` → `uuid` | Root advisory. App code does not call `uuid` or pass UUID output buffers. Patched `uuid` lines start at 11.1.1, 12.0.1 or 13.0.1; forcing an override across transport majors was rejected. |
| `gaxios@6.7.1` | `firebase-admin` → Firestore/Storage → Google authentication/HTTP transport → `gaxios` → `uuid` | Runtime transport; npm advertised a transitive fix. |
| `google-gax@4.6.1` | `firebase-admin` → `@google-cloud/firestore` → `google-gax` → `uuid`/`retry-request` | Runtime Firestore transport; fixed through Admin SDK major update. |
| `retry-request@7.0.2` | `firebase-admin` → Storage or Firestore transport → `retry-request` → `teeny-request` | Runtime transport package; fixed through Admin SDK major update. |
| `teeny-request@9.0.0` | `firebase-admin` → `@google-cloud/storage`/`retry-request` → `teeny-request` → `uuid` | Runtime installed; this Functions code does not call Admin Storage directly. |
| `@google-cloud/firestore@7.11.6` | `firebase-admin` → Firestore → `google-gax` | Runtime and directly reached by catalog, dashboard, migration, checkout and audit code. |
| `@google-cloud/storage@7.22.0` | `firebase-admin` → Storage → `retry-request`/`teeny-request` | Runtime installed, but no direct Admin Storage call was found in Functions. |
| `firebase-admin@13.10.0` | Direct production dependency → Firestore/Storage chain | Runtime, with Auth and Firestore used. npm offered 14.5.1. |
| `firebase-functions@6.6.0` | Direct production dependency, peer on vulnerable Admin SDK | Runtime callable host; npm offered 7.4.0 for compatible Admin 14 peer support. |

All entries were **production dependencies**; none were test-only development dependencies. The advisory's buffer precondition was not identified in application code, so direct exploitability here was unconfirmed, but the vulnerable transitives shipped in the callable runtime. The package graph was corrected instead of relying on reachability alone.

`functions/package.json` and its lockfile now resolve `firebase-admin@14.5.1` and `firebase-functions@7.4.0`, with `@google-cloud/firestore@9.4.1` and `@google-cloud/storage@8.4.0`. Admin 14 requires Node 22+, drops legacy namespace imports and updates its Firestore/Storage dependencies; this repository uses modular imports. Functions 7.4.0 accepts Admin 14 as a peer and declares Node 18+. [Firebase Admin release notes](https://firebase.google.com/support/release-notes/admin/node) and [Functions 7.4.0 release notes](https://github.com/firebase/firebase-functions/releases/tag/v7.4.0) were reviewed. No `npm audit fix --force`, dependency override or unrelated package was added.

**Post-upgrade verification on temporary Node 22.23.5:** `npm ci` exit 0; `npm run check` exit 0; `npm test` **51/51**, exit 0; Firestore/Storage emulator rules **38/38**, exit 0; category/brand migration and product/variant/recovery demo-emulator integrations exit 0; auth/firestore/functions demo-emulator checkout, Shopping Assistant, roles, session and dashboard integration exit 0; `npm audit --audit-level=low` **0 vulnerabilities**, exit 0. All callable definitions loaded in the Functions emulator. The local demo emulator is evidence of compatibility, not hosted staging runtime or live behavior.

**Mutation recovery review:** The Web Admin stores only UID/grant-scoped operation ID, slot and expiry in `sessionStorage`; the exact request payload remains in memory. An `UNCONFIRMED` result retains the marker and blocks catalog children, so it cannot automatically start a fresh mutation. The stored expiry is not used to silently clear a marker: an expired marker still requires trusted reconciliation. Closing a browser session may discard session storage; reopening then has no automatic retry, but an operator could manually submit the same business intent with a new operation ID. That residual manual duplicate risk requires checking the trusted audit/target before retry, especially after a lost browser session. Reconciliation requires current Auth/catalog grant and the original grant version; a changed or revoked grant fails closed. Neither the browser nor an absent audit record can prove that an in-flight operation has failed. These limits remain an operator procedure for C4.6, not a silent success or retry path.

## Backend contracts and corrections

- The six category/brand and nine product/variant mutation/list/detail callables retain their strict requests, versioned allowlisted responses, exact catalog scope, revision checks, bounded queries and transactional audit/replay records. `openMutation` now binds replay to the original **grant version** as well as actor, action, target and request hash; a new grant cannot replay an old operation.
- `getAdminCatalogReferences` accepts explicit arrays of up to 25 category and 25 brand IDs (50 combined), returns only found allowlisted identity/name/active/revision and approved category icon metadata, and revalidates the same trusted catalog grant before returning. This resolves selector-page reference names without catalog-wide scans.
- `reconcileAdminCatalogOperation` accepts an operation UUID and returns `COMMITTED` with bounded action/target/revision metadata only if the immutable audit belongs to the current UID **and grant version**, or `UNCONFIRMED`. It never returns the replay payload or an arbitrary audit document. The same trusted catalog session and READY marker are required. A revoked or changed grant fails closed.
- `getAdminProductReadiness` accepts a product ID and returns a revision-bound, advisory `ready` result with fixed reason codes for draft state, required identity/text, active root category/brand, approved product media, at least one active valid variant, valid prices and matching inventory records. At most 50 variants are inspected. It returns no quantities or private inventory documents. A valid zero-stock variant can publish; `publishAdminProduct` still rechecks all requirements transactionally.
- Bounded variant list summaries now include an approved image or `null`; the list uses the existing query snapshots and adds no per-row detail read. Existing category and product media URL/path validation now enforces explicit length bounds.

## Migration and security review

The migration CLI retains explicit demo/staging project guards, production prohibition, paged inventory, inspect and write-free dry-run, idempotent reservation/revision/counter backfill and fail-closed mutation gating. Backfill now rejects malformed marker state, sets `MIGRATING` transactionally, re-inventories and checks conflicts before `READY`, and leaves a failed/interrupted run unavailable for a reviewed rerun. Local emulator fixtures cover missing/corrupt state, repeated runs, collision handling and zero-stock initialization. A Firestore transaction cannot be atomic with a later Auth revocation; current token/grant checks and transaction-time grant verification remain the documented boundary. The migration was **not run on staging**. Review data, publishers, indexes, credentials, dry-run output and a rollback/hold plan before any C4.6 backfill.

Firestore/Storage rules still deny direct client catalog writes; customer reads exclude draft/archived products and inactive variants. Android catalog resolver, cart/wishlist, checkout and Shopping Assistant code paths were reviewed against root-category, legacy ID, current price/stock and historical order snapshot behavior. Local staging unit/build/lint passed without an Android source edit. Physical device behavior remains C4.6 acceptance.

## Performance and verification

Reference lookup is at most 50 document reads plus bounded grant/marker checks. Readiness performs one product read, at most 50 variant reads and bounded reference/inventory reads; publication still uses its transaction. Variant thumbnails reuse list snapshots. Cursor lists, filter constraints and exact cache invalidation avoid full catalog downloads and N+1 detail calls. These are local bounds, **not** measured cloud latency or billing; milestone D owns scale beyond the current 50-variant transaction cap. Checkout stock changes can leave stored parent availability stale until the planned C5 aggregate design.

- `functions/npm run check`: pass (exit 0).
- `functions/npm test`: **51/51** pass (exit 0).
- Category/brand and product/variant Firestore emulator integration: pass on isolated `demo-trennex` (exit 0), including migration, reference, readiness and reconciliation scenarios.
- `firebase-tests/npm test`: **38/38** Firestore/Storage rules tests pass (exit 0).
- Existing local Functions integration: checkout, Shopping Assistant, admin roles/session and dashboard pass on demo emulators (exit 0).
- `npm run validate:catalog`: pass; 10 categories, 8 brands, 11 products, 15 variants, 3 banners, 3 home sections and 24 assets.
- Android `:app:testStagingUnitTest :app:assembleStaging :app:lintStaging --offline`: pass (exit 0); local test XML was recounted as **23/23** across six suites with zero failures.
- **Historical pre-upgrade** `functions/npm audit --audit-level=low`: exit 1, **9 moderate, 0 high, 0 critical** at the earlier C4 snapshot. The current paired SDK upgrade and Node 22 verification are recorded above; the final audit has **0 vulnerabilities** and exits 0. No `--force` upgrade was applied.

## Changed-file inventory

Documentation: `ADMIN_CATALOG_C421.md`, `ADMIN_CATALOG_C422.md`, `DEVELOPMENT_STATUS.md`, `PLAN.md`, `README.md`, `TRENNEX_FEATURE_ROADMAP.md`, and this report. Backend implementation/test/lockfile: `functions/admin/catalog/catalog-integration-test.js`, `catalog-lifecycle.js`, `catalog-migration.js`, `catalog-repository.js`, `catalog-support.js`, `catalog-support.test.js`, `product-integration-test.js`, `variant-repository.js`; `functions/index.js`, `functions/package.json`, `functions/package-lock.json`.

Pre-existing unrelated working-tree files are preserved: six untracked `.idea/*.xml` files, `ADMIN_CATALOG_C41.md` and `functions/admin/catalog/catalog-response.test.js`. Four files already had modifications before this task: `ADMIN_CATALOG_C421.md`, `DEVELOPMENT_STATUS.md`, `functions/admin/catalog/catalog-integration-test.js` and `catalog-repository.js`; their existing content was retained. Nothing is staged or committed.

## Remaining C4.6 gates

Reviewed staging migration/index ordering and deployment; live callable/UI/Android acceptance; actual cloud query cost/latency; physical-device checks; hosted Web App Check and project-wide enforcement readiness; temporary administrator cleanup. The original 17 owner requests, A+B deferrals, C2 conditional limits and C3 conditional acceptance remain at their prior documented statuses. No commit, push or PR was created.
