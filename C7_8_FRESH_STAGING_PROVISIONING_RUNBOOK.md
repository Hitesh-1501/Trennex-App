# Fresh C7 staging provisioning (future owner-approved commands)

**Do not execute in C7.8A.** Every command targets the provisional `trennex-c7-staging` project. Confirm global ID availability, billing account, organization policy, irreversible Firestore and bucket locations, app package names and cost budget before provisioning. Stop on any mismatch; never substitute the C6 or production project. Use a fresh PowerShell session with a scoped operator account. Do not print secret bytes.

| Step | Future action and prerequisite | Expected verification and stop condition | Charges |
| --- | --- | --- | --- |
| 1 | Set reviewed IDs and confirm active account. Owner must approve exact project, billing and region. | `gcloud auth list` must show intended operator; project ID must be unused. Stop if an existing project is returned. | No |
| 2 | Create project with the approved organization parent, or omit `parent` for a personal account where Google Cloud supports No organization; link billing and add Firebase. | Project ACTIVE, actual parent matches the selected path, billing enabled, Firebase project returned. Stop on different project number or pre-existing data. | Billing enables charges |
| 3 | Enable required APIs. Requires service usage rights. | Each service ENABLED. Stop on missing APIs, quota or organization restriction. | Usage may incur charges |
| 4 | Create `(default)` Firestore in reviewed `asia-south1`. Requires database location decision. | Exact database, location and create time. Stop if another database/location exists. | Yes |
| 5 | Configure Auth sign-in and authorized domains through reviewed Firebase Identity Platform settings. | Read back enabled providers/domains. Stop if anonymous/test providers or broad domains appear. | Possible |
| 6 | Create the Firebase **defaultBucket** in the approved location using the Firebase Storage API. | Firebase default-bucket GET and underlying GCS bucket agree on exact name and location. A GCS bucket alone is insufficient. | Yes |
| 7 | Register Android and Web app identities. | Download genuine Android JSON privately; record public Web config in ignored local environment file. Stop on package/project mismatch. | No direct charge |
| 8 | Create narrow WIF, deployment, runtime, metric and read-only identities. | Inspect effective IAM and service policies. Stop on Owner/Editor or project-wide Secret Accessor. | Possible |
| 9 | Provision cursor secret and Scheduler authentication. | Secret exists with scoped runtime accessor; scheduler invokes only the intended private processor. Stop on public invoker. | Yes |
| 10 | Configure budget alerts and protected GitHub `c7-staging` environment. | Budget and required reviewers visible; WIF attributes restricted to repo/master/environment. | Budget monitoring may charge |

Future command sequence (all mutation commands require separate approval and reviewed substitutions). Execute project creation and preflight in one short controlled window so the Resource Manager creation operation can still be read. The Resource Manager v3 REST create call captures its actual operation name; the deployment collector independently re-reads that operation and the audit record. Do not invent an operation name. The commands below remain blocked until owner decisions on organization, identities, IAM, billing, app settings and GitHub protection are supplied.

