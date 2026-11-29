# TrenNex combined Milestone A+B staging verification checklist

**Prepared 2026-11-29. Not executed.** Use after owner review of the combined PR, successful hosted CI, and explicit approval of a staging-only deployment. Record each row as Pass, Fail or Blocked with the build/commit, date, test account or anonymous test identity, device/Android version, Firebase project, sanitized log or Console evidence, and issue link. A code path, local emulator result or owner-reported metric is not a substitute for a live check unless that row explicitly calls for one. Never include OTPs, debug tokens, personal data or raw prompts in evidence.

## Release gates and preparation

- [ ] Refresh remote `master`, compare the entire development-branch diff, resolve base divergence, and preserve the separate B4, B5/B5.1 and B6 implementation commits. Exclude unrelated `.idea` files and sensitive local configuration. Confirm no production workflow/credential and no App Check enforcement.
- [ ] Run GitHub Actions Android staging build/unit tests, Functions checks/tests on **Node 22**, Firestore/Storage rules tests, Auth/Firestore/Functions integration and catalog validation. Capture run URLs and exact pass/fail totals. Check the combined diff for changes to CI scripts and dependencies.
- [ ] Review staging-only workflow target, WIF trust/short-lived credentials, `staging` environment approval and targeted IAM including App Engine default Service Account User. Confirm B5 Storage-rule Firestore cross-product permission before deployment; do not broaden rules to bypass a missing IAM permission.
- [ ] Approve and execute the reviewed deployment to **`trennex-staging-ebbeb` only**. Record workflow ID, commit, deployed resource versions and smoke results. Do not touch `trennex-ebbeb`. Retain rollback plan for each rule/function change.
- [ ] Record staging app package/signing key, active Firebase project, normal vs private debug-provider build, analytics/crash consent and Maps API key presence without exposing secrets. The package ID is shared across variants; do not uninstall, clear data or run connected tests that reset the owner's Motorola.

## A — stability and Android regression

- [ ] **Address transition:** From Home location bar, tap Add New, enter and save an address. Confirm the bottom sheet closes directly into the address flow with no visible Home flash or duplicate dialog; the selected location appears immediately and survives restart/account change.
- [ ] **Rapid actions:** Repeated fast Add to Cart taps during product load and after load result in one intended cart mutation, correct quantity/variant, no duplicate Firestore write, and no stuck loading indicator. Repeat after navigation, rotation and process recreation.
- [ ] **Network and cache:** For Home, Search, Categories, Product Details, Cart and Orders, test service failure, timeout, Retry and recovery. When nothing is cached, show the illustrated full-screen no-internet state. When content is cached, keep it visible with offline notice. Verify empty, loading and error states distinguish each other and no operation spins forever.
- [ ] **Offline operations:** Block network-dependent checkout and Shopping Assistant calls with usable recovery messaging. With a populated cart, reject checkout offline or on server business failure without losing items or creating an order. Reconnect and retry once; verify server idempotency and stock/price handling.
- [ ] **Durable cart sync:** Add/remove/quantity change offline, terminate the process normally, restart, reconnect and verify WorkManager retries and eventual server convergence without duplicate writes. Check two devices or emulator/device, account switching, logout/login, guest isolation and stale worker behavior. Preserve items when sync fails; inspect sanitized retry state.
- [ ] **Lifecycle and navigation:** Rotate/recreate Home, Search, Product Details, Cart, checkout, address and order flows; background/foreground and restart. Verify selected product image/variant, navigation back stack, loading state, no duplicate purchase or repeated dialogs, and no crashes.
- [ ] **Existing core journeys:** Phone sign-in/OTP, profile save, search, category/banner/product links, wishlist, location, COD checkout, order history/detail, logout and return to guest all remain functional on staging. Record any Maps API key limitation and Figma frame/access limitation rather than claiming unverified visual parity.

## B1 — CI/CD

- [ ] Confirm PR checks and post-merge `master` checks pass without production credentials; generated CI Firebase config stays on `demo-trennex` and does not send Analytics, Crashlytics or App Check traffic to staging/production.
- [ ] Confirm manual staging deployment approval, WIF identity, exact project guard and targeted IAM work; verify no deployment can target production through the workflow. Capture the approved deployment and post-deployment smoke evidence.

## B2 — Analytics (owner accepted; individual checks retained)

