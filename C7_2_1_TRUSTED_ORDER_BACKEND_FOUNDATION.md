# C7.2.1 — trusted order backend foundation and read operations

**Status:** Local implementation for technical review. C7.1 architecture is owner-approved. C7.2.1 does not close C7.2, C7 or major Milestone C. No staging or production access, migration, deployment, commit or push occurred.

## Baseline and inspected source

Backend/Android branch `codex/trennex-development` at `b6ea34c`; Web branch `codex/trennex-admin-development` at `034df7c`. Both working trees already had modified status/plan/roadmap documents and untracked handover/IDE files; they were preserved. Reviewed the two C7.1 architecture documents, repository plans/status/roadmaps and Web architecture/design system; `functions/index.js` and COD `createOrder`; Admin grant/role logic; catalog, inventory and marketing repositories, global audit and operation recovery patterns; dashboard metrics; Firestore Rules/indexes and emulator tests; Android customer order history/detail; Web callable and protected placeholder route. No direct Web Admin order reader exists yet. Existing Rules still grant orders-scope Admin direct order/item/event reads; C7.2.3 must close that path before deploying these callables.

Two source details govern this implementation: checkout stores `itemCount` as the **sum of quantities**, while purchased item documents are limited to 50 lines; `shippingAddress` uses `address`, optional `flatNo`/`placeName`/`addressType`, and optional coordinates. Existing catalog/marketing cursors are Base64 or unkeyed hashes, unsuitable for the approved C7 signed-cursor contract. There was no existing Functions secret binding to reuse.

## Implemented structure and contracts

`functions/admin/orders/` owns strict request/document/event validation, pure lifecycle policy, signed cursor handling, indexed reads and callable handlers. `functions/index.js` registers exactly three read-only `asia-south1` callables: `listAdminOrders`, `getAdminOrder`, `listAdminOrderEvents`. No order mutation/reconciliation callable exists. `functions/package.json` includes the new source syntax and unit tests. No Android/Web UI or checkout code changed.

All return `{schemaVersion:1,result:...}`. Input objects reject unknown fields and invalid types. Lists/timelines default and cap at 25; date filters require both UTC ISO bounds with `[from,before)` and at most 366 days. `listAdminOrders` supports no filter, status `CONFIRMED` or `PACKED`, bounded date pair, or both. It orders by `placedAt desc,__name__ desc`, uses `limit+1` and a keyset cursor, and returns only `{id,orderNumber,status,schemaVersion,placedAt,totalMinor,currency,itemCount,revision}`. Price/item-count may be null only for safely projectable incomplete current records. Unknown schema/status/currency or unsafe identity/time fails closed. Legacy user-subcollection orders are never listed.

`getAdminOrder({orderId})` reads an exact current top-level order and at most 51 item docs to detect overflow of the approved 50-line maximum. It returns the allowlisted order and item snapshot DTO, `allowedActions`, and `readOnlyReason`. It validates v1/v2 original monetary relations, COD, INR, quantity sum, item pricing, identity and timestamps. A missing revision normalizes to zero only for safely projected current orders; malformed revision fails. Incomplete but safely projectable history is read-only and missing money stays null. Address coordinates are omitted. It re-reads status, revision and `updatedAt` after items, retries once on drift and then returns `aborted`; `allowedActions` is advisory only. The pure policy permits only `MARK_PACKED` from a valid `CONFIRMED` order at matching revision, but this step performs **no transition**.

`listAdminOrderEvents({orderId,limit?,cursor?})` verifies the parent and returns a bounded timeline ordered `sequence desc,__name__ desc`. Events must match the exact customer-safe allowlist `{schemaVersion,orderId,sequence,type:'PACKED',summaryCode:'ORDER_PACKED',occurredAt}`; private extra fields fail closed. Existing orders without events return an empty timeline. No event is written or backfilled.

## Authorization, cursors and privacy

Each read calls the existing `requireAdminSession`, checks exact `orders` scope, performs the read, then repeats full token/user/grant verification before returning. A UID, scope or grant-version change denies the response; normal customers, disabled/revoked users and unauthenticated callers are denied. Errors are sanitized. Rows contain no recipient/address/phone, detail omits coordinates, timeline omits actor/private metadata; no customer data is logged.

The versioned HMAC-SHA-256 cursor binds query type, UID, current grant version, filters, page size, last `(timestamp,document ID)` or `(sequence,document ID)`, issue/expiry times and key ID. Expiry is 15 minutes. Signature comparison is timing-safe. Tampering, expiry, filter/type change and cross-actor reuse fail; changed grant is `permission-denied`. Pagination is keyset-based, not a frozen snapshot across concurrent status changes. A named Functions secret, `ORDER_CURSOR_HMAC_KEY`, is bound to the three exports and requires at least 32 UTF-8 bytes. The local emulator tests inject an ephemeral test key. **No secret was created or provisioned.** Missing/short key fails closed, including first-page/detail calls. Protected staging deployment needs a separately approved staging-only Secret Manager value and access binding; never place key bytes in repository/config/client. Key rotation requires an approved overlapping key-ID policy before old cursors need to survive rotation.

