# C7.8B IAM matrix — reviewed local preparation

Scope: `trennex-c7-staging` only. No binding in this document has been applied. Account IDs and the project number must come from the future creation response. Do not assign `roles/owner`, `roles/editor`, or project-wide `roles/secretmanager.secretAccessor` to service accounts.

| Principal | Required access | Binding scope | Firestore writer? |
| --- | --- | --- | --- |
| Exact authenticated personal provisioning user | Create project, link the approved Firebase Payment account, enable APIs, initialize Firebase/Auth/Firestore/Storage, create accounts, roles, pools, secret metadata, budget, and bindings | Creation/billing permissions on the actual billing account and new project; inherited project creator access must be reviewed | Yes while it retains provisioning access |
| `c7-preflight@trennex-c7-staging.iam.gserviceaccount.com` | Read Resource Manager operation/project, Admin Activity, Cloud Asset IAM analysis, Firestore database/inventory, Functions and Run inventory; create one immutable preflight receipt | New project; no Function deployment, checkout transition, or secret version access | Yes, receipt only by process contract; IAM cannot restrict Admin SDK to one Firestore collection |
| `c7-runtime@...` | Firestore business reads/writes, Firebase Auth admin lookup, bucket object read/write for trusted media | New project Firestore/Auth; Firebase default bucket object scope | Yes |
| `c7-cursor@...` | Firestore business reads; HMAC secret version access for three cursor callables | New project Firestore; **single secret** `ORDER_CURSOR_HMAC_KEY` | No planned writes |
| `c7-metric@...` | Firestore metric read/write; scheduled processor HTTP invocation | New project Firestore; `roles/run.invoker` on exact processor service | Yes |
| `c7-deployer@...` | Source/read guards; bootstrap/admission/metric writes; deploy 88 Functions, Rules, Storage Rules and indexes; read deployed metadata | New project and necessary deploy resources; `roles/iam.serviceAccountUser` on runtime/cursor/metric SAs only | Yes |
| `c7-opener@...` | Read verified release/artifact state, all 88 Function metadata, Rules releases, indexes/fields, Scheduler policy, secret **metadata** and source ZIP bytes; write exact checkout admission transition only by trusted operator; no deployment permission | New project Firestore and metadata read; `storage.objects.get` on generated `gcf-v2-sources-<project-number>-asia-south1` bucket | Yes, IAM cannot limit to admission documents |
| Google-managed Functions, Cloud Build, Artifact Registry, Eventarc and Scheduler service agents | Platform-managed build, trigger, artifact and scheduler operation | Service-specific roles granted to each **actual generated service agent** after API enablement; never grant them user-facing Owner/Editor | Check effective IAM; any Firestore writer must be reviewed before source manifest finalization |

The `c7-cursor` runtime is deliberately **not** secret-only: order/review listing reads Firestore. The preflight and deployment operators need Cloud Asset's `serviceusage.services.use`, `cloudasset.assets.analyzeIamPolicy`, `cloudasset.assets.searchAllIamPolicies`, `cloudasset.assets.searchAllResources`, and `iam.roles.get` to evaluate custom-role inheritance. The preflight also needs `logging.logEntries.list`, `resourcemanager.projects.get`, `cloudfunctions.functions.list`, `run.services.list`, `datastore.databases.get`, `datastore.entities.list`, and `datastore.entities.create`. The deployer additionally needs `cloudfunctions.functions.create/update/get/list`, `cloudfunctions.operations.get`, Firestore index and field administration, Firebase Rules create/release administration, Artifact Registry/Cloud Build source deployment access, Storage Rules deployment access, and Firestore entity read/write. The opener needs the same artifact **read** permissions as `c7-fresh-open.mjs` and Firestore entity read/write, with no Functions create/update. Exact custom-role support must be checked with `gcloud iam list-testable-permissions` before role creation; an unsupported permission is a stop, not a reason to grant Owner/Editor.

## Exact role preparation and binding commands

The following PowerShell block is for the separately approved creation window **after** Section 3 creates the six accounts and APIs are enabled. It uses only `$Project`, `$ProjectNumber`, `$Region` and `Invoke-Checked` established by the runbook. A project-scoped custom role is created only if every listed permission is reported testable on that new project. Any unsupported permission, missing role, failed readback, or unexpected effective Firestore writer is a **stop**, not permission to grant Owner/Editor. The Firebase CLI deployment may require additional API-specific permissions; identify those by dry-run/permission-denied evidence during the later approved deployment window and review them separately. Do not broaden bindings speculatively.

