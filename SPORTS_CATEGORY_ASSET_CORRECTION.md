# C4.6.3 Sports category asset correction — staging object replaced

## Completed staging execution — 2026-12-06

With explicit owner approval, the operator repeated step 1 against `trennex-staging-ebbeb`; the active Sports document, original generation `1794409724999119`, metageneration `1`, original metadata and defective SHA-256 all matched. A **fresh** exact-object CAB token read the Sports object. An initial backup attempt with `gcloud storage cp` stopped before upload because that CLI requests backup-bucket `storage.objects.list`, which the intentionally narrow token lacks. No bucket-wide permission was added. After the owner separately approved object-specific Cloud Storage JSON API calls, the operator repeated the complete preflight and issued another fresh CAB token.

The JSON API multipart create-only upload (`ifGenerationMatch=0`) wrote the original 393 bytes and required metadata to `gs://trennex-staging-ebbeb-backups-us/c4-sports-icon/20261206T071434Z/sports.png`, generation `1796541278427943`. Read-back from the backup object and private file `D:\Trennex-Backups\C4-Sports-Icon\sports-original-20261206T071434Z.png` both produced SHA-256 `7338cc7667088f062da9e1dc382327efcffc20c484103f21639fe2095615833c`. Content type, original `public,max-age=3600` cache-control, size and `seededBy` metadata matched. The source generation/metageneration and Firestore `updateTime` were rechecked after backup.

The JSON API multipart replacement used **only the CAB token**, with `ifGenerationMatch=1794409724999119` and `ifMetagenerationMatch=1`. The live Sports object is now generation `1796541280386491`, metageneration `1`, `image/png`, `REGIONAL`, `public,max-age=0,must-revalidate` and `seededBy=trennex-staging-catalog-v1`; its read-back SHA-256 is `922d20e69255c23f6619b314c8cbe86af4485c40577d4153d05ad6c6dc62ce04`. The local read-back file is `D:\Trennex-Backups\C4-Sports-Icon\sports-replacement-20261206T071434Z.png`. The Firestore `categories/sports` document retained update time `2026-12-06T03:34:59.726552Z`; no Firestore write occurred. Rollback was not needed. The temporary CAB token file and operation script were removed. No IAM, rules, Functions, migration, catalog republish or production operation occurred.

The old object advertised a one-hour cache lifetime, so existing clients may temporarily display the old image. Verify the ordinary approved media URL and Admin Categories table after cache expiry; do not claim complete visual acceptance until that check. The backup bucket has seven-day soft delete but no locked retention or versioning. **The procedural code blocks below are a historical pre-execution proposal; sections 3–5 use `gcloud storage cp`, which proved incompatible with the exact-object CAB token and must not be rerun.** Any later rollback requires a fresh owner-reviewed, generation-guarded JSON API procedure using the verified backup and original cache-control.

**Execution attempt, 2026-12-06:** The owner authorized the staging-only replacement. The operation stopped in step 1, before token exchange, backup or upload: the Codex filesystem sandbox denied the installed `gcloud` CLI write access to its existing `C:\Users\Asus\AppData\Roaming\gcloud\credentials.db` and log directory. The resulting metadata assertion could not complete. A process-only PowerShell execution-policy override resolved an earlier temporary-script launch error, but did not resolve this `gcloud` credential-store denial. The temporary operation script was removed; no CAB token file was created, no IAM or cloud write occurred, and rollback was inapplicable. **Do not resume at step 2 or infer that preflight passed.** A new authorized execution must rerun step 1 in an operator environment where `gcloud` can use its credential store; do not substitute unscoped credentials for any Storage write. The live object is not independently reverified after this stopped attempt.

## Decision and evidence (2026-12-06)

The canonical seed previously mapped `sports` to `app/src/main/res/drawable/iv_sports.png`. That PNG is 56×12, with only 64 nontransparent pixels in a 14×9 area at x=39–52, y=3–11. Its SHA-256 is `7338cc7667088f062da9e1dc382327efcffc20c484103f21639fe2095615833c`. A 36×36 `object-fit: contain` Admin thumbnail therefore shows a tiny mark; CSS is functioning correctly. The local emulator snapshot's `catalog/categories/sports.png` is byte-for-byte identical.

