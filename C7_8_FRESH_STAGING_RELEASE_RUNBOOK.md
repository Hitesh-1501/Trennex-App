# Fresh C7 staging release (future approved operation)

This path is separate from the C6 in-place migration. Do not run it until the blockers in `C7_8A_FRESH_STAGING_IMPLEMENTATION.md` are resolved, the project is provisioned, the source guard is reviewed and the owner approves deployment. The three protected jobs use independent repository variables: `C7_PREFLIGHT_ENABLED`, `C7_DEPLOY_ENABLED` and `C7_OPEN_ENABLED`. Each is disabled when its variable is absent or false. No C6 data is imported.

1. Review the exact master commit, source manifest, 88 Functions (86 callable, one Firestore trigger, one schedule), 48 indexes, five field overrides and one TTL. Hosted Node 22 validation must pass. Confirm no unreviewed source or workflow change.
2. Independently verify exact project identity, creation LRO, matching creation Admin Activity, actual parent (organization or no parent), database metadata, absence of business data, Functions and alternate Run writers, and narrow effective IAM at organization or project scope as appropriate. Any uncertainty stops release. Store the resulting digest and immutable operation identity in the release ledger. Run this in the controlled creation window while the LRO remains readable.
3. Close checkout admission using the trusted admission operator before deploying a writer. Confirm the gate is `CLOSED` with the exact release SHA. An interrupted or uncertain close must be reconciled using the same operation ID.
4. Deploy exact reviewed Firestore Rules, composite indexes/TTL, Storage Rules and Functions using WIF. Never run the C6 deployment workflow for C7 artifacts. Record deployment operation and deployed revision identities.
5. Independently collect deployed Function configuration, source/build provenance, Run services and IAM, cursor secret bindings and scoped accessor, Rules release identities, index readiness/TTL and Scheduler target/invoker. Record `ARTIFACTS_VERIFIED` only on complete evidence. A source SHA label alone is insufficient.
6. Run the fresh empty metric initializer and review global reconciler while admission is closed. Verify 16 issuer lanes, empty order and contribution history, initial verified metric certificate, empty private/public review state and review writer fences. Fail on unexpected records or incomplete coverage.
7. Certify final readiness against exact project, SHA, deployment and data evidence. If the status is uncertain, reconcile by exact operation ID. Do not infer readiness from a workflow green check.
8. In a separately approved action, recheck the complete certificate and gate, then open checkout using an exact operation ID and revision. A staging synthetic fixture must use dedicated test identities, approved media bytes and trusted callable paths, bounded to the exact reviewed product/orders and operation IDs. Reconcile exact identities before retry; never delete business records to rerun. Confirm a synthetic C7 checkout can create one order and one placement contribution. Test replay, cancellation versioned contribution, metric processing, review flow and Android/Web acceptance.
9. On failure before opening, keep admission closed. After opening, use a separately reviewed rollback that closes admission first, then diagnoses pending operations. Never delete unresolved outbox records or imported business data.

The default-disabled deployment workflow implements the commands for steps 1–7. It records deploy-command completion as `ARTIFACTS_DEPLOYED`, independently verifies artifacts and transitions to `ARTIFACTS_VERIFIED`, initializes data, then certifies `READY_TO_OPEN`. The separately gated opening workflow handles step 8 and uses exact operation replay. These paths passed local mock and demo-emulator checks only. They must not be enabled until the project creation LRO, protected creation identity, inherited IAM history, exact approved writer principals, genuine app configurations and live platform API shapes are verified. No live `ARTIFACTS_VERIFIED`, `READY_TO_OPEN` or `OPEN` state exists.

Future operator commands use the exact reviewed SHA and project. `firebase deploy --only firestore:rules,firestore:indexes,storage,functions --project trennex-c7-staging --non-interactive` must only be invoked inside the approved, protected workflow after checkout closure. Never execute it from this local C7.8A workspace.

For a **separately approved deployment window**, first verify the reviewed `master` SHA still matches the protected release checkout and that the preflight receipt, IAM and project evidence remain valid. Confirm `C7_OPEN_ENABLED` is absent or false. Then set only `C7_DEPLOY_ENABLED=true`, verify its readback, dispatch `deploy-c7-fresh-staging.yml` from `master` with the exact pinned SHA and project ID, inspect the protected job and evidence, and set `C7_DEPLOY_ENABLED=false` afterward. If the result is uncertain, close the gate and reconcile the exact release operation; do not start a second deployment blindly. A variable change does not change the SHA or source manifest.