## Query and index plan

Queries are bounded and never use offsets or unrestricted collection scans. Unfiltered and date-only list: `orders` ordered `placedAt DESC,__name__ DESC` (date-only adds range on `placedAt`); verify the single-field descending index and implicit document-ID ordering in staging. Status-only and status+date: `status ASC,placedAt DESC,__name__ DESC` composite. Timeline: `orders/{id}/events` ordered `sequence DESC,__name__ DESC`; verify whether the single-field descending index suffices. Existing dashboard composites start with schema/status/currency and do not establish the new status-list index. C7.2.3 owns consolidated exact index configuration, emulator query coverage, protected staging deployment and confirmation that every required index is `READY`. Successful emulator queries alone do not prove staging readiness. Unknown/malformed rows fail closed rather than being silently skipped within a page. There is no order-number or full-text search.

## Verification and compatibility

Focused Node unit tests cover validation, v1/v2 pricing, missing/malformed revision, historical read-only projection, lifecycle policy, event privacy, auth/grant rechecks, cursor binding/tampering/expiry and absent key. Firestore Emulator tests cover empty/filtered/combined/list pages, equal-time ordering, detail redaction, timeline pages and malformed events/orders, legacy path exclusion, grant change and no order mutation. Exact checks:

| Command / environment | Result |
| --- | --- |
| `cd functions; npm run check` | Pass, including all new order source syntax. |
| `cd functions; npm test` | Pass, 100/100 existing and new unit tests. |
| `cd functions; node --test admin/orders/*.test.js` | Pass, 9/9 focused unit tests after final cursor assertion. |
| `firebase emulators:exec --project demo-trennex --only firestore "node functions/admin/orders/order-integration-test.js"` | Pass, exit 0 after setting Android Studio JBR as `JAVA_HOME`, `CI=true` and a temporary `XDG_CONFIG_HOME`. |
| `firebase emulators:exec --project demo-trennex --only auth,firestore,functions "node functions/integration-test.js"` | Pass, existing checkout request replay, Admin session and dashboard cases. |
| `firebase emulators:exec --project demo-trennex --only firestore,storage "node functions/admin/marketing/marketing-integration-test.js"` | Pass, marketing/coupon regression. |
| `firebase emulators:exec --project demo-trennex --only auth,firestore,functions "node functions/admin/inventory/inventory-integration-test.js"` | Pass, inventory/COD regression. |
| Web `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` | Pass; 286/286 Web tests. Web source was unchanged. |
| Web `npm run format` | Fail only on three pre-existing untracked handover documents, preserved unchanged. |
| `git diff --check` in both repositories | Pass; backend emits existing LF-to-CRLF warnings only. New untracked files checked separately for trailing whitespace. |

The first order-emulator attempt could not find Java on PATH; a later wrapper run passed the inner test but exited 1 because Firebase CLI could not use its user config store. The final isolated run exited 0 using the local JBR and temporary config directory. The host uses Node 24 while Functions declares Node 22; hosted Node 22 CI remains required. No live staging order schema/status census was conducted. Browser testing was unnecessary because Web UI did not change.

## File inventory

Created in backend: this report and `functions/admin/orders/{order-validation,order-lifecycle,order-cursor,order-repository,order-callables}.js`, three focused `*.test.js` files and `order-integration-test.js`. Modified in backend: `functions/index.js`, `functions/package.json`, `C7_1_ORDER_MANAGEMENT_ARCHITECTURE.md`, `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`. Modified in Web: `ADMIN_C7_1_ORDER_MANAGEMENT_ARCHITECTURE.md`, `PLAN.md`, `DEVELOPMENT_STATUS.md`, `TRENNEX_FEATURE_ROADMAP.md`. Existing unrelated C6 report, handover documents and IDE files were preserved.

## Remaining gates

C7.2.2: trusted `MARK_PACKED` transaction, immutable event/audit/result and secure reconciliation, with concurrency/idempotency tests. C7.2.3: remove direct Admin Rules reads while retaining customer ownership, complete dashboard schema v2 compatibility, consolidate indexes and protected staging secret/index readiness. C7.2.4: reviewed staging deployment and live acceptance. C7.4 shipment, C7.5 cancellation/returns/refunds, and later reviews remain deferred. The current three read exports must **not** deploy before the C7.2.3 security work and secret/index gates are reviewed. C6 deferred checks remain deferred.
