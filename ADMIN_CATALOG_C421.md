# C4.2.1 trusted category and brand backend

> **Historical C4.2.1 snapshot.** Current support callables, grant-bound reconciliation and migration refinements are in `ADMIN_CATALOG_C4_REFINEMENT.md`.

> **C4.3 contract refinement, 2026-12-04:** Bounded list responses now include explicit public `description` for categories and brands and approved `icon` metadata for categories. This addendum supersedes the earlier summary-only list shape below. The existing six callable names, request fields, response envelope version, cursor filters, limits, grant checks and mutation semantics remain unchanged. No staging deployment occurred.

> **Historical accepted C4.2.1 checkpoint.** C4.2.2 product and variant operations are now locally implemented; see `ADMIN_CATALOG_C422.md` and the current `DEVELOPMENT_STATUS.md`. Statements below about C4.2.2 being next describe this checkpoint.

**Local implementation record, 2026-12-03.** Major milestone C remains open. Development phase C4, sub-phase C4.2, execution step C4.2.1 implements the catalog foundation and six category/brand callables. C4.2.2 product/variant operations and combined backend verification are next. C4.6 remains the one reviewed staging deployment and live acceptance sub-phase. No C4 code, rules or indexes have been deployed or live-verified.

The owner approved the C4.1 architecture with `ARCHIVED` as a future nonpublic product state, server-allocated positive `legacyId`, reuse of existing approved media, zero-stock variant initialization, deferred active subcategories, and bounded filters/name-prefix search. Product/variant operations, their prefix search and stock initialization are **not implemented** in this step. Temporary scoped administrator cleanup remains unconfirmed. The historical C4.1 proposal is in `ADMIN_CATALOG_C41.md`.

## Populated structure and boundaries

```text
functions/admin/catalog/
  catalog-validation.js          pure strict request and field validation
  catalog-keys.js                deterministic uniqueness reservation keys
  catalog-cursor.js              bound, structurally validated cursor codec
  catalog-repository.js          bounded queries and transactional lifecycle
  catalog-callables.js           trusted session and sanitized callable boundary
  catalog-migration.js           inventory and idempotent bounded backfill
  migrate-catalog.js             guarded command-line operator entry point
  catalog-validation.test.js     focused pure tests
  catalog-integration-test.js    local Firestore emulator scenario
```

`functions/index.js` exports the six v2 `asia-south1` callables using the existing Node 22 Functions package and Admin SDK initialization. Pure validation and cursor/key calculation contain no Firebase SDK imports; the repository owns Firestore operations. Android's compatibility change stays in its existing product repository layer. No Web Admin source changed.

## Callable contract

All request objects reject unknown fields. All responses use `{schemaVersion:1,result:{...}}`, with allowlisted fields. A mutation response returns the updated category/brand detail. `operationId` is required for every mutation; an edit or activation also requires `expectedRevision`.

| Callable | Request | Result |
| --- | --- | --- |
| `listAdminCategories` | `limit?:1..50`, `cursor?`, `parentId?:ID|null`, `active?:boolean` | `items` with `id,slug,name,active,sortOrder,revision,parentId,level,description,icon` and optional `nextCursor` |
| `saveAdminCategory` | `categoryId?`, `expectedRevision?`, `operationId`, `patch:{name?,description?,sortOrder?,parentId?,iconSourceCategoryId?}` | `category` detail |
| `setAdminCategoryActive` | `categoryId`, `expectedRevision`, `operationId`, `active` | `category` detail |
| `listAdminBrands` | `limit?:1..50`, `cursor?`, `active?:boolean` | `items` with `id,slug,name,active,sortOrder,revision,description` and optional `nextCursor` |
| `saveAdminBrand` | `brandId?`, `expectedRevision?`, `operationId`, `patch:{name?,description?,sortOrder?}` | `brand` detail |
| `setAdminBrandActive` | `brandId`, `expectedRevision`, `operationId`, `active` | `brand` detail |

Creation requires a name and sort order. The server derives a stable slug and document ID from the normalized name; collision fails. New records are inactive with revision 1 and server timestamps. A category can copy an existing category's approved `catalog/categories/` HTTPS icon reference; no media upload occurs. Active root categories require this icon reference. Inactive child categories may be created, but child activation and parent moves are rejected. Category deactivation rejects any active product, active path descendant or active category banner reference; brand deactivation rejects active products. No cascade or delete API exists. All dependency queries use `limit(1)`.

Lists use `sortOrder`, then document ID; at most 50 results plus one lookahead document. A cursor binds kind, active/parent filter, UID and grant version. The server validates the cursor's position against its current document and filter before using it. An edited/deleted cursor document fails rather than silently skipping. A cursor is not a secret or authorization token; it is accepted only after a fresh trusted session check. For arbitrary page jumps a user can start another bounded listing.

### C4.3 public list metadata

List and mutation category `icon` is either `null` or an allowlisted `{storagePath,url,altText?}` object. The path remains beneath `catalog/categories/` with an approved image extension and no traversal segments, and the URL is valid HTTPS. Extra stored icon fields are never returned. Missing descriptions become `""`; missing or unapproved icons become `null`. A present malformed description fails closed rather than exposing arbitrary data. Brand descriptions follow the same empty-string rule. `path` remains a category **mutation-detail** field and is not added to list items. These fields come from already fetched bounded documents: no extra Firestore query or change to cursor behavior is required. The trusted callable still revalidates authorization before returning.

