# C5.6.3A staging preflight and backup preparation

**Historical baseline (9 December 2026).** The 26-index baseline and 38-index target below predate the C5 deployment and C5.6.3B correction. The revised target is **36 composites**; all 36 are now READY, and both reviewed staging migrations completed in C5.6.3D. Follow `C5_INDEX_COMPATIBILITY.md`, `ADMIN_C56_STAGING_MIGRATION_EXECUTION.md` and the current `DEVELOPMENT_STATUS.md` for present status. The completed backup was not repeated during migration.

**9 December 2026. Read-only preparation only. Target: `trennex-staging-ebbeb`.** No deployment, backup write, IAM change, migration write, or production access occurred. C5 live acceptance and C6 remain on hold. Preserve the original 17 owner requirements, A+B deferrals, and prior conditional acceptance limits.

## Repository and hosted evidence

Backend PR #26 is merged in `origin/master` at `61ceb603158bf5d5f4342bd01f97af7dfd2e4881`. GitHub post-merge run #41 (`48349037309`) succeeded in all five jobs: Android staging, Functions, Firebase emulators, catalog, and deployment-toolchain. The hosted deployment job reported three zero-finding dependency audits, exact **36 exports / 38 indexes / 73 protected files**, three manifest drift tests, Linux Node 22 Sharp **0.35.6** PNG decode and full/thumbnail WebP processing, and Firebase CLI **15.38.1** ZIP packaging with **62/62 source paths and bytes** verified. Local exact manifest validation also passed. The Web Admin PR #5 merge is confirmed by fetched `origin/master` `84b3cb5256923e30bfcb85decfef95b4890e49e8`; its hosted CI success is **owner-reported**, as the connected GitHub reader could not retrieve that repository's run. Do not promote that report to independent verification.

Both existing development branches are one merge commit behind and zero commits ahead of their respective `origin/master` branches (`af8930c` backend, `c00c59a` Web). The Web worktree was clean before this documentation update. Six unrelated untracked backend `.idea` files remain untouched. No application source, dependency, manifest, or workflow changed in this preflight. Feature-first media/inventory/catalog/checkout boundaries and Web service/hook/schema/presentation boundaries remain intact; Obsidian & Copper was not modified.

## Live staging baseline (read-only)

| Check | Observed result |
| --- | --- |
| Project | `trennex-staging-ebbeb`, project number `1022979690987`, ACTIVE |
| Functions | **22 ACTIVE**, all Node 22 in `asia-south1`; `saveAdminProduct` revision `saveadminproduct-00003-pol`, last updated 2026-12-06 13:36 UTC. Live function metadata does not identify a Git commit; C4 deployment #7 is the recorded source provenance. |
| Firestore | Native `(default)` database in `nam5`; 26/26 existing composite indexes READY; PITR and delete protection disabled. C5 requires 12 further indexes. |
| Rules | Firestore release ruleset `c80a2b81-1548-4d88-a7ef-ff94f268ff5a`; Storage release ruleset `bd22a4fe-d4f8-4c77-b25d-819df46fae4f`, both updated 2026-12-06 13:35 UTC. Source reads succeeded. |
| Data | 11 categories (10 active), 9 brands (8 active), 12 products (11 ACTIVE, 1 ARCHIVED), 16 variants, 16 inventory documents. Current on-hand aggregate 483; all 16 quantity invariants valid. These are counts, not record-level acceptance. |
| C4/C5 markers | `catalogMigration/c4` is `READY`, schema version 1. `mediaMigration/c5` and `inventoryMigration/c5` do not yet exist. Media assets, upload tickets, and stock movements each count zero. |
| Grants | One active admin grant has `catalog`, `inventory`, `orders`, `reviews`, `promotions`, `media`, and `audit` scopes. No account identifier or personal data was exported. A live authenticated C5 permission check remains pending. |
| Storage | Source bucket `trennex-staging-ebbeb.firebasestorage.app` is in `ASIA-SOUTH1`, with 7-day soft delete; 38 `catalog/**` object paths total **2,640,749 bytes**. Existing backup bucket `gs://trennex-staging-ebbeb-backups-us` is in `US`, uniform bucket-level access enabled, public access prevention enforced, 7-day soft delete, five existing objects. No explicit bucket versioning or retention-policy field was returned. |

