# C7.5 cancellation, returns and simulated refunds — blocked preflight

## Status

C7.5 implementation has **not** begun. The owner brief explicitly requires a stop if cancellation cannot be supported by the existing certified metric architecture without a material redesign. The current source reaches that condition. No cancellation, return, refund, inventory, coupon, Rules, Web or Android source was changed, and no C7.5 test is claimed to have passed.

## Repository state inspected

- Backend/Android: `codex/trennex-development` at `793a3a5293ccc5c82511ba2e12d2f03dd43a90cd`. C7.4 is committed. The six unrelated untracked `.idea` XML files remain untouched.
- Web Admin: `codex/trennex-admin-development` at `da1f27268637eb742a7afd801da810442bd05c81`. Working tree was clean at preflight.
- No fetch, branch switch, commit, push, deployment or live Firebase access occurred.

## Material metric blocker

The C7.2.5 materialized order metric protocol treats each order as one immutable contribution. `metric-registration.js` uses `orderMetricContributions/{orderId}` and rejects a second contribution for that order. `metric-policy.js` seals the `cancelled` flag into the contribution digest; a checkout contribution for an active order has `cancelled: false`. `metric-processor.js` applies each contribution as one placement and advances issued, applied and contiguous receipt positions. `metric-reconciliation.js` checks that the contribution digest equals the current historical order projection and that the applied position equals the expected placement count. `metric-initialization.js` derives `cancelled` from the present order status.

After a later cancellation, the immutable checkout contribution remains `cancelled: false`, so reconciliation detects a conflicting contribution. Updating it in place would invalidate already applied receipts and historical certification. A direct counter change would bypass the outbox, issued/applied positions and coverage certificate. Adding a second contribution under the current processor would count a second placed order. Without a new cancellation-delta protocol, a previously certified dashboard could continue displaying stale cancelled and non-cancelled totals because no new issued position records the state change.

The safe solution requires a coordinated versioned design for cancellation registration, processing, receipts, bounded coverage, historical initialization, reconciliation, generation activation and dashboard response certification. It must preserve original placement contributions and values and remain compatible with pending C7.8 staging migration. This is a material redesign of the approved C7.2.5 accounting protocol, not an ordinary lifecycle extension.

## Other policy findings

- The C7.1 architecture explicitly leaves coupon reversal unresolved. The C7.5 brief permits the conservative default: keep original redemption consumed and do not reissue coupon benefits.
- COD placement and delivery do not prove payment collection. A simulated refund must never claim completed money movement without trusted settlement evidence.
- The C7.4 event validation reads at most six documents and ties event count to fulfillment revision. C7.5 request/decision events require a new bounded sequence rule; merely increasing the limit would be insufficient.

## Verification performed

Local source and Git inspection only. `git diff --check` exited 0 in both repositories before this report was written. No implementation or emulator regression suite was run because the blocker precedes a safe mutation design. C7.4 acceptance remains a prior local result, not C7.5 evidence.

## Decision needed before implementation

Approve a versioned cancellation metric protocol that registers an immutable cancellation delta atomically with the cancellation transaction, applies it exactly once without incrementing placement count, and includes its issued/applied coverage in certification and reconciliation. Historical initialization must distinguish orders already cancelled before cutover from cancellations after their checkout contribution was registered. Once that contract is approved, C7.5 can proceed as one implementation cycle across backend, Web Admin and Android. No release or deployment permission is requested here.
