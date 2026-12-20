# C7.1 order management architecture — owner decisions integrated

**Status:** Architecture finalized and closed by owner; C7.2.1 read-only backend foundation is now authorized. This is an architecture contract based on local source inspected on 17 December 2026, not a deployed feature or live staging census. Firebase Emulator Suite is for local integration/security testing; staging is `trennex-staging-ebbeb`; production `trennex-ebbeb` is prohibited for this work.

## 1. Executive summary and boundary

Preserve the existing trusted COD `createOrder` transaction, immutable order/item price snapshots, inventory movement and coupon redemption. Add a revisioned order lifecycle and small immutable event trail to the existing top-level `orders/{orderId}` rather than introducing a second order source. Route administrator reads and transitions through scoped callables; retain customer ownership in Rules and Android. Future shipment, cancellation/return/refund and verified-review work extends this contract only after separate C7.4–C7.8 approvals. No production payment, real carrier, live GPS or real refund is implied.

**Existing dashboard gap and approved policy:** `functions/admin/dashboard/dashboard-repository.js:10` filters `schemaVersion == 1`, `status == CONFIRMED`, `currency == INR`; `createOrder` also writes v2. C7.2 must implement the metric contract in §11 before packing is released. The present metrics are historical v1/confirmed-only metrics; do not silently relabel or reinterpret them.

## 2. Inspection and evidence boundaries

| Area | Verified local source | Limit |
| --- | --- | --- |
| Creation | `functions/index.js:201-475` reads `users/{uid}/orderRequests/{requestId}`, validates COD, items, address and current catalog/inventory, then atomically writes top-level order, item snapshots, stock movements, coupon redemption if selected and processed request result. | No live staging order document was read in C7.1. |
| Identity | `functions/admin-authorization.js`, `functions/admin-roles.js`, `firestore.rules` require server admin claim and active scoped grant; `orders` and `reviews` scopes already exist. | New Functions must recheck current grant/version in transactions. |
| Existing clients | `UserRepository.kt:281-356` listens to top-level and legacy user orders; `OrdersFragment`, `OrderDetailsFragment`, `OrdersViewModel`, `OrderModel` display summary/navigation. Web `/orders` is a scope-gated `ProtectedPlaceholderPage` (`src/routes/AuthorizationGate.tsx:186-210`). | Android details receive navigation arguments, not a fresh order/item/timeline query; tracking button is a toast. |
| Security | `firestore.rules:384-398` permits order/item/event reads for owner or orders-scope Admin and denies direct writes. Legacy `users/{uid}/orders` remains owner-readable. | Existing scoped Admin direct read can expose full order PII; future Admin UI must use minimal callables. |
| Tests | `functions/integration-test.js`, marketing/inventory tests, `firebase-tests/tests/firestore.rules.test.mjs`, dashboard tests. | No new test was run for this architecture document. |

The source tree has no backend C7 order module and no active Web order feature. `orders/{orderId}/events` already has a Rules read boundary but no observed production event writer. Review UI reads existing product review arrays; verified-review submission is not evidenced. Existing `.idea` files and uncommitted documentation were preserved.

## 3. Existing order and checkout schema

**Current top-level order, source-derived from `functions/index.js:391-445`:** `schemaVersion` 1 or 2; `orderNumber` (`TNX-...` from time and auto-document ID); `userId`; `status: CONFIRMED`; `currency: INR`; `subtotalMinor`, `discountMinor`, `shippingMinor:0`, `taxMinor:0`, `totalMinor`; nullable `coupon` with ID/last four/discount; `shippingAddress` and `recipient` snapshots; `payment:{method:'COD'}`; `itemCount`, `preview`, `expectedDeliveryAt:null`, `placedAt`, `updatedAt`. V2 additionally has `pricingVersion:2`, `baseSellingSubtotalMinor`, `catalogMrpSavingsMinor`, `promotionDiscountMinor`, `couponDiscountMinor`, `effectiveSubtotalMinor`. The existing `discountMinor` means **catalog MRP saving**, not all discounts; retain that historical meaning. Monetary values are integer INR minor units. No revision field is written on the order today.

**Items:** `orders/{id}/items/{1..n}` hold product/variant ID, SKU, name, variant attributes/image, quantity, unit price/MRP, catalog saving, line total, return policy and `reviewStatus: NOT_ELIGIBLE`. V2 adds base line total, MRP/promotion/coupon savings and `campaignId`. These are original purchase snapshots and must stay immutable. `totalMinor` is the amount payable for COD; payment collection is not verified or recorded. Never infer collected revenue from a confirmed order.

**Checkout request:** owner-created `users/{uid}/orderRequests/{requestId}` is immutable to clients under Rules (`firestore.rules:348-381`). It begins `PENDING`, schema v1/v2, bounded items/address/recipient and COD payment. V2 includes `acceptedTotalMinor` and optional coupon code. `createOrder` hashes the canonical request (`index.js:28-39`), replays an owned `PROCESSED` result if the hash matches, and stores `orderId`, `requestHash` and processed/updated timestamps (`index.js:465-470`). Historical processed requests without a hash can replay after owned-order verification. Android retains the request ID in checkout state for uncertain responses. No new C7 operation may reuse this request path or change its replay semantics.

