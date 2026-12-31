# C7.8 read-only staging infrastructure preflight

## Final architecture review note

The metadata reads establish the stated C6 inventory, not a complete old-writer cutoff or a durable order-commit watermark. No additional live request is needed to demonstrate the local scan race: current C6 order IDs are random, `placedAt` is assigned before the Firestore transaction, and the C7 historical scan pages by document ID. A delayed C6 commit can land behind the scan checkpoint. The required follow-up is a platform-supported proof of original-writer termination or a newly reviewed contiguous commit-capture protocol. No live mutation or secret-value read was performed for this review.

## Current owner-authorized continuation

The owner subsequently authorized the existing gcloud account for read-only staging metadata and supplied PowerShell output. This section supersedes the authentication stop below, which remains as the historical first attempt. No live resource was changed. The attached output and independently repeated CLI reads agree on project `trennex-staging-ebbeb`, region `asia-south1`, 68 active Gen 2 Functions with exact C6 manifest names, 36 READY composite indexes with exact C6 definitions, five matching overrides and one ACTIVE TTL. The enabled-services list **includes** `cloudscheduler.googleapis.com` and `secretmanager.googleapis.com`; the request's statement that they were absent is incorrect. Scheduler currently has zero jobs; Secret Manager lists zero secrets, so `ORDER_CURSOR_HMAC_KEY` is not provisioned. No secret version or value was accessed.

The `createOrder` Function is ACTIVE, Node.js 22, 60-second timeout, concurrency 80, `ALLOW_ALL` ingress, and points to Run service `createorder`, revision `createorder-00012-ven`. The observed callable route is `https://asia-south1-trennex-staging-ebbeb.cloudfunctions.net/createOrder`; the Run service route is `https://createorder-fchqcnkb2a-el.a.run.app`. The Run service currently allocates 100% traffic to that latest revision and has no tagged traffic in its reported configuration. Twelve historical revisions exist; the revision-list output did not provide independent revision URLs. Direct service IAM has an unconditional `allUsers` `roles/run.invoker` binding. Project IAM also has a `roles/run.invoker` binding to one nonpublic principal; ancestor IAM and effective permission simulation were not verified. This direct evidence **does not** establish an old-invocation drain. Firebase Rules release metadata returned HTTP 403, so neither Rules release identity nor Rules source was verified. The Function's Firebase hash and storage source metadata are present, but no independently verified mapping to the reviewed Git SHA was established.

### Current read-only command results

| Command or grouped read | Exit | Sanitized result |
| --- | ---: | --- |
| `gcloud functions describe createOrder --gen2 --region=asia-south1 --project=trennex-staging-ebbeb --format=json` | 0 | ACTIVE; Run service `createorder`; Node 22; timeout 60; concurrency 80; ingress ALLOW_ALL. |
| `gcloud functions list --regions=asia-south1 --project=trennex-staging-ebbeb --format=json`, compared with `c6-reviewed-manifest.json` | 0 | 68/68 active Gen 2; zero missing/unexpected names. |
| `gcloud run services describe createorder`, `gcloud run revisions list --service=createorder`, `gcloud run services get-iam-policy createorder` with exact project/region and JSON output | 0 each | 100% latest revision; 12 revision records; direct unconditional public invoker. No tag in current traffic. |
| `gcloud projects get-iam-policy trennex-staging-ebbeb --format=json` | 0 | Project-level invoker binding to one nonpublic principal; ancestor policies unverified. |
| `gcloud scheduler jobs list --location=asia-south1 --project=trennex-staging-ebbeb --format=json` | 0 | Zero jobs. |
| `gcloud secrets list --project=trennex-staging-ebbeb --format=json` | 0 | Zero secrets; cursor key absent. No versions accessed. |
| `gcloud firestore indexes composite list --database='(default)' --project=trennex-staging-ebbeb --format=json`, exact normalized comparison with C6 manifest | 0 | 36/36 READY, zero missing/unexpected definitions. |
| `gcloud firestore indexes fields list --database='(default)' --project=trennex-staging-ebbeb --format=json`, corrected normalized comparison with C6 manifest | 0 | Five/five matching overrides, one ACTIVE TTL. The initial local comparator treated a null index list as one entry; the corrected comparator matched exactly. |
| Firebase Rules releases metadata-only GET through an in-process gcloud access token | 1 | HTTP 403; release identities not verified. No token printed. |

The supplied PowerShell output is evidence of the owner's manual reads; its enabled-services list contains both APIs. The repeated CLI reads above are independent metadata checks. They do not include customer documents, checkout invocation, IAM changes, deployment or secret contents.

### Current release conclusion

