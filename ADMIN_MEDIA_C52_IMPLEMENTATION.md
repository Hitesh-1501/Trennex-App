# C5.2 secure media backend — local implementation record

**Status (2026-12-06):** implemented and verified locally with demo Firebase emulators. No staging/production Firebase access, IAM change, scheduled cleanup, legacy backfill, deployment, commit or push occurred in this C5.2 batch. C5.3 UI and C5.4 inventory are separate phases.

## Contracts and ownership

`functions/admin/media` owns strict request validation, Sharp processing, registry/ticket transactions, manual cleanup, read-only legacy inspection and callable orchestration. Existing catalog repositories own category, brand, product and variant assignments. Presentation clients cannot approve media or write catalog records directly.

| Callable | Scope | Input | Bounded result |
| --- | --- | --- | --- |
| `beginAdminMediaUpload` | media | operation ID, MIME, byte length, source SHA-256, optional display name | 15-minute UID/grant-bound ticket, exact quarantine path, upload metadata |
| `finalizeAdminMediaUpload` | media | same-operation recovery ID, ticket, exact generation, alt text | committed approved asset or audited rejection; identical retry replays; changed request fails |
| `listAdminMedia` | media | status/type/name prefix, 1–25 limit, bound cursor | allowlisted registry page |
| `getAdminMedia` | media | asset ID | allowlisted asset detail |
| `archiveAdminMedia` | media | asset, expected revision, operation ID | revised archived asset; prior catalog references remain readable |
| `getAdminMediaOperationStatus` | media | operation ID | own COMMITTED, REJECTED or UNCONFIRMED state |
| `listAdminPendingMediaUploads` | media | 1–20 limit/cursor | own issued/processing tickets and exact object generation when present; browser-close recovery |
| `listAdminApprovedMedia` | catalog | type/name prefix, 1–25 limit/cursor | approved selection only; no upload/manage rights |

All callable responses retain `{schemaVersion:1,result}`. Reads revalidate the same UID, grant version and scopes before return. Mutations re-read the active grant in Firestore transactions and write an operation result and audit entry. Ticket issuance is capped at 50 per UID per UTC day. The source path is `admin-media/pending/{uid}/{uploadId}/original`; approved objects are immutable `catalog/media/{assetId}/{full|thumb}.webp`. Asset IDs derive from owner and ticket; operation IDs are request-hash bound. Finalize validates source generation, content type, length, upload metadata, SHA-256 and decoded bytes. A five-minute processing lease permits same-operation recovery after interruption. Derivatives may exist before approval, but Storage rules deny public reads until the registry status is APPROVED. Archived objects remain readable only to preserve already published references; they cannot be assigned anew. A duplicate SHA-256 match is advisory and never substitutes another asset.

`sharp@0.35.6` is pinned. Source JPEG, PNG and WebP are capped at 10 MiB, 8192 pixels per side and 24 million pixels. Signature, decoded format, page count and malformed input are checked. EXIF orientation is applied; metadata is stripped from generated full (1600 px) and thumb (320 px) WebP derivatives. Per-instance processing is capped at two active images, with Sharp cache disabled and native concurrency one. The Functions callable limits finalization to 1 GiB, 120 seconds and at most two instances. Native Linux x64 packages are present in the lockfile. Local tests used Node 24.15.0, and an isolated Node 22.23.5 binary passed the eight focused media tests, including native Sharp processing. A clean hosted Linux Node 22 package/ZIP rehearsal remains required before staging.

## Rules, indexes and cross-service prerequisite

Firestore keeps registry, tickets, quotas, operation results and cleanup audit server-only. Storage permits only a create of the exact pending object by the current media-scope admin matching the ticket owner, grant version, expiry, MIME, byte size, hash and custom metadata. Pending get/list/update/delete and approved-path client writes are denied. Public approved derivative get is gated by a trusted registry entry; existing legacy catalog paths are unchanged. The Rules service agent must be able to read the two relevant Firestore documents (`mediaUploadTickets` and `adminRoleGrants`) in staging. Emulator rules pass; **live cross-service IAM and App Check behavior are unverified**, and no IAM was changed. Nine query-backed composite indexes were added (35 total versus the 26 C4 indexes); index readiness must precede enabled staging traffic.

## Recovery, cleanup and legacy assets

Uncertain finalize must retain its original operation ID, ticket ID and exact source generation. Check trusted operation status and own pending tickets before retrying the same payload. Never start a new ID for an uncertain outcome or overwrite a pending object. Validation rejection is audited. A manual, bounded `cleanupExpired` repository operation defaults to dry run, claims only expired non-finalized tickets, deletes source/partial derivatives with exact generation preconditions, and records `mediaCleanupAudit`. It is **not scheduled or exposed as a client callable**. Operators must inspect the dry run, use a separately approved staging procedure, and stop on mismatches; approved assets are never deleted.

`legacy-media-inspect.js` performs bounded, read-only category/brand/product/variant reference and Storage metadata/SHA-256 inspection. Its `backfillProposal` fails closed on missing/unknown objects, incomplete pagination or invalid evidence and emits a manifest digest. It makes **no registry writes**. A separately approved, checkpointed backfill writer is still required after full staging inspection and backup; legacy URLs, Storage objects and relationships must not be rewritten or inferred approved from URL alone. Banner assignment remains C6.

## Local verification and deployment hold

- Functions syntax check and unit suite: **59/59 passed**.
- Full firebase-tests suite, including Firestore + Storage rules and catalog assets: **42/42 passed** (the affected rules subset was **35/35**).
- Demo-emulator media integration: passed for begin/replay, pending recovery, concurrent finalize, asset approval, category/brand/product/variant assignment, archive/reference preservation, revocation, expired-object dry-run/cleanup and read-only legacy inspection.
- Existing category/brand and product/variant emulator integration: both passed.
- Local Firebase CLI ZIP preparation: **50/50 current Functions source files** matched. PR workflow YAML parsed; hosted Node 22 execution was not run.
- Isolated Node 22.23.5 media tests: **8/8 passed**; the system Node installation was unchanged.
- Functions runtime `npm audit --omit=dev --audit-level=low`: zero findings (151 production packages, 86 optional packages in npm metadata). This does not remove the separately documented Firebase CLI toolchain findings.
- Firebase emulator test toolchain `npm audit --audit-level=low`: zero findings (760 dependency entries in npm metadata). The separate controlled deployment CLI graph and its strict policy were not changed.
- No live browser, Android or staging image acceptance was performed; C5.3 is needed for that.

The protected C4 artifact validator still pins the reviewed **22 exports / 26 indexes** and an exact deployment commit. C5.2 has **30 exports / 35 indexes** and a new native dependency. The strict deployment gate and time-limited C4 exception were not broadened. Before C5.6, review the new Functions package/ZIP on Node 22, update the exact artifact policy and manifest under separate security review, confirm cross-service Rules IAM, create all nine indexes, budget Storage/Functions costs, and obtain owner authorization for staging backup/deployment. No staging rollout is authorized by this local record.