**Inventory/coupon:** Checkout decrements `inventory/{variantId}` through `sold`, writes deterministic `stockMovements/{movementId(uid,requestId,variantId)}` and calls coupon redemption in the same transaction (`index.js:386-462`). `couponRedemptions/{orderId}` and per-user/global counters are written transactionally (`coupon-repository.js:110-129`). C7 must never rerun checkout, restore stock or reverse coupon usage merely because an administrator changes display status.

**Existing statuses:** New top-level orders are `CONFIRMED`. Checkout request statuses are `PENDING`/`PROCESSED`, a different domain. `OrderModel.kt` defaults a missing status to `PENDING` for legacy UI and its comment mentions `DELIVERED`; Firestore Rules test fixture also uses `PLACED`. Those do **not** prove live top-level orders in these statuses. Historical user-subcollection `users/{uid}/orders` may contain a different shape. C7.1 did not read actual staging documents, so their distribution remains unverified.

## 4. Existing Android and Admin integration

Android `UserRepository.observeOrders()` combines top-level `orders` by `userId/placedAt` with legacy `users/{uid}/orders` by `orderDate`, then sorts them. Missing top-level status defaults to `CONFIRMED`, missing total to zero, missing `placedAt` to current time; those are display fallbacks and should not become backend authority. `OrdersFragment` offers search and loading/offline/error/retry states. `OrderDetailsFragment` receives copied summary fields through Safe Args and currently shows a tracking toast. Its displayed total is derived from passed price and quantity; C7.8 should instead fetch authoritative order/item/timeline snapshots, especially for V2 discounts, without breaking older builds. `PaymentFragment` allows COD and trusted quote refresh; `PaymentSuccessFragment` links to orders. Room/cart sync remains separate.

Web Admin routes and navigation already gate `/orders` on the `orders` scope, but show a placeholder. Future `src/features/orders` can reuse feature services with `callCatalog`, strict Zod envelopes, TanStack Query, grant-scoped keys, `DashboardQueryProvider` cache eviction, shared states/dialogs/table and marketing/catalog operation recovery. Extend cache clearing to `adminOrders`; do not import another feature's private files. `DESIGN_SYSTEM.md` remains authoritative for responsive/focus/reduced-motion behavior. Dashboard metrics are a separate existing read-only feature; their v1-only query needs explicit repair planning.

## 5. Proposed lifecycle model and state diagram

**Approved minimal design:** retain `status` as the sole authoritative fulfillment lifecycle field and `CONFIRMED` as the initial state. Do not add `PLACED` or change `createOrder`. Payment, cancellation requests, returns and refunds are separate concerns; COD method is not proof of collection. Normalize absent `revision` to zero for valid top-level orders. `MARK_PACKED` is the **only C7.2 lifecycle action**, moving `CONFIRMED` to `PACKED`. C7.4 extends this packing foundation with dispatch, transit, delivery and approved exceptions; C7.5 owns cancellation, returns and simulated refunds.

```mermaid
stateDiagram-v2
    [*] --> CONFIRMED: existing createOrder
    CONFIRMED --> PACKED: C7.2 MARK_PACKED
    PACKED --> SHIPPED: C7.4 dispatch event
    SHIPPED --> OUT_FOR_DELIVERY: C7.4 route event
    OUT_FOR_DELIVERY --> DELIVERED: C7.4 delivery evidence
    CONFIRMED --> CANCELLED: C7.5 approved cancellation
    PACKED --> CANCELLED: C7.5 if policy permits
    SHIPPED --> DELIVERY_EXCEPTION: C7.4 failed delivery
    DELIVERY_EXCEPTION --> OUT_FOR_DELIVERY: C7.4 reattempt
    DELIVERED --> DELIVERED: C7.5 return/refund records are separate
```

Only the first arrow is approved for C7.2; the other arrows are future vocabulary and are unavailable until their phases approve and implement them. Existing Android and dashboard readers require compatibility mapping. The backend must reject every unimplemented action.

## 6. Proposed transition matrix

All Admin rows require live `orders` scope; customer requests require verified ownership. Every mutation requires authenticated server-side verification, expected revision, stable operation ID, precondition check inside one transaction and same-operation replay; accepted transitions write an event and audit record. Direct client order writes remain forbidden. Inventory/coupon effects are **none** unless an explicitly approved compensation policy is implemented.