```powershell
$C7Project = 'trennex-c7-staging'
$Region = 'asia-south1'
$OrganizationId = $null # Or '<APPROVED_ORGANIZATION_NUMBER>' for an organization project.
$BillingAccount = '<APPROVED_BILLING_ACCOUNT_ID>'
$BudgetAmount = '<APPROVED_MONTHLY_BUDGET_USD>'
$ErrorActionPreference = 'Stop'
if ($null -ne $OrganizationId -and $OrganizationId -notmatch '^[1-9][0-9]*$') { throw 'Invalid organization number' }
gcloud auth list
$ExistingProject = gcloud projects describe $C7Project --format='value(projectId)' 2>$null
if ($LASTEXITCODE -eq 0 -or $ExistingProject) { throw 'Project ID already exists' }
# Confirm the failed lookup was NOT_FOUND rather than an authentication or network error.
$ProvisioningPrincipal = gcloud auth list --filter='status:ACTIVE' --format='value(account)'
if ($LASTEXITCODE -ne 0 -or $ProvisioningPrincipal -notmatch '^[^@ ]+@[^@ ]+$') { throw 'Approved provisioning identity required' }
$AccessToken = gcloud auth print-access-token
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($AccessToken)) { throw 'Token acquisition failed' }
$ProjectBody = @{ projectId=$C7Project; displayName='TrenNex C7 Staging' }
if ($null -ne $OrganizationId) { $ProjectBody.parent = "organizations/$OrganizationId" }
$ProjectRequest = $ProjectBody | ConvertTo-Json -Compress
$CreatedOperation = Invoke-RestMethod -Method Post -Uri 'https://cloudresourcemanager.googleapis.com/v3/projects' -ContentType 'application/json' -Headers @{ Authorization="Bearer $AccessToken" } -Body $ProjectRequest
if ($CreatedOperation.name -notmatch '^operations/[A-Za-z0-9._-]{8,180}$') { throw 'Creation operation missing' }
$C7CreationOperation = $CreatedOperation.name
do {
  Start-Sleep -Seconds 3
  $CreationStatus = Invoke-RestMethod -Method Get -Uri "https://cloudresourcemanager.googleapis.com/v3/$C7CreationOperation" -Headers @{ Authorization="Bearer $AccessToken" }
  if ($CreationStatus.error) { throw 'Project creation operation failed' }
} until ($CreationStatus.done)
Remove-Variable AccessToken
if ($CreationStatus.response.projectId -ne $C7Project -or $CreationStatus.metadata.ready -ne $true -or $CreationStatus.metadata.gettable -ne $true) { throw 'Created project does not match' }
if ($OrganizationId -and $CreationStatus.response.parent -ne "organizations/$OrganizationId") { throw 'Organization parent differs' }
if (!$OrganizationId -and $CreationStatus.response.parent) { throw 'A parent was assigned; stop and review actual hierarchy' }
gcloud projects describe $C7Project --format='json(projectId,projectNumber,createTime,state)'
if ($LASTEXITCODE -ne 0) { throw 'Created project cannot be read' }
# The protected environment must already exist. Store only identifiers, never the access token.
gh variable set C7_CREATION_OPERATION --env c7-staging --body $C7CreationOperation
gh variable set C7_PROVISIONING_PRINCIPAL --env c7-staging --body $ProvisioningPrincipal
gcloud billing projects link $C7Project --billing-account=$BillingAccount
gcloud billing projects describe $C7Project --format=json
firebase projects:addfirebase $C7Project
firebase projects:list
gcloud services enable --project=$C7Project cloudfunctions.googleapis.com run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com eventarc.googleapis.com pubsub.googleapis.com cloudscheduler.googleapis.com secretmanager.googleapis.com firestore.googleapis.com firebaserules.googleapis.com identitytoolkit.googleapis.com firebase.googleapis.com iamcredentials.googleapis.com sts.googleapis.com
gcloud services list --project=$C7Project --enabled --format='value(config.name)'
gcloud firestore databases create --project=$C7Project --database='(default)' --location=$Region --type=firestore-native
gcloud firestore databases describe --project=$C7Project --database='(default)' --format=json
$StorageToken = gcloud auth print-access-token
$DefaultBucket = Invoke-RestMethod -Method Post -Uri "https://firebasestorage.googleapis.com/v1alpha/projects/$C7Project/defaultBucket" -ContentType 'application/json' -Headers @{Authorization="Bearer $StorageToken"} -Body (@{location=$Region} | ConvertTo-Json -Compress)
if ($DefaultBucket.location -ne $Region -or $DefaultBucket.bucket.name -ne "projects/$C7Project/buckets/$C7Project.firebasestorage.app") { throw 'Firebase default bucket differs' }
$BucketCheck = Invoke-RestMethod -Method Get -Uri "https://firebasestorage.googleapis.com/v1alpha/projects/$C7Project/defaultBucket" -Headers @{Authorization="Bearer $StorageToken"}
Remove-Variable StorageToken
if ($BucketCheck.name -ne $DefaultBucket.name -or $BucketCheck.location -ne $Region) { throw 'Firebase Storage registration missing' }
gcloud storage buckets describe "gs://$C7Project.firebasestorage.app" --format=json
firebase apps:create android 'TrenNex C7 staging' --package-name=com.example.trennex.c7staging --project=$C7Project
firebase apps:create web 'TrenNex Admin C7 staging' --project=$C7Project
firebase apps:list --project=$C7Project
# Use the returned Android app ID; write genuine SDK config only to ignored app/src/c7Staging/google-services.json.
firebase apps:sdkconfig android '<ANDROID_APP_ID>' --project=$C7Project
# Copy returned public Web config into ignored .env.c7-staging.local; verify project, sender ID and Auth domain.
firebase apps:sdkconfig web '<WEB_APP_ID>' --project=$C7Project
gcloud billing budgets create --billing-account=$BillingAccount --display-name='TrenNex C7 staging' --budget-amount=$BudgetAmount --filter-projects="projects/<PROJECT_NUMBER>"
gcloud billing budgets list --billing-account=$BillingAccount --format=json

```