```powershell
$rolePermissions = [ordered]@{
  c7PreflightRead = @('serviceusage.services.use','resourcemanager.projects.get','cloudasset.assets.analyzeIamPolicy','cloudasset.assets.searchAllIamPolicies','cloudasset.assets.searchAllResources','iam.roles.get','logging.logEntries.list','cloudfunctions.functions.list','run.services.list','datastore.databases.get','datastore.entities.list')
  c7PreflightReceipt = @('datastore.entities.create','datastore.entities.get')
  c7OpeningRead = @('serviceusage.services.use','resourcemanager.projects.get','cloudfunctions.functions.get','cloudfunctions.functions.list','run.services.get','run.services.getIamPolicy','datastore.databases.get','datastore.entities.get','datastore.entities.list','datastore.indexes.list','datastore.fields.list','firebaserules.releases.get','firebaserules.rulesets.get','cloudscheduler.jobs.get','secretmanager.secrets.get','secretmanager.secrets.getIamPolicy','secretmanager.versions.list','cloudasset.assets.analyzeIamPolicy','cloudasset.assets.searchAllIamPolicies','cloudasset.assets.searchAllResources','iam.roles.get')
}
$testable = @(Invoke-Checked gcloud @('iam','list-testable-permissions',"//cloudresourcemanager.googleapis.com/projects/$ProjectNumber",'--format=value(name)'))
foreach ($id in $rolePermissions.Keys) {
  $missing = @($rolePermissions[$id] | Where-Object { $_ -notin $testable })
  if ($missing.Count) { throw "Unsupported custom role permissions for $id`: $($missing -join ',')" }
  Invoke-Checked gcloud @('iam','roles','create',$id,'--project='+$Project,'--title='+$id,'--stage=GA','--permissions='+($rolePermissions[$id] -join ','))
  $actual = Invoke-Checked gcloud @('iam','roles','describe',$id,'--project='+$Project,'--format=json') | ConvertFrom-Json
  if ($actual.name -ne "projects/$Project/roles/$id" -or @((Compare-Object ($rolePermissions[$id] | Sort-Object) (@($actual.includedPermissions) | Sort-Object))).Count) { throw "Custom role differs: $id" }
}
function Bind-ProjectRole([string]$Account, [string]$Role) {
  Invoke-Checked gcloud @('projects','add-iam-policy-binding',$Project,'--member='+"serviceAccount:$Account@$Project.iam.gserviceaccount.com",'--role='+$Role,'--condition=None','--quiet')
}
Bind-ProjectRole 'c7-preflight' "projects/$Project/roles/c7PreflightRead"
Bind-ProjectRole 'c7-preflight' "projects/$Project/roles/c7PreflightReceipt"
Bind-ProjectRole 'c7-runtime' 'roles/datastore.user'
Bind-ProjectRole 'c7-runtime' 'roles/firebaseauth.admin'
Bind-ProjectRole 'c7-cursor' 'roles/datastore.viewer'
Bind-ProjectRole 'c7-metric' 'roles/datastore.user'
Bind-ProjectRole 'c7-deployer' 'roles/datastore.user'
Bind-ProjectRole 'c7-deployer' 'roles/cloudfunctions.developer'
Bind-ProjectRole 'c7-deployer' 'roles/cloudbuild.builds.editor'
Bind-ProjectRole 'c7-deployer' 'roles/artifactregistry.writer'
Bind-ProjectRole 'c7-deployer' 'roles/run.developer'
Bind-ProjectRole 'c7-deployer' 'roles/eventarc.developer'
Bind-ProjectRole 'c7-deployer' 'roles/cloudscheduler.admin'
Bind-ProjectRole 'c7-deployer' 'roles/datastore.indexAdmin'
Bind-ProjectRole 'c7-deployer' 'roles/firebaserules.admin'
Bind-ProjectRole 'c7-deployer' 'roles/serviceusage.serviceUsageConsumer'
Bind-ProjectRole 'c7-opener' "projects/$Project/roles/c7OpeningRead"
Bind-ProjectRole 'c7-opener' 'roles/datastore.user'
$bucket = "gs://$Project.firebasestorage.app"
Invoke-Checked gcloud @('storage','buckets','add-iam-policy-binding',$bucket,'--member='+"serviceAccount:c7-runtime@$Project.iam.gserviceaccount.com",'--role=roles/storage.objectUser')
foreach ($target in @('c7-runtime','c7-cursor','c7-metric')) {
  Invoke-Checked gcloud @('iam','service-accounts','add-iam-policy-binding',"$target@$Project.iam.gserviceaccount.com",'--project='+$Project,'--member='+"serviceAccount:c7-deployer@$Project.iam.gserviceaccount.com",'--role=roles/iam.serviceAccountUser')
}
$policy = Invoke-Checked gcloud @('projects','get-iam-policy',$Project,'--format=json') | ConvertFrom-Json
$expectedBindings = @(
  @('c7-preflight',"projects/$Project/roles/c7PreflightRead"),
  @('c7-preflight',"projects/$Project/roles/c7PreflightReceipt"),
  @('c7-runtime','roles/datastore.user'),@('c7-runtime','roles/firebaseauth.admin'),
  @('c7-cursor','roles/datastore.viewer'),@('c7-metric','roles/datastore.user'),
  @('c7-deployer','roles/datastore.user'),@('c7-deployer','roles/cloudfunctions.developer'),
  @('c7-deployer','roles/cloudbuild.builds.editor'),@('c7-deployer','roles/artifactregistry.writer'),
  @('c7-deployer','roles/run.developer'),@('c7-deployer','roles/eventarc.developer'),
  @('c7-deployer','roles/cloudscheduler.admin'),@('c7-deployer','roles/datastore.indexAdmin'),
  @('c7-deployer','roles/firebaserules.admin'),@('c7-deployer','roles/serviceusage.serviceUsageConsumer'),
  @('c7-opener',"projects/$Project/roles/c7OpeningRead"),@('c7-opener','roles/datastore.user')
)
foreach ($entry in $expectedBindings) {
  $member = "serviceAccount:$($entry[0])@$Project.iam.gserviceaccount.com"
  if (@($policy.bindings | Where-Object { $_.role -eq $entry[1] -and $member -in $_.members }).Count -ne 1) { throw "Project IAM binding missing: $($entry[0]) $($entry[1])" }
}
$bucketPolicy = Invoke-Checked gcloud @('storage','buckets','get-iam-policy',$bucket,'--format=json') | ConvertFrom-Json
if (@($bucketPolicy.bindings | Where-Object { $_.role -eq 'roles/storage.objectUser' -and "serviceAccount:c7-runtime@$Project.iam.gserviceaccount.com" -in $_.members }).Count -ne 1) { throw 'Runtime bucket binding missing' }
foreach ($target in @('c7-runtime','c7-cursor','c7-metric')) {
  $saPolicy = Invoke-Checked gcloud @('iam','service-accounts','get-iam-policy',"$target@$Project.iam.gserviceaccount.com",'--project='+$Project,'--format=json') | ConvertFrom-Json
  if (@($saPolicy.bindings | Where-Object { $_.role -eq 'roles/iam.serviceAccountUser' -and "serviceAccount:c7-deployer@$Project.iam.gserviceaccount.com" -in $_.members }).Count -ne 1) { throw "Deployer impersonation binding missing: $target" }
}
```

**Release-time resource bindings, after the resources exist:** Grant `roles/storage.objectViewer` to `c7-opener` on the exact `gcf-v2-sources-$ProjectNumber-$Region` bucket, after confirming its ownership and source-object scope. Grant `roles/run.invoker` to `c7-metric` on the exact `processOrderMetricContributions` Cloud Run service; confirm the generated service name before binding. Grant `roles/secretmanager.secretAccessor` to `c7-cursor` on the exact secret as shown in the provisioning runbook. These are resource-level grants. They cannot be applied before the resources exist. Do not grant project-wide access instead. The deployer may need object creation in the generated Functions source bucket; verify the actual service agent and deploy path before granting it. Provisioning account permissions on the **billing account** (including budget create) and its project creation rights require live IAM inspection; no self-grant is included here.

The following are exact resource-binding command templates for the release window, with a mandatory existence/identity readback before each mutation:

```powershell
$sourceBucket = "gs://gcf-v2-sources-$ProjectNumber-$Region"
Invoke-Checked gcloud @('storage','buckets','describe',$sourceBucket,'--format=json')
Invoke-Checked gcloud @('storage','buckets','add-iam-policy-binding',$sourceBucket,'--member='+"serviceAccount:c7-opener@$Project.iam.gserviceaccount.com",'--role=roles/storage.objectViewer')
$processorService = 'processordermetriccontributions'
$service = Invoke-Checked gcloud @('run','services','describe',$processorService,'--project='+$Project,'--region='+$Region,'--format=json') | ConvertFrom-Json
if ($service.metadata.name -ne $processorService) { throw 'Processor service identity differs' }
Invoke-Checked gcloud @('run','services','add-iam-policy-binding',$processorService,'--project='+$Project,'--region='+$Region,'--member='+"serviceAccount:c7-metric@$Project.iam.gserviceaccount.com",'--role=roles/run.invoker')
```

The service-account role grants above are **planned**, not live validated. Before enabling deployment, read back each role's included permissions and the full project, account, secret, bucket and Cloud Run IAM policies; run the protected effective-IAM collector. If a predefined role is absent, narrower than needed, or introduces an unexpected writer, stop. Google-managed service-agent grants are not guessed or added here: list actual agents after APIs initialize, verify their generated identities and service-agent roles, and stop if effective Firestore writers exceed the reviewed manifest. `roles/datastore.user` is broad by Firestore Admin SDK design; application checks and protected workflows remain mandatory.

The underlying permission review set is:

```text
c7PreflightRead: serviceusage.services.use, resourcemanager.projects.get,
  cloudasset.assets.analyzeIamPolicy, cloudasset.assets.searchAllIamPolicies,
  cloudasset.assets.searchAllResources, iam.roles.get, logging.logEntries.list,
  cloudfunctions.functions.list, run.services.list, datastore.databases.get,
  datastore.entities.list