| Current | Requested action -> result | Actor / scope | Preconditions and forbidden conditions | Inventory / coupon / payment | Event, audit, customer visibility, retry |
| --- | --- | --- | --- | --- | --- |
| `CONFIRMED` | `MARK_PACKED` -> `PACKED` (**C7.2 only accepted action**) | Authenticated Admin / active versioned `orders` grant | Valid top-level v1/v2 COD order and item snapshots, required identity/price/time fields, recognized `CONFIRMED`, matching expected revision, stable operation ID and canonical hash; reject cancellation/conflict. | No inventory, coupon, pricing, payment, shipping, delivery or review-eligibility effect. | Atomic order update, customer-safe immutable packing event, private immutable audit/result; exact retry replays. |
| `PACKED` | `MARK_SHIPPED` -> `SHIPPED` (future C7.4) | Admin / `orders` | Approved simulated shipment metadata; forbid cancellation conflict. | No effect. | Visible demo dispatch event; audit; exact retry replays. |
| `SHIPPED` | `MARK_OUT_FOR_DELIVERY` -> `OUT_FOR_DELIVERY` (future C7.4) | Admin / `orders` | Shipment exists; no duplicate current event. | No effect. | Visible demo route event; audit; exact retry replays. |
| `OUT_FOR_DELIVERY` | `MARK_DELIVERED` -> `DELIVERED` (future C7.4) | Admin / `orders` | Approved delivery evidence; reject stale/duplicate. | No automatic stock/coupon change; COD collection still unverified unless independently attested. | Visible event; audit; unlock review eligibility only through later trusted proof. |
| `SHIPPED`/`OUT_FOR_DELIVERY` | `REPORT_DELIVERY_EXCEPTION` -> `DELIVERY_EXCEPTION` (future C7.4) | Admin / `orders` | Reason and bounded note; reject after delivery. | No effect. | Visible safe reason; audit; exact retry replays. |
| `DELIVERY_EXCEPTION` | `REATTEMPT_DELIVERY` -> `OUT_FOR_DELIVERY` (future C7.4) | Admin / `orders` | Approved reattempt policy and count. | No effect. | Visible event; audit; exact retry replays. |
| `CONFIRMED` (possibly `PACKED`) | `REQUEST_CANCEL` -> pending request (future C7.5) | Owner / own order | Owner and cutoff policy; duplicate request returns same result; no immediate terminal state. | No effect until trusted decision. | Request visible to owner/Admin; audit as policy requires. |
| Eligible pending cancellation | `APPROVE_CANCEL` -> `CANCELLED` (future C7.5) | Admin / `orders` | Owner-approved cutoff and compensation policy; reject shipped/delivered or conflicting action. | One transactional stock restoration; coupon reversal policy **unresolved**; no real refund claim. | Visible decision, immutable event/audit, exact retry replays. |
| `DELIVERED` | `REQUEST_RETURN` -> pending return (future C7.5) | Owner / own order | Delivered item, return window and item eligibility; reject duplicates/conflicts. | None at request; partial return rules need approval. | Request visible, audit; replay same request. |
| Eligible return | `APPROVE_RETURN`/`REJECT_RETURN` -> return decision only (future C7.5) | Admin / `orders` | Valid request, revision, item and policy; do not rewrite original order price. | Restock only after approved physical receipt policy; coupon reversal unresolved; refund is simulated unless real provider exists. | Event/audit; exact retry replays. |
| Any other state | Unlisted action | Any | Invalid transition, wrong actor/scope, stale revision or terminal conflict. | No side effect. | Safe `failed-precondition`/`aborted`; no event or audit success record. |

## 7. Proposed Firestore contracts (additive)

| Path | Fields and ownership | Immutable / mutable / revision / time | Access and retention |
| --- | --- | --- | --- |
| Existing `orders/{orderId}` | Preserve checkout fields and items. Absent `revision` normalizes to zero; first trusted transition writes `revision:1`, `lastEventId`, `lifecycleUpdatedAt`. `status` remains authoritative. No `createOrder` change. | Original buyer, address, recipient, item IDs/prices/discounts/totals/coupon and `placedAt` immutable. Server-owned lifecycle revision increments exactly once per accepted new operation. | C7.2 Rules retain owner read but remove direct orders-scope Admin read; trusted backend uses Admin SDK. |
| `orders/{orderId}/events/{eventId}` | Strict customer-safe allowlist for C7.2: `schemaVersion:1`, `orderId:string`, `sequence:int`, `type:'PACKED'`, `summaryCode:'ORDER_PACKED'`, `occurredAt:Timestamp`. No other fields. | Append-only; event ID deterministic from order ID and operation ID; sequence equals new order revision, timestamp server-owned. | Owner read only after C7.2 Rules change; trusted backend writes. No actor UID/email, internal notes, hashes, grant, private audit data, phone/address or recovery data. `visibility` cannot secure a customer-readable event. |
| `orderOperationResults/{operationId}` | `schemaVersion:1`, `orderId`, `actorUid`, `grantVersion`, `action`, `requestHash`, safe result (`orderId`,`revision`,`eventId`), `createdAt`. | Append-only, deterministic ID, same actor/hash replay. | New Rules must deny all client reads/writes; owner-scoped callable reconciliation only. Retention/TTL requires owner decision; do not expire before supported retry horizon. |
| Existing `adminAuditLogs/{operationId}` | Reuse current audit convention: actor/grant/action/target/request hash, before/after revision/status, safe result, server time. | Append-only in same transaction as successful order mutation. | Existing `audit` scope read boundary; never include PII or full order snapshot. Retention policy unresolved. |
| Future requests (C7.5) | Separate owner-request model only after cancellation/return policy approval; no C7.2 request collection. | No pricing overwrite. | Owner access and Admin callable projection must be designed with C7.5 Rules; exact shape deferred. |