The bounded, write-free legacy inspector completed all four source sets with no cursor: categories **11 UNREGISTERED**, brands **0**, products **24 UNREGISTERED**, variants **15 UNREGISTERED**. Thus **50 references** require a separately reviewed identity manifest and controlled backfill; there were no `INVALID_REFERENCE`, missing-object, or conflict statuses in this snapshot. The inspector read and decoded approved objects, without changing them. The inventory inspector and dry-run scanned all **16**, found **16 missing revisions**, **zero** invalid quantity/variant-link issues, and reported `applied:0`. Recheck immediately before any write; these observations are time-dependent.

The media CLI explicitly rejects staging/emulator environment mismatches, validates source/object generations, URL shape, dimensions, SHA-256 and manifest identity, holds on collisions, and replays exact registry IDs from a checkpoint. It does not replace Storage objects or rewrite catalog URLs. The inventory CLI requires an explicit staging project environment but, unlike the media CLI, does **not** reject `FIRESTORE_EMULATOR_HOST` itself; the operator must assert that variable is absent before any staging apply. Its bounded transaction updates only missing revisions and its checkpoint permits replay; quantity and variant-link discrepancies hold. Neither migration is a substitute for retained operator logs, manifest hash, before/after record counts and independent audit review. Android checkout remains unchanged, but live cross-client stock behavior is unverified until acceptance.

## IAM and security boundary

The staging WIF provider `github-actions-staging/providers/github-actions` and service-account binding restrict impersonation to repository ID `1143991167` (`Hitesh-1501/Trennex-App`), `refs/heads/master`, environment `staging`, and the reviewed staging workflow references. The active `deploy-staging.yml` requires protected `master`, the staging environment, explicit staging project input, reusable validation, strict **zero-finding** Functions and deployment-toolchain audits before and after installation, then short-lived WIF. Its roles currently include `cloudfunctions.admin`, `datastore.indexAdmin`, `firebaserules.admin`, `firebase.viewer`, and `serviceusage.serviceUsageConsumer`. It has `iam.serviceAccountUser` on the existing Compute and App Engine service accounts. Do not relax audits or use C4's retired exception.

The Functions runtime currently uses the Compute default service account with project `roles/editor`. This existing broad grant works for C4 but merits a later least-privilege review; do not change it during this preflight. Firebase Storage Rules use Firestore reads for media upload tickets and admin grants; the Firebase Rules/Storage service agent has `roles/firebaserules.firestoreServiceAgent` and `roles/firebasestorage.serviceAgent`. Live cross-service upload authorization still needs C5 acceptance testing.

