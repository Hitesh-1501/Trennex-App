# C2.3 trusted administrator authorization (local source only)

The staging-only web integration is locally implemented, not deployed or live-accepted. The Android application source is unchanged. Production `trennex-ebbeb` is prohibited. The existing B5 role manager remains the only role-provisioning path.

## Callable contract

`getAdminSession` is a second-generation callable in `asia-south1`, using the existing Functions Node 22 deployment baseline. It accepts exactly `{}`. A successful response contains only `{ schemaVersion: 1, uid, role: "admin", scopes, grantVersion, verifiedAt }`. The server obtains the UID from authenticated callable context and independently verifies the Bearer ID token with revocation checking. It confirms the current account is neither disabled nor deleted, the server-issued `trennexRole=admin` claim, and an active `SUCCEEDED` `adminRoleGrants/{uid}` entry with positive version, matching UID and unique exact allowlisted scopes. It returns no token, email, full user record, grant metadata or audit data. Signed-out/invalid tokens use `unauthenticated`; missing authority uses `permission-denied`; backend failures use `unavailable`; caller data uses `invalid-argument`. Error messages do not expose account or grant detail. Repeated checks are read-only.

The callable uses a 15-second timeout, concurrency 10 and at most two instances. The web client uses a 10-second request timeout and 45-second active revalidation. This limits but does not eliminate resource use before Web App Check. Monitor call rate and failures before any enforcement decision. UI authorization is for route visibility only; future server mutations must re-read the current grant/version inside their transaction, validate intent and audit the result.

## Rule boundary and compatibility

Local Firestore rules deny direct client writes to admin-managed products and variants, reviews, categories, brands, banners, home sections/items, inventory, coupons and redemptions. Trusted orders, grants and audit records stay client-write-denied. Public active catalog reads and scoped administrator reads remain. Customer-owned profile, cart, wishlist, address, checkout request and avatar operations remain as before. Local Storage rules deny all direct catalog-media uploads, replacements and deletions; public catalog-media reads remain. Existing staging catalog publisher, migration and operator tools use Admin SDK and bypass client rules. Any unlisted client-side admin publisher would require an audited server replacement before deployment; do not relax these rules to preserve such a client.

## Owner-controlled staging rollout

1. Review both repository diffs, CI and the existing A+B deferrals. Run hosted Functions tests on Node 22; the local emulator uses host Node 24. Confirm the staging target `trennex-staging-ebbeb` and deployment approvals. Do not use production credentials.
2. Deploy the backend `getAdminSession` callable and the reviewed Firestore/Storage rules to staging before exposing the new web staging UI. Test customer catalog/checkout/avatar regressions and signed-out/non-admin callable denial. Monitor rules and function errors.
3. Inspect the exact synthetic test UID and `adminRoleGrants/<UID>` on the trusted operator side. Obtain its current version (`0` only if absent). Choose minimal scopes and a fresh 10–128 character operation ID. After owner approval, use the existing CLI from the backend root, with approved staging credentials:

   ```powershell
   node functions/manage-staging-admin.js --project=trennex-staging-ebbeb --confirm=trennex-staging-ebbeb --action=grant --uid=<UID> --scopes=catalog,orders --operation-id=<UNIQUE_OPERATION_ID> --expected-version=<CURRENT_GRANT_VERSION>
   ```

4. Refresh that identity's ID token, then verify scoped session response, allowed/denied direct routes, denied direct privileged writes, account switch and revocation. Do not grant broadly merely to exercise navigation. Expose/deploy the web staging build only after backend checks pass.
5. Revoke using a **new** operation ID after the approved test. `revoke` deliberately omits scopes and expected version:

   ```powershell
   node functions/manage-staging-admin.js --project=trennex-staging-ebbeb --confirm=trennex-staging-ebbeb --action=revoke --uid=<UID> --operation-id=<NEW_UNIQUE_OPERATION_ID>
   ```

6. Inspect server-owned grant and audit state before a retry. Reuse the **same** operation ID only for the exact same request. A stopped earlier Auth mutation may hold a durable lock; after confirming it has stopped and reconciling its audit/grant state, pass `--confirm-stopped-operation=<PRIOR_OPERATION_ID>` on the recovery command. Never replace an uncertain command with a blind new grant. Remove the temporary non-admin Auth test account and related test data when owner testing ends. If authorization fails, disable web access first and review backend/rule rollback with the owner.

No command above was executed against live staging during C2.3 implementation.

## Shared-project account-creation review

Email/Password and Phone are project-wide staging providers. The lack of a web signup page does not prevent public Firebase Auth account creation. New email/password identities can use customer-owned Firestore paths and, with valid requests, checkout and the Shopping Assistant. Checkout validates ownership, product, stock and totals server-side; the assistant has per-account 12 and project-wide 200 daily model-call limits. Many new accounts could still consume quota or write customer data. Review signup abuse controls, email-enumeration protection, API-key restrictions, quotas and account lifecycle without disabling Android Phone onboarding. C2.4 Web App Check registration, observation and any later enforcement require separate approval. No App Check setting changed here.