Avoid a separate shipment collection until C7.4 proves that a bounded event subcollection cannot represent simulated tracking. Avoid a refund collection until C7.5 establishes a real or simulated ledger policy. No migration/backfill is required merely to read old orders; add fields lazily on first trusted mutation. Unknown historic statuses remain read-only until mapped deliberately. Large timelines live in subcollections, not growing arrays on the order document. Bound page sizes and text lengths; account for transaction read/write limits, Firestore index entry growth and hot-order contention. Existing Rules let an order owner read **every** event document under that order, so this subcollection may contain only customer-safe event data unless Rules are separately changed; internal notes belong in restricted audit/result records.

**Field constraints:** `revision` is a server-owned nonnegative safe integer; absent means zero only after full order validation. First success writes one; each subsequent new accepted mutation increments once. Exact replay and rejection never increment. `status` is server-owned. `lastEventId` refers to the same transition. Event `sequence` equals resulting revision; clocks are server timestamps. Operation IDs use the established 10–128-character allowlist; hashes are canonical SHA-256 hex. Results are private and append-only. No TTL is selected before recovery retention is decided.

**Sanitized proposal examples** (timestamps shown as ISO for readability; Firestore stores Timestamp):

```json
{"orderId":"example-order","schemaVersion":2,"userId":"example-uid","status":"CONFIRMED","currency":"INR","totalMinor":170910,"payment":{"method":"COD"},"placedAt":"2026-12-17T00:00:00Z","updatedAt":"2026-12-17T00:00:00Z"}
```

This abbreviated example omits immutable checkout fields only for display; real C7 writes must retain them.

```json
{"eventId":"evt_order-operation-digest","schemaVersion":1,"orderId":"example-order","sequence":1,"type":"PACKED","summaryCode":"ORDER_PACKED","occurredAt":"2026-12-17T01:00:00Z"}
```

```json
{"operationId":"example-operation","orderId":"example-order","actorUid":"example-admin","grantVersion":3,"action":"MARK_PACKED","requestHash":"64-lowercase-hex-digest","result":{"orderId":"example-order","revision":1,"status":"PACKED","eventId":"evt_order-operation-digest"},"createdAt":"2026-12-17T01:00:00Z"}
```

## 8. C7.2 callable API contracts

All callable responses use `{schemaVersion:1,result:...}` in `asia-south1`. Backend verifies a nonrevoked authenticated Admin and current active versioned `orders` grant; reads revalidate after retrieval. IDs use the existing 1–128-character ID allowlist; operation IDs use 10–128 characters. Reject unknown request keys. ISO times are UTC; monetary values are nonnegative safe integer INR minor units. `null` means explicitly unavailable, while optional request keys may be absent. No raw documents, tokens, hashes or grants enter DTOs. New exports require reviewed manifest updates; **none are exported in C7.1**.

| Callable | Request -> response | Query/transaction/retry/PII |
| --- | --- | --- |
| `listAdminOrders` | `{status?:'CONFIRMED'|'PACKED',placedFrom?:ISO,placedBefore?:ISO,limit?:1..25,cursor?:opaque}` -> `{items:OrderRow[],nextCursor:string|null}`. `OrderRow` allowlist: `{id,orderNumber,status,schemaVersion:1|2,placedAt,totalMinor,currency:'INR',itemCount,revision}`; `totalMinor`/`itemCount` nullable only for read-only incomplete historical rows, `revision` normalized zero when missing. | Default 25, max 25. Date range is `[placedFrom,placedBefore)`, bounded to 366 days when supplied; both bounds required together. Status + date, date only, status only, or neither supported. Exclude legacy path. Unknown/incomplete records return read-only only if safely projectable; no PII or full-text search. `itemCount` means total quantity, not line count. |
| `getAdminOrder` | `{orderId}` -> `{order:OrderDetail,items:OrderItem[],allowedActions:['MARK_PACKED']|[],readOnlyReason:string|null}`. `OrderDetail` allowlist: row fields plus `userId`, `subtotalMinor`, `discountMinor`, `shippingMinor`, `taxMinor`, `paymentMethod:'COD'`, `couponDiscountMinor:number|null`, `promotionDiscountMinor:number|null`, `shippingAddress:{address,flatNo:string|null,placeName:string|null,addressType:string|null}|null`, `recipient:{name,phone:string|null}|null`, `updatedAt:ISO`; all price fields original snapshots. `OrderItem` allowlist: `{id,productId,variantId,sku,name,variantName:string|null,quantity,unitPriceMinor,unitMrpMinor,lineTotalMinor,imageUrl:string|null}` with nullable optional legacy fields. Address coordinates are withheld from Admin DTO. | Up to 50 item lines, each validated; no raw document. Read order/items, re-read revision/status/updatedAt before response; retry once on drift then return `aborted` if unstable. `allowedActions` derives from the same verified revision and is advisory; transaction rechecks. Restricted recipient/address only in authorized detail and grant-scoped memory. Invalid historical rows can be shown only with nulls/read-only reason, never acted on. |
| `listAdminOrderEvents` | `{orderId,limit?:1..25,cursor?:opaque}` -> `{events:[{eventId,orderId,sequence,type,summaryCode,occurredAt}],nextCursor:string|null}` | Default/max 25; `sequence desc`, ID desc. Check order and current scope before/after query. Only customer-safe event fields; no actor or private metadata. |
| `transitionAdminOrder` | `{orderId,action:'MARK_PACKED',expectedRevision:nonnegativeSafeInt,operationId}` -> `{orderId,revision:positiveSafeInt,status:'PACKED',eventId}` | Canonical hash includes actor/order/action/revision/operation ID. One transaction checks grant, global operation identity, eligible order/items/status and revision, then writes order/event/audit/result. Exact replay returns original result without another write; changed payload/actor/order/action rejects `already-exists`. All future action strings and extra fields reject `invalid-argument`. |
| `reconcileAdminOrderOperation` | `{operationId}` -> `{state:'COMMITTED',result:{orderId,revision,status:'PACKED',eventId}}` or `{state:'UNCONFIRMED',result:null}` | Current active `orders` scope and same actor required. Match immutable audit/result/hash; partial/mismatch fails closed. `UNCONFIRMED` is not permission for a new operation identity. No PII. |

