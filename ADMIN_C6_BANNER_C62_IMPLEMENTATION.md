# C6.2 — Trusted banner backend implementation

## C6.4 followup, 11 December 2026

Published `PROMOTION` destinations now require a published, active and unexpired campaign; the public Home read checks the same campaign eligibility and excludes invalid references. Campaign archival fails while an active published banner or Home section still references it. `getHomeMarketing` now also includes bounded campaign summaries and Home sections; its response and read-cost contract are documented in `ADMIN_C6_MARKETING_C64_IMPLEMENTATION.md`. The C6.2 implementation and verification below are historical; no C6 deployment is claimed.

## C6.3 followup, 11 December 2026

The approved Web Admin implementation needed bounded destination references for promotions-only users. `functions/admin/catalog/banner-destinations.js` owns `listAdminBannerDestinations`: exact `{type,limit?,cursor?}` input, at most 25 document-ID-ordered source rows per read, eligible active PRODUCT/CATEGORY/BRAND output restricted to `{id,name,availability?}`, cursor tied to UID/grant/type, and administrator grant revalidation after the read. It does not expose catalog mutation or full media management. `functions/index.js` registers one additional export, bringing local source to **46**. No C6 composite index was added.

A concurrency review found the five-slot publication check relied on querying current banners and could race when the v2 active query was initially empty. Publication now reads and writes a fixed server-only `marketingBannerCapacity/homeHero` document in the same transaction, forcing competing publishers to serialize and recheck capacity. Direct client access to that document is denied by `firestore.rules`. A focused emulator regression starts with four active legacy banners, two v2 drafts and no active v2 banner; only one simultaneous publication may succeed. The integration test also checks promotions-only destination access and catalog-only denial. Local emulator execution is pending because Java is unavailable; backend PR CI includes the new integration step. These changes need C6.7 reviewed manifest and deployment. The C5 manifest and deployment guard are unchanged.

**Status (11 December 2026):** implemented locally for technical review. No staging or production deployment, migration, data write, IAM change, commit or push. C6.3 Admin UI and C6.4 campaigns/coupons are not included.

## Contracts and feature ownership

`functions/admin/marketing/banner-validation.js` owns exact request shapes and bounds; `banner-repository.js` owns Firestore reads, lifecycle transactions, eligibility and audit; `banner-callables.js` owns scoped session orchestration and safe callable errors. `banner-references.js` exposes a narrow read-only archive dependency check to catalog and media repositories. `functions/index.js` registers the Gen2 callables in `asia-south1`. The media feature exposes only `listAdminApprovedBannerMedia` to the existing `promotions` grant; it does not grant catalog or full media management permissions.

| Callable | Request | Result (inside `{schemaVersion:1,result}`) |
| --- | --- | --- |
| `listAdminBanners` | `{status?,active?,placement?,limit?:1..20,cursor?}` | `{items:Banner[],legacyItems?:LegacyBanner[],nextCursor?}`. V2 pages use document-ID order; legacy rows appear separately on the first page. Cursor binds UID, grant version and filters. |
| `getAdminBanner` | `{bannerId}` | `{banner}` from v2 or read-only legacy v1. |
| `saveAdminBanner` | `{operationId,bannerId?,expectedRevision,title,subtitle?,mediaAssetId,altText,placement,destination,sortOrder,startAt?,endAt?}` | `{banner}`. Create requires revision 0; edit requires current revision. |
| `publishAdminBanner`, `archiveAdminBanner` | `{operationId,bannerId,expectedRevision}` | `{banner}`. |
| `setAdminBannerActive` | `{operationId,bannerId,expectedRevision,active}` | `{banner}`. |
| `reconcileAdminMarketingOperation` | `{operationId}` | `{state:'COMMITTED',operationId,result}` or `{state:'UNCONFIRMED',operationId}` for no trusted record. |
| `listAdminApprovedBannerMedia` | Existing approved media list input, max 25 | Existing approved image selection DTO, promotions grant only. |
| `getHomeMarketing` | `{}` | `{banners:PublicBanner[]}`; later C6 phases extend the reviewed Home contract. |

