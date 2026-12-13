# C6.7 historical coupon operation cleanup plan

**Status: prepared only. No staging or production scan, backup, or write has run.**

## Scope and current safety boundary

Before the 24-hour policy, a coupon CREATE wrote the full generated code to
`marketingOperationResults/{operationId}.response.code`. Its matching
`adminAuditLogs/{operationId}` stored the action, actor, grant version, request
hash, target coupon ID, timestamp and code-free result. New CREATE transactions
write code-free durable results and use the private TTL recovery collection.
The backend's new replay and reconciliation paths do not return a historical
`response.code`: without a matching unexpired private recovery record they
return expired recovery. Cleanup removes the old field **at rest** without
deleting the operation document, coupon, reservation or audit record.

## Read-only dry-run

The maintenance scanner lives in `firebase-tests/scripts/` rather than the
deployed Functions source. It requires the exact staging project and the
`--dry-run` flag; it has no write mode. After separate authorization for live
inspection, run from `firebase-tests` with a staging-only operator identity:

```powershell
node scripts/inspect-legacy-coupon-results.mjs --project trennex-staging-ebbeb --dry-run
```

It paginates every `marketingOperationResults` document by document ID in
200-document pages and reports exact counts for scanned documents, coupon
results containing a string `response.code`, verified legacy CREATE results,
and records needing manual review. It prints candidate operation IDs and
classification only; it never prints codes, document payloads or raw errors.
A paginated scan is not a single Firestore snapshot; concurrent writes can
change the observed set, so the later write gate requires a fresh matching
dry-run and backup manifest immediately before execution.
A verified candidate requires a matching CREATE audit kind, operation ID,
actor UID, grant version, request hash, target type and coupon ID. Any mismatch
halts write planning for that document. Record the dry-run report's SHA-256 and
candidate count. Do not assume a count before this authorized scan runs.

## Authorized write procedure for a later task

1. Obtain separate owner approval for staging-only cleanup and verify the
   staging project and operator's least-privilege identity. Never use
   production or unrestricted credentials.
2. Take and verify a managed Firestore export **and** a protected, encrypted,
   versioned per-candidate backup of the complete original operation documents.
   Record backup object generations and SHA-256 values in a private manifest;
   keep that manifest and plaintext codes out of Git and CI logs. Prove that
   every dry-run candidate has a restorable backup before any write.
3. Re-run the dry-run immediately before applying. Require the same candidate
   IDs, count, audit bindings and report digest; stop on drift. Review every
   `requires-review` document separately.
4. In a future separately reviewed cleanup command, use one Firestore
   transaction per verified candidate. Re-read its audit and operation result,
   recheck all bindings and the backed-up update time, then delete only
   `response.code` with `FieldValue.delete()`. Preserve `response.coupon`,
   operation ID, actor, grant version, request hash, created timestamp and
   audit record. A missing code is an idempotent skip. Record only operation ID,
   prior/new update times and outcome in the cleanup audit log; never log code.
5. Re-run the dry-run. Require zero verified plaintext candidates and review
   any remaining mismatches. Verify that trusted reconciliation returns
   `RECOVERY_EXPIRED`, that same-ID replay cannot create a second coupon, and
   that ordinary coupon list, detail, validation and redemption still work.
6. If rollback is approved, restore only affected operation documents from
   their verified per-document backups with update-time preconditions. Never
   restore the whole database over newer catalog, order or inventory changes.

The future write command is deliberately **not implemented** here. This plan
and the read-only scanner are preparation, not authorization to clean up live
records. Firestore TTL applies only to new private recovery records and is not
used as the security boundary for legacy operation results.