```powershell
$Repo = 'Hitesh-1501/Trennex-App'
$Project = 'trennex-c7-staging'
$ReviewedSha = '<EXACT_APPROVED_MASTER_SHA>'
# The owner must approve this deployment window separately. Stop on SHA drift.
$remoteSha = ((git ls-remote origin refs/heads/master) -split '\s+')[0]
if ($LASTEXITCODE -ne 0 -or $remoteSha -ne $ReviewedSha) { throw 'Reviewed master SHA moved' }
try {
  gh variable set C7_DEPLOY_ENABLED --repo $Repo --body true
  if ($LASTEXITCODE -ne 0 -or (gh variable get C7_DEPLOY_ENABLED --repo $Repo) -ne 'true') { throw 'Deployment gate readback failed' }
  gh workflow run deploy-c7-fresh-staging.yml --repo $Repo --ref master -f "reviewed_sha=$ReviewedSha" -f "confirm_project=$Project"
  if ($LASTEXITCODE -ne 0) { throw 'Deployment dispatch failed' }
  $RunId = Read-Host 'Enter the exact newly dispatched protected deployment run ID'
  if ($RunId -notmatch '^[0-9]+$') { throw 'Deployment run ID missing' }
  gh run watch $RunId --repo $Repo --exit-status
  if ($LASTEXITCODE -ne 0) { throw 'Deployment did not pass; reconcile exact operation' }
} finally {
  gh variable set C7_DEPLOY_ENABLED --repo $Repo --body false
  if ($LASTEXITCODE -ne 0 -or (gh variable get C7_DEPLOY_ENABLED --repo $Repo) -ne 'false') { throw 'Deployment gate did not close; stop all dispatches' }
}
# Inspect this run's final ledger and artifact evidence before opening.
```

Checkout opening has a **separate owner approval** after verified deployment and acceptance. Confirm `C7_DEPLOY_ENABLED` is absent or false, use the same pinned SHA plus the exact verified deployment run ID, then set only `C7_OPEN_ENABLED=true`. Dispatch the protected opening workflow once, inspect its outcome, and return the variable to false. An uncertain opening must be reconciled by exact operation identity, not repeated with a new identity.

```powershell
$ReleaseRunId = '<EXACT_VERIFIED_DEPLOYMENT_RUN_ID>'
# The owner must approve checkout opening separately. Recheck SHA and evidence.
$remoteSha = ((git ls-remote origin refs/heads/master) -split '\s+')[0]
if ($LASTEXITCODE -ne 0 -or $remoteSha -ne $ReviewedSha) { throw 'Reviewed master SHA moved' }
try {
  gh variable set C7_OPEN_ENABLED --repo $Repo --body true
  if ($LASTEXITCODE -ne 0 -or (gh variable get C7_OPEN_ENABLED --repo $Repo) -ne 'true') { throw 'Opening gate readback failed' }
  gh workflow run open-c7-fresh-staging.yml --repo $Repo --ref master -f "reviewed_sha=$ReviewedSha" -f "release_run_id=$ReleaseRunId" -f "confirm_project=$Project"
  if ($LASTEXITCODE -ne 0) { throw 'Opening dispatch failed' }
  $OpeningRunId = Read-Host 'Enter the exact newly dispatched protected opening run ID'
  if ($OpeningRunId -notmatch '^[0-9]+$') { throw 'Opening run ID missing' }
  gh run watch $OpeningRunId --repo $Repo --exit-status
  if ($LASTEXITCODE -ne 0) { throw 'Opening did not pass; reconcile exact operation' }
} finally {
  gh variable set C7_OPEN_ENABLED --repo $Repo --body false
  if ($LASTEXITCODE -ne 0 -or (gh variable get C7_OPEN_ENABLED --repo $Repo) -ne 'false') { throw 'Opening gate did not close; stop all dispatches' }
}
# Inspect the exact protected opening run and trusted checkout state.
```