V2 `marketingBanners/{id}` has `schemaVersion:2`, title (1–120), subtitle (0–240), alt text (1–240), approved-media ID, server-derived image descriptor, `HOME_HERO`, typed destination (`PRODUCT`, `CATEGORY`, `BRAND`, `DISPLAY_ONLY`, or draft-only `PROMOTION`), sort order 0–999, nullable UTC start/end timestamps, `DRAFT/PUBLISHED/ARCHIVED`, active switch, revision and server audit metadata. The start is inclusive and end exclusive. `ARCHIVED` is terminal. Unknown input keys, arbitrary URLs, invalid IDs, malformed schedules and changed revisions are rejected. Published edits and reactivation revalidate media and destination. Product destinations require ACTIVE and stock availability; category and brand destinations require active records. `PROMOTION` cannot publish until C6.4.

All writes re-read the versioned promotions grant in a transaction. The operation UUID and canonical request hash bind exact replay to the UID, grant version, action and payload. The same transaction writes the banner, `adminAuditLogs` entry and `marketingOperationResults` response. Uncertain outcomes must be reconciled or retried with the original operation ID and identical payload. A missing audit/result pair remains UNCONFIRMED; it must not be interpreted as permission to create a replacement ID. Definitive precommit rejections are returned by the original callable and are not recorded as a `REJECTED` operation result.

## Legacy compatibility and public safety

Android currently queries `banners` where `active == true` without a schema predicate. Firestore Rules cannot keep that query working while excluding active v2 documents in the same collection. Existing v1 `banners` and their three staging IDs are therefore untouched; private v2 source documents live in `marketingBanners`. Rules retain the v1 query, restrict v2 source reads to promotions administrators and deny all direct client writes. The public callable reads at most 100 active source rows across both collections, checks schedule, current media approval and destination eligibility, returns allowlisted image/target DTOs, and sorts by sort order then ID before taking five. Invalid or archived references are suppressed. The publication transaction checks overlapping active legacy and v2 Home banners and refuses a sixth overlapping slot; counting invalid but still active legacy references is deliberately conservative. No scheduled expiry function is needed.

Catalog product archive, category/brand deactivation and approved media archive keep their existing ownership and revision checks. They additionally ask the marketing read-only reference contract whether an active published v2 banner depends on the target. A bounded single-field query fails closed on saturation and blocks the archival transaction. Every public call also re-reads media and destination state, so a concurrent or out-of-band state change cannot make an invalid reference eligible. C6.2 does not physically delete media or modify old catalog references. Inactive banners may retain historical references; an Admin must edit/revalidate one before reactivation.

## Rules, indexes and deployment

New Rules: private `marketingBanners` read for promotions administrators, write denied; `marketingOperationResults` read/write denied. The original v1 `banners` rule remains unchanged. Implemented queries use document-ID paging or single-field equality (`active`); **no new composite index** is required. The reviewed Firestore composite count remains **36**, with existing field overrides unchanged. The local Functions export count becomes **45** (36 C5 exports plus eight banner callables and one promotions media picker).

The C5 artifact manifest and deployment guard still review exactly 36 exports and their historical source hashes. They are intentionally unchanged. Before any C6 deployment, C6.7 must review all C6 source/rule diffs, create a new artifact baseline, update the exact export inventory and guarded deployment plan, validate clean Linux Node 22 packaging and audits, and obtain separate staging authorization. Do not deploy this local tree through the C5 workflow.

## Verification and limits

Functions syntax passed; affected unit tests **42/42** and Firestore Rules tests **25/25** passed. The banner, category, product/variant and media emulator integration scripts passed in fresh demo emulator sessions. The initial combined category→product run collided on pre-existing fixture counts; the product script passed standalone, so no application defect was inferred. Functions runtime and emulator dependency audits each reported **zero** vulnerabilities; `git diff --check` passed. Local Node is 24.15.0; hosted Node 22 CI has not run. Public callable latency/read cost and legacy banner eligibility require staging acceptance after reviewed C6.7 deployment. C6.3 UI, C6.4 campaign/coupon/Home-section backend, C6.6 Android navigation and checkout remain future phases. Existing A+B and C2/C3 deferrals retain their prior status.

## Changed files for this implementation

`functions/admin/marketing/banner-{validation,repository,references,callables}.js`, `banner-{validation,references}.test.js`, `banner-integration-test.js`; `functions/admin/catalog/{catalog,product}-repository.js`; `functions/admin/media/{media-callables,media-repository}.js`; `functions/index.js`; `functions/package.json`; `firestore.rules`; `firebase-tests/tests/firestore.rules.test.mjs`; this file, `ADMIN_C6_MARKETING_ARCHITECTURE.md`, `DEVELOPMENT_STATUS.md`, `PLAN.md` and `TRENNEX_FEATURE_ROADMAP.md`. Six unrelated `.idea` files remain untouched.