**New trigger IAM hold:** C5 adds the Firestore `refreshInventoryAvailability` event trigger. The project policy showed no direct `roles/eventarc.admin` on the staging deployer and no `roles/eventarc.eventReceiver` on the Compute trigger identity. Eventarc and Pub/Sub APIs are enabled, but no Eventarc service-agent role was visible; this can be provisioned on first use. Confirm the exact trigger service account and Cloud Run invoker binding during deployment preflight. Per [Google's Eventarc function IAM guidance](https://docs.cloud.google.com/eventarc/standard/docs/functions/roles-permissions), the owner should review these minimum conditional bindings before deployment:

```powershell
$P = 'trennex-staging-ebbeb'
$D = 'serviceAccount:github-staging-deployer@trennex-staging-ebbeb.iam.gserviceaccount.com'
$T = 'serviceAccount:1022979690987-compute@developer.gserviceaccount.com'
# Only after IAM owner approval and confirmation that the Firebase CLI needs direct trigger creation:
gcloud projects add-iam-policy-binding $P --member=$D --role=roles/eventarc.admin
# Required if Compute is the selected Firestore Eventarc trigger identity:
gcloud projects add-iam-policy-binding $P --member=$T --role=roles/eventarc.eventReceiver
```

Check `roles/run.invoker` on the created trigger's target service before accepting events; if absent, grant it **on that service**, not project-wide, using `gcloud run services add-iam-policy-binding refreshinventoryavailability --region=asia-south1 --project=$P --member=$T --role=roles/run.invoker` after confirming the exact generated service name. No direct Cloud Storage trigger exists in the reviewed C5 exports, so **do not** grant the GCS service agent Pub/Sub Publisher merely for this release. No IAM command above was executed. A deployment failure must hold for exact permission diagnosis, never prompt an Owner credential fallback.

The Firestore export service agent already has project `roles/firestore.serviceAgent`; the protected backup bucket is in the same project. [Google documents](https://docs.cloud.google.com/firestore/native/docs/manage-data/export-import) same-project bucket access as normally available by default, but the **effective ability to write an export is not proven until the separately approved backup succeeds**. For a dedicated migration operator, use short-lived impersonation and `roles/datastore.user` scoped to staging, plus `roles/storage.objectViewer` on the source bucket for media inspection; confirm actual effective permissions before issuing any write. The present account demonstrated read-only inspection, not migration write authority. Do not grant IAM automatically.

## Owner-side backup commands — execute only after separate approval

Run in Windows PowerShell from the reviewed backend **master** checkout with an authorized staging backup operator. Keep private evidence outside Git. The `US` backup bucket and `nam5` Firestore database are geographically compatible for managed export; Storage assets copy from `ASIA-SOUTH1` to `US`, so inter-region transfer may be billed. Abort if project, bucket controls, source counts, IAM, or commands differ.

```powershell
$ErrorActionPreference = 'Stop'
$P = 'trennex-staging-ebbeb'
$B = 'gs://trennex-staging-ebbeb-backups-us'
$S = 'gs://trennex-staging-ebbeb.firebasestorage.app'
$T = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$Prefix = "$B/C5/$T"
$Private = Join-Path 'D:\Trennex-Backups' "C5-$T"
New-Item -ItemType Directory -Force -Path $Private | Out-Null
if ((gcloud config get-value project).Trim() -ne $P) { throw 'Wrong gcloud project' }
gcloud projects describe $P --format='value(projectId,projectNumber)'
gcloud storage buckets describe $B --format=json | Set-Content -Encoding UTF8 (Join-Path $Private 'backup-bucket.json')
gcloud functions list --project=$P --regions=asia-south1 --format=json | Set-Content -Encoding UTF8 (Join-Path $Private 'functions-before.json')
gcloud firestore indexes composite list --database='(default)' --project=$P --format=json | Set-Content -Encoding UTF8 (Join-Path $Private 'indexes-before.json')
gcloud firestore indexes fields list --database='(default)' --project=$P --format=json | Set-Content -Encoding UTF8 (Join-Path $Private 'field-overrides-before.json')
```

Capture both live Rules releases and their source into private files with the Firebase Rules API using a short-lived access token held only in memory. The exact release IDs above must still match immediately before backup; a changed release is a hold.

```powershell
$Token = gcloud auth application-default print-access-token
$H = @{ Authorization = "Bearer $Token" }
foreach ($pair in @(@('firestore','c80a2b81-1548-4d88-a7ef-ff94f268ff5a'), @('storage','bd22a4fe-d4f8-4c77-b25d-819df46fae4f'))) {
  $R = Invoke-RestMethod -Headers $H -Uri "https://firebaserules.googleapis.com/v1/projects/$P/rulesets/$($pair[1])"
  $R | ConvertTo-Json -Depth 20 | Set-Content -Encoding UTF8 (Join-Path $Private "$($pair[0])-ruleset.json")
}
Remove-Variable Token,H
```

Record every source object's generation and metadata **before** copying. The example copies each of the 38 current `catalog/**` objects to a unique, guarded destination; it never writes the source bucket. Check exit codes in the operator shell and stop on any error. A source-generation change during copying is a hold, not a reason to overwrite.

```powershell
$Uris = @(gcloud storage ls --recursive "$S/catalog/**" | Where-Object { $_ -like 'gs://*' })
if ($Uris.Count -ne 38) { throw 'Catalog asset count changed; re-review the backup scope' }
$Evidence = @($Uris | ForEach-Object { gcloud storage objects describe $_ --format=json | ConvertFrom-Json })
$Evidence | ConvertTo-Json -Depth 30 | Set-Content -Encoding UTF8 (Join-Path $Private 'storage-before.json')
foreach ($U in $Uris) {
  $Relative = $U.Substring(($S + '/').Length)
  gcloud storage cp $U "$Prefix/assets/$Relative" --if-generation-match=0
  if ($LASTEXITCODE -ne 0) { throw "Asset backup failed: $Relative" }
}
$After = @($Uris | ForEach-Object { gcloud storage objects describe $_ --format=json | ConvertFrom-Json })
for ($I=0; $I -lt $Uris.Count; $I++) {
  if ($Evidence[$I].generation -ne $After[$I].generation -or $Evidence[$I].crc32c_hash -ne $After[$I].crc32c_hash) { throw 'Source asset changed during backup' }
  $Relative = $Uris[$I].Substring(($S + '/').Length)
  $Copy = gcloud storage objects describe "$Prefix/assets/$Relative" --format=json | ConvertFrom-Json
  if ($Copy.crc32c_hash -ne $Evidence[$I].crc32c_hash -or $Copy.size -ne $Evidence[$I].size -or $Copy.content_type -ne $Evidence[$I].content_type -or $Copy.cache_control -ne $Evidence[$I].cache_control -or ($Copy.custom_fields | ConvertTo-Json -Compress) -ne ($Evidence[$I].custom_fields | ConvertTo-Json -Compress)) { throw "Backup bytes/metadata mismatch: $Relative" }
}
```

Finally, execute a complete **managed** Firestore export and retain the operation name/output. Do not treat object listing alone as proof of recovery; require the export operation to finish successfully, its metadata file to exist, and a separately approved sample restore into an isolated test database/project before calling the backup restore-tested. Export is not an exact point-in-time snapshot when writes continue; schedule a quiet staging window.

```powershell
gcloud firestore export "$Prefix/firestore" --database='(default)' --project=$P
if ($LASTEXITCODE -ne 0) { throw 'Firestore managed export failed' }
gcloud storage ls --recursive "$Prefix/firestore/**"
```

[Firestore managed export](https://docs.cloud.google.com/sdk/gcloud/reference/firestore/export) bills one document read per exported document and Storage bytes; a later import bills writes. The inspected catalog, variant, inventory, grant and C4 marker alone account for **at least 66 documents**; customer, order and audit collections were not counted. The 38 currently visible catalog objects total **2.64 MB**, so a single copy adds about 2.64 MB of destination storage plus 38 copy operations and possible cross-region transfer. Exact cost cannot be quoted without total database size, complete Storage scope and current billing SKUs; the current baseline suggests small backup volume for the catalog subset, but not for the whole project. Twelve new indexes add build/storage usage; new Functions/trigger and image processing add invocation, CPU/memory, and event delivery costs. Preserve billing alerts and use the [current Firestore](https://firebase.google.com/docs/firestore/pricing) and [Storage](https://cloud.google.com/storage/pricing) SKU rates for a quote. No backup write or paid resource was created in this preflight.

## Controlled deployment and migration sequence

1. Review this baseline, the protected `staging` GitHub environment, WIF variable values and IAM trigger hold. Approve and complete only justified IAM changes separately. Re-run read-only counts, IAM, strict audits and exact manifest on `master`; stop on drift.
2. Separately approve and run the complete backup commands above. Verify rules/index/function records, source/copy checksums, completed export and restore capability. Stop if the backup is incomplete or untested.
3. With **new explicit deployment authorization**, dispatch `deploy-staging.yml` on protected `master` with `confirm_project=trennex-staging-ebbeb`. The workflow runs strict checks before WIF and deploys only Functions, Firestore indexes/rules, and Storage rules. No Web Hosting or production target.
4. Check `gcloud functions list --project=$P --regions=asia-south1 --format=json` for the **exact 36 reviewed exports**, all ACTIVE; check `gcloud firestore indexes composite list --database='(default)' --project=$P --format=json` for **38 READY** definitions and compare field overrides. Inspect Rules releases and Eventarc trigger health. Stop if any function, index, rule, trigger or runtime identity differs.
5. Before any legacy-media write, freeze legacy asset edits and run `node functions/admin/media/migrate-legacy-media.js inspect $P categories`, then brands, products and variants; follow every `nextCursor`. Prepare a **separately reviewed** manifest with exact source fields, generations, bytes, references and SHA-256. Set `GCLOUD_PROJECT` and `GOOGLE_CLOUD_PROJECT` to `$P`, ensure emulator variables are absent, compute `$Sha=(Get-FileHash -Algorithm SHA256 $Manifest).Hash.ToLowerInvariant()`, then run `node functions/admin/media/migrate-legacy-media.js dry-run $P $Manifest $Sha`. Iterate returned `next` positions as the CLI contract describes. Hold on malformed references, object drift, collision, unreviewed field or unmatched entry. Preserve existing URLs and Storage objects.
6. Only with a **separate migration-write approval**, run `node functions/admin/media/migrate-legacy-media.js apply $P $Manifest $Sha "BACKFILL-LEGACY-MEDIA:$P"` page by page from its trusted checkpoint, then `node functions/admin/media/migrate-legacy-media.js verify $P $Manifest $Sha`. The tool creates registry records/checkpoints only and is idempotent on exact records; changed source/object evidence halts. Reconcile approved-media counts with the 50 inspected references and any intervening changes.
7. Assert `if ($env:FIRESTORE_EMULATOR_HOST) { throw 'Emulator override present' }` and `if ($env:GCLOUD_PROJECT -ne $P -or $env:GOOGLE_CLOUD_PROJECT -ne $P) { throw 'Staging environment mismatch' }`. Run `node functions/admin/inventory/migrate-inventory.js inspect $P`, following each `nextCursor`, then `node functions/admin/inventory/migrate-inventory.js dry-run $P`. Only with separate inventory-write approval run `node functions/admin/inventory/migrate-inventory.js apply $P "BACKFILL-INVENTORY-REVISION:$P"` until complete. The transaction writes only missing revision 1 and checkpoints progress; verify quantities, variant links, 16 baseline records (or explain change), unchanged reserved/on-hand/available, movement history, and Android checkout consistency.
8. Run read-only projection reconciliation for each affected product with `node functions/admin/inventory/reconcile-availability.js inspect $P PRODUCT_ID`; the CLI requires an explicit product ID. Review any proposed repair separately; do not run its write mode by default. From the Web Admin repository, start the validated staging configuration with `npm run dev -- --host 127.0.0.1`; perform consolidated Media Library, Inventory, catalog, Android checkout, authorization/App Check and visual acceptance. Record exact results before C5 closure.

**Recovery and holds:** A failed pre-migration deployment may use a separately reviewed previous source revision/rules/index plan after evaluating live writes; index deletion and event-trigger rollback are not automatically safe. After migration, do **not** blanket-import the export over newer orders, catalog edits or stock movements. Use the export and object backup for targeted, approved recovery, retain generation/hash evidence and checkpoint positions, and re-run inspectors before resuming. Hold on strict audit failure, IAM denial, missing backup, index not READY, trigger failure, migration mismatch, invalid quantity, unexpected public access, or Android checkout regression. Do not clear markers or overwrite records manually.

## Decision and owner actions

**NO-GO for deployment today.** Repository and hosted backend checks are ready, and the read-only staging baseline is coherent. Before a staging deployment attempt the owner must (1) review the conditional Eventarc/trigger IAM requirements and protected environment, (2) authorize and verify the Firestore plus 38-object Storage backup and restore plan, and (3) separately authorize the staging workflow dispatch. Legacy-media and inventory writes each require their own later approval after reviewed dry-runs. Live C5 acceptance remains pending; do not begin C6.
