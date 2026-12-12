# C6.6 — Android marketing and trusted checkout: local implementation

**Status, 12 December 2026:** Implemented locally for technical review and isolated `demo-trennex` emulator testing. C6 customer discounts are not deployed or live accepted. The existing C5 deployment artifact and guard remain unchanged. C6.7 must review a new artifact, run hosted Node 22 checks, deploy only with separate authorization, and complete Android/staging acceptance.

## Ownership and populated structure

- `functions/admin/marketing/checkout-pricing.js` owns transactional campaign and coupon selection; the existing pure `pricing.js` owns integer arithmetic. `public-marketing.js` owns bounded customer quote and promotion listing. `functions/index.js` retains the existing checkout transaction and callable registration. Inventory stock transitions stay in `functions/admin/inventory/` and coupon counters/redemptions in `coupon-repository.js`.
- Android `data/model/marketing/MarketingModels.kt` validates typed wire responses; `repository/marketing/MarketingRepository.kt` calls Functions; `repository/product/ProductRepository.kt` resolves catalog destinations. Existing Home, product, cart and checkout ViewModels/fragments render state and orchestrate actions. No parallel cart, Room schema, or privileged client write was added.
- `firebase-tests/tests/firestore.rules.test.mjs` tests the versioned request rule; the existing inventory and marketing integration scripts test trusted checkout and public marketing. Android parser tests are in `app/src/test/.../marketing/`.

## Contracts and staged enablement

`getHomeMarketing` returns a versioned envelope with eligible banners (maximum five), campaigns (maximum 20), ordered sections (maximum 12, with 12 product IDs each) and server time. Android navigates only typed PRODUCT, CATEGORY, BRAND, PROMOTION and DISPLAY_ONLY destinations. `listPromotionProducts` accepts a bounded page size, optional reviewed campaign ID and cursor. The new authenticated `getCheckoutQuote` accepts up to 50 catalog variant lines and returns the trusted pricing v2 breakdown, line campaign labels/end times, server time and a 60-second validity limit. `validateCoupon` retains its authenticated, quota-limited generic eligibility response; a valid coupon replaces automatic campaign discounts.

Android marketing is gated by `ENABLE_C6_MARKETING`, enabled only when both `-PenableC6Marketing=true` and `-PuseFirebaseEmulators=true` are supplied. Ordinary staging and release builds keep it off until C6.7. This gate does not grant access or determine price; server transactions remain authoritative. The new request schema v2 allows a bounded coupon code and accepted total, and denies client-supplied discount fields. Schema v1 COD checkout and historical orders remain readable. There is no Room schema change.

The v2 order snapshot adds `pricingVersion`, `baseSellingSubtotalMinor`, `catalogMrpSavingsMinor`, `promotionDiscountMinor`, `couponDiscountMinor` and `effectiveSubtotalMinor`; line snapshots include their effective totals and campaign IDs. Existing `discountMinor` retains its historical meaning of catalog MRP savings. Shipping and tax remain zero in the current COD flow. Android order history continues reading the recorded order snapshot, not current promotions.

## Transaction and recovery

`createOrder` reads the UID-scoped request first. A processed request replays its owned order only if the stored canonical request hash still matches. Historical processed requests without a hash can replay after the owned order is verified. Changed requests are rejected. Pending requests re-read product, variant and inventory, then active campaign targets and coupon/counter state within the transaction. The trusted pricing engine calculates integer minor-unit totals; an increase above the customer's accepted total fails before any write. Coupon redemption, order/items, inventory movements and processed request result commit atomically. Retrying the same request cannot deduct stock or redeem twice. No client can write coupon, redemption, inventory or order records directly.

The Android checkout holds its request ID in `SavedStateHandle` through uncertain responses and retries the same request/payload. A changed cart or address while a request is unresolved is blocked for reconciliation. A coupon preview is never authority. Failed or uncommitted checkout consumes no redemption; committed orders consume one. A future full cancellation may reverse redemption exactly once through a trusted C7 lifecycle transaction. Partial returns do not automatically restore usage. No reversal or counter edit is implemented in C6.6.

## Home read cost and limits

Before this integration, separate banner, campaign and Home-section resolution could repeatedly read the same product/category/brand/media/campaign documents; the documented worst case included up to 400 campaign-target reads plus 144 section product reads and up to 100 banner candidates, before overlap and duplicate reads. `getHomeMarketing` now uses a request-scoped Promise map keyed by document path across eligible campaigns, banners and sections, and the campaign list is fetched once. There is no cross-request cache and no customer-specific coupon cache; every request rechecks schedule, stock and media eligibility. The unique-document upper bound is still high (campaign targets up to 400, section IDs up to 144, banner media/destinations up to 200, plus bounded collection queries), but duplicate references within one Home call are fetched once. Staging latency, billing and the need for batched reads/projections require C6.7 measurement. Android ViewModel reuse avoids fragment-level duplicate calls; legacy banner content is suppressed when the trusted v2 response is present, and identical legacy/v2 banner image+destination pairs favor v2.