The service is publicly invocable at its active Run route. Removing public invocation, rerouting traffic, disabling the service, waiting 60 seconds or observing zero traffic cannot establish that a previously admitted C6 process cannot later commit. [Cloud Run documents that disabling a service lets in-flight requests complete and does not disable tag-only revision routes](https://docs.cloud.google.com/run/docs/managing/services); [request timeout can end the HTTP request while container code continues](https://docs.cloud.google.com/run/docs/configuring/request-timeout). The old-writer cutoff remains a **genuine unresolved release blocker**. Without a trusted cutoff or exactly-once old-commit capture, producing barrier/release attestations, migrating metrics and reopening checkout would be unsafe. Scheduler and the cursor secret also need separately approved provisioning; Rules metadata needs a read grant or separately approved evidence. The C7 workflow remains disabled.

The local C7 source guard initially failed because three previously committed emulator fixtures were absent from `c7-source-manifest.json`. The manifest now records only those three fixture hashes, with no Function/index/override change. The C7 source guard passes (88 exports, 48 indexes, five overrides, one TTL), and 24/24 focused deployment-toolchain tests pass. Functions check and 131/131 unit tests pass. This is local source validation, not deployment authorization.

**Next owner decision:** require a platform-supported, independently reviewable proof that every original C6 checkout execution has stopped and cannot commit, or authorize a separately reviewed exactly-once old-commit capture implementation. In either case, Rules release read permission/evidence, reviewed-SHA provenance, resource-scoped secret/Scheduler provisioning and a trusted post-rollout attestation chain still require explicit review. Current read-only authorization does not permit any of those live changes.

## Historical first attempt: authentication stop

Target: `trennex-staging-ebbeb`, `asia-south1`. No production access. The owner authorized metadata-only reads using an **existing approved short-lived identity** and instructed a stop if that identity was unavailable. The active Cloud SDK account could not be established as such an identity. **No staging API request was made.** Current deployed C6 inventory, route inventory, IAM, Rules, indexes, Scheduler, secret binding and artifact provenance are therefore **not verified**. This document is local architecture and authentication evidence, not a live preflight pass.

Backend repository at the check: branch `codex/trennex-development`, HEAD `35ad5622f3be2a1fd818092960a7b1a656da75f5`. Six pre-existing untracked `.idea/*.xml` files were left untouched. No Git history operation, deployment, workflow, secret access or live Firestore access occurred.

## Commands and sanitized results

| Local command or inspection | Exit | Result |
| --- | ---: | --- |
| `Get-Command gcloud`, `Get-Command firebase` | 0 | Both CLIs installed; Cloud SDK entrypoint is `D:\google CLI\google-cloud-sdk\bin\gcloud.ps1`. |
| Check presence of `GOOGLE_APPLICATION_CREDENTIALS`, `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE`, `GOOGLE_CLOUD_PROJECT`, `GCLOUD_PROJECT` without printing values | 0 | None set. |
| `gcloud --version` | 0 | Google Cloud SDK 594.0.1. Sandbox could not write its normal log. |
| `gcloud auth list --filter='status:ACTIVE' --format='value(account)'` in sandbox | 1 | Local `credentials.db` inaccessible (`WinError 5`); this did **not** establish account absence. |
| Same local auth-list query with approved local filesystem escalation; output reduced to account count/type | 0 | One active account, classified as user-or-federated; account identifier and credentials were not printed. The result does not establish approved short-lived identity. |
| `gcloud config get-value auth/impersonate_service_account` and active-configuration count, with local filesystem escalation | 0 | No impersonation configured; one active Cloud SDK configuration. |
| Local `git status`, source inspection of C7 collector/barrier/attestation/operators/workflows | 0 | Findings below. No remote Git or Firebase command. |

The app update interrupted one local escalated auth-list attempt; its outcome was not used. A subsequent completed local query produced the result above. No `gcloud functions`, `gcloud run`, `gcloud scheduler` or other staging metadata command was executed, so no live-command exit code exists. Installed CLI syntax and target resource names remain to be checked before those future commands.

**Exact authentication prerequisite:** the owner must identify and make available an existing approved short-lived WIF or service-account-impersonated identity for this project with only the required metadata-read permissions. Confirm its identity, lifetime and permitted scope through the approved process, without sending tokens, keys or secret values in chat and without adding IAM or provisioning credentials. An ordinary active local account is insufficient evidence. The read-only preflight can resume only after this prerequisite is met; no mutation approval follows from it.

## Uncollected staging inventory and evidence limits

The first authorized future read is `gcloud functions describe createOrder --gen2 --region asia-south1 --project trennex-staging-ebbeb --format=json`, after local syntax verification with the installed CLI. Only the returned service identity may be used for subsequent Run service/revision/direct-IAM metadata reads. Functions list, Scheduler list, index/field/TTL configuration, Rules release identities and secret **existence/binding metadata** are additional authorized read-only targets. Do not read secret versions, Firestore business documents or call checkout.

| Required deployed evidence | Current result |
| --- | --- |
| C6 Function inventory versus historical manifest; `createOrder` identity, URL, runtime, timeout and service account | Not collected; local manifest is an expectation, not deployed proof. |
| Cloud Run service, service URI, traffic, revision identities/tags/alternate URLs, ingress and direct IAM | Not collected; actual service name is unknown. |
| Effective inherited/conditional/public invocation permissions and alternate invokers | Not established. Direct service IAM alone cannot establish effective access. |
| Authoritative old invocation/Firestore transaction drain | Not established by metadata APIs. |
| Composite index readiness, field overrides, TTL, Firestore and Storage Rules releases | Not collected. |
| Scheduler jobs/permissions, required secret existence/bindings, deployed SHA provenance | Not collected. Never infer provenance from a local source manifest. |

No deployed drift conclusion is possible. The existing local C6 source/deployment manifest, C7 source guard and previously reported counts remain separate from live evidence.

## Old-writer migration options

All options require checkout admission to be closed, a durable cutoff boundary, and proof that no old ungated C6 commit can appear after the historical metric coverage boundary. A fixed wait, quiet traffic, HTTP timeout or service URL disablement is insufficient: Cloud Run may continue processing after a 504, and disabling a service URL allows in-flight requests to complete. See [Cloud Run timeout](https://docs.cloud.google.com/run/docs/configuring/request-timeout) and [service/tag behavior](https://docs.cloud.google.com/run/docs/managing/services). Direct service IAM excludes inherited policies; see [Run service IAM API](https://docs.cloud.google.com/run/docs/reference/rest/v1/projects.locations.services/getIamPolicy).

| Option | Required guarantee and evidence | Permissions, availability, rollback, metrics, complexity |
| --- | --- | --- |
| A: platform closure and authoritative drain | Fence every callable/Run/tag/alternate route and prove every pre-cutoff invocation and transaction can no longer commit. Metadata inventory is a prerequisite, not this proof. No platform drain proof has been demonstrated. | Requires approved platform read evidence and later separately approved route/gate changes. Checkout unavailable during closure. Rollback must retain closure until C7 contribution coverage is safe. Consistent if proof exists; moderate implementation, high proof burden. |
| B: intermediate gate-aware C6 release | New writer transactionally honors admission; independently prove original ungated revision has stopped and drained. The intermediate release alone does not provide that proof. | Later deploy/traffic approval and route/drain proof. Can reduce future unsafe admissions but may extend closure. Rollback to ungated C6 is unsafe after cutover. Moderate to high complexity. |
| C: capture every old commit exactly once | Durable old-order registration/outbox or equivalent proves each old commit is included once, including concurrency, retry and rollback. No such mechanism is implemented. | Requires new trusted writer/reconciliation architecture, Rules and test review, then separate mutation approval. Potentially less downtime, but highest implementation and audit complexity. |

**Recommendation:** hold staging changes. Option A is simplest only if an authoritative all-route, all-in-flight cutoff guarantee can actually be produced. Otherwise return for an owner-approved B or C design. Present evidence cannot select a proven safe migration. The precise missing guarantee is that every original C6 checkout invocation admitted before cutoff is unable to commit after the metric coverage boundary, across all reachable routes and in-flight transactions.

## Local release infrastructure and dependency order

`c7-live-collector.mjs` allowlists metadata GETs and checks local expectations, but marks artifact provenance and inherited/effective IAM `UNVERIFIED`. `c7-old-writer-barrier.mjs` inventories routes and always rejects drain certification. `c7-release-attestation.mjs` rejects partial proof and has no usable trusted release producer. `deploy-c7-staging.yml` and `c7-staging-metrics.yml` both retain `if: false`; the deployment workflow has no executable Functions rollout. Existing C5/C6 protections remain in place; C6 deployment must not be repurposed for C7.

There is a **source-level circular release prerequisite**. `verifyTrustedAttestation(..., 'barrier')` independently recollects the exact C6 inventory each time. `c7-staging-metrics.mjs` and `c7-staging-review-reconciliation.mjs` require that barrier, yet after a C7 Functions rollout an exact C6 inventory cannot be expected to remain. Conversely `verifyTrustedAttestation(..., 'release')` requires `metricsReady` and `globalReviewsReady`; `c7-staging-admission.mjs` requires that release attestation to reopen. A single post-rollout verification cannot satisfy both sides under the current contracts. These contracts must be revised with trusted immutable pre-rollout barrier evidence and a safe post-rollout verification chain, without accepting self-attested JSON or weakening freshness/identity checks.

Required future work, **not authorized or performed now**:

1. Obtain metadata-only identity and complete the authorized live inventory, including effective permission and reviewed-SHA provenance limitations.
2. Choose and implement a provable original-writer cutoff or exactly-once old-commit capture. Keep checkout closed whenever the old writer may still commit.
3. Separate pre-rollout barrier evidence, C7 deployed-artifact/infrastructure verification, and final migration-complete release evidence. Define stable digests/identity/renewal so migration operators can validate the barrier after C7 rollout without reasserting the live C6 inventory.
4. Complete a separately reviewed Functions deployment phase, provenance validation, effective IAM checks and release producer. Keep both workflows disabled until separately approved.
5. In a later approved release: close gate; establish and attest cutoff; deploy Rules/indexes and C7 Functions under a reviewable order; independently verify deployed C7; run bounded metric migration and global review reconciliation; certify complete coverage; issue final release attestation; reopen only when all gates pass. Deployment verification is not migration completion.

**Historical first-attempt request, superseded:** the identity request above was resolved by the owner's subsequent authorization of the existing gcloud account. The current next decision is an independently verifiable old-writer commit cutoff or an approved exactly-once capture design, followed by separately reviewed deployment mutations. No such change is authorized by the read-only preflight.