- [ ] In staging DebugView, capture actual event names and safe parameters for screen/list/item/banner/category/search, cart/wishlist, checkout shipping/payment, server-confirmed COD purchase, login/sign-up where safe, and Shopping Assistant request/response/error/recommendation. Use demo data; no raw search or AI conversation text.
- [ ] Verify Analytics defaults off, explicit opt-in/out, saved consent after restart/account switching, no events while off, and staging/production/demo separation. Check that events include only approved IDs/category/quantity/INR and no names, phone, email, OTP, addresses, tokens or payment details.
- [ ] Confirm purchase fires only once after server-confirmed order creation across repeated callback, retry, rotation and restart. Rejected checkout produces no purchase event and retains cart. COD order value is labelled order confirmation, not collected revenue. Confirm offline cart WorkManager operations do not create misleading duplicate commerce events.

## B3 — Crashlytics (owner accepted; individual checks retained)

- [ ] Confirm staging fatal and handled non-fatal reports in the Console with expected sanitized stack/context and no sensitive exception message, raw query/prompt, PII or token. Use the staging-only controlled test path; verify it is absent from release.
- [ ] Test separate Crashlytics and Analytics consent controls, persistence, opt-out, demo/emulator/CI isolation and shared package-ID variant risk. Check normal offline/business rejections do not flood non-fatals. Capture report links/counts without posting private user data.

## B4 — rules and backend security

- [ ] Run local and hosted rules/Functions suites; test signed-out/customer/other-customer reads and writes, own profile/address/cart/wishlist/order access, legacy-order read compatibility, denied client-created orders, public catalog/config limits and Storage paths. Confirm live staging rules match reviewed source after deployment.
- [ ] Exercise `createOrder` and `askShoppingAssistant` with missing/forged auth, invalid catalog/price/stock, quota exceed, replay/idempotency and valid customer requests. Verify server-only order prices and no privilege from editable profile fields. Check Rules and Admin SDK behavior separately.
- [ ] Review public `appConfig` published document for allowlisted non-secret fields, media URL exposure, catalog image validation bounds and remaining direct-upload limitations. Do not claim image-byte content validation for every possible upload path.

## B5/B5.1 — scoped roles and concurrency

- [ ] On approved staging test identities, verify signed-out, ordinary customer, forged profile/admin field, wrong scope, expired/revoked/disabled/deleted admin and stale token are denied. Use server-managed custom claims plus active, completed grant/version; confirm no client privilege escalation. No Milestone C dashboard is required.
- [ ] Test trusted operator grant/revoke with unique operation IDs, expected versions, audit records, same-ID retry, concurrent grant/revoke, delayed Auth response and uncertain Auth failure. Revocation must not report completion before the earlier mutation reconciles; unresolved state stays fail-closed for explicit recovery. Verify unrelated claims survive and audit writes remain server-only.
- [ ] Verify the future server helper checks verified/revoked token and exact scope. Confirm Storage-to-Firestore grant lookup works under staging IAM and rules; record latency/read cost. Do not infer staging protection from local emulator tests alone.

## B6 — App Check monitoring, no enforcement

- [x] Owner verified staging package `com.example.trennex`, SHA-256 and Play Integrity provider registration; private Debug Provider Firestore metrics: **142 verified / 186 total (76%), 44 invalid (24%), 0 outdated, 0 unknown**. This is debug-provider evidence only.
- [ ] Investigate the 44 invalid Firestore requests by build/version/time/path without exposing token values; do not assign a cause without evidence. Confirm Firestore enforcement remains disabled throughout testing.
- [ ] Observe normal staging build with genuine Play Integrity attestation **if/when** Play Console prerequisites become available; currently deferred. Never treat private debug results as genuine attestation and do not enable enforcement to compensate.
- [ ] Capture Storage SDK request metrics (distinguish ordinary HTTPS media URLs), both callable Functions verification logs (`createOrder`, `askShoppingAssistant`) and applicable Authentication/OTP metrics. Test account switching, cart sync, checkout and assistant with valid/invalid/missing tokens in monitoring mode where safe; preserve Auth/rules/RBAC checks.
- [ ] Confirm debug opt-in is absent/false by default, debug secret lives only in ignored local config/staging Console, and debug provider dependencies/code are absent from release artifacts. Revoke unneeded debug tokens. Confirm CI/demo does not contact live App Check.
- [ ] Document per-service enforcement readiness, unsupported paths, quota/cost observations and rollback; **do not enable enforcement** under this checklist. Any later enforcement requires a separate owner decision after sufficient valid traffic and compatibility evidence.

## Acceptance record

For every failed or blocked row, record the issue, impact, owner, next action and retest result in `DEVELOPMENT_STATUS.md`. B4/B5 staging acceptance and combined A+B acceptance remain pending until the reviewed deployment and all required checks have evidence. Milestone C starts only after explicit owner acceptance. Keep production untouched.