Representative first mutation: `{"orderId":"example-order","action":"MARK_PACKED","expectedRevision":0,"operationId":"example-operation"}`; result revision is 1. These are design contracts, not current callable responses.

Only exact order ID/detail lookup and indexed status/date filters are supported. No order-number search or arbitrary text search. Use sanitized `invalid-argument`, `unauthenticated`, `permission-denied`, `not-found`, `aborted`, `failed-precondition`, `already-exists`, `resource-exhausted`, `unavailable`; never echo PII or record contents. Retry only the identical operation identity after an uncertain outcome.

## 9. Authorization and negative matrix

| Caller/attempt | Expected enforcement |
| --- | --- |
| Signed out, expired/revoked token | Callable `unauthenticated`; Rules deny order read/write. |
| Normal customer calls Admin order API | `permission-denied`; cannot read other orders or admin audit/result records. |
| Customer reads another customer's order/item/event | Firestore Rules and future owner callable deny. |
| Admin without `orders`, inactive/revoked/stale-version grant | Deny read/write; no mutation side effects; Web hides/clears order cache. |
| Admin with `orders` but attempts direct Firestore write | Rules deny; only trusted callable mutates. |
| Client sends `DELIVERED`, `paid`, `refunded` or `verifiedPurchase` field | Strict DTO rejects; never trust client status. |
| Admin reads list vs detail | List omits recipient/address/phone; detail permits only needed fields under current scope; logs/errors/audit omit PII. |
| Review action by `orders`-only Admin | Deny; future review moderation requires independent `reviews` scope. |

**C7.2 Rules change:** For `/orders/{orderId}`, `/orders/{orderId}/items/{itemId}` and `/orders/{orderId}/events/{eventId}`, remove the `hasAdminScope('orders')` read branch and keep existing customer owner/`ownsOrder` read branches and denied client writes. Keep `users/{uid}/orders` legacy owner read. A scoped Admin can still read their **own** customer orders by owner predicate; Admin SDK trusted backend remains able to read. Local source search found Web `/orders` is a placeholder, Android uses owner reads, and dashboard uses Admin SDK; no direct Admin client order dependency was found. C7.2 must rerun this dependency check and emulator Rules tests for customer own/other, Admin own/other, item/event, legacy and writes before deployment. No Rules, IAM, Auth or App Check changes in C7.1.

## 10. Transaction, event, audit and compensation integrity

Use the established global `adminAuditLogs/{operationId}` uniqueness sentinel shared with C4–C6 and private `orderOperationResults/{operationId}`. The stable 10–128-character operation ID is unique across features, actors, orders and actions; an existing audit of any kind blocks conflicting reuse. Canonical SHA-256 covers authenticated actor UID, feature `ORDER`, order ID, `MARK_PACKED`, expected revision and operation ID. Audit stores kind, actor, recorded grant version, order/action/hash and resulting revision/status/event ID, without customer PII. Event ID is a deterministic hash of order ID plus operation ID (`evt_` prefix), distinct from the audit/result ID. In one transaction read current grant/version, order/items, global audit/result; validate and write order/event/audit/result. Identical committed replay returns the original result without another write; changed payload, actor, order, action or feature is rejected. Concurrent different operations at the same revision yield one commit and one stale rejection. A lost response uses the original operation ID, never a replacement.

Recovery requires a currently valid nonrevoked token, same actor UID and active current `orders` grant. An unchanged grant and a **newer valid grant version** may read the same committed result when stored actor/operation/hash and audit/result pair match; this is read-only reconciliation, not authorization for a new mutation under the old grant. Lost scope, inactive/revoked grant, different actor or expired/revoked token deny recovery. A partial/mismatched pair is uncertain and fails closed. Negative tests cover each case and cross-feature/cross-actor collisions. New mutations use the current grant version. Audit/result retention must cover the supported retry horizon before cleanup is selected.