## Security, uniqueness, revisions and audit

Each call uses `requireAdminSession`: a verified nonrevoked bearer ID token, matching trusted admin claim, enabled Auth user, active completed grant and `catalog` scope. Reads revalidate the session before returning. A mutation re-reads the grant/version inside the same transaction as the catalog write and fails closed on revocation or version change. Auth and Firestore are separate systems, so an Auth status change cannot be atomically serialized with a Firestore commit; this is a residual race, not a distributed atomicity guarantee. App Check remains monitoring-only.

Reservations live at `catalogReservations/{kind}_{sha256(value)}` with `{kind,value,targetPath,createdAt}`. Current kinds: category slug, category name scoped by parent, brand slug and brand name. Reusable keys also cover future product slug, positive `legacyId`, global variant ID and normalized uppercase SKU. Reservations commit atomically with the mutation and are retained when a name changes so old names remain unavailable until an explicit future reuse policy is reviewed. The document ID and slug remain stable on edit. Existing records lacking revision/reservations cannot be mutated; a successful backfill and `catalogMigration/c4` READY marker are mandatory. Every update compares `expectedRevision` in the transaction and increments exactly once.

Every successful mutation atomically creates immutable `adminAuditLogs/{operationId}` with schema, action, trusted actor, target, grant version, request hash, server timestamp, bounded before/after summaries and `{id,revision}` result. Full descriptions and media URLs are excluded from audit. A separate server-only `catalogOperationResults/{operationId}` holds the original response snapshot so an identical retry by the same authorized actor returns precisely that response, even after later edits. Conflicting operation ID reuse fails. Client writes to catalog records, reservations, migration state, audit and operation result records are denied by Firestore rules. Existing role-operation audits are unchanged.

## Migration and publisher gate

`migrate-catalog.js` supports `--mode=inspect|dry-run|backfill --project=<id> --confirm=<same id>`. It requires matching `GCLOUD_PROJECT`. `demo-trennex` requires `FIRESTORE_EMULATOR_HOST`; staging requires explicitly selected `trennex-staging-ebbeb`, separate owner approval, `--owner-approved=yes` and approved credentials. Production is not an accepted target. No staging mode was executed here. Inventory scans category/brand/product/variant documents in pages of 50, reports counts, missing or invalid revisions/required fields, duplicate normalized keys, legacy ID collisions and conflicting reservation owners. Dry-run and inspect do not write. Backfill rejects conflicts, writes a MIGRATING marker, adds missing revisions/reservations in small transactions, then marks READY. A failed or interrupted backfill leaves catalog mutations unavailable; a reviewed rerun is idempotent.

The local emulator seed reset removes the new migration/reservation/replay collections. Existing staging migration and media publisher scripts refuse to run once `catalogMigration/c4` exists, including while MIGRATING. They do not receive an exemption from uniqueness requirements. Before any staging backfill, take a reviewed data inventory, freeze independent legacy publishers, review index readiness and migration output, then obtain specific owner approval. C4.2.1 performed no live read/write or backfill.

## Rules, Android and indexes

Public variant reads now require both a readable active parent and `variant.active == true`; draft/archived parents remain inaccessible. Admin catalog scope continues to permit reads, while direct client catalog writes remain denied. Android `CatalogItemResolver.resolve` now checks the parent status and queries the selected variant with `active == true`; cart and wishlist reuse this resolver. Existing Android variant-list queries already filter active variants. Checkout remains the authority for current price and inventory; order snapshots are unchanged.

Candidate new composite indexes are category `active+sortOrder`, `parentId+sortOrder`, `parentId+active+sortOrder`, `path CONTAINS+active`; brand `active+sortOrder`; product `status+brandId`; banner `active+actionType+actionValue`. Existing indexes remain. Product status/category queries already have an existing composite. Firestore adds document ID as the stable tie breaker. These index definitions are local only; emulator success does not establish live index readiness. A category/brand page reads at most 51 catalog docs plus a cursor position doc and authorization checks. Mutation transactions add target/reference/dependency/reservation/grant reads and catalog/audit/replay writes. Live cost and latency are unmeasured.

Future C4.2.2 product publishing must read active category/brand documents inside its own transaction, and reject inactive references; this coordinates with category/brand deactivation. C4.2.2 must also reconcile legacy IDs, SKU reservations, zero-stock inventory initialization, parent aggregates and archive/publish compatibility. No current product/variant mutation path was added.

## Local verification and remaining acceptance

The Functions syntax check and 43/43 unit tests passed; Firestore/Storage rules tests passed 38/38; the local catalog emulator integration scenario passed with migration duplicate/conflict/backfill, authorization, CRUD, concurrency, revision, replay, audit, cursor and dependency checks. The existing checkout, assistant quota, Admin SDK role lifecycle, admin session and dashboard emulator regression also passed. `npm run validate:catalog` passed for the current manifest (10 categories, 8 brands, 11 products, 15 variants, 3 banners, 3 home sections and 24 assets). Android `:app:testStagingUnitTest :app:assembleStaging --offline` passed, with 23/23 unit tests across six suites, using the existing Android Studio JDK. `git diff --check` passed. The local host ran Node 24; Node 22 deployment parity is still a hosted CI check. No live browser or Firebase verification was performed. C4.6 is the planned combined staging verification. Previous A+B deferrals, C2/C3 conditional limitations and all 17 owner requirements retain their documented status.
