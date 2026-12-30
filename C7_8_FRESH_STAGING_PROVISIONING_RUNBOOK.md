# Fresh C7 staging provisioning (future owner-approved commands)

**Do not execute in C7.8A.** Every command targets the provisional `trennex-c7-staging` project. Confirm global ID availability, billing account, organization policy, irreversible Firestore and bucket locations, app package names and cost budget before provisioning. Stop on any mismatch; never substitute the C6 or production project. Use a fresh PowerShell session with a scoped operator account. Do not print secret bytes.

| Step | Future action and prerequisite | Expected verification and stop condition | Charges |
| --- | --- | --- | --- |
| 1 | Set reviewed IDs and confirm active account. Owner must approve exact project, billing and region. | `gcloud auth list` must show intended operator; project ID must be unused. Stop if an existing project is returned. | No |
| 2 | Create project, link billing, add Firebase. Requires organization/project creation rights. | Project ACTIVE, billing enabled, Firebase project returned. Stop on different project number or pre-existing data. | Billing enables charges |
| 3 | Enable required APIs. Requires service usage rights. | Each service ENABLED. Stop on missing APIs, quota or organization restriction. | Usage may incur charges |
| 4 | Create `(default)` Firestore in reviewed `asia-south1`. Requires database location decision. | Exact database, location and create time. Stop if another database/location exists. | Yes |
| 5 | Configure Auth sign-in and authorized domains through reviewed Firebase Identity Platform settings. | Read back enabled providers/domains. Stop if anonymous/test providers or broad domains appear. | Possible |
| 6 | Provision a Firebase Storage bucket in approved location. | Exact new bucket and location. Stop on an existing or wrong bucket. | Yes |
| 7 | Register Android and Web app identities. | Download genuine Android JSON privately; record public Web config in ignored local environment file. Stop on package/project mismatch. | No direct charge |
| 8 | Create narrow WIF, deployment, runtime, metric and read-only identities. | Inspect effective IAM and service policies. Stop on Owner/Editor or project-wide Secret Accessor. | Possible |
| 9 | Provision cursor secret and Scheduler authentication. | Secret exists with scoped runtime accessor; scheduler invokes only the intended private processor. Stop on public invoker. | Yes |
| 10 | Configure budget alerts and protected GitHub `c7-staging` environment. | Budget and required reviewers visible; WIF attributes restricted to repo/master/environment. | Budget monitoring may charge |

Future command skeleton (all mutation commands require a separate approval and reviewed substitutions):

```powershell
$C7Project = 'trennex-c7-staging'
$Region = 'asia-south1'
$BillingAccount = '<APPROVED_BILLING_ACCOUNT_ID>'
$BudgetAmount = '<APPROVED_MONTHLY_BUDGET_USD>'
gcloud auth list
gcloud projects describe $C7Project --format=json # must return NOT_FOUND before create
gcloud projects create $C7Project --name='TrenNex C7 Staging' --organization='<APPROVED_ORG_ID>'
gcloud projects describe $C7Project --format='json(projectId,projectNumber,createTime,state)'
gcloud billing projects link $C7Project --billing-account=$BillingAccount
gcloud billing projects describe $C7Project --format=json
firebase projects:addfirebase $C7Project
firebase projects:list
gcloud services enable --project=$C7Project cloudfunctions.googleapis.com run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com eventarc.googleapis.com pubsub.googleapis.com cloudscheduler.googleapis.com secretmanager.googleapis.com firestore.googleapis.com firebaserules.googleapis.com identitytoolkit.googleapis.com firebase.googleapis.com iamcredentials.googleapis.com sts.googleapis.com
gcloud services list --project=$C7Project --enabled --format='value(config.name)'
gcloud firestore databases create --project=$C7Project --database='(default)' --location=$Region --type=firestore-native
gcloud firestore databases describe --project=$C7Project --database='(default)' --format=json
gcloud storage buckets create "gs://$C7Project.firebasestorage.app" --project=$C7Project --location=$Region --uniform-bucket-level-access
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

Authentication provider enablement, authorized domain review, WIF trust, project-specific IAM and secret version insertion need separate reviewed commands once project number, organization and identities exist. Do not use a source-controlled password or a shell argument containing the cursor secret. Use `gcloud secrets create ORDER_CURSOR_HMAC_KEY --replication-policy=automatic --project=$C7Project`, then insert a version from a secure non-logged input channel and grant `roles/secretmanager.secretAccessor` on this one secret to only the cursor callable runtime identity. Verify IAM metadata without accessing versions. The current source binds the secret to `listAdminOrders`, `listAdminOrderEvents` and `listAdminReviews`.

The scheduled `processOrderMetricContributions` export is a Firebase `onSchedule` Function (`every 5 minutes`, `asia-south1`, one max instance, 60 seconds). Firebase deployment creates the Scheduler infrastructure. Review its generated job, target, service account and Cloud Run Invoker binding after deployment. No public metric endpoint is approved.

Current source does not declare dedicated runtime service accounts. Those identities, deployment API roles and effective IAM checks must be implemented and reviewed before executing these commands; granting broad project roles as a workaround is prohibited. The existing C6 environment must remain untouched.
