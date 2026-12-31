# C7.8B cost protection

The owner confirmed the existing **Firebase Payment** billing account is active and uses **INR**. The new budget is exactly **INR 100 per calendar month**, scoped only to `trennex-c7-staging`, with actual-spend alerts at **50%, 75%, 90%, 100%** (INR 50/75/90/100). No conversion and no automatic billing disablement. At INR 90, suspend further live testing and review actual billing before further use.

The budget is an alert, **not a hard spending cap**. Billing data and notifications can lag; charges may exceed INR 100 before an alert arrives. The billing account's current currency and link must be read back during provisioning. If either differs from the owner's confirmation, stop. Do not silently convert. [Google Cloud budget amount and filters](https://docs.cloud.google.com/sdk/gcloud/reference/billing/budgets/create), [budget alerts and limitations](https://docs.cloud.google.com/billing/docs/how-to/budgets).

| Cost driver | Local source or release behavior | Control and live check |
| --- | --- | --- |
| 88 Cloud Functions v2 | One initial build/deploy per export; future rebuilds can charge Build, Run, Artifact Registry and logs | One reviewed SHA; no trial redeploy loops; inspect build and artifact charges after deployment |
| Cloud Build and Artifact Registry | Source deployment creates build artifacts/images | Inspect repository/image retention and apply a **reviewed** cleanup policy only to new C7 project; keep current deployed image and evidence |
| Cloud Scheduler | One metric processor every five minutes (up to 288 invocations/day); generated job is verified after deploy | Keep processor off until deployment; pause **only the exact C7 job** after testing and with checkout closed. A paused job may still incur job storage cost |
| Secret Manager | One cursor HMAC secret and version access by three cursor callables | One active secret/version; no polling or secret-byte reads for verification |
| Firestore | 48 indexes, reads/writes for orders, metrics, reviews and preflight receipt | Small synthetic fixture, bounded pages; monitor document and index storage; do not delete business records for savings |
| Firebase Storage | Default bucket, synthetic media, processed images | Small fixtures; inspect retained objects and lifecycle; never delete active referenced media blindly |
| Cloud Run | Function instance compute and request charges | Source review found no explicit `minInstances`; verify deployed services have zero minimum instances and exact max/concurrency before opening checkout |

No defensible INR total can be estimated from source alone: billing depends on build duration, image sizes, traffic, region, storage and retention. An INR 100 budget could be exceeded by the first full 88-Function deployment. The controlled release should check the billing report after provisioning, after deployment, and before additional testing. Do not present this budget as a guarantee of affordable deployment.

Post-testing reduction is a **separately approved** action: close checkout through the trusted operator, stop synthetic traffic, pause only `firebase-schedule-processOrderMetricContributions-asia-south1` in `trennex-c7-staging`, verify no pending metric contributions before pausing, inspect C7-only Artifact Registry objects and Cloud Build retention, and disable unused C7 services only after release evidence is preserved. Do not delete the C7 project, Functions, secret, Firestore data, or business records as an automatic cost action. Do not touch C6 staging or production.

References: [Cloud Scheduler pricing](https://cloud.google.com/scheduler/pricing), [Cloud Run pricing](https://cloud.google.com/run/pricing), [Cloud Build pricing](https://cloud.google.com/build/pricing), [Artifact Registry pricing](https://cloud.google.com/artifact-registry/pricing).