The Resource Manager v3 `Project.parent` is optional. Omit it only if the account supports a top-level personal project. Omitting it can also cause automatic domain parenting, so the returned parent must be checked before proceeding. The creation LRO, matching `CreateProject` Admin Activity by the exact provisioning principal, creation time and actual parent, and effective IAM analysis remain mandatory. With no organization, the IAM analysis scopes `projects/<PROJECT_NUMBER>`; with an organization, it scopes that organization. If the project-scoped Admin Activity does not expose the creation event, the current preflight fails closed. The smallest safe alternative is an independently captured protected creation receipt and revised, tested provenance collector, subject to separate owner review; buying or creating an organization is not required. [Resource Manager project creation](https://docs.cloud.google.com/resource-manager/docs/creating-managing-projects), [Cloud Asset IAM analysis](https://docs.cloud.google.com/asset-inventory/docs/reference/rest/v1/TopLevel/analyzeIamPolicy).

The controlled creation window comprises the REST `projects.create` call, LRO polling, exact project/parent check, protected recording of `C7_CREATION_OPERATION` and `C7_PROVISIONING_PRINCIPAL`, billing/Firebase/Firestore setup, required identities and IAM, then the protected preflight **while the LRO can still be read**. Do not split those steps across days or proceed if creation audit visibility lags beyond the bounded preflight. Creating a GCS bucket alone does not register it with Firebase Storage; the `defaultBucket` API call above both creates and links it. [Firebase default-bucket API](https://firebase.google.com/docs/reference/rest/storage/rest/v1alpha/projects.defaultBucket/create).

The following remaining commands are **preparation only**. Substitute reviewed values and run in C7.8B only after owner approval; do not run them in C7.8A. Every project mutation must use `--project=$C7Project` or an exact resource URL. Retain the LRO and operator identity without storing an access token.

```powershell
# First confirm the actual project number from the create response; never invent one.
$ProjectNumber = (gcloud projects describe $C7Project --format='value(projectNumber)')
if ($ProjectNumber -notmatch '^[1-9][0-9]*$') { throw 'Project number unavailable' }

# Dedicated identities named by the reviewed Functions source.
foreach ($Name in @('c7-runtime','c7-cursor','c7-metric','c7-deployer')) {
  gcloud iam service-accounts create $Name --project=$C7Project --display-name="TrenNex $Name"
  if ($LASTEXITCODE -ne 0) { throw "Service account creation failed: $Name" }
}
gcloud iam service-accounts list --project=$C7Project --format=json

# Identity Platform / Firebase Auth: review existing config, then patch only approved fields.
# The approved domain must be the actual C7 Web Admin origin host, not a wildcard.
$AuthToken = gcloud auth print-access-token
$AuthUri = "https://identitytoolkit.googleapis.com/admin/v2/projects/$C7Project/config"
$AuthBefore = Invoke-RestMethod -Method Get -Uri $AuthUri -Headers @{Authorization="Bearer $AuthToken"}
$AuthBody = @{signIn=@{email=@{enabled=$true;passwordRequired=$true}};authorizedDomains=@('<APPROVED_ADMIN_DOMAIN>')} | ConvertTo-Json -Depth 8 -Compress
$AuthAfter = Invoke-RestMethod -Method Patch -Uri "$AuthUri`?updateMask=signIn.email,authorizedDomains" -ContentType 'application/json' -Headers @{Authorization="Bearer $AuthToken"} -Body $AuthBody
Remove-Variable AuthToken
if (!$AuthAfter.signIn.email.enabled -or $AuthAfter.authorizedDomains -notcontains '<APPROVED_ADMIN_DOMAIN>') { throw 'Auth configuration differs' }

# GitHub OIDC: exact repository, master ref and protected environment claims.
gcloud iam workload-identity-pools create c7-github --location=global --project=$C7Project
gcloud iam workload-identity-pools providers create-oidc c7-master --location=global --workload-identity-pool=c7-github --project=$C7Project --issuer-uri='https://token.actions.githubusercontent.com' --attribute-mapping='google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref,attribute.environment=assertion.environment' --attribute-condition="assertion.repository=='Hitesh-1501/Trennex-App' && assertion.ref=='refs/heads/master' && assertion.environment=='c7-staging'"
gcloud iam service-accounts add-iam-policy-binding "c7-deployer@$C7Project.iam.gserviceaccount.com" --project=$C7Project --role='roles/iam.workloadIdentityUser' --member="principalSet://iam.googleapis.com/projects/$ProjectNumber/locations/global/workloadIdentityPools/c7-github/attribute.repository/Hitesh-1501/Trennex-App"

# Cursor key: create metadata; supply a high-entropy value from a protected non-logged input file.
gcloud secrets create ORDER_CURSOR_HMAC_KEY --replication-policy=automatic --project=$C7Project
gcloud secrets versions add ORDER_CURSOR_HMAC_KEY --data-file='<PROTECTED_TEMPORARY_KEY_FILE>' --project=$C7Project
gcloud secrets add-iam-policy-binding ORDER_CURSOR_HMAC_KEY --project=$C7Project --role='roles/secretmanager.secretAccessor' --member="serviceAccount:c7-cursor@$C7Project.iam.gserviceaccount.com"
gcloud secrets describe ORDER_CURSOR_HMAC_KEY --project=$C7Project --format=json
gcloud secrets get-iam-policy ORDER_CURSOR_HMAC_KEY --project=$C7Project --format=json

# Budget must be linked to the real billing account and the returned project number.
gcloud billing budgets create --billing-account=$BillingAccount --display-name='TrenNex C7 staging' --budget-amount='<APPROVED_AMOUNT_AND_CURRENCY>' --filter-projects="projects/$ProjectNumber" --threshold-rule='percent=0.50' --threshold-rule='percent=0.90'
gcloud billing budgets list --billing-account=$BillingAccount --format=json
```

After the owner has approved exact custom role IDs and the identities they authorize, apply and verify **individual** bindings. These are templates with deliberate unresolved values; substituting an arbitrary broad role is not approved:

```powershell
$Writer = "serviceAccount:c7-runtime@$C7Project.iam.gserviceaccount.com"
$Metric = "serviceAccount:c7-metric@$C7Project.iam.gserviceaccount.com"
$Deployer = "serviceAccount:c7-deployer@$C7Project.iam.gserviceaccount.com"
gcloud projects add-iam-policy-binding $C7Project --member=$Writer --role='projects/<PROJECT_NUMBER>/roles/<REVIEWED_RUNTIME_ROLE>' --condition=None
gcloud projects add-iam-policy-binding $C7Project --member=$Metric --role='projects/<PROJECT_NUMBER>/roles/<REVIEWED_METRIC_ROLE>' --condition=None
gcloud projects add-iam-policy-binding $C7Project --member=$Deployer --role='projects/<PROJECT_NUMBER>/roles/<REVIEWED_DEPLOY_ROLE>' --condition=None
gcloud projects get-iam-policy $C7Project --format=json
gcloud iam service-accounts get-iam-policy "c7-deployer@$C7Project.iam.gserviceaccount.com" --project=$C7Project --format=json

# The reviewed source list must contain every effective Firestore writer, including
# trusted runtime/metric identities; re-record the source manifest and review it
# before a deployment commit. Do not silently derive this list from current IAM.
$Manifest = 'deployment-toolchain/c7-fresh-environment.json'
$Environment = Get-Content $Manifest -Raw | ConvertFrom-Json
$Environment.approvedWriterPrincipals = @($Writer, $Metric, $Deployer, "user:$ProvisioningPrincipal", '<OTHER_REVIEWED_WRITER_IF_ANY>')
$Environment | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 $Manifest

# A protected GitHub environment needs an owner-reviewed JSON body containing
# exact reviewer IDs (if available) and a master-only deployment branch policy.
gh api --method PUT 'repos/Hitesh-1501/Trennex-App/environments/c7-staging' --input '<REVIEWED_ENVIRONMENT_PROTECTION_JSON_FILE>'
gh api 'repos/Hitesh-1501/Trennex-App/environments/c7-staging'
gh variable set C7_STAGING_WIF_PROVIDER --env c7-staging --body "projects/$ProjectNumber/locations/global/workloadIdentityPools/c7-github/providers/c7-master"
gh variable set C7_STAGING_DEPLOY_SERVICE_ACCOUNT --env c7-staging --body "c7-deployer@$C7Project.iam.gserviceaccount.com"
```

The custom role definitions and GitHub protection JSON are explicit C7.8B owner inputs, not live values known in this workspace. The GitHub environment must restrict deployment to `master`; a personal repository may need a different human reviewer or an owner-approved alternative if self-review is unavailable. Keep the workflows `if: false` regardless of these preparation commands. The project `approvedWriterPrincipals` change must pass the reviewed source guard and a new PR before any deployment authorization.

Use the [Identity Platform config API](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v2/projects/updateConfig) and [WIF OIDC provider command](https://docs.cloud.google.com/sdk/gcloud/reference/iam/workload-identity-pools/providers/create-oidc) exactly as scoped above. Before any service-account role bindings, finalize a reviewed permission matrix for Firestore/Storage writers, Firebase deployment, runtime access, metric scheduling and source attestation. Apply only those project/resource bindings, read back project and resource policies, and populate `approvedWriterPrincipals` with the exact resulting principals. No Owner/Editor or project-wide Secret Accessor grant is approved. A personal account may lack a distinct human reviewer for GitHub environments; use an actual independent reviewer if available, otherwise retain the disabled workflows and require an owner-reviewed alternative protection before release. GitHub environment protection and its branch restriction must be configured and read back using the [environment API](https://docs.github.com/en/rest/deployments/environments) or repository settings; a `gh variable set` alone is not protection.

The actual Android/Web app IDs returned by `firebase apps:create` must be supplied to `firebase apps:sdkconfig`. Confirm Google sign-in/other providers, authorized domains, App Check provider credentials and platform restrictions separately before opening. Keep private SDK configuration and the secret input outside source control. Do not retrieve secret version bytes during verification.

The scheduled `processOrderMetricContributions` export is a Firebase `onSchedule` Function (`every 5 minutes`, `asia-south1`, one max instance, 60 seconds). Firebase deployment creates the Scheduler infrastructure. Review its generated job, target, service account and Cloud Run Invoker binding after deployment. No public metric endpoint is approved.

The source now declares dedicated runtime, cursor and metric service accounts for the fresh project. Their exact creation, least-privilege roles, approved writer list, deployment API roles, inherited IAM and effective IAM checks need owner review and provisioning before these commands can authorize bootstrap. The current `approvedWriterPrincipals` list is empty and intentionally fails closed. Granting broad project roles as a workaround is prohibited. The existing C6 environment must remain untouched.

The Resource Manager create call now captures the LRO needed by the preflight collector. Before executing it, verify the intended project ID is genuinely available and the failed describe was an explicit NOT_FOUND response. The operator must also establish that approved organization/folder policies excluded untrusted writers throughout the creation-to-bootstrap interval. Current IAM plus an empty Firestore scan is insufficient historical evidence. Those policy and identity decisions are provisioning prerequisites, not already verified live facts. Run the deployment preflight while the creation operation still exists; do not wait days between project creation and the disabled workflow's future approval.
