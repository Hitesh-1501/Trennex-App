# C5.3 Media Library Admin UI — local implementation record

**Status (2026-12-07):** implemented and verified locally across the backend and standalone Web Admin repositories. C5.2 is locally complete, but its staging deployment prerequisites remain open. No live Firebase access, staging/production data write, IAM change, legacy backfill, deployment, commit or push occurred in this C5.3 batch. C5.4 inventory has not begun.

## Feature ownership and contracts

The Web Admin `src/features/media` feature owns media response schemas, callable/Storage services, grant-scoped TanStack Query hooks, the `/media` page, upload/recovery components, and the catalog selection component. `src/lib/firebase/storage.ts` initializes the Storage SDK only after validated staging app and App Check setup. The application shell owns route permission gating and protected Query cache clearing. Category, brand, product and variant forms call the media feature's public approved picker; presentation components do not write registry or catalog Firestore documents.

The service layer defines all eight C5.2 callables: `beginAdminMediaUpload`, `finalizeAdminMediaUpload`, `listAdminMedia`, `getAdminMedia`, `archiveAdminMedia`, `getAdminMediaOperationStatus`, `listAdminPendingMediaUploads` and catalog-scoped `listAdminApprovedMedia`. The details dialog currently uses the allowlisted list summary; the `getAdminMedia` wrapper is available for later detail expansion. Responses are parsed with strict Zod allowlists. Transfer uses Firebase Storage `uploadBytesResumable` only at the ticket-issued `admin-media/pending/{uid}/{uploadId}/original` path with ticket MIME, SHA-256, upload ID and grant version metadata. Finalization submits the exact object generation. The backend remains authoritative for decoding, approval, duplicate detection, revision, authorization, audit and idempotency.

The backend pending-ticket allowlist now includes the original begin operation ID, grant version, finalize operation ID and finalize alternative text. These are required for same-operation browser-close recovery; no arbitrary document fields are returned. Brand list summaries now include the validated existing approved logo, enabling edit previews. The corresponding frontend schemas and forms were updated together. The backend media emulator integration asserts these response fields and the brand list result.

## UI and recovery behavior

The Media Library provides responsive thumbnail cards, bounded cursor pagination, name-prefix search, MIME/status filters, image/detail dialog, archive confirmation, loading/error/empty states, pending ticket recovery and background refresh. It does not fabricate usage counts, infer unused assets or delete approved objects. Upload accepts JPEG/PNG/WebP up to 10 MiB, computes SHA-256, shows local previews, runs at most two jobs concurrently, supports pause/resume/cancel, and separates transfer progress from trusted processing and approval. Preview object URLs and active transfers are released on unmount.

Grant-scoped session storage keeps only operation/ticket identifiers, source hash, size, type, generation and request metadata; it never stores image bytes, credentials or tokens. An uncertain ticket response retains and reuses the original begin operation ID with an exact-file hash check. Pending recovery reselects the exact original file, checks the trusted ticket/object state, avoids overwriting a recorded object, and reuses the original finalize operation ID and alternative text. A completed ticket missing from the pending page remains visible through its local marker until trusted status confirms COMMITTED or REJECTED. Revocation or account/grant change unmounts the protected route, aborts active transfers and isolates markers and Query cache by UID/grant/scopes. Backend permission and revision checks remain authoritative.

Approved media selection is available to catalog-scope administrators in product galleries (first image becomes thumbnail), variant images, category icons and brand logos. Archived assets remain in existing catalog references but are excluded from new approved selection by the backend. Legacy catalog image selection and existing references remain available. Catalog-only administrators cannot access `/media` management; media-only administrators cannot use catalog mutations. Administrators with both permissions can open the Media Library in a separate tab while a catalog form remains mounted.

## Local verification

- Web Admin `npm run typecheck`: passed.
- Web Admin `npm run lint`: passed.
- Web Admin `npm run format`: passed as a non-writing check.
- Web Admin `npm test -- --run`: **202/202 tests across 32 files passed** after the final transfer-unmount guard and recovery tests, including 15 new media tests across four files.
- Web Admin `npm run build`: passed; Vite 8.4.0 transformed 3,209 modules.
- Backend `functions/admin/media/media-integration-test.js` against demo Firestore and Storage emulators: passed, including ticket replay, source generation, trusted processing, category/brand/product/variant assignment, archive and revocation. The first sandboxed attempt could not bind the local emulator hub; the successful run used the existing Android Studio JDK outside that sandbox. It targeted only `demo-trennex`.
- `npm audit --audit-level=low` in Web Admin: **zero vulnerabilities**, 479 dependency entries.
- `npm audit --omit=dev --audit-level=low` in backend Functions: **zero vulnerabilities**, 236 dependency entries.
- `npm audit --audit-level=low` in the demo-emulator toolchain: **zero vulnerabilities**, 760 dependency entries.
- `git diff --check` in both repositories: passed.

Browser visual review at 1440, 1024, 768, 390 and 320 px, actual Web SDK transfer against demo emulators, and authenticated staging acceptance remain unverified. The backend emulator script exercises upload processing and catalog assignment but does not constitute a full browser/SDK flow. No screenshot or live media acceptance is claimed.

## Deployment and acceptance hold

Before C5.6 staging deployment, verify hosted Linux Node 22 Sharp packaging; cross-service Firebase Rules IAM; all nine new composite indexes; a separately reviewed legacy registry backfill writer and migration; updated secure deployment artifact validation for **30 exports / 35 indexes**; Storage/Functions cost; and live Android image compatibility. The strict default deployment policy and existing time-limited isolated CI exception are unchanged. C5.3 is ready for technical review, while live media acceptance and C5.4 authorization remain separate decisions.
