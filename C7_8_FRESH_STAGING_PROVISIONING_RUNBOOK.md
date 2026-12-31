# Fresh C7 staging provisioning runbook — prepared, not executed

Only `trennex-c7-staging` in `asia-south1`. The personal Google Cloud account has no organization. The existing active Firebase Payment billing account is INR-denominated. The budget is exactly INR 100 per month for only this project, with alerts at 50/75/90/100%. C6 staging and production are out of scope. No step below has been run.

This is an **ordered PowerShell 5.1 command script** for a future, separately approved provisioning window. It stops on uncertain evidence; do not skip a stop or substitute a broader IAM role. See [preparation report](C7_8B_PROVISIONING_PREPARATION.md), [IAM matrix](C7_8B_IAM_MATRIX.md), and [cost plan](C7_8B_COST_PROTECTION.md).

## 0. Before project creation: reviewed source and GitHub protection

The protected preflight workflow and exact `approvedWriterPrincipals` must be reviewed and merged to `master`. The three independent **repository-level** gates are `C7_PREFLIGHT_ENABLED`, `C7_DEPLOY_ENABLED` and `C7_OPEN_ENABLED`. Each job runs only when its own variable equals literal `true`; absent and `false` fail closed. Environment variables are unavailable when GitHub evaluates a job's `if`. Keep all three disabled until their separate owner approval boundaries. Variable changes do not change the reviewed source SHA. Do not use development commit `db57b53` as a substitute for the eventual reviewed master SHA. [GitHub vars context](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts).

```powershell
$ErrorActionPreference = 'Stop'
$Project = 'trennex-c7-staging'
$Region = 'asia-south1'
$Repo = 'Hitesh-1501/Trennex-App'
$ReviewedSha = '<EXACT_REVIEWED_MASTER_SHA_AFTER_MERGE>'
$BillingId = '<EXACT_FIREBASE_PAYMENT_BILLING_ACCOUNT_ID>'
$OwnerId = '<GITHUB_NUMERIC_USER_ID>'
function Invoke-Checked([string]$File, [string[]]$Arguments) {
  $result = & $File @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$File failed with exit code $LASTEXITCODE" }
  return $result
}
if ($ReviewedSha -notmatch '^[0-9a-f]{40}$' -or $BillingId -match '[<>]' -or $OwnerId -notmatch '^[1-9][0-9]*$') { throw 'Unresolved reviewed input' }
if ((Invoke-Checked git @('rev-parse','refs/remotes/origin/master')).Trim() -ne $ReviewedSha) { throw 'Fetched master differs' }
$remoteSha = ((Invoke-Checked git @('ls-remote','origin','refs/heads/master')) -split '\s+')[0]
if ($remoteSha -ne $ReviewedSha) { throw 'Remote master moved; stop before creation' }
$CleanPath = Join-Path $env:TEMP "trennex-c7-release-$ReviewedSha"
if (Test-Path -LiteralPath $CleanPath) { throw 'Release checkout path already exists' }
Invoke-Checked git @('worktree','add','--detach',$CleanPath,$ReviewedSha)
Push-Location $CleanPath
try {
  if ((Invoke-Checked git @('rev-parse','HEAD')).Trim() -ne $ReviewedSha) { throw 'Clean checkout SHA differs' }
  if (@(Invoke-Checked git @('status','--porcelain')).Count -ne 0) { throw 'Release checkout is not clean' }
  Invoke-Checked npm @('ci','--prefix','functions','--ignore-scripts','--no-audit','--no-fund')
  Invoke-Checked npm @('ci','--prefix','deployment-toolchain','--ignore-scripts','--no-audit','--no-fund')
  Invoke-Checked node @('deployment-toolchain/scripts/c7-artifact.mjs')
  Invoke-Checked node @('deployment-toolchain/scripts/c7-fresh-package-safety.mjs')
} finally { Pop-Location }
$manifest = Get-Content (Join-Path $CleanPath 'deployment-toolchain/c7-fresh-environment.json') -Raw | ConvertFrom-Json
if ($manifest.approvedWriterPrincipals.Count -ne 6 -or $manifest.status -ne 'REVIEWED_TEMPLATE_PENDING_LIVE_IAM') { throw 'Writer responsibility template differs' }
$gates = [ordered]@{
  'preflight-c7-fresh-staging.yml' = 'C7_PREFLIGHT_ENABLED'
  'deploy-c7-fresh-staging.yml' = 'C7_DEPLOY_ENABLED'
  'open-c7-fresh-staging.yml' = 'C7_OPEN_ENABLED'
}
foreach ($name in $gates.Keys) {
  $expected = '^    if: \$\{\{ vars\.' + $gates[$name] + " == 'true' \}\}$"
  if ((Select-String -LiteralPath (Join-Path $CleanPath ".github/workflows/$name") -Pattern $expected).Count -ne 1) { throw "Release gate differs: $name" }
}
$variables = Invoke-Checked gh @('api',"repos/$Repo/actions/variables?per_page=100") | ConvertFrom-Json
if ($variables.total_count -gt 100) { throw 'Repository variables cannot be completely inspected' }
foreach ($gate in $gates.Values) {
  if (@($variables.variables | Where-Object { $_.name -eq $gate -and $_.value -eq 'true' }).Count -ne 0) { throw "Release gate already enabled: $gate" }
}
```