C7.5 stock restoration requires one deterministic movement per original purchased variant and compensation operation, current inventory revision, verified quantity, and exactly-once transaction semantics. Do not delete or rewrite checkout `CHECKOUT` movements. Coupon reversal needs an owner-approved policy: recommend **no automatic reversal on status change**; perform a separate reviewed, exactly-once compensation only for approved full cancellation before fulfillment, if the owner wants coupon reuse. Partial returns should not automatically restore coupon eligibility. COD collection/refund is not established by current `payment:{method:'COD'}`; never label a financial refund completed without a trusted payment ledger. These decisions block C7.5 compensation work, not C7.1 documentation.

## 11. Query and index plan

| Use | Path/filter/sort/page | Current index / proposal | Cost and security |
| --- | --- | --- | --- |
| Customer current history | `orders` where `userId==uid`, `placedAt desc`; Android listener currently unbounded. | Existing `userId + placedAt desc` composite (`firestore.indexes.json:175-180`). | C7.8 should page/bound or listener-window; ownership query must match Rules. |
| Customer legacy history | `users/{uid}/orders` sorted `orderDate desc`. | Current collection query; legacy path remains read-only. | Bound in future UI; do not migrate blindly. |
| Admin list recent | `orders`, `placedAt desc`, ID tie-break, page <=25. | Single-field index may suffice; confirm emulator/index behavior. | Bounded callable; minimal projection; no collection scan. |
| Admin status/date | `orders` where status equality, optional bounded `placedAt` window, sort `placedAt desc`, ID. | Propose `status + placedAt desc + __name__ desc` only after query proof. Existing `schemaVersion + status + currency + placedAt` indexes serve the current dashboard, not necessarily this list. | Separate allowed filter combinations; opaque grant/filter-bound cursor. |
| Exact detail/items | `orders/{id}` and `items` subcollection (max 50 checkout lines). | Document lookup/collection; no new composite expected. | Current grant/owner check before/after read; PII only in detail. |
| Timeline | `orders/{id}/events`, `sequence desc`, ID tie-break, <=25. | Single-field/ID sort may suffice; emulator verify. | No realtime unbounded listener; only customer-visible fields. |
| Dashboard | Server aggregates over valid top-level schema v1/v2 INR COD orders, all recognized fulfillment statuses including `CANCELLED`; `placedAt` drives daily counts. | Existing `schemaVersion + status + currency + placedAt/totalMinor` indexes (`:192-218`) are insufficient proof for the broader cohort. C7.2 defines bounded aggregate queries and exact required composites. | Never scan the whole collection in the callable or equate payable with collected. |

**Pagination contract:** list and timeline default to 25, accept 1–25, and sort `(placedAt desc,__name__ desc)` and `(sequence desc,__name__ desc)` respectively. Supported list filters are none, status only (`CONFIRMED`/`PACKED` for C7.2), bounded date pair only, or status plus date pair; status and date changes start a new first page. Cursor is a versioned server-signed HMAC token containing query type, UID, current grant version, SHA-256 of canonical filters/page size, last sort tuple including document ID, issued/expiry times and key ID. Server verifies MAC, 15-minute expiry and all bindings before query; invalid/expired/tampered cursors return `invalid-argument`, changed grant returns `permission-denied` and requires a fresh first page. Signing key stays server-side with rotation overlap no shorter than token lifetime. Base64 alone is insufficient. Keyset pagination avoids an unbounded offset but does not guarantee snapshot consistency: an order changing status between pages may disappear, enter an earlier page or be omitted until refresh. Refresh restarts at page one; no claim of a frozen result set or duplicate-free behavior under concurrent mutations. No unrestricted text search or unbounded scan.

**Dashboard metric contract for C7.2:** supported cohort is top-level `orders` only, `schemaVersion` 1 or 2, INR, COD, valid immutable `placedAt` and `totalMinor`/identity fields, and recognized status (`CONFIRMED`, `PACKED`, plus later approved fulfillment statuses and `CANCELLED`). Legacy user-subcollection, unknown status/schema, missing or malformed fields are excluded and counted in a separate sanitized exclusion/unknown diagnostic if a bounded indexed query can establish that count; otherwise diagnostic is explicitly unavailable, never silently zero. `totalPlacedOrders` counts all valid cohort orders regardless of present status, including cancelled. `cancelledOrders` counts recognized `CANCELLED`; `nonCancelledOrders = totalPlacedOrders - cancelledOrders`. `placedOrderValue` sums immutable original `totalMinor` for all cohort orders, including cancelled; `nonCancelledOrderValue` sums the same original payable for non-cancelled orders. These are *order value*, not revenue; both value fields are unavailable if any included record lacks a validated safe integer amount or an aggregate completeness check fails. `collectedPaymentValue` remains `{available:false,reason:'NO_SETTLEMENT_LEDGER'}` until independent verified settlement evidence exists; COD, confirmation, packing and delivery prove no collection. INR values remain integer minor units. Daily activity is count of placements by UTC `placedAt` in half-open `[start,endExclusive)` days; historical activity includes later-cancelled orders. Recent rows include cancelled orders with actual status. Total count/value are all-time for the supported cohort, not limited to the chart window.

