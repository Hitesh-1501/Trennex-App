<p align="center">
  <img src="app/src/main/res/drawable/trennex_logo.png" alt="TrenNex TN logo" width="86">
</p>

<h1 align="center">TrenNex</h1>

<p align="center"><strong>Native Android shopping, backed by trusted Firebase services.</strong></p>

<p align="center">
  TrenNex is a full-stack e-commerce portfolio project: a Kotlin customer app, a shared Firebase backend, and a separate React administration workspace. It is a tested staging and local-emulator project, not a production commerce service.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Kotlin-2.2.21-7F52FF?logo=kotlin&logoColor=white" alt="Kotlin 2.2.21">
  <img src="https://img.shields.io/badge/Android-API%2029%E2%80%9336-3DDC84?logo=android&logoColor=white" alt="Android API 29 to 36">
  <img src="https://img.shields.io/badge/Firebase-Auth%20%C2%B7%20Firestore%20%C2%B7%20Functions-FFCA28?logo=firebase&logoColor=black" alt="Firebase Authentication, Firestore and Functions">
  <a href="https://github.com/Hitesh-1501/Trennex-App/actions/workflows/pr-validation.yml"><img src="https://github.com/Hitesh-1501/Trennex-App/actions/workflows/pr-validation.yml/badge.svg" alt="PR validation workflow status"></a>
</p>

<p align="center">
  <a href="#app-showcase">App showcase</a> ·
  <a href="#features">Features</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#project-status">Project status</a>
</p>

## Connected project

