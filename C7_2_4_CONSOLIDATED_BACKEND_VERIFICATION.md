# C7.2.4 consolidated local verification — incomplete release gate

## Recommendation

C7.2.1 and C7.2.2 are owner-approved local implementations. C7.2.3 is implemented locally with a **material dashboard integrity limitation**: Firestore count queries identify indexed matches, not individually validated orders, and nonempty original payable totals cannot be certified by a bounded aggregate. The Web response explicitly reports query-matched counts and unavailable historical money. Thus the approved exact validated dashboard value/count contract is **not fully met**, and C7.2 is not ready for staging or a full local technical pass. No C7.3 work was started.

## Five callable and lifecycle evidence

The five registered `asia-south1` callables remain `listAdminOrders`, `getAdminOrder`, `listAdminOrderEvents`, `transitionAdminOrder` and `reconcileAdminOrderOperation`. Only `MARK_PACKED: CONFIRMED → PACKED` is implemented. The existing read projection, signed 25-item 15-minute HMAC cursors, grant checks, transaction validation, atomic order/event/audit/result writes and same-actor recovery were not changed. `order-recovery.js` reads at most one event-history document ordered by ID when checking the pre-packing event boundary; item validation uses limit 51. Malformed list pages still fail closed, as a privacy-safe alternative needs a new DTO/paging policy.

`node functions/admin/orders/run-order-callable-emulator.js` ran actual Auth/Firestore/Functions emulators under `demo-trennex`. Its fixed script created a v1 COD order with `createOrder`, read it through Admin detail, measured dashboard placement before and after `transitionAdminOrder`, then checked exact replay, recovery, list, detail, timeline, stock/item preservation, checkout replay and revoked/disabled access. It passed. The dashboard placed count, non-cancelled count, activity and unavailable value stayed unchanged after packing. The separately guarded inventory integration created actual v2 C6 promotion and coupon checkout orders, packed both, and verified unchanged original prices, items, stock and coupon state. It also compared query-matched dashboard count, activity and unavailable value before and after both packs. The complete five-callable sequence was run for v1; a single combined five-callable/v2/coupon sequence was not run.

## Security, Rules and index evidence

Rules remove direct orders-scope Admin reads for top-level order, item and event paths. The new Rules test verifies customer owner reads and query, cross-customer/anonymous/Admin denials, unrestricted query denial, direct write denial and private result denial; existing checkout request, legacy order, catalog, inventory, media, marketing, audit and Storage suites passed. The function Admin SDK remains independent of Rules. The `firestore.indexes.json` additions cover status/date order lists and dashboard schema/status/currency/COD/placedAt queries. The emulator accepted dashboard queries, but did not prove the indexes exist or are READY in staging. All existing composites and overrides remain.

## Commands and outcomes

| Command | Local result |
| --- | --- |
| `cd functions; npm run check` | Passed. |
| `cd functions; npm test` | 104/104 passed. The earlier pre-fix run had five dashboard fixture failures, then was corrected. |
| `cd functions; node --test admin/dashboard/*.test.js` | 13/13 passed; subset of 104, not additional tests. |
| `node functions/admin/orders/run-order-callable-emulator.js` from backend root, with local JBR Java and ignored `.secret.local` | Passed actual five-callable/checkout/packing/dashboard integration; runner reported no Secret Manager lookup. |
| `node functions/admin/orders/run-order-callable-emulator.js --inventory` | Passed actual v2 promotion and coupon checkout/packing plus dashboard invariance; local-secret guard reported no Secret Manager lookup. |
| `cd firebase-tests; npm test` with JBR Java and `demo-trennex` | 46/46 passed, including new Rules matrix; Firestore and Storage emulators only. |
| `cd Web Admin; npm run typecheck; npm run lint; npm test; npm run build` | Passed; Web 287/287 tests. |
| `cd Web Admin; npm run format` | Failed only on three pre-existing untracked handover Markdown files; modified dashboard source was formatted. |
| `git diff --check` in backend | Passed; CRLF conversion warnings only. |
| `./gradlew.bat :app:testStagingUnitTest :app:assembleStaging --offline --no-daemon` | Could not run: Java absent on default PATH; with JBR set, Gradle wrapper could not write its lock in `D:\Android\.gradle` under the workspace sandbox. Android build/test result is unavailable. |

Runtime: local Node 24.15.0, npm 11.12.1, Firebase CLI 15.38.1, JBR Java 21.0.10. Functions target Node 22; local parity is unverified. The runner selected fixed `demo-trennex` and found `functions/.secret.local` present, ignored and untracked; value was not printed. Emulator stdout contained a host Application Default Credentials warning, so the absence of a Secret Manager message is **not proof of complete network isolation**. The guarded runner checks the local file before starting; its missing-file failure was previously verified in C7.2.2, not repeated by renaming the existing ignored file. Direct Functions emulator commands must not bypass the guard when that file is missing.

## Web, Android and deployment compatibility

The Web dashboard schema now requires response v2; an older Web build rejects it. Release backend and Web compatibly. Dashboard labels, chart and recent status support changed; Query keys, grant cache isolation and `/orders` placeholder remain. Android `UserRepository.observeOrders()` filters top-level `orders` by `userId` and orders by `placedAt`; owner Rules and the existing composite preserve that contract. No Android UI or checkout code changed. A local Android build was blocked as above. No live staging/project resource was queried.

`Object.keys(require('./index.js')).length` verified 73 Functions exports, with five order callables and only two paginated reads binding `ORDER_CURSOR_HMAC_KEY`; verify exact inventory again in a protected release artifact before deployment. Existing C6 deployment workflows and exact inventory guards were left unchanged and are not authorized for C7. A future staging plan needs: owner approval, reviewed commit, hosted Node 22 CI, staging-only cursor secret provision and rotation policy, reviewed Functions inventory and workflow guard, Rules/index deployment, index READY verification, compatible backend/Web sequencing (avoid exposing packing before dashboard/Rules closure), scoped callable and owner-access smoke tests, controlled packing/recovery, C5/C6 regression, owner manual acceptance and rollback that retains legitimate order/event/audit/result records. Historical staging census requires separate approval.

The proposed C7 staging artifact must account for 73 reviewed exports (68 existing plus the five named order callables), the changed dashboard callable, Firestore Rules and 38 composite indexes with five field overrides. The existing C6 artifact guard requires exactly 36 indexes, so it correctly rejects this C7 artifact. A new protected C7 manifest/hash and expected inventory are a release prerequisite; the C6 workflow was not altered.

Outstanding: exact validated dashboard metrics/diagnostics at scale, combined five-callable/v2/coupon sequence, hosted Node 22, Android build, full emulator egress isolation, staging secret/index readiness, historical malformed-order distribution and list policy, audit/result retention policy, existing Web handover-doc formatting, A+B/C5/C6 deferrals and C7.3–C7.8. No live Firebase access, deployment, migration, commit, push or PR was performed.