**Exact current compatibility work:** backend `dashboard-repository.js` currently filters v1/`CONFIRMED`/INR and hardcodes recent status; `dashboard-metrics.js` maps all orders to `CONFIRMED` and exposes `totalApplicableOrders`, `applicableOrderValue`, `countsByStatus.CONFIRMED`. Web `dashboard.schema.ts` strictly accepts response schema 1 and only `CONFIRMED`; `DashboardSections.tsx`, dashboard utility consistency assertions and chart data use those legacy fields/labels. C7.2 must version the dashboard response (schema 2), replace these fields with the approved metric names and full recognized status counts, update cards/chart/labels from “Confirmed”/“Applicable” to placed/cancelled/non-cancelled, and test both backend and Web parsing/formatting. Release backend and Web compatibly; no silent in-place meaning change. Regression fixtures: v1/v2, confirmed/packed, each newly approved future status, cancelled, unknown/malformed, and COD without settlement. Define indexed aggregate plan and verify completeness before implementation; no collection-wide materialization.

**Index evidence levels:** local query design is not deployment evidence; emulator integration proves query/rules/transaction logic but not staging index readiness. C7.2 must add the precise `firestore.indexes.json` composites for all accepted filter/sort and dashboard aggregate combinations, run emulator tests, then use a separately approved protected staging deploy and confirm each composite `READY` plus a real staging callable query before relying on it. Measure query cost/latency after authorization. No index edit/deploy in C7.1. A future read-only staging census, if separately authorized, may report sanitized schema/status/malformed counts only, no customer PII. Production remains prohibited.

## 12. Legacy compatibility and migration

Source proves two order locations: current `orders/{id}` and legacy `users/{uid}/orders/{id}` (`UserRepository.kt:281-356`, Rules `:341-346`). A top-level v1/v2 order is eligible for `MARK_PACKED` only after backend validates: bounded document ID; schema version 1/2; nonempty valid `orderNumber`/`userId`; `status` exactly `CONFIRMED`; INR and `payment.method == COD`; valid server Timestamp `placedAt`; nonnegative safe integer original subtotal/discount/shipping/tax/total with checkout arithmetic and v2 pricing fields consistent with its schema; positive safe integer `itemCount` equal to the **sum of item quantities**; 1–50 immutable item lines with valid product/variant IDs, positive quantities and safe integer line prices/totals; no conflicting terminal/cancellation state or prior lifecycle event; existing revision is a nonnegative safe integer or absent. **Absence of revision alone is eligible and normalizes to zero.** The mutation transaction rechecks all prerequisites and expected revision. Missing fields other than revision, unknown statuses, malformed v1/v2, and historical top-level records remain read-only. `users/{uid}/orders` remains customer-readable and read-only, never auto-promoted. Android display fallbacks (zero price/current time/default status) are never backend evidence. No migration/backfill is authorized.

No migration script is proposed for C7.2. If the owner later requires mutating legacy orders, first perform a read-only staging census with redacted counts, mapping table and cost estimate; obtain a backup, dry-run, idempotent batched migration plan, validation and rollback plan, then separate approval. The C6 staging Firestore backup evidence does not itself prove a restore test. Rollback must preserve committed events/audits and avoid deleting customer orders.

## 13. Proposed future source structure (create only when needed)

```text
functions/admin/orders/
  order-validation.js       # strict DTOs and bounded filters
  order-lifecycle.js        # pure state/actor policy
  order-repository.js       # bounded reads and transactional mutations
  order-callables.js        # auth, sanitized envelopes
  order-recovery.js         # exact-result reconciliation if not kept in repository
  *.test.js                 # focused unit/emulator coverage
src/features/orders/ (Web Admin)
  pages/                    # list/detail composition
  components/               # table, summary, timeline, actions
  hooks/                    # grant-scoped Query behavior
  services/                 # callable wrappers only
  schemas/                  # strict Zod wire contracts
  types/, utils/            # only if meaningful
Android app/src/main/java/com/example/trennex/
  repository/user/UserRepository.kt        # existing customer order access
  ui/profile/{OrdersFragment,OrderDetailsFragment}.kt
  viewmodel/order/OrdersViewModel.kt
  ui/profile/model/OrderModel.kt           # compatibility projection, later DTO work
```

Keep backend `index.js` registration narrow. Backend domain policy should not depend on React/Android. Web shared modules must not import feature private files; use `@/` for cross-directory imports. Android remains Kotlin Views/Fragments/ViewModel; do not migrate to Compose. No folders/source files were created in C7.1.

## 14. Conceptual UI and Android integration

Admin list: newest bounded orders, exact ID lookup, supported status/date filters, cursor pagination and minimal customer-safe row. Admin detail: immutable purchased items/price breakdown, current lifecycle, restricted recipient/delivery snapshot, timeline and only permitted transition actions. Reuse shared loading/empty/error/retry states, table, dialog, confirmation/recovery notices, responsive tokens and keyboard focus from existing catalog/marketing features. Explicitly show snapshot prices rather than recomputing current campaign prices. Invalidate/cancel grant-scoped order queries on identity/scope/version loss. No Admin UI is implemented in C7.1.