Read-only checks against **only** `trennex-staging-ebbeb` confirmed that `categories/sports` has slug `sports`, revision `1`, is active and has `icon.storagePath=catalog/categories/sports.png`, the matching Firebase Storage media URL and alt text `Sports category`. The live Storage object has generation `1794409724999119`, metageneration `1`, `image/png`, `public,max-age=3600`, size **393 bytes**, `seededBy=trennex-staging-catalog-v1`, and the same SHA-256 as the defective seed. No live write occurred. Re-read every value immediately before a future correction; these are review-time values, not permission to overwrite a changed object.

`figma_home_sports.png` is a complete, transparent 24×24 blue symbol (visible bounds 0–23 in both axes; SHA-256 `f6e6854b6c6ee5268d627a3efdfba6bbd4824af5f00629c661098088ae5ef275`). It works for Android's compact home-category mapping, but its flat blue style and lower resolution differ from the catalog's predominantly illustrated 42–71px category assets. The existing `category_sports.png` is a transparent 63×71 sports illustration (visible bounds 0–62, 0–70; SHA-256 `922d20e69255c23f6619b314c8cbe86af4485c40577d4153d05ad6c6dc62ce04`) and is the better canonical table/category asset. It has the same dimensions and alpha coverage as the seeded Fashion illustration (21 fully transparent and 84 partially transparent pixels each), supporting visual consistency. The other illustrated category icons remain untouched. No new icon or Sports-specific Web fallback was introduced.

The sole seed mapping change is `sports.iconAsset: "category_sports.png"`. Existing seed/publisher code derives the same approved Storage path from the category ID and extension; it is **not** to be rerun after C4 migration. A focused general regression test requires category seed icons to be at least 24px on each axis and have aspect ratio between 1:2 and 2:1, so the defective source cannot silently return. The Sports category ID, products, relationships, document and Web schema are unchanged by this repository change.

## Owner-gated staging-only replacement procedure

**Do not run the write steps, including the backup copy, without separate owner approval.** The approved backup bucket is `gs://trennex-staging-ebbeb-backups-us`; the private local directory is `D:\Trennex-Backups\C4-Sports-Icon`. Read-only inspection confirmed the bucket belongs to staging project number `1022979690987`, is in `US`, has uniform bucket-level access and enforced public-access prevention, no public IAM binding, and a **604800-second (seven-day) soft-delete window**. It has **no locked retention policy or versioning**. The existing service accounts have broad staging deployment/admin/editor roles and are inappropriate for this one-object operation. The current user account has staging `roles/owner`, so its ordinary token is also too broad for the write.

