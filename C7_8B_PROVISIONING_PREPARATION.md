# C7.8B provisioning preparation — local implementation

## Scope and owner decisions

Prepared for personal/no-organization project `trennex-c7-staging`, region `asia-south1`, Android application ID `com.example.trennex.c7staging`, public GitHub repo `Hitesh-1501/Trennex-App`, default branch `master`. The existing Firebase Payment billing account is active and INR-denominated. Budget: exactly INR 100 monthly, only this project, thresholds 50/75/90/100; pause further live testing at INR 90. No automatic billing disablement. Existing `staging` environment and C6 project remain untouched.

## Local source correction

The former release job called the short-lived Resource Manager creation operation at deployment time. That could fail after the operation expired. Added a separately gated `preflight-c7-fresh-staging.yml` workflow. During the controlled creation window it captures the actual operation, `CreateProject` audit event, project identity, effective IAM, empty Functions/Run inventory and database identity, then uses Firestore `create()` to persist one immutable `c7FreshPreflight/current` receipt. The default-disabled deployment job now reads that receipt, verifies its exact reviewed SHA/workflow/project/digest/age, rechecks current project, IAM, database and empty Functions/Run inventory, and separately checks empty business data. It does not need the expired LRO. The three independent repository variables `C7_PREFLIGHT_ENABLED`, `C7_DEPLOY_ENABLED` and `C7_OPEN_ENABLED` default absent/false; opening each requires its own authorization and does not change the reviewed master SHA.

The receipt is durable inside the new project's Firestore. It is not an authorization to deploy or open checkout. The provisioning and deployer identities can have broad Firestore data permissions by necessity, so the receipt is protected by the dedicated WIF workflow gate, create-only code, protected GitHub environment and exact current-state checks. If future threat review requires cryptographic non-forgeability against a compromised provisioning/deployer identity, that needs a separately scoped signing mechanism; it is not claimed here.

## Preparation state and blockers

- The source now records five exact service-account Firestore-writer responsibilities plus a provisioning-user template. The template is resolved from the independently audited project creator and pinned to the receipt. The actual project number, generated service agents, effective inherited writers, billing account ID, GitHub numeric reviewer ID, Android/Web app IDs, and exact domain cannot be invented locally. Cloud Asset must confirm that no other writer exists before preflight capture. The manifest status is `REVIEWED_TEMPLATE_PENDING_LIVE_IAM`, not a claim of verified live IAM.
- GitHub's documented environment REST create/update API supports required reviewer, `prevent_self_review: false`, and custom branch policies. Its documented request does **not** expose a setter for administrator bypass. The owner must switch off admin bypass in each new environment in GitHub settings and visually verify it before WIF access. Do not infer that the current `staging` setting propagates to new environments. [Environment API](https://docs.github.com/en/rest/deployments/environments), [branch policy API](https://docs.github.com/en/rest/deployments/branch-policies).
- The protected preflight workflow and final writer manifest must be merged into `master` **before** project creation. The reviewed SHA used for provisioning, capture and deployment must be the same exact commit. The present development commit `cb94058` is not assumed to be the eventual merged SHA.
- Project creation, protected preflight and evidence capture must be completed in one controlled window while the creation operation can be queried. If audit visibility or IAM analysis is incomplete, stop. No owner-entered JSON can replace the actual operation/audit proof.
- The fresh deployment and opening workflows remain disabled while their separate repository variables are absent or false. No live execution was performed.

## Files and checks

Source and configuration: `deployment-toolchain/c7-fresh-environment.json`, `c7-artifact.mjs`, `c7-fresh-artifact-evidence.mjs`, `c7-fresh-bootstrap.mjs`, `c7-fresh-collector.mjs`, `c7-fresh-project-provenance.mjs`, new `c7-fresh-preflight-receipt.mjs` and test, `.github/workflows/preflight-c7-fresh-staging.yml`, and `.github/workflows/open-c7-fresh-staging.yml` (opening principal pin). The C7 source manifest was locally re-recorded for review. Documentation: this report, `C7_8B_IAM_MATRIX.md`, `C7_8B_COST_PROTECTION.md`, and updated provisioning runbook. The runbook contains ordered PowerShell 5.1 command blocks and stop conditions. IAM bindings in the matrix are preparation inputs, not applied policies.

Local checks (all commands were local; exit codes are actual):

| Command | Result |
| --- | --- |
| `node deployment-toolchain/scripts/c7-artifact.mjs` | exit 0; 88 exports, 48 indexes, five field overrides, one TTL; source only, no deployment authorization |
| `$tests = @(rg --files deployment-toolchain/scripts -g '*.test.mjs'); node --test $tests` | exit 0; 79 pass, 0 fail, 0 skip |
| `git diff --check` | exit 0; only Windows LF/CRLF notices |
| `node deployment-toolchain/scripts/c7-fresh-package-safety.mjs` | exit 1, deliberate fail-closed: local ignored `functions/.secret.local` is present; do not delete it. `git check-ignore -v functions/.secret.local` exit 0 confirms `.gitignore:33`. A clean protected checkout must pass this guard before any release. |

The six unrelated untracked `.idea` XML files remain untouched. No Git commit, push, merge, cloud request or GitHub mutation occurred.

No staging cost, IAM grant, GitHub protection, or preflight receipt has been verified live. The runbook is an ordered future command plan; its account-specific IAM bindings and Firebase app/Auth settings must be checked against actual new-project metadata before execution. The local package-safety failure is a local workspace condition, not a deployed artifact verdict.

Final release decisions still required at execution: exact billing account ID and linked currency readback, project number/parent, effective writer list, owner numeric GitHub ID and confirmed admin-bypass setting, exact authorized admin domain and Auth/App Check providers, generated service-agent IAM, exact custom-role permission acceptance, storage bucket and app IDs, high-entropy cursor key input, budget readback, and separate authorization to enable/run protected preflight. Deployment and checkout opening need their own later approvals.
