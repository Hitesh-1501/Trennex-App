# C7 final CI dependency security remediation

Focused local maintenance on `codex/trennex-development` and `codex/trennex-admin-development`. No commit, push, merge, branch switch, deployment, live Firebase access or security-policy change occurred. The six unrelated untracked backend `.idea` XML files and ignored `functions/.secret.local` were preserved.

## Cause and resolution

The deployment-toolchain and firebase-tests lockfiles held vulnerable transitive versions under Firebase CLI 15.38.1. Their existing `glob: 15.0.0`, nested `minimatch: 11.0.10`, and `tar: 8.1.3` overrides pinned affected releases. The Web Admin lockfile held vulnerable minimatch and `@isaacs/nonrecursive-glob-match` in the lint tree. Firebase CLI's audit-suggested downgrade to 13.11.2 was not used. Non-forced `npm audit fix --package-lock-only --ignore-scripts --no-fund` updated safe transitive resolutions. Backend overrides now pin `glob: 15.0.14` and `tar: 8.2.3`; the obsolete `glob@15.0.0` nested override was removed. The existing patched `minimatch@^3.0.0: 3.1.5`, Pub/Sub, UUID and Firestore gRPC overrides remain. Web needed a lockfile-only refresh; no override or source change.

| Package | Deployment before → after | Emulator before → after | Web before → after |
| --- | --- | --- | --- |
| firebase-tools | 15.38.1 → 15.38.1 | 15.38.1 → 15.38.1 | — |
| @isaacs/nonrecursive-glob-match | 1.1.0 → 1.1.14 | 1.1.0 → 1.1.14 | 1.1.0 → 1.1.14 |
| glob | 15.0.0 → 15.0.14 | 15.0.0 → 15.0.14 | — |
| minimatch 11.x | 11.0.10 → 11.0.31 | 11.0.10 → 11.0.31 | 11.0.10 → 11.0.31 |
| hono | 4.13.23 → 4.13.28 | 4.13.17 → 4.13.28 | — |
| js-yaml | 4.3.2 → 4.3.3 | 4.3.2 → 4.3.3 | — |
| tar | 8.1.3 → 8.2.3 | 8.1.3 → 8.2.3 | — |
| ws | 8.23.1 → 8.23.4 | 8.23.1 → 8.23.4 | — |

Other backend minimatch majors 3.1.5, 5.1.9 and 6.2.3 remained unchanged; npm's current audit found no advisory on those installed paths. `npm explain` traced `glob` through firebase-tools, archiver-utils and exegesis, `tar` through firebase-tools and node-gyp, and `hono` through the MCP SDK. Web's minimatch paths are in ESLint and TypeScript ESLint. The patched `glob`, minimatch 11 and `tar` package engine declarations admit Node 22. Firebase CLI 15.38.1 was retained, and its packaging and demo emulator commands were exercised.

## Audit evidence

The owner-reported CI baselines were 8 deployment, 13 emulator and 2 Web vulnerabilities. Fresh local baseline JSON audits returned 12 deployment (1 low, 6 moderate, 5 high), 12 emulator (same distribution), 2 Web (moderate), and 0 Functions. An earlier local deployment audit returned 8; the registry responses differed between reads, so this report does not infer a cause for that count change. All were real audit responses, not suppressed findings. The first sandbox-only attempts failed DNS and produced no valid vulnerability result; the successful registry queries supplied the baseline below.

After remediation and clean installs, these exact low-threshold audits each exited 0 with **0 vulnerabilities**: deployment lockfile (`--package-lock-only`), installed deployment tree, installed emulator tree, full Functions tree, production Functions tree (`--omit=dev`), and Web Admin tree. No audit threshold, ignore list, `continue-on-error` or workflow was changed.

## Verification

| Check | Result |
| --- | --- |
| `npm ci --ignore-scripts --no-audit --no-fund` deployment toolchain | exit 0; 587 packages |
| `npm ci --no-audit --no-fund` emulator, Functions, Web | exit 0; 760, 212, 437 packages |
| C7 source guard after re-recording dependency hashes | exit 0; 88 exports, 48 indexes, five field overrides, one TTL; no deployment authorization |
| Deployment-toolchain test suite | exit 0; 80 pass, 0 fail, 0 skip |
| Functions `npm run check` and `npm test` | exit 0; 131 pass, 0 fail, 0 skip |
| Firestore/Storage Rules `npm test` with demo-trennex | exit 0; 49 pass, 0 fail, 0 skip |
| Seven CI emulator integrations | exit 0 each; checkout/session/dashboard, catalog, products, media, inventory, banners and marketing |
| Reviewed Functions clean package and Firebase CLI ZIP packaging | exit 0; 146 exact source files |
| Sharp image smoke | exit 0 |
| Web typecheck, lint, format and build | exit 0 each; build retains existing large-chunk warning |
| Web tests | exit 0; 371 pass, 4 skip, 0 fail |

The first Rules wrapper run had 49 passing assertions but exited 1 during Firebase CLI's local update check; rerunning with temporary `CI=true` and an isolated config directory exited 0. A callable emulator run detected existing Application Default Credentials, so it was stopped. Reruns used a temporary missing-credential path and isolated process-local APPDATA/XDG configuration; the warning disappeared, all callable tests passed, and only `demo-trennex` emulator endpoints were used. No permanent environment setting was modified.

The local Node is 24.15.0; hosted Node 22 PR validation remains required. Current package engine declarations for Firebase CLI, glob, minimatch 11 and tar admit Node 22, but this local run is not a substitute for hosted Node 22.

## Files and remaining gate

Backend changes: `deployment-toolchain/package.json`, `deployment-toolchain/package-lock.json`, `firebase-tests/package.json`, `firebase-tests/package-lock.json`, `deployment-toolchain/c7-source-manifest.json`, and this report. Web changes: `package-lock.json` and a short entry in `DEVELOPMENT_STATUS.md`. C4/C5/C6 reviewed manifests, fixtures and deployment guards were not edited. C7 preflight/deploy/open variable gates, exact SHA checks, environments, WIF and project guards were not edited.

No known local dependency-audit blocker remains. The PR must still pass hosted Node 22 and current registry audits. Recommended separate commit messages: backend `fix(ci): refresh audited Firebase CLI transitive dependencies`; Web `fix(ci): refresh audited lint dependency lockfile`.