Android C7.8: keep existing history/navigation, add authoritative detail retrieval and bounded timeline, retain legacy read-only rows, show demo tracking language, and add cancellation/return requests only after C7.5. Do not trust Safe Args copied price/status as the current authoritative order. Avoid breaking installed builds: additive nullable fields and versioned DTO parsing first, backend field rollout before client reliance, and unknown-status fallback that cannot authorize actions.

## 15. Testing and acceptance matrix (future phases)

| Objective / precondition | Action | Expected result / layer |
| --- | --- | --- |
| Valid order state | Apply each approved action at current revision | One permitted next state, event/audit/result; pure unit + emulator. |
| Invalid/terminal state | Submit forbidden action | Safe rejection, zero writes; pure unit + emulator. |
| Missing/wrong scope, revoked/stale grant | Call list/detail/transition | Denial and no PII/side effect; callable/emulator/Rules. |
| Customer A vs B | Read or request B order | Denied; Rules and Android integration. |
| Bounded queries | Page all supported list filters and timeline, tamper/expire cursor, change UID/grant/filter | Invalid cursor denied; deterministic keyset order on a fixed dataset; refresh after concurrent status change. No snapshot consistency claim. |
| Concurrent admins / cancel vs ship | Submit same expected revision | At most one commit; other stale/failed, no duplicate event; emulator concurrency. |
| Lost response / duplicate operation | Retry identical operation, change payload/order/actor/feature; renew/loss/revoke grant | Exact same-actor authorized result replay, including newer valid grant; mismatch or lost scope denied; zero duplicate writes. |
| Transaction fault | Inject failure before/after operation writes | All-or-nothing order/event/audit/result; emulator. |
| Legacy/current v1/v2 | Valid missing-revision top-level, malformed/unknown top-level, legacy user path | First valid packing writes revision 1; invalid and legacy stay read-only; no fake paid/delivered status. |
| C5/C6 regression | Place COD with/without campaign/coupon, retry | Same stock, total, redemption and request replay; checkout emulator + owner staging. |
| Dashboard regression | Create v1/v2 confirmed/packed/future status/cancelled plus malformed/unknown and unsettled COD | Placed count includes cancelled; non-cancelled excludes it; original payable values and UTC activity correct; collected remains unavailable. |
| Future cancellation compensation | Duplicate full cancel and partial return | One stock movement/coupon policy effect; C7.5 emulator. |
| Future review eligibility | Unpurchased/undelivered/duplicate claim | Trusted denial; C7.6 emulator/Rules. |
| Cross-client acceptance | Admin transition, Android refresh/restart | Persisted authorized timeline/visibility; C7.8 device and browser. |

No new tests were executed in C7.1. Existing test filenames and prior results are evidence of coverage areas, not proof of this proposed contract.

## 16. Deployment, rollback, risks and decisions

C7.2 must update reviewed Functions export/index manifest and test the exact deploy guard before any release. Deploy backend/Rules/indexes through protected staging workflow only after review, then Web Admin and Android compatibility changes in approved order; verify live inventory and security. No production path. A rollback must stop new transition actions without deleting committed order/event/audit history or rewriting customer snapshots. A partial release should fail closed.

**Risks:** dashboard omission of v2 and future non-`CONFIRMED` statuses; existing Android order detail derives totals from navigation arguments; direct Rules-based Admin reads permit full order PII; legacy order shapes and live status distribution are unverified; event subcollection Rules currently allow reads but future visibility projection needs design; order document contention and audit/result retention/TTL are unmeasured. C6 deferred schedule, coupon recovery, quote concurrency and accessibility/performance checks remain deferred, not passed.

**Owner-approved for C7.2:** `CONFIRMED` initial status and sole fulfillment `status`; dashboard cohort/count/value policy above; callable-only Admin access with C7.2 Rules closure; `MARK_PACKED` as the only C7.2 transition; and individually validated top-level orders with legacy read-only. **Still deferred:** C7.4 shipment metadata, delivery evidence/exception and reattempt policy; C7.5 cancellation cutoff/approval, stock restoration, coupon reversal, return window/partial return and simulated refund policy; C7.6–C7.7 review uniqueness/editing/moderation/media. Audit/result retention and HMAC key rotation need implementation review before C7.2 staging. No later-phase policy is approved by this document.

## 17. C7.2 implementation scope and prerequisites

After final owner closure of C7.1: C7.2 implements trusted list/detail/timeline, `MARK_PACKED`, reconciliation, scoped Rules removal of direct Admin reads, dashboard schema 2 compatibility, exact query/index definitions, strict validation and tests. Emulator coverage must include Rules owner/Admin boundaries, atomicity, concurrency, recovery, v1/v2/legacy, and C5/C6 checkout, inventory, coupon and price regressions. Separately approved staging deployment must verify exact Functions inventory, Rules and indexes `READY`, then live read/transition behavior; no staging state was inspected in C7.1. C7.4, C7.5 and reviews remain unavailable. **C7.1 architecture is finalized and awaits final owner closure; C7.2 has not started.**
