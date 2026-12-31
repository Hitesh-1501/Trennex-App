# C7.8B final execution readiness — local review

## Outcome

The fresh staging provisioning runbook now has an ordered, fail-closed path. No live command, Git mutation, deployment, IAM grant, budget creation or project creation was executed. C7 is the final feature milestone; C8–K remain deferred. Deployment and checkout-opening jobs now use separate repository-variable gates that default disabled when absent or false.

1. A previous `projects describe` result of `PERMISSION_DENIED` proves neither availability nor absence. The future runbook uses exactly one Resource Manager v3 `projects.create` POST. Any 409, 403, timeout, malformed response, or uncertain outcome stops; the operator must not retry or adopt an existing project. The returned creation operation, project number, identity and audit trail are required for protected preflight.
2. The reviewed `master` SHA must be supplied and compared with both the local `origin/master` reference and remote `master` before creation. The clean detached worktree is made from that exact SHA under a new temp path. It leaves the six unrelated untracked `.idea` files and ignored `functions/.secret.local` in the development checkout. The source and package guards run in the clean worktree. A moved remote SHA is a stop, with no repinning during the window.
3. The preflight job is disabled by default through absent/false repository variable `C7_PREFLIGHT_ENABLED`. After the reviewed code is on `master`, GitHub environments and master-only policies are verified, a separately approved operator may set it true before creation. Protected preflight capture runs inside the short creation-operation window, then the variable returns to false. `C7_DEPLOY_ENABLED` and `C7_OPEN_ENABLED` are independent later gates, also absent/false until separately approved.
4. The active INR Firebase Payment account is verified before billing linkage. The project-specific INR 100 monthly budget is created and read back immediately after linkage, before Firebase initialization or extra services. Readback requires only `projects/<actual project number>`, INR 100, `MONTH`, four current-spend thresholds 0.50/0.75/0.90/1.00, and alert-only mode. A duplicate budget name stops. Budget alerts do not cap spending.
5. The IAM matrix now supplies exact custom-role definitions, testable-permission checks and project, bucket, service-account, secret and release-resource binding commands. Unverified custom-role support, provisioning-user billing permission, Firebase deploy permissions, generated service agents, exact Cloud Run service identity and effective Firestore writers remain **live gates**. No Owner/Editor or project-wide cursor secret access is offered as a fallback.

## Ordered approval boundaries

1. **Local review/merge boundary:** review and merge these files to `master`, select one exact SHA, verify clean worktree and source/package guards. This work did not merge them.
2. **GitHub protection boundary:** separately approve creation of the two protected GitHub environments and enabling only the preflight repository variable. Confirm reviewer, master-only policy and no administrator bypass in UI.
3. **Project creation boundary:** separately approve one atomic create request. Stop for conflict, permission denial, uncertain response, mismatched identity or master drift. Do not adopt an existing project.
4. **Billing boundary:** separately approve linkage and the immediately following INR 100 budget. Stop if account/currency/readback differs or budget creation/verification fails; do not initialize services.
5. **Provisioning/preflight boundary:** separately approve Firebase/API/Firestore/Storage/app creation, exact IAM/WIF/secret metadata, and protected preflight evidence capture. Stop on any unsupported permission, extra writer, wrong project, expired operation or incomplete audit.
6. **Later release boundaries:** deployment and checkout opening each require their own owner approval and repository-variable change. Neither is enabled now. No reviewed-source SHA change is needed to open or close a gate.

The first future provisioning mutation is the single Resource Manager v3 POST in Section 1 of the [runbook](C7_8_FRESH_STAGING_PROVISIONING_RUNBOOK.md), after pre-creation readbacks and approval. The actual billing account ID, GitHub owner numeric ID, final reviewed SHA and project number remain runtime inputs; no values were invented.

## Local checks

| Command | Exit | Result |
| --- | ---: | --- |
| `node deployment-toolchain/scripts/c7-artifact.mjs --record-for-review` | 0 | Re-recorded local manifest after preflight gate change; no deployment authorization. |
| `node deployment-toolchain/scripts/c7-artifact.mjs` | 0 | 88 exports, 48 indexes, 5 overrides, 1 TTL. |
| `node --test deployment-toolchain/scripts/c7-fresh-preflight-receipt.test.mjs deployment-toolchain/scripts/c7-fresh-project-provenance.test.mjs deployment-toolchain/scripts/c7-fresh-collector.test.mjs deployment-toolchain/scripts/c7-artifact.test.mjs` | 0 | 16 pass, 0 fail, 0 skip. Includes disabled-by-default preflight gate and C6/C7 source guard. |
| `git diff --check` | 0 | No whitespace errors; Git emitted only local LF/CRLF notices. |
| `git check-ignore -v functions/.secret.local` | 0 | The local emulator secret remains ignored. |
| PowerShell parser over runbook fenced commands | 0 | 10 blocks, 0 parse errors; no command executed. |
| PowerShell parser over IAM fenced commands | 0 | 2 blocks, 0 parse errors; no command executed. |

The prior 79/79 deployment-toolchain result remains prior evidence; this task ran only focused regression tests. The six unrelated `.idea` XML files were not changed. A clean release worktree and all live IAM/budget/evidence checks remain future execution gates, not passed checks.

References: [Resource Manager projects.create](https://docs.cloud.google.com/resource-manager/reference/rest/v3/projects/create), [Cloud Billing budget CLI](https://docs.cloud.google.com/sdk/gcloud/reference/billing/budgets/create), [Budget resource fields](https://docs.cloud.google.com/billing/docs/reference/budget/rest/v1/billingAccounts.budgets), [GitHub variables](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts).

## Final workflow gate correction

On development HEAD `db57b538130ca88585c62667705d1826dd47a93b`, the two remaining hardcoded `if: false` release jobs were changed to separate literal-`true` repository-variable checks: `C7_DEPLOY_ENABLED` and `C7_OPEN_ENABLED`. The existing `C7_PREFLIGHT_ENABLED` gate is unchanged. All three are absent/false by default and require separate owner-approved variable changes; the reviewed source SHA stays pinned across gate changes. The provisioning clean-checkout guard now verifies the three exact gate expressions and reads back the repository variables before project creation. The release runbook records separate deployment and opening approval/close steps. The C7 source manifest was re-recorded locally to bind the changed workflow and test bytes; this does not authorize deployment.

Focused verification: `node deployment-toolchain/scripts/c7-artifact.mjs` exit 0 (88 exports, 48 indexes, five overrides, one TTL); five focused test files via `node --test` exit 0 (18 pass, 0 fail, 0 skip); PowerShell parser exit 0 (10 provisioning and two release blocks, no parse errors); exact local gate-pattern check exit 0 (one match per workflow); `git diff --check` exit 0. No GitHub variable, live service, deployment or Git history changed. The six unrelated untracked `.idea` files remain untouched.

The locally available `origin/master` is 20 commits ahead of the merge base and the development branch is 44 ahead; all 20 incoming commits touch only `README.md`, which the development branch did not change from the merge base. No overlapping file edit was found in this local reference. Re-fetch and re-check before any future non-squash merge; none was performed here.