Create `c7-staging` and `c7-staging-open` with required Hitesh-1501 reviewer, owner self-review allowed, custom **master-only** branch policy. The existing `staging` environment is untouched.

```powershell
if ((Invoke-Checked gh @('api','users/Hitesh-1501','--jq','.id')).Trim() -ne $OwnerId) { throw 'Reviewer ID mismatch' }
$envBody = @{wait_timer=0;prevent_self_review=$false;reviewers=@(@{type='User';id=[int64]$OwnerId});deployment_branch_policy=@{protected_branches=$false;custom_branch_policies=$true}} | ConvertTo-Json -Depth 6 -Compress
foreach ($name in @('c7-staging','c7-staging-open')) {
  $envBody | gh api --method PUT "repos/$Repo/environments/$name" --input - | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Environment failed: $name" }
  (@{name='master';type='branch'} | ConvertTo-Json -Compress) | gh api --method POST "repos/$Repo/environments/$name/deployment-branch-policies" --input - | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Master policy failed: $name" }
  $e = Invoke-Checked gh @('api',"repos/$Repo/environments/$name") | ConvertFrom-Json
  $p = Invoke-Checked gh @('api',"repos/$Repo/environments/$name/deployment-branch-policies") | ConvertFrom-Json
  $review = @($e.protection_rules | Where-Object { $_.type -eq 'required_reviewers' })
  if ($review.Count -ne 1 -or $review[0].prevent_self_review -ne $false -or @($review[0].reviewers | Where-Object { $_.reviewer.id -eq [int64]$OwnerId }).Count -ne 1 -or !$e.deployment_branch_policy.custom_branch_policies -or $p.total_count -ne 1 -or $p.branch_policies[0].name -ne 'master') { throw "Environment protection mismatch: $name" }
}
```