c7PreflightReceipt: datastore.entities.create, datastore.entities.get
c7OpeningRead: resourcemanager.projects.get, cloudfunctions.functions.get,
  cloudfunctions.functions.list, run.services.get, run.services.getIamPolicy,
  datastore.databases.get, datastore.entities.get, datastore.entities.list,
  datastore.indexes.list, datastore.fields.list, firebaserules.releases.get,
  firebaserules.rulesets.get, cloudscheduler.jobs.get,
  secretmanager.secrets.get, secretmanager.secrets.getIamPolicy,
  secretmanager.versions.list, cloudasset.assets.analyzeIamPolicy,
  cloudasset.assets.searchAllIamPolicies, cloudasset.assets.searchAllResources,
  iam.roles.get, serviceusage.services.use
```

`roles/datastore.user` is required for the current Firestore Admin SDK transaction writers, and `roles/datastore.viewer` for cursor reads. Grant `roles/secretmanager.secretAccessor` only on the exact secret to `c7-cursor`; grant deployer secret metadata/setting capability separately only if the Firebase deployment actually requires it. The Storage object role should be scoped to the new Firebase bucket. Firebase Auth administration and Firebase Rules deployment roles need service-specific review because the 88-Function deploy has not been exercised on a fresh project. Do not convert a deployment permission error into a broad project grant.

Three **separate WIF pools/providers** avoid a pool-wide `attribute.repository` binding allowing one workflow to impersonate another workflow's service account:

| Pool / provider | Exact provider condition | Impersonated SA | Environment |
| --- | --- | --- | --- |
| `c7-preflight` / `github` | repo `Hitesh-1501/Trennex-App`, `refs/heads/master`, `c7-staging`, `job_workflow_ref` = `preflight-c7-fresh-staging.yml@refs/heads/master` | `c7-preflight` | `c7-staging` |
| `c7-deploy` / `github` | same repo/ref, `c7-staging`, `job_workflow_ref` = `deploy-c7-fresh-staging.yml@refs/heads/master` | `c7-deployer` | `c7-staging` |
| `c7-open` / `github` | same repo/ref, `c7-staging-open`, `job_workflow_ref` = `open-c7-fresh-staging.yml@refs/heads/master` | `c7-opener` | `c7-staging-open` |

The reviewed Firestore-writer responsibility set is the personal provisioning user plus `c7-preflight`, `c7-runtime`, `c7-metric`, `c7-deployer`, and `c7-opener`. It excludes `c7-cursor`. The source records those five exact service-account emails and one `user:${C7_PROVISIONING_PRINCIPAL}` template. The template resolves only to the exact actor independently verified by the CreateProject audit and is pinned in the durable receipt. **This is not yet a verified effective IAM allowlist.** Generated service agents and inherited writers are unknown locally. Protected preflight fails on any additional writer; review source and IAM before continuing. Do not fill the list from arbitrary existing grants.

References: [Cloud Asset IAM analysis permissions](https://docs.cloud.google.com/asset-inventory/docs/roles-permissions), [Firestore IAM roles](https://docs.cloud.google.com/iam/docs/roles-permissions/firestore), [Secret Manager IAM](https://docs.cloud.google.com/iam/docs/roles-permissions/secretmanager), [Cloud Functions IAM](https://docs.cloud.google.com/functions/docs/reference/iam/roles), [Scheduler HTTP authentication](https://docs.cloud.google.com/scheduler/docs/http-target-auth).