| Component | Responsibility | Source |
| --- | --- | --- |
| Android customer app | Discovery, account, cart, checkout and order experiences; Kotlin, XML layouts and Jetpack | [TrenNex Android and backend](https://github.com/Hitesh-1501/Trennex-App) |
| Firebase backend | Authenticated callable operations, catalog and order data, media, rules and emulator tests | This repository |
| Web Admin | Protected catalog, inventory, marketing, order and review administration | [TrenNex Admin](https://github.com/Hitesh-1501/Trennex-Admin) |
| UI/UX design | Screen planning and visual design source | [TrenNex UI/UX repository](https://github.com/Hitesh-1501/TrenNex-UI-UX) |

The Android and Web Admin apps use the same Firebase backend. They do not call one another. A direct Figma file URL is not included because only the design repository link was supplied.

## App showcase

These are captures of the Android application. The Home image is a **privacy-edited visual**: its original address was replaced with “Select delivery address.” The other displayed screens are original captures. The location and saved-address screens are omitted.

### Discover and shop

<table>
  <tr>
    <td align="center"><img src="docs/images/app/home-privacy-safe.png" alt="TrenNex Home with categories, banner and products; delivery address replaced for privacy" width="220"><br>Home</td>
    <td align="center"><img src="docs/images/app/categories.png" alt="Category browsing with top picks and category tiles" width="220"><br>Categories</td>
    <td align="center"><img src="docs/images/app/product-details.png" alt="Bicycle product details with price, colour and variant" width="220"><br>Product details</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/app/cart.png" alt="Cart with a selected bicycle, delivery address and price summary" width="220"><br>Cart</td>
    <td align="center"><img src="docs/images/app/payment-cod.png" alt="Payment screen with Cash on Delivery selected and online methods marked coming soon" width="220"><br>Cash on Delivery</td>
    <td align="center"><img src="docs/images/app/order-history.png" alt="Order history showing confirmed purchases" width="220"><br>Order history</td>
  </tr>
</table>

<details>
<summary>More screens: sign-in, product actions, account and shopping assistance</summary>

<table>
  <tr>
    <td align="center"><img src="docs/images/app/onboarding.png" alt="TrenNex shopping onboarding screen" width="220"><br>Onboarding</td>
    <td align="center"><img src="docs/images/app/phone-login.png" alt="Phone number sign-in screen with empty number field" width="220"><br>Phone sign-in</td>
    <td align="center"><img src="docs/images/app/otp-verification.png" alt="Verification screen with empty code fields and masked phone number" width="220"><br>Verification</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/app/otp-entered.png" alt="Phone verification screen with an entered code" width="220"><br>Entered verification code</td>
    <td align="center"><img src="docs/images/app/add-to-cart.png" alt="Bicycle product page showing the added-to-cart confirmation" width="220"><br>Add to cart</td>
    <td align="center"><img src="docs/images/app/wishlist.png" alt="Wishlist showing saved products and add-to-cart actions" width="220"><br>Wishlist</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/app/payment-breakdown.png" alt="Expanded payment price breakdown and Cash on Delivery option" width="220"><br>Price breakdown</td>
    <td align="center"><img src="docs/images/app/order-details.png" alt="Order details with tracking action, delivery details and price summary" width="220"><br>Order details</td>
    <td align="center"><img src="docs/images/app/profile.png" alt="Profile menu with account, order, coupon and support links" width="220"><br>Profile</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/app/privacy-preferences.png" alt="Profile privacy preferences for analytics and crash reports" width="220"><br>Privacy controls</td>
    <td align="center"><img src="docs/images/app/shopping-assistant.png" alt="Shopping Assistant introduction and question field" width="220"><br>Shopping Assistant</td>
  </tr>
</table>

</details>

## Features

**Customer app.** Phone authentication, onboarding, category and product discovery, search and filtering, product variants, wishlist and collections, saved addresses with Maps and Places, account-scoped Room cart data, queued cart synchronization, Cash on Delivery checkout, coupons and promotions, order history, and a catalog-grounded Shopping Assistant. Analytics and crash reporting have user-facing consent controls.

**Trusted backend.** Cloud Functions validate prices, inventory, coupons and order requests. Administrative callables handle catalog, variants, inventory, approved media, banners, campaigns, coupons, Home sections, orders and review moderation. Firestore and Storage rules constrain direct client access; privileged writes are performed by trusted services.

**Locally implemented C7 flows.** The source includes shipment and delivery progression, cancellation, returns with simulated refund state, customer review eligibility/submission, and admin moderation. These flows were developed and tested locally; they are **not** deployed to the existing C6 staging backend. The Android build gates C7 order services to the local emulator and dedicated, undeployed C7 variant.

**Payment boundary.** Cash on Delivery is the executable checkout method. UPI, cards and net banking appear as “Coming soon” options; no live online payment gateway is claimed.

## Architecture

### Shared system

```mermaid
flowchart LR
    A["Android customer app"] -->|sign-in| Auth["Firebase Authentication"]
    W["Web Admin"] -->|admin sign-in| Auth
    A -->|scoped reads and permitted writes| Rules["Firestore / Storage rules"]
    W -->|scoped reads| Rules
    A -->|authenticated callable requests| Fn["Trusted Cloud Functions"]
    W -->|authenticated admin callables| Fn
    Auth -->|identity context| Fn
    Fn -->|validated mutations| DB["Cloud Firestore"]
    Fn -->|approved media operations| Storage["Firebase Storage"]
    Rules --> DB
    Rules --> Storage
```

Clients have scoped access under security rules. Order placement, prices, inventory changes and administrative mutations are validated on the backend; Web Admin also requires an authorized administrator grant.

### Android app structure

```mermaid
flowchart TD
    UI["Activities, Fragments and XML views"] --> VM["ViewModels and UI state"]
    VM --> Repo["Feature repositories"]
    Repo --> Room["Room: cart, wishlist and recent searches"]
    Repo --> Firebase["Firebase SDKs: Auth, Firestore, Functions, Storage"]
    Room --> Worker["WorkManager cart sync"]
    Worker --> Firebase
    UI --> Assistant["Shopping Assistant callable"]
    Assistant --> Firebase
```

Most shopping flows separate presentation, state and data access through ViewModels and repositories. Some focused screens, including the Shopping Assistant, invoke Firebase directly; this is the code's actual structure rather than a claim of strict Clean Architecture.

### Authentication and catalog journeys

```mermaid
flowchart LR
    Phone["Enter phone number"] --> Verify["Firebase phone verification"]
    Verify --> Code["Automatic verification or OTP entry"]
    Code --> Session["Firebase Auth session"]
    Session --> Scope["Account-scoped local data and authorized requests"]
```

```mermaid
flowchart LR
    Admin["Authorized admin edits a product"] --> Publish["Trusted publish validation"]
    Publish --> Catalog["Active Firestore catalog"]
    Catalog --> Repository["Android ProductRepository"]
    Repository --> Discover["Home, category, search and product screens"]
```

### Checkout and order lifecycle

```mermaid
flowchart LR
    Cart["Select cart items"] --> Address["Choose saved address"]
    Address --> Quote["Trusted price and coupon quote"]
    Quote --> COD["Select Cash on Delivery"]
    COD --> Request["Create account-scoped order request"]
    Request --> Fn["createOrder callable"]
    Fn --> Tx["Validate and commit order, inventory and redemption atomically"]
    Tx --> Confirm["Confirmed order and history"]
```

The locally implemented order progression is `CONFIRMED → PACKED → SHIPPED → IN_TRANSIT → OUT_FOR_DELIVERY → DELIVERED`. Eligible confirmed or packed orders can be cancelled. Eligible delivered items can enter a separate return request, approval or rejection, and receipt flow; simulated refund state does not imply a live payment refund. Revision checks and operation reconciliation protect trusted mutations and retries.

## Technology

| Area | Verified implementation |
| --- | --- |
| Android | Kotlin 2.2.21, Android Gradle Plugin 8.13.2, compile/target SDK 36, min SDK 29; Fragments, XML, View Binding, Material Components, Navigation and Safe Args |
| App state and storage | ViewModels, Kotlin coroutines and StateFlow; Room 2.7.2; WorkManager 2.12.0 for cart synchronization |
| Catalog and location | Retrofit 3.0.0, OkHttp logging interceptor, Glide 5.0.5, Google Maps and Places |
| Firebase | Authentication, Firestore, Cloud Functions, Storage, App Check, Analytics and Crashlytics; Emulator Suite for local verification |
| Backend tooling | Node.js 22 Functions runtime, JavaScript, Firebase Admin SDK, Sharp for image processing |
| Verification | JUnit, Android instrumentation tests, Node test runner, Firebase Rules tests, Emulator Suite, catalog checks and GitHub Actions |

Version values above come from the repository's Gradle version catalog and package manifests. The Firebase Android SDKs are managed through the Firebase BoM; Analytics and Crashlytics collection is conditional on environment and consent.

## Security and reliability

- Firebase Authentication identifies customers; admin callables check server-side grants. A UI route guard alone does not confer permission.
- Firestore and Storage rules restrict account data and media access. Server-owned catalog, inventory, order and audit changes use trusted backend operations.
- Checkout recalculates authoritative totals and validates stock and coupon eligibility. Order creation, inventory deduction and related records are transactional.
- Account-scoped local data prevents one signed-in user from reading another user's cart. WorkManager retries queued synchronization when connectivity returns.
- Order mutation IDs, revision checks and reconciliation provide recovery from uncertain outcomes without assuming that a request was committed.
- App Check provider choice is bound to the build environment. The repository contains a synthetic `demo-trennex` configuration; private staging configuration and local secrets are excluded from Git.
- Release workflows use reviewed source guards and protected staging gates. The prepared C7 deployment and checkout-opening workflows remain disabled by default.

These safeguards describe implementation and local checks, not a production security certification.

## Testing and CI

The [PR validation workflow](https://github.com/Hitesh-1501/Trennex-App/actions/workflows/pr-validation.yml) runs five jobs: `android-staging`, `functions`, `firebase-emulators`, `catalog` and `deployment-toolchain`. It builds and tests the Android staging variant, checks Functions, exercises Rules and integration flows against `demo-trennex`, validates catalog data, audits dependencies and checks reviewed source inventories. CI uses Node.js 22; emulator jobs provision Java 21.

```mermaid
flowchart LR
    Dev["Development branch"] --> PR["Pull request"]
    PR --> CI["Android, Functions, emulator, catalog and toolchain checks"]
    CI --> Master["Reviewed master merge"]
    Master --> C6["Separately authorized C6 staging workflow"]
    Master -.-> C7["Prepared C7 release gates; not executed"]
```

The C6 staging baseline was deployed and manually exercised during development. C7 source validation is separate from deployment authorization.

## Repository map

```text
app/src/main/                 Android Kotlin source, XML layouts and resources
app/src/demo/                 Synthetic Firebase configuration for local demo
functions/                    Trusted Cloud Functions and backend tests
firebase-tests/               Rules, catalog and emulator test tooling
firebase-data/                Synthetic catalog assets and emulator snapshot
deployment-toolchain/         Source manifests and fail-closed release checks
.github/workflows/            PR validation and guarded staging workflows
docs/images/app/              Privacy-reviewed README screenshots
firebase.json                 Emulator and Firebase service configuration
firestore.rules               Firestore access policy
storage.rules                 Storage access policy
firestore.indexes.json        Query indexes and field overrides
```

## Getting started

The **demo** build and `demo-trennex` Emulator Suite are the public development path. They do not require access to the private staging project.

### Prerequisites

- Android Studio with JDK 17 for Gradle, Android SDK 36 and build-tools 36.0.0. Use Java 21 when running the Firebase emulators.
- Node.js 22 and npm.
- An Android API 29+ device or emulator. The default demo host `10.0.2.2` is the Android emulator's bridge to the development computer; a physical device needs an explicitly configured reachable host.
- A restricted Maps/Places key only if testing map and place lookup. Leave it blank for flows that do not use those services.

### Run locally on Windows

```powershell
git clone https://github.com/Hitesh-1501/Trennex-App.git
cd Trennex-App
Copy-Item local.properties.example local.properties
# Set sdk.dir for your Android SDK. Add a restricted MAPS_API_KEY only if needed.
npm ci --prefix functions
npm ci --prefix firebase-tests
npm --prefix firebase-tests run emulators
```

In another terminal, with the emulators running:

```powershell
.\gradlew.bat :app:assembleDemo
# Or run the demo build type from Android Studio.
```

The demo variant uses the tracked synthetic `app/src/demo/google-services.json`. The Functions emulator can require an ignored `functions/.secret.local` containing an **ephemeral local test value** for secret-bound callables; never reuse or commit a live secret. Private staging builds require separately supplied Firebase configuration. The previously used `.\gradlew.bat :app:assembleStaging -PenableC6MarketingStaging=true` command targets the private C6 staging app and is **not** the public demo setup.

### Local checks

```powershell
.\gradlew.bat :app:testDemoUnitTest
npm --prefix functions run check
npm --prefix functions test
npm --prefix firebase-tests test
npm --prefix firebase-tests run validate:catalog
node deployment-toolchain/scripts/c7-artifact.mjs
```

Rules and integration tests use `demo-trennex`. Android instrumentation tests additionally need a connected device or emulator. Do not point public examples or local test fixtures at the owner's staging or production Firebase projects.

## Project status

| Scope | Status |
| --- | --- |
| C6 Firebase staging | Deployed staging baseline, including catalog, marketing and trusted checkout work exercised during development |
| C7 source | Order lifecycle, shipment tracking, cancellation, returns, reviews, moderation and release safeguards implemented and locally verified |
| C7 live deployment | Not performed. The owner decided against creating another Firebase project; C7 features should not be described as live on the C6 backend |
| Online payments | Cash on Delivery only; UPI, card and net banking are marked coming soon |

TrenNex is presented as a portfolio engineering project. It has no claimed production launch, payment processing, operational scale benchmark or public customer service.

## Author

**Hitesh Badgujar — Android Developer**

[GitHub profile](https://github.com/Hitesh-1501) · [Android and backend](https://github.com/Hitesh-1501/Trennex-App) · [Web Admin](https://github.com/Hitesh-1501/Trennex-Admin) · [UI/UX design repository](https://github.com/Hitesh-1501/TrenNex-UI-UX)