**Stop for GitHub UI check:** the documented environment API has no administrator-bypass setter. In the Settings page for each new environment, turn off “Allow administrators to bypass configured protection rules” and verify it remains off. Do not infer that the current `staging` setting transfers. [Environment API](https://docs.github.com/en/rest/deployments/environments), [branch policy API](https://docs.github.com/en/rest/deployments/branch-policies).

**Separate approval boundary:** after the exact SHA, clean checkout and environment protections are reviewed, the owner may enable only the preflight repository variable. Keep deployment and opening variables absent or false. Re-read remote master immediately before creation; a changed SHA is a stop, not an invitation to repin during the window.

```powershell
Invoke-Checked gh @('variable','set','C7_PREFLIGHT_ENABLED','--repo',$Repo,'--body','true')
if ((Invoke-Checked gh @('variable','get','C7_PREFLIGHT_ENABLED','--repo',$Repo)).Trim() -ne 'true') { throw 'Preflight gate not enabled' }
$remoteSha = ((Invoke-Checked git @('ls-remote','origin','refs/heads/master')) -split '\s+')[0]
if ($remoteSha -ne $ReviewedSha) { throw 'Master moved; stop before creation' }
```

## 1. Creation operation and project identity — controlled window

An earlier `projects describe` returned `PERMISSION_DENIED`; it proves neither availability nor absence. **Do not use describe as an availability guard.** After the separately approved creation boundary, make exactly one Resource Manager v3 `projects.create` request for the reviewed project ID. The create operation is the atomic claim. A conflict, permission error, timeout, missing response or uncertain result is a hard stop: never retry blindly and never adopt an existing project. Preserve the actual operation name and audit evidence. Omit `parent` for the personal account. The response must be `ACTIVE`, `ready`, `gettable`, correct project ID and no unexpected parent. The LRO expires after hours. [Projects.create API](https://docs.cloud.google.com/resource-manager/reference/rest/v3/projects/create).

```powershell
$Principal = (Invoke-Checked gcloud @('auth','list','--filter=status:ACTIVE','--format=value(account)')).Trim()
if ($Principal -notmatch '^[^@ ]+@[^@ ]+$') { throw 'Active principal missing' }
$token = (Invoke-Checked gcloud @('auth','print-access-token')).Trim()
try {
  $body = @{projectId=$Project;displayName='TrenNex C7 Staging'} | ConvertTo-Json -Compress
  try {
    $op = Invoke-RestMethod -Method Post -Uri 'https://cloudresourcemanager.googleapis.com/v3/projects' -ContentType 'application/json' -Headers @{Authorization="Bearer $token"} -Body $body -ErrorAction Stop
  } catch {
    throw 'Atomic create was rejected or its outcome is uncertain; STOP. Do not retry or adopt a project.'
  }
  if ($op.name -notmatch '^operations/[A-Za-z0-9._-]{8,180}$') { throw 'Creation LRO missing' }
  $CreationOperation = $op.name
  $created = $null
  for ($attempt = 0; $attempt -lt 120; $attempt++) {
    Start-Sleep -Seconds 3
    $created = Invoke-RestMethod -Method Get -Uri "https://cloudresourcemanager.googleapis.com/v3/$CreationOperation" -Headers @{Authorization="Bearer $token"}
    if ($created.error) { throw 'Project creation failed' }
    if ($created.done) { break }
  }
  if (!$created.done) { throw 'Creation not confirmed within bounded poll; stop without a second create' }
} finally { Remove-Variable token -ErrorAction SilentlyContinue }
if ($created.response.projectId -ne $Project -or $created.response.parent -or $created.metadata.ready -ne $true -or $created.metadata.gettable -ne $true) { throw 'Creation identity differs' }
$p = Invoke-Checked gcloud @('projects','describe',$Project,'--format=json') | ConvertFrom-Json
if ($p.projectId -ne $Project -or [string]$p.projectNumber -notmatch '^[1-9][0-9]*$' -or $p.state -ne 'ACTIVE') { throw 'Project identity mismatch' }
$ProjectNumber = [string]$p.projectNumber
Invoke-Checked gh @('variable','set','C7_CREATION_OPERATION','--env','c7-staging','--body',$CreationOperation)
Invoke-Checked gh @('variable','set','C7_PROVISIONING_PRINCIPAL','--env','c7-staging','--body',$Principal)
```

## 2. Billing, Firebase, Firestore, Storage, apps

Every command targets only `$Project` and requires readback. **Verify the billing account before linking it. Create and verify the budget immediately after linkage, before Firebase initialization or any additional billable service.** Stop if account ID/status/currency differs from the confirmed Firebase Payment account, INR, active. The actual account ID, app IDs, authorized Web domain and App Check provider settings must be read back; do not invent them.

```powershell
$account = Invoke-Checked gcloud @('billing','accounts','describe',$BillingId,'--format=json') | ConvertFrom-Json
if ($account.name -ne "billingAccounts/$BillingId" -or !$account.open -or $account.currencyCode -ne 'INR') { throw 'Billing account status/currency mismatch' }
Invoke-Checked gcloud @('billing','projects','link',$Project,"--billing-account=$BillingId")
$link = Invoke-Checked gcloud @('billing','projects','describe',$Project,'--format=json') | ConvertFrom-Json
if ($link.billingAccountName -ne "billingAccounts/$BillingId" -or !$link.billingEnabled) { throw 'Billing link mismatch' }
$BudgetName = 'TrenNex C7 staging INR 100'
$budgets = @((Invoke-Checked gcloud @('billing','budgets','list','--billing-account='+$BillingId,'--format=json') | Out-String) | ConvertFrom-Json)
if (@($budgets | Where-Object { $_.displayName -eq $BudgetName }).Count -ne 0) { throw 'Budget already exists; stop rather than create a duplicate' }
Invoke-Checked gcloud @('billing','budgets','create','--billing-account='+$BillingId,'--display-name='+$BudgetName,'--budget-amount=100INR','--calendar-period=month','--filter-projects=projects/'+$ProjectNumber,'--threshold-rule=percent=0.50,basis=current-spend','--threshold-rule=percent=0.75,basis=current-spend','--threshold-rule=percent=0.90,basis=current-spend','--threshold-rule=percent=1.00,basis=current-spend')
$match = @((Invoke-Checked gcloud @('billing','budgets','list','--billing-account='+$BillingId,'--format=json') | Out-String) | ConvertFrom-Json | Where-Object { $_.displayName -eq $BudgetName })
if ($match.Count -ne 1) { throw 'Budget count mismatch' }
$b = $match[0]
$percent = @($b.thresholdRules | ForEach-Object { [double]$_.thresholdPercent } | Sort-Object)
$expected = @(0.50, 0.75, 0.90, 1.00)
if ($b.name -notlike "billingAccounts/$BillingId/budgets/*" -or $b.budgetFilter.calendarPeriod -ne 'MONTH' -or @($b.budgetFilter.projects).Count -ne 1 -or $b.budgetFilter.projects[0] -ne "projects/$ProjectNumber" -or $b.amount.specifiedAmount.currencyCode -ne 'INR' -or [string]$b.amount.specifiedAmount.units -ne '100' -or [double]$b.amount.specifiedAmount.nanos -ne 0 -or $percent.Count -ne 4 -or (Compare-Object $expected $percent) -or @($b.thresholdRules | Where-Object { $_.spendBasis -ne 'CURRENT_SPEND' }).Count -ne 0 -or $b.spendCap -or $b.notificationsRule.disableDefaultIamRecipients) { throw 'Budget scope, amount, monthly period, thresholds or alert-only mode differs' }
Invoke-Checked firebase @('projects:addfirebase',$Project)
Invoke-Checked gcloud @('services','enable','--project='+$Project,'cloudasset.googleapis.com','logging.googleapis.com','cloudfunctions.googleapis.com','run.googleapis.com','cloudbuild.googleapis.com','artifactregistry.googleapis.com','eventarc.googleapis.com','pubsub.googleapis.com','cloudscheduler.googleapis.com','secretmanager.googleapis.com','firestore.googleapis.com','firebaserules.googleapis.com','identitytoolkit.googleapis.com','firebase.googleapis.com','iamcredentials.googleapis.com','sts.googleapis.com','firebasestorage.googleapis.com')
Invoke-Checked gcloud @('firestore','databases','create','--project='+$Project,'--database=(default)','--location='+$Region,'--type=firestore-native')
$db = Invoke-Checked gcloud @('firestore','databases','describe','--project='+$Project,'--database=(default)','--format=json') | ConvertFrom-Json
if ($db.locationId -ne $Region) { throw 'Firestore location mismatch' }
```

Next call the [Firebase Storage `defaultBucket` create API](https://firebase.google.com/docs/reference/rest/storage/rest/v1alpha/projects.defaultBucket/create) with an in-memory token. A plain GCS bucket creation does **not** satisfy Firebase Storage registration.

```powershell
$storageToken = (Invoke-Checked gcloud @('auth','print-access-token')).Trim()
try {
  $storageUri = "https://firebasestorage.googleapis.com/v1alpha/projects/$Project/defaultBucket"
  $bucket = Invoke-RestMethod -Method Post -Uri $storageUri -ContentType 'application/json' -Headers @{Authorization="Bearer $storageToken"} -Body (@{location=$Region} | ConvertTo-Json -Compress)
  $bucketAgain = Invoke-RestMethod -Method Get -Uri $storageUri -Headers @{Authorization="Bearer $storageToken"}
} finally { Remove-Variable storageToken -ErrorAction SilentlyContinue }
if ($bucket.location -ne $Region -or $bucketAgain.name -ne $bucket.name -or $bucketAgain.location -ne $Region -or $bucket.bucket.name -ne "projects/$Project/buckets/$Project.firebasestorage.app") { throw 'Firebase Storage default bucket mismatch' }
$gcs = Invoke-Checked gcloud @('storage','buckets','describe',"gs://$Project.firebasestorage.app",'--format=json') | ConvertFrom-Json
if ($gcs.location.ToLowerInvariant() -ne $Region) { throw 'GCS bucket location mismatch' }
Invoke-Checked firebase @('apps:create','android','TrenNex C7 staging','--package-name=com.example.trennex.c7staging','--project='+$Project)
Invoke-Checked firebase @('apps:create','web','TrenNex Admin C7 staging','--project='+$Project)
Invoke-Checked firebase @('apps:list','--project='+$Project)
# Read back the returned app IDs and exact Android package before retrieving SDK configs into ignored local files.
```

Keep SDK configs in ignored local files. Configure email sign-in, authorized domain and App Check only after exact owner review; no wildcard domain.

## 3. Accounts, IAM, WIF and secret

Create only six dedicated accounts: `c7-preflight`, `c7-runtime`, `c7-cursor`, `c7-metric`, `c7-deployer`, `c7-opener`. Apply the resource-specific [IAM matrix](C7_8B_IAM_MATRIX.md), read back all bindings, and run the source effective-IAM collector. Unsupported custom-role permission or unexpected writer is a stop; never escalate to Owner/Editor. Bind `roles/secretmanager.secretAccessor` to **only** `c7-cursor` on `ORDER_CURSOR_HMAC_KEY`, not the project. Supply a fresh high-entropy value from a protected input file without printing it. Do not retrieve secret bytes.

```powershell
foreach ($name in @('c7-preflight','c7-runtime','c7-cursor','c7-metric','c7-deployer','c7-opener')) {
  Invoke-Checked gcloud @('iam','service-accounts','create',$name,'--project='+$Project,'--display-name='+"TrenNex $name")
}
$accounts = Invoke-Checked gcloud @('iam','service-accounts','list','--project='+$Project,'--format=json') | ConvertFrom-Json
foreach ($name in @('c7-preflight','c7-runtime','c7-cursor','c7-metric','c7-deployer','c7-opener')) {
  if (@($accounts | Where-Object { $_.email -eq "$name@$Project.iam.gserviceaccount.com" }).Count -ne 1) { throw "Service account missing: $name" }
}
# Execute the exact IAM block in C7_8B_IAM_MATRIX.md and its readbacks now.
# Stop if any custom permission is unsupported or effective IAM differs.
Invoke-Checked gcloud @('secrets','create','ORDER_CURSOR_HMAC_KEY','--replication-policy=automatic','--project='+$Project)
# The protected key input file must be outside the repository and never printed:
# Invoke-Checked gcloud @('secrets','versions','add','ORDER_CURSOR_HMAC_KEY','--data-file='+$ProtectedKeyFile,'--project='+$Project)
Invoke-Checked gcloud @('secrets','add-iam-policy-binding','ORDER_CURSOR_HMAC_KEY','--project='+$Project,'--role=roles/secretmanager.secretAccessor','--member='+"serviceAccount:c7-cursor@$Project.iam.gserviceaccount.com")
Invoke-Checked gcloud @('secrets','get-iam-policy','ORDER_CURSOR_HMAC_KEY','--project='+$Project,'--format=json')
```

Create **three separate WIF pools** (`c7-preflight`, `c7-deploy`, `c7-open`), each with provider `github`. Each condition must match exact repository, `refs/heads/master`, corresponding protected environment (`c7-staging` or `c7-staging-open`), and exact `assertion.job_workflow_ref` (`preflight-c7-fresh-staging.yml`, `deploy-c7-fresh-staging.yml`, or `open-c7-fresh-staging.yml` at `refs/heads/master`). Map `google.subject=assertion.sub,attribute.repository=assertion.repository`. Bind `roles/iam.workloadIdentityUser` on each dedicated SA to **only its own pool** principalSet for `Hitesh-1501/Trennex-App`. Read back three provider conditions and SA policies. A single shared pool with repository-level bindings is not sufficient isolation.

```powershell
$trusts = @(
  @{Pool='c7-preflight'; Account='c7-preflight'; Environment='c7-staging'; Workflow='preflight-c7-fresh-staging.yml'},
  @{Pool='c7-deploy'; Account='c7-deployer'; Environment='c7-staging'; Workflow='deploy-c7-fresh-staging.yml'},
  @{Pool='c7-open'; Account='c7-opener'; Environment='c7-staging-open'; Workflow='open-c7-fresh-staging.yml'}
)
foreach ($trust in $trusts) {
  Invoke-Checked gcloud @('iam','workload-identity-pools','create',$trust.Pool,'--location=global','--project='+$Project)
  $condition = "assertion.repository=='Hitesh-1501/Trennex-App' && assertion.ref=='refs/heads/master' && assertion.environment=='$($trust.Environment)' && assertion.job_workflow_ref=='Hitesh-1501/Trennex-App/.github/workflows/$($trust.Workflow)@refs/heads/master'"
  Invoke-Checked gcloud @('iam','workload-identity-pools','providers','create-oidc','github','--location=global','--workload-identity-pool='+$trust.Pool,'--project='+$Project,'--issuer-uri=https://token.actions.githubusercontent.com','--attribute-mapping=google.subject=assertion.sub,attribute.repository=assertion.repository','--attribute-condition='+$condition)
  $email = "$($trust.Account)@$Project.iam.gserviceaccount.com"
  $member = "principalSet://iam.googleapis.com/projects/$ProjectNumber/locations/global/workloadIdentityPools/$($trust.Pool)/attribute.repository/Hitesh-1501/Trennex-App"
  Invoke-Checked gcloud @('iam','service-accounts','add-iam-policy-binding',$email,'--project='+$Project,'--role=roles/iam.workloadIdentityUser','--member='+$member)
  $provider = "projects/$ProjectNumber/locations/global/workloadIdentityPools/$($trust.Pool)/providers/github"
  $actual = Invoke-Checked gcloud @('iam','workload-identity-pools','providers','describe','github','--location=global','--workload-identity-pool='+$trust.Pool,'--project='+$Project,'--format=json') | ConvertFrom-Json
  if ($actual.name -ne $provider -or $actual.attributeCondition -ne $condition) { throw "WIF trust mismatch: $($trust.Pool)" }
  Invoke-Checked gcloud @('iam','service-accounts','get-iam-policy',$email,'--project='+$Project,'--format=json')
}
```

Review the read-back SA policies for **exactly one** WIF binding per target. Do not proceed if any extra pool/repository impersonator exists. Create the service accounts and their verified IAM roles before running this block.

Set environment vars `C7_STAGING_PREFLIGHT_WIF_PROVIDER`, `C7_STAGING_PREFLIGHT_SERVICE_ACCOUNT`, `C7_STAGING_WIF_PROVIDER`, `C7_STAGING_DEPLOY_SERVICE_ACCOUNT`, `C7_CREATION_OPERATION`, `C7_PROVISIONING_PRINCIPAL` under `c7-staging`; set `C7_STAGING_OPEN_WIF_PROVIDER`, `C7_STAGING_OPEN_SERVICE_ACCOUNT`, and the **same** `C7_PROVISIONING_PRINCIPAL` under `c7-staging-open`. No token or secret value goes into a GitHub variable.

```powershell
$providerBase = "projects/$ProjectNumber/locations/global/workloadIdentityPools"
Invoke-Checked gh @('variable','set','C7_STAGING_PREFLIGHT_WIF_PROVIDER','--env','c7-staging','--body',"$providerBase/c7-preflight/providers/github")
Invoke-Checked gh @('variable','set','C7_STAGING_PREFLIGHT_SERVICE_ACCOUNT','--env','c7-staging','--body',"c7-preflight@$Project.iam.gserviceaccount.com")
Invoke-Checked gh @('variable','set','C7_STAGING_WIF_PROVIDER','--env','c7-staging','--body',"$providerBase/c7-deploy/providers/github")
Invoke-Checked gh @('variable','set','C7_STAGING_DEPLOY_SERVICE_ACCOUNT','--env','c7-staging','--body',"c7-deployer@$Project.iam.gserviceaccount.com")
Invoke-Checked gh @('variable','set','C7_STAGING_OPEN_WIF_PROVIDER','--env','c7-staging-open','--body',"$providerBase/c7-open/providers/github")
Invoke-Checked gh @('variable','set','C7_STAGING_OPEN_SERVICE_ACCOUNT','--env','c7-staging-open','--body',"c7-opener@$Project.iam.gserviceaccount.com")
Invoke-Checked gh @('variable','set','C7_PROVISIONING_PRINCIPAL','--env','c7-staging-open','--body',$Principal)
# Read back variable names and non-secret values from both exact environments; no repository-global fallback.
```

The budget in section 2 is alerts-only. It is not a hard spending cap; billing updates and notifications can lag. Stop further live testing at the owner's INR 90 threshold. [Budget CLI](https://docs.cloud.google.com/sdk/gcloud/reference/billing/budgets/create), [Budget API fields](https://docs.cloud.google.com/billing/docs/reference/budget/rest/v1/billingAccounts.budgets).

## 4. Protected evidence capture and later release

Once exact writer principals are in the reviewed source manifest and current IAM matches, dispatch the already enabled, protected **preflight-only** workflow with the exact pinned master SHA during the creation-operation lifetime. It independently re-reads the creation LRO, audit trail, project, effective IAM, database and empty inventories, then `create()`s immutable `c7FreshPreflight/current`. Inspect the protected job result and receipt digest. If any evidence is missing/expired, stop; no owner-authored JSON substitute. After capture, set the repository `C7_PREFLIGHT_ENABLED` variable back to `false` and verify it. `C7_DEPLOY_ENABLED` and `C7_OPEN_ENABLED` remain absent or false. The later deployment preflight verifies the durable receipt plus fresh current-state checks without re-reading the expired LRO.

```powershell
Invoke-Checked gh @('workflow','run','preflight-c7-fresh-staging.yml','--repo',$Repo,'--ref','master','-f',"reviewed_sha=$ReviewedSha",'-f',"confirm_project=$Project")
# Inspect the exact protected run, its approval, job conclusion, and receipt digest before proceeding.
Invoke-Checked gh @('variable','set','C7_PREFLIGHT_ENABLED','--repo',$Repo,'--body','false')
if ((Invoke-Checked gh @('variable','get','C7_PREFLIGHT_ENABLED','--repo',$Repo)).Trim() -ne 'false') { throw 'Preflight gate did not close' }
```

After separately approved live testing, close checkout via trusted operator, inspect pending metrics, then—only with separate authorization—pause the exact C7 Scheduler job and review C7-only artifact retention. Do not delete business records, active images, the secret or C6 resources to reduce cost. No automatic billing disablement is authorized.