## Verification and remaining gates

Local focused marketing tests: **17/17**. Credential-isolated demo marketing, checkout/inventory and checkout/assistant/admin emulator integrations passed. The historical assistant integration fixtures were updated for explicit v1 schema and committed-request replay. Firestore Rules tests: **25/25**. Android staging unit tests **27/27** and APK build passed both with the default feature gate and with the explicit demo-emulator opt-in; feature-enabled lint passed. Functions and emulator-toolchain npm audits each reported **zero vulnerabilities** after read-only registry access. Local Functions source has **67 exports**, **36 composite indexes**, **four field overrides**. The C5 reviewed manifest still targets its earlier export inventory and must reject an unreviewed C6 deployment.

Remaining C6.7 gates: hosted Linux/Node 22, reviewed 67-export deployment artifact, Android device and browser visual/accessibility checks, authenticated staging response/performance tests, coupon limit and concurrent checkout live acceptance, and owner-approved deployment. The local demo emulators are separate from live acceptance. Existing owner requirements, A+B deferrals and prior conditional limitations remain in force.

**Presentation limitation for technical review:** Product detail and checkout use trusted promotional quotes. Home and promotion-list product cards retain their catalog selling price until an authenticated per-card quote presentation is reviewed; they do not claim a promotional card price. No device instrumentation or screen-level interaction test ran locally. A guest cannot call the authenticated quote endpoint, so a promotional price is not shown to that guest. These UI/guest behavior decisions require C6.7 review before claiming full customer-facing acceptance.

## Exact local changed paths for C6.6

Backend and Android repository (the six unrelated untracked .idea files are excluded):

- `ADMIN_C6_ANDROID_CHECKOUT_C66_IMPLEMENTATION.md`
- `ADMIN_C6_MARKETING_ARCHITECTURE.md`
- `app/build.gradle.kts`
- `app/src/main/java/com/example/trennex/data/model/marketing/MarketingModels.kt`
- `app/src/main/java/com/example/trennex/repository/marketing/MarketingRepository.kt`
- `app/src/main/java/com/example/trennex/repository/product/ProductRepository.kt`
- `app/src/main/java/com/example/trennex/repository/user/UserRepository.kt`
- `app/src/main/java/com/example/trennex/ui/checkout/PaymentFragment.kt`
- `app/src/main/java/com/example/trennex/ui/home/adapters/HomeFragmentPagerAdapter.kt`
- `app/src/main/java/com/example/trennex/ui/home/HomeFragment.kt`
- `app/src/main/java/com/example/trennex/ui/home/HomePageFragment.kt`
- `app/src/main/java/com/example/trennex/ui/home/HomeUiState.kt`
- `app/src/main/java/com/example/trennex/ui/home/MarketingProductsFragment.kt`
- `app/src/main/java/com/example/trennex/ui/home/model/BannerModel.kt`
- `app/src/main/java/com/example/trennex/ui/product/ProductDetailFragment.kt`
- `app/src/main/java/com/example/trennex/viewmodel/cart/CartViewModel.kt`
- `app/src/main/java/com/example/trennex/viewmodel/home/HomeViewModel.kt`
- `app/src/main/java/com/example/trennex/viewmodel/product/ProductDetailViewModel.kt`
- `app/src/main/res/layout/fragment_home.xml`
- `app/src/main/res/layout/fragment_marketing_products.xml`
- `app/src/main/res/layout/fragment_payment.xml`
- `app/src/main/res/layout/fragment_product_detail.xml`
- `app/src/main/res/navigation/nav_graph.xml`
- `app/src/test/java/com/example/trennex/data/model/marketing/MarketingResponseParserTest.kt`
- `DEVELOPMENT_STATUS.md`
- `firebase-tests/tests/firestore.rules.test.mjs`
- `firestore.rules`
- `functions/admin/inventory/inventory-integration-test.js`
- `functions/admin/marketing/banner-callables.js`
- `functions/admin/marketing/banner-repository.js`
- `functions/admin/marketing/banner-validation.test.js`
- `functions/admin/marketing/campaign-repository.js`
- `functions/admin/marketing/campaign-validation.js`
- `functions/admin/marketing/checkout-pricing.js`
- `functions/admin/marketing/home-section-repository.js`
- `functions/admin/marketing/marketing-integration-test.js`
- `functions/admin/marketing/public-marketing.js`
- `functions/index.js`
- `functions/integration-test.js`
- `functions/package.json`
- `PLAN.md`
- `TRENNEX_FEATURE_ROADMAP.md`

Web Admin repository (campaign form alignment and status documentation):

- `DEVELOPMENT_STATUS.md`
- `PLAN.md`
- `src/features/marketing/shared/tests/marketing-contract.test.ts`
- `src/features/marketing/shared/utils/marketing-form.ts`
- `TRENNEX_FEATURE_ROADMAP.md`