**Chosen operator credential:** Exchange the existing user access token through Google Security Token Service for a short-lived [Credential Access Boundary](https://docs.cloud.google.com/iam/docs/downscoping-short-lived-credentials) token. Its source-bucket rule permits object operations **only** on `catalog/categories/sports.png`; its backup-bucket rule permits create/read **only** on the unique backup object. This requires **no IAM change, service account key, new service account or broad standing grant**. Read-only validation already showed the downscoped token can read the Sports object through both REST and installed `gcloud`, and gets HTTP 403 for unrelated Fashion media; a scoped `gcloud storage cp` to a local temporary file reproduced the old SHA-256. Backup creation and conditional overwrite remain untested until owner confirmation. The downscoped user token expires when its source access token expires; use it immediately and delete its temporary file. Never fall back to the broad user token for a failed write.

Minimum effective object permissions are `storage.objects.get`, `storage.objects.create` and `storage.objects.delete` on the **single existing Sports object** (Cloud Storage requires create plus delete to overwrite), and `storage.objects.create` plus `storage.objects.get` on the **single new backup object**. The boundary uses predefined roles because creating a custom IAM role for one correction would add unnecessary infrastructure; the exact-object conditions prevent their other object permissions from applying. No IAM grant command is required or proposed. If the scoped backup or overwrite fails for an unanticipated permission, stop for review rather than broadening the token or using the owner's unscoped credentials. [Google's permission reference](https://docs.cloud.google.com/storage/docs/access-control/iam-permissions) explains the overwrite requirement.

The commands below target **Windows PowerShell 5.1** and use flags verified against the installed Google Cloud CLI. They stop on drift; no migration, catalog republish, rules change or production operation is involved. The `gcloud storage objects describe --format=json` output uses **snake_case** fields (`content_type`, `cache_control`, `storage_class`, `custom_fields`), while the Google JSON API uses camelCase. The source object has only the custom metadata key `seededBy`. The source bucket's default class is `REGIONAL`, so a same-bucket upload without a class override should preserve it; the post-write assertion verifies this. The new generation naturally receives new system checksums and timestamps. Cache-control is intentionally reduced for the replacement and must return to its original value on rollback.

### 1. Read-only preflight

```powershell
$project = 'trennex-staging-ebbeb'
$bucket = 'trennex-staging-ebbeb.firebasestorage.app'
$object = 'catalog/categories/sports.png'
$uri = "gs://$bucket/$object"
$source = 'D:\AndroidStudioProjects\TrenNex\app\src\main\res\drawable\category_sports.png'
$oldHash = '7338cc7667088f062da9e1dc382327efcffc20c484103f21639fe2095615833c'
$newHash = '922d20e69255c23f6619b314c8cbe86af4485c40577d4153d05ad6c6dc62ce04'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -ne $newHash) { throw 'Replacement source changed' }
$objectMeta = (& gcloud storage objects describe $uri --project=$project --format=json | ConvertFrom-Json)
if ($objectMeta.name -ne $object -or $objectMeta.content_type -ne 'image/png' -or [string]$objectMeta.size -ne '393' -or $objectMeta.storage_class -ne 'REGIONAL') { throw 'Unexpected object metadata' }
if ($objectMeta.cache_control -ne 'public,max-age=3600' -or $objectMeta.custom_fields.seededBy -ne 'trennex-staging-catalog-v1') { throw 'Unexpected approved media metadata' }
$oldGeneration = [string]$objectMeta.generation
if ($oldGeneration -ne '1794409724999119') { throw 'Object generation changed; obtain new review' }
if ([string]$objectMeta.metageneration -ne '1') { throw 'Object metageneration changed; obtain new review' }
$token = (& gcloud auth application-default print-access-token)
Add-Type -AssemblyName System.Net.Http
$mediaClient = New-Object System.Net.Http.HttpClient
$mediaClient.DefaultRequestHeaders.Authorization = New-Object -TypeName System.Net.Http.Headers.AuthenticationHeaderValue -ArgumentList @('Bearer', $token)
$originalBytes = $mediaClient.GetByteArrayAsync("https://storage.googleapis.com/storage/v1/b/$bucket/o/catalog%2Fcategories%2Fsports.png?alt=media").GetAwaiter().GetResult()
$mediaClient.Dispose()
$sha = [System.Security.Cryptography.SHA256]::Create()
try { $actualOldHash = [BitConverter]::ToString($sha.ComputeHash($originalBytes)).Replace('-', '').ToLowerInvariant() } finally { $sha.Dispose() }
if ($actualOldHash -ne $oldHash) { throw 'Live source hash changed' }
$doc = Invoke-RestMethod -Headers @{ Authorization = "Bearer $token" } -Uri 'https://firestore.googleapis.com/v1/projects/trennex-staging-ebbeb/databases/(default)/documents/categories/sports'
$icon = $doc.fields.icon.mapValue.fields
$expectedUrl = "https://firebasestorage.googleapis.com/v0/b/$bucket/o/catalog%2Fcategories%2Fsports.png?alt=media"
if ($doc.name -ne 'projects/trennex-staging-ebbeb/databases/(default)/documents/categories/sports' -or $doc.fields.slug.stringValue -ne 'sports' -or $icon.storagePath.stringValue -ne $object -or $icon.url.stringValue -ne $expectedUrl -or $icon.altText.stringValue -ne 'Sports category') { throw 'Category approved media reference changed' }
if ($doc.fields.revision.integerValue -ne '1' -or $doc.fields.active.booleanValue -ne $true) { throw 'Category revision or active status changed; obtain new review' }
$originalDocumentUpdateTime = $doc.updateTime
$backupBucket = 'trennex-staging-ebbeb-backups-us'
$backupMeta = Invoke-RestMethod -Headers @{ Authorization = "Bearer $token" } -Uri "https://storage.googleapis.com/storage/v1/b/$backupBucket"
if ($backupMeta.projectNumber -ne '1022979690987' -or $backupMeta.iamConfiguration.uniformBucketLevelAccess.enabled -ne $true -or $backupMeta.iamConfiguration.publicAccessPrevention -ne 'enforced' -or $backupMeta.softDeletePolicy.retentionDurationSeconds -ne '604800') { throw 'Backup bucket protection changed' }
$backupIam = Invoke-RestMethod -Headers @{ Authorization = "Bearer $token" } -Uri "https://storage.googleapis.com/storage/v1/b/$backupBucket/iam"
if (@($backupIam.bindings | Where-Object { @($_.members) -contains 'allUsers' -or @($_.members) -contains 'allAuthenticatedUsers' }).Count -ne 0) { throw 'Backup bucket has public IAM binding' }
```

The broad root ADC token above is used **only for read-only Firestore/bucket checks and STS exchange**, never for Storage writes. Recheck the backup bucket's seven-day soft delete and lack of locked retention. The downscoped token below is the **only** credential passed to all backup, replace, verify and rollback `gcloud storage` calls.

### 2. Create the exact-object, short-lived Storage token (still no cloud write)

```powershell
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$backupObject = "c4-sports-icon/$stamp/sports.png"
$backupUri = "gs://trennex-staging-ebbeb-backups-us/$backupObject"
$sourceResource = 'projects/_/buckets/trennex-staging-ebbeb.firebasestorage.app/objects/catalog/categories/sports.png'
$backupResource = "projects/_/buckets/trennex-staging-ebbeb-backups-us/objects/$backupObject"
$accessBoundary = @{ accessBoundary = @{ accessBoundaryRules = @(
  @{ availableResource = '//storage.googleapis.com/projects/_/buckets/trennex-staging-ebbeb.firebasestorage.app'; availablePermissions = @('inRole:roles/storage.objectAdmin'); availabilityCondition = @{ expression = "resource.name == '$sourceResource'" } },
  @{ availableResource = '//storage.googleapis.com/projects/_/buckets/trennex-staging-ebbeb-backups-us'; availablePermissions = @('inRole:roles/storage.objectCreator', 'inRole:roles/storage.objectViewer'); availabilityCondition = @{ expression = "resource.name == '$backupResource'" } }
) } } | ConvertTo-Json -Depth 8 -Compress
$exchange = Invoke-RestMethod -Method Post -Uri 'https://sts.googleapis.com/v1/token' -ContentType 'application/x-www-form-urlencoded' -Body @{
  grant_type = 'urn:ietf:params:oauth:grant-type:token-exchange'
  subject_token_type = 'urn:ietf:params:oauth:token-type:access_token'
  requested_token_type = 'urn:ietf:params:oauth:token-type:access_token'
  subject_token = $token
  options = $accessBoundary
}
if (-not $exchange.access_token) { throw 'Downscoped token exchange failed' }
$scopedTokenFile = New-TemporaryFile
[IO.File]::WriteAllText($scopedTokenFile.FullName, $exchange.access_token, [Text.Encoding]::ASCII)
$scopedAuth = '--access-token-file=' + $scopedTokenFile.FullName
$scopedMeta = (& gcloud storage objects describe $uri --project=$project $scopedAuth --format=json | ConvertFrom-Json)
if ($LASTEXITCODE -ne 0 -or [string]$scopedMeta.generation -ne $oldGeneration) { throw 'Downscoped source access failed' }
```

Keep this one PowerShell session open through verification/rollback. The scope is the two named Storage objects, not the entire buckets. If any write fails, **stop**; do not remove `$scopedAuth` or retry using the broad account. In all cases, remove the token file with `Remove-Item -LiteralPath $scopedTokenFile.FullName -Force` when the operation ends. The token is ephemeral; the broad ADC token remains only in memory.

Read-only verification on Windows PowerShell **5.1.26100.9818** passed the complete preflight block and the exact-object token block. The scoped token could read only Sports and returned **403** for Fashion; no cloud write or IAM change occurred. A first negative test using `gcloud` surfaced PowerShell 5.1's native-stderr handling, so the denial check was rerun through read-only REST and passed. The operation uses no `SHA256.HashData()`, `Convert.ToHexString()` or PowerShell 7-only constructor.

### 3. Back up and verify the exact old bytes — after owner confirmation

```powershell
$privateBackup = "D:\Trennex-Backups\C4-Sports-Icon\sports-original-$stamp.png"
New-Item -ItemType Directory -Path (Split-Path $privateBackup) -Force | Out-Null
& gcloud storage cp $uri $backupUri --if-generation-match=0 --project=$project $scopedAuth
if ($LASTEXITCODE -ne 0) { throw 'Backup copy failed' }
& gcloud storage cp $backupUri $privateBackup --project=$project $scopedAuth
if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $privateBackup -Algorithm SHA256).Hash.ToLowerInvariant() -ne $oldHash) { throw 'Backup hash mismatch' }
$backupObjectMeta = (& gcloud storage objects describe $backupUri --project=$project $scopedAuth --format=json | ConvertFrom-Json)
if ($LASTEXITCODE -ne 0 -or $backupObjectMeta.content_type -ne 'image/png' -or $backupObjectMeta.cache_control -ne 'public,max-age=3600' -or [string]$backupObjectMeta.size -ne '393' -or $backupObjectMeta.custom_fields.seededBy -ne 'trennex-staging-catalog-v1') { throw 'Backup metadata mismatch' }
$beforeWrite = (& gcloud storage objects describe $uri --project=$project $scopedAuth --format=json | ConvertFrom-Json)
if ([string]$beforeWrite.generation -ne $oldGeneration -or [string]$beforeWrite.metageneration -ne '1') { throw 'Source changed after backup; stop' }
$beforeWriteDoc = Invoke-RestMethod -Headers @{ Authorization = "Bearer $token" } -Uri 'https://firestore.googleapis.com/v1/projects/trennex-staging-ebbeb/databases/(default)/documents/categories/sports'
if ($beforeWriteDoc.updateTime -ne $originalDocumentUpdateTime) { throw 'Category changed after backup; stop' }
```

Keep the backup under approved staging retention and restrict access. A successful backup with the exact old hash and a reviewed rollback operator is a prerequisite for upload.

### 4. Replace only the approved Storage object, after owner approval

```powershell
& gcloud storage cp $source $uri --project=$project $scopedAuth --if-generation-match=$oldGeneration --if-metageneration-match=1 --content-type=image/png --cache-control='public,max-age=0,must-revalidate' --custom-metadata=seededBy=trennex-staging-catalog-v1
if ($LASTEXITCODE -ne 0) { throw 'Conditional upload failed; do not retry without re-reading generation' }
$afterWrite = (& gcloud storage objects describe $uri --project=$project $scopedAuth --format=json | ConvertFrom-Json)
$newGeneration = [string]$afterWrite.generation
$newMetageneration = [string]$afterWrite.metageneration
if ($newGeneration -eq $oldGeneration -or $afterWrite.content_type -ne 'image/png' -or $afterWrite.storage_class -ne 'REGIONAL' -or $afterWrite.cache_control -ne 'public,max-age=0,must-revalidate' -or $afterWrite.custom_fields.seededBy -ne 'trennex-staging-catalog-v1') { throw 'Replacement metadata mismatch' }
$verifyFile = "D:\Trennex-Backups\C4-Sports-Icon\sports-replacement-$stamp.png"
& gcloud storage cp $uri $verifyFile --project=$project $scopedAuth
if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $verifyFile -Algorithm SHA256).Hash.ToLowerInvariant() -ne $newHash) { throw 'Replacement byte hash mismatch' }
```

Re-read the Firestore document and require `updateTime` to equal `$originalDocumentUpdateTime`; this confirms the entire document was unchanged during the operation:

```powershell
$docAfter = Invoke-RestMethod -Headers @{ Authorization = "Bearer $token" } -Uri 'https://firestore.googleapis.com/v1/projects/trennex-staging-ebbeb/databases/(default)/documents/categories/sports'
if ($docAfter.updateTime -ne $originalDocumentUpdateTime) { throw 'Firestore category document changed' }
```

Its approved `icon.storagePath`, URL, alt text, ID, revision, active status and relationships must remain as preflighted. Do not edit Firestore: retaining the exact path and URL keeps the existing approved-media contract intact. Check that other category objects and the Android catalog remain unchanged.

**Cache behavior:** The old object advertised `public,max-age=3600`. Existing clients may legally retain it for up to one hour despite the replacement's `max-age=0,must-revalidate`. Verify immediately with a cache-busting read-only URL for inspection, then hard-refresh the Admin browser and recheck the ordinary approved URL after that maximum old TTL. Do not claim the UI fixed until the ordinary URL and table show the new icon. No unauthorized Firestore URL rewrite or CDN purge is proposed.

### 5. Conditional rollback if verification fails

Stop catalog acceptance. Re-read the current generation; rollback only if it is still `$newGeneration` and the approved backup hash remains `$oldHash`:

```powershell
if ((Get-FileHash -LiteralPath $privateBackup -Algorithm SHA256).Hash.ToLowerInvariant() -ne $oldHash) { throw 'Approved backup changed; stop' }
$current = (& gcloud storage objects describe $uri --project=$project $scopedAuth --format=json | ConvertFrom-Json)
if ($LASTEXITCODE -ne 0 -or [string]$current.generation -ne $newGeneration -or [string]$current.metageneration -ne $newMetageneration) { throw 'Replacement changed; stop rollback' }
& gcloud storage cp $backupUri $uri --project=$project $scopedAuth --if-generation-match=$newGeneration --if-metageneration-match=$newMetageneration --content-type=image/png --cache-control='public,max-age=3600' --custom-metadata=seededBy=trennex-staging-catalog-v1
if ($LASTEXITCODE -ne 0) { throw 'Rollback precondition failed; stop for manual review' }
$restoredFile = "D:\Trennex-Backups\C4-Sports-Icon\sports-restored-$stamp.png"
& gcloud storage cp $uri $restoredFile --project=$project $scopedAuth
if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $restoredFile -Algorithm SHA256).Hash.ToLowerInvariant() -ne $oldHash) { throw 'Restored hash mismatch' }
$restored = (& gcloud storage objects describe $uri --project=$project $scopedAuth --format=json | ConvertFrom-Json)
if ($LASTEXITCODE -ne 0 -or $restored.cache_control -ne 'public,max-age=3600' -or $restored.custom_fields.seededBy -ne 'trennex-staging-catalog-v1') { throw 'Restored metadata mismatch' }
```

Record the restored object's new generation and repeat the read-only Firestore metadata check. Browser cache may again lag. Do not rerun the entire catalog publisher or migration to recover a single icon.

After verification or a stopped operation, remove the temporary token file: `Remove-Item -LiteralPath $scopedTokenFile.FullName -Force`. The scoped token expires with its source token, but file cleanup is still required.

## Hold conditions and verification

Hold on changed Firestore revision or icon reference, object generation/hash/metadata drift, missing staging-only access, missing protected backup, failed conditional upload, unexpected media hash, broken URL or Category table, or changed Android/category relationships. This repository update runs only catalog manifest and focused asset tests; staging replacement and browser acceptance remain owner-gated. C5 stays on hold until C4 live acceptance.
