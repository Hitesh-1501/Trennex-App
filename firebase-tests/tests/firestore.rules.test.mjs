import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(currentDirectory, '..', '..');
const projectId = 'demo-trennex';
const [firestoreHost, firestorePort] =
  (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
let testEnvironment;

const user = (uid) => testEnvironment.authenticatedContext(uid).firestore();
const admin = () => testEnvironment.authenticatedContext('admin-user', { trennexRole: 'admin' }).firestore();
const publicClient = () => testEnvironment.unauthenticatedContext().firestore();

async function seed(pathName, data) {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), pathName), data);
  });
}

before(async () => {
  const rules = await readFile(path.join(repositoryRoot, 'firestore.rules'), 'utf8');
  testEnvironment = await initializeTestEnvironment({
    projectId,
    firestore: { rules, host: firestoreHost, port: Number(firestorePort) },
  });
});

beforeEach(async () => {
  await testEnvironment.clearFirestore();
  await seed('adminRoleGrants/admin-user', {
    targetUid: 'admin-user', version: 1, operationState: 'SUCCEEDED',
    active: true, scopes: ['catalog', 'inventory', 'orders', 'reviews', 'promotions', 'media', 'audit'],
  });
});

after(async () => {
  await testEnvironment.cleanup();
});

describe('catalog rules', () => {
  test('metric outbox, generations and counters deny every client identity', async () => {
    const paths = [
      'orderMetricContributions/order-one', 'orderMetricIssued/0',
      'orderMetricApplied/g1_0', 'orderMetricReceipts/g1_00_0000000000000001',
      'orderMetricDayMarkers/g1_2026-12-17_0',
      'orderMetricDiscovery/g1_0', 'orderMetricFailures/g1_order-one',
      'orderMetricHistoricalIssues/g1_order-one', 'orderMetricGenerations/g1',
      'orderMetricControl/current', 'orderMetricCertificates/g1_cert',
      'orderMetricTotals/g1/shards/0', 'orderMetricDays/g1_2026-12-17/shards/0',
      'checkoutAdmission/staging', 'checkoutAdmissionOperations/operation_01',
      'c7MetricOperatorRuns/review_run_01',
      'c7MetricOperatorRuns/review_run_01/checkpoints/checkpoint_01/chunks/0',
      'c7MetricOperatorOperations/operation_01',
      'c7BarrierAttestations/release_01', 'c7ReleaseAttestations/release_01',
      'reviewEvidenceFences/product_01', 'reviewReconciliationCheckpoints/product_01',
      'reviewGlobalEvidenceFences/0', 'reviewGlobalReconciliation/current',
    ];
    for (const pathName of paths) await seed(pathName, { schemaVersion: 1 });
    for (const client of [publicClient(), user('buyer-1'), admin()]) {
      for (const pathName of paths) {
        await assertFails(getDoc(doc(client, pathName)));
        await assertFails(setDoc(doc(client, pathName), { schemaVersion: 99 }));
      }
    }
  });
  test('order operation results are private and server writable only', async () => {
    await seed('orderOperationResults/recovery-one', { schemaVersion: 1 });
    await seed('orderResolutionResults/recovery-one', { schemaVersion: 1 });
    await seed('customerOrderOperationResults/recovery-one', { schemaVersion: 1 });
    for (const client of [publicClient(), user('buyer-1'), admin()]) {
      for (const group of ['orderOperationResults', 'orderResolutionResults',
        'customerOrderOperationResults']) {
        await assertFails(getDoc(doc(client, `${group}/recovery-one`)));
        await assertFails(setDoc(doc(client, `${group}/recovery-two`),
          { schemaVersion: 1 }));
      }
    }
  });
  test('legacy Android banner query works and private v2 banners remain server-writable only', async () => {
    await seed('banners/legacy-one', { schemaVersion: 1, active: true, title: 'Legacy' });
    await seed('marketingBanners/private-one', { schemaVersion: 2, active: true,
      status: 'PUBLISHED', title: 'Private source' });
    const legacy = await assertSucceeds(getDocs(query(collection(publicClient(), 'banners'),
      where('active', '==', true))));
    assert.equal(legacy.size, 1);
    await assertFails(getDoc(doc(publicClient(), 'marketingBanners/private-one')));
    await assertSucceeds(getDoc(doc(admin(), 'marketingBanners/private-one')));
    await assertFails(setDoc(doc(admin(), 'marketingBanners/forged'), { active: true }));
    await assertFails(setDoc(doc(admin(), 'marketingOperationResults/forged'), { response: {} }));
    await assertFails(getDoc(doc(admin(), 'marketingCouponRecoveryCodes/forged')));
    await assertFails(setDoc(doc(admin(), 'marketingCouponRecoveryCodes/forged'), { code: 'forged' }));
    await assertFails(setDoc(doc(admin(), 'marketingBannerCapacity/homeHero'), { revision: 99 }));
    for (const pathName of ['marketingCampaigns/forged', 'marketingHomeSections/forged',
      'marketingCampaignCapacity/published', 'marketingHomeCapacity/published',
      'couponCodes/forged', 'couponUserCounts/forged', 'couponRedemptions/forged',
      'couponValidationQuotas/forged']) {
      await assertFails(setDoc(doc(admin(), pathName), { revision: 99 }));
      await assertFails(getDoc(doc(publicClient(), pathName)));
    }
  });
  test('inactive variants and variants of drafts or archived products are hidden from customers', async () => {
    await seed('products/active-product', { status: 'ACTIVE', name: 'Active' });
    await seed('products/draft-product', { status: 'DRAFT', name: 'Draft' });
    await seed('products/archived-product', { status: 'ARCHIVED', name: 'Archived' });
    await seed('products/active-product/variants/active-variant', { active: true });
    await seed('products/active-product/variants/inactive-variant', { active: false });
    await seed('products/draft-product/variants/hidden-variant', { active: true });
    await seed('products/archived-product/variants/old-variant', { active: true });
    await assertSucceeds(getDoc(doc(publicClient(), 'products/active-product/variants/active-variant')));
    const activeQuery = await assertSucceeds(getDocs(query(
      collection(publicClient(), 'products/active-product/variants'), where('active', '==', true),
    )));
    assert.equal(activeQuery.size, 1);
    for (const path of [
      'products/active-product/variants/inactive-variant',
      'products/draft-product/variants/hidden-variant',
      'products/archived-product/variants/old-variant',
    ]) await assertFails(getDoc(doc(publicClient(), path)));
    await assertSucceeds(getDoc(doc(admin(), 'products/active-product/variants/inactive-variant')));
  });

  test('the public can read active products but not drafts', async () => {
    await seed('products/active-shirt', { status: 'ACTIVE', title: 'Active shirt' });
    await seed('products/draft-shirt', { status: 'DRAFT', title: 'Draft shirt' });
    await seed('products/draft-active-shirt', { status: 'DRAFT', active: true, title: 'Draft' });
    await seed('products/draft-legacy-shirt', { id: 3, title: 'Draft', price: 1, status: 'DRAFT' });

    await assertSucceeds(getDoc(doc(publicClient(), 'products/active-shirt')));
    await assertFails(getDoc(doc(publicClient(), 'products/draft-shirt')));
    await assertFails(getDoc(doc(publicClient(), 'products/draft-active-shirt')));
    await assertFails(getDoc(doc(publicClient(), 'products/draft-legacy-shirt')));
  });

  test('the current unversioned product and category documents remain readable during migration', async () => {
    await seed('products/legacy-shirt', {
      id: 1,
      title: 'Legacy shirt',
      price: 1299,
    });
    await seed('categories/mens-shirts', {
      slug: 'mens-shirts',
      name: 'Mens Shirts',
      url: 'https://example.test/categories/mens-shirts',
    });

    await assertSucceeds(getDoc(doc(publicClient(), 'products/legacy-shirt')));
    await assertSucceeds(getDoc(doc(publicClient(), 'categories/mens-shirts')));
  });

  test('catalog documents are server-writable only', async () => {
    await assertFails(setDoc(doc(user('buyer-1'), 'products/new-shirt'), {
      status: 'ACTIVE',
      title: 'New shirt',
    }));
    await assertFails(setDoc(doc(admin(), 'products/new-shirt'), {
      status: 'ACTIVE',
      title: 'New shirt',
    }));
    await assertFails(setDoc(doc(admin(), 'catalogReservations/forged'), { targetPath: 'brands/forged' }));
    await assertFails(setDoc(doc(admin(), 'catalogMigration/c4'), { state: 'READY' }));
    await assertFails(setDoc(doc(admin(), 'catalogOperationResults/forged'), { response: {} }));
    await assertFails(setDoc(doc(admin(), 'catalogCounters/legacyId'), { next: 1 }));
    for (const path of ['mediaAssets/med_test', 'mediaUploadTickets/upl_test',
      'mediaUploadQuotas/test', 'mediaOperationResults/test', 'mediaCleanupAudit/test']) {
      await seed(path, { status: 'APPROVED' });
      await assertFails(getDoc(doc(admin(), path)));
      await assertFails(setDoc(doc(admin(), path), { status: 'FORGED' }));
    }
    await assertFails(setDoc(doc(admin(), 'products/active-product/variants/forged'), {
      active: true, priceMinor: 1,
    }));
    await seed('adminRoleGrants/catalog-only', {
      targetUid: 'catalog-only', version: 1, operationState: 'SUCCEEDED',
      active: true, scopes: ['catalog'],
    });
    const catalogOnly = testEnvironment.authenticatedContext('catalog-only',
      { trennexRole: 'admin' }).firestore();
    await assertFails(setDoc(doc(catalogOnly, 'inventory/forged'), {
      onHand: 100, reserved: 0, available: 100,
    }));
  });
});

describe('user-owned data', () => {
  test('a user can update their profile but cannot read another profile', async () => {
    await assertSucceeds(setDoc(doc(user('buyer-1'), 'users/buyer-1'), {
      schemaVersion: 1,
      displayName: 'Buyer One',
      email: 'buyer@example.com',
      updatedAt: serverTimestamp(),
    }));
    await assertFails(getDoc(doc(user('buyer-2'), 'users/buyer-1')));
  });

  test('cart quantities must remain between one and ten', async () => {
    const valid = {
      schemaVersion: 1,
      productId: 'shirt-1',
      variantId: 'black-m',
      quantity: 2,
      selected: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await assertSucceeds(setDoc(doc(user('buyer-1'), 'users/buyer-1/cartItems/shirt-black-m'), valid));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/cartItems/invalid'), {
      ...valid,
      quantity: 11,
    }));
  });

  test('notification owners may only change readAt', async () => {
    await seed('users/buyer-1/notifications/notice-1', {
      title: 'Order shipped',
      createdAt: new Date(),
      readAt: null,
    });

    await assertSucceeds(updateDoc(doc(user('buyer-1'), 'users/buyer-1/notifications/notice-1'), {
      readAt: serverTimestamp(),
    }));
    await assertFails(updateDoc(doc(user('buyer-1'), 'users/buyer-1/notifications/notice-1'), {
      title: 'Changed by client',
    }));
  });
});

describe('order migration rules', () => {
  test('customer owns order, items and events; admin scope does not cross owner boundary', async () => {
    await seed('orders/order-1', { userId: 'buyer-1', status: 'CONFIRMED' });
    await seed('orders/order-1/items/1', { productId: 'shirt' });
    await seed('orders/order-1/events/evt_1', { type: 'PACKED' });
    const paths = ['orders/order-1', 'orders/order-1/items/1',
      'orders/order-1/events/evt_1'];
    for (const pathName of paths) {
      await assertSucceeds(getDoc(doc(user('buyer-1'), pathName)));
      await assertFails(getDoc(doc(user('buyer-2'), pathName)));
      await assertFails(getDoc(doc(admin(), pathName)));
      await assertFails(getDoc(doc(publicClient(), pathName)));
      await assertFails(setDoc(doc(admin(), pathName), { forged: true }));
      await assertFails(setDoc(doc(user('buyer-1'), pathName), { forged: true }));
    }
    await assertSucceeds(getDocs(query(collection(user('buyer-1'), 'orders'),
      where('userId', '==', 'buyer-1'))));
    await assertFails(getDocs(collection(user('buyer-1'), 'orders')));
    await assertFails(getDocs(collection(admin(), 'orders')));
    await seed('orders/owned-admin', { userId: 'admin-user' });
    await assertSucceeds(getDoc(doc(admin(), 'orders/owned-admin')));
    await assertFails(getDoc(doc(admin(), 'orders/order-1')));
    await seed('orderOperationResults/private-1', { status: 'SUCCEEDED' });
    await assertFails(getDoc(doc(admin(), 'orderOperationResults/private-1')));
    await seed('adminRoleGrants/admin-user', { targetUid: 'admin-user', version: 2,
      operationState: 'SUCCEEDED', active: true, scopes: ['audit'] });
    await assertFails(getDoc(doc(admin(), 'orderOperationResults/private-1')));
    await seed('adminRoleGrants/admin-user', { targetUid: 'admin-user', version: 3,
      operationState: 'SUCCEEDED', active: false, scopes: ['orders', 'audit'] });
    await assertFails(getDoc(doc(admin(), 'orderOperationResults/private-1')));
  });
  test('top-level orders are readable only by their owner and are not client-writable', async () => {
    await seed('orders/order-1', { userId: 'buyer-1', status: 'PLACED' });

    await assertSucceeds(getDoc(doc(user('buyer-1'), 'orders/order-1')));
    await assertFails(getDoc(doc(user('buyer-2'), 'orders/order-1')));
    await assertFails(setDoc(doc(user('buyer-1'), 'orders/order-2'), {
      userId: 'buyer-1',
      status: 'PLACED',
    }));
  });

  test('legacy orders stay readable but customer-created orders are denied', async () => {
    const legacyOrder = {
      id: 101,
      title: 'T-shirt',
      description: 'Legacy checkout item',
      imageUrl: 'https://example.test/shirt.jpg',
      imageRes: 0,
      price: 1299,
      quantity: 1,
      status: 'Pending',
      orderDate: '2026-11-08',
      expectedDeliveryDate: '2026-11-12',
    };
    await seed('users/buyer-1/orders/101', legacyOrder);
    await assertSucceeds(getDoc(doc(user('buyer-1'), 'users/buyer-1/orders/101')));
    await assertFails(getDoc(doc(user('buyer-2'), 'users/buyer-1/orders/101')));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/orders/102'), legacyOrder));
  });

  test('users can create immutable checkout requests but cannot create orders directly', async () => {
    const request = {
      schemaVersion: 1,
      status: 'PENDING',
      items: [{ legacyId: 101, quantity: 1 }],
      itemCount: 1,
      shippingAddress: { address: '1 Main Street' },
      recipient: { name: 'Buyer One', phone: '+910000000000' },
      payment: { method: 'COD' },
      createdAt: serverTimestamp(),
    };

    await assertSucceeds(setDoc(
      doc(user('buyer-1'), 'users/buyer-1/orderRequests/request-1'),
      request,
    ));
    await assertSucceeds(getDoc(doc(
      user('buyer-1'),
      'users/buyer-1/orderRequests/request-1',
    )));
    await assertFails(getDoc(doc(
      user('buyer-2'),
      'users/buyer-1/orderRequests/request-1',
    )));
    await assertFails(updateDoc(
      doc(user('buyer-1'), 'users/buyer-1/orderRequests/request-1'),
      { status: 'CONFIRMED' },
    ));
  });
});

describe('B4 access boundaries', () => {
  test('signed-out and another account cannot read private customer data', async () => {
    await seed('users/buyer-1/savedAddresses/home', { address: 'Private Street' });
    await seed('users/buyer-1/cartItems/sku', { productId: 'shirt', variantId: 'sku', quantity: 1 });
    await seed('users/buyer-1/wishlistItems/sku', { productId: 'shirt', variantId: 'sku' });
    await seed('users/buyer-1/collections/favorites', { name: 'Favorites' });
    for (const pathName of ['savedAddresses/home', 'cartItems/sku', 'wishlistItems/sku', 'collections/favorites']) {
      await assertFails(getDoc(doc(publicClient(), `users/buyer-1/${pathName}`)));
      await assertFails(getDoc(doc(user('buyer-2'), `users/buyer-1/${pathName}`)));
      await assertSucceeds(getDoc(doc(user('buyer-1'), `users/buyer-1/${pathName}`)));
    }
  });

  test('client cannot escalate privilege or write inventory, prices, or unknown paths', async () => {
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1'), { role: 'admin' }));
    await assertFails(setDoc(doc(user('buyer-1'), 'inventory/sku'), { available: 100 }));
    await assertFails(setDoc(doc(user('buyer-1'), 'products/shirt'), { status: 'ACTIVE', priceMinor: 1 }));
    await assertFails(setDoc(doc(publicClient(), 'banners/banner'), { active: true }));
    await assertFails(setDoc(doc(user('buyer-1'), 'unexpected/data'), { value: true }));
  });

  test('profile and cart reject malformed or unexpected fields', async () => {
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1'), { name: 123 }));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1'), { name: 'Buyer', admin: true }));
    const cart = { schemaVersion: 1, productId: 'shirt', variantId: 'sku', quantity: 1,
      selected: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
    await assertSucceeds(setDoc(doc(user('buyer-1'), 'users/buyer-1/cartItems/sku'), cart));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/cartItems/bad'), { ...cart, quantity: '2' }));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/cartItems/bad'), { ...cart, quantity: 11 }));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/cartItems/bad'), { ...cart, priceMinor: 1 }));
    await assertFails(setDoc(doc(user('buyer-2'), 'users/buyer-1/cartItems/sku'), cart));
  });

  test('profile creation time stays immutable and address coordinates are bounded', async () => {
    await assertSucceeds(setDoc(doc(user('buyer-1'), 'users/buyer-1'),
      { name: 'Buyer', createdAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(user('buyer-1'), 'users/buyer-1'),
      { createdAt: serverTimestamp() }));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/savedAddresses/bad'),
      { address: 'Street', latitude: 101 }));
    await assertSucceeds(setDoc(doc(user('buyer-1'), 'users/buyer-1/savedAddresses/good'),
      { address: 'Street', latitude: 20, longitude: 80 }));
  });

  test('checkout request rejects malformed input and cannot become an order', async () => {
    const valid = { schemaVersion: 1, status: 'PENDING', items: [{ legacyId: 101, quantity: 1 }],
      itemCount: 1, shippingAddress: { address: 'Street' }, recipient: { name: 'Buyer' },
      payment: { method: 'COD' }, createdAt: serverTimestamp() };
    await assertFails(setDoc(doc(publicClient(), 'users/buyer-1/orderRequests/a'), valid));
    await assertFails(setDoc(doc(user('buyer-2'), 'users/buyer-1/orderRequests/a'), valid));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/orderRequests/a'), { ...valid, items: [] }));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/orderRequests/a'), { ...valid, payment: { method: 'UPI' } }));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/orderRequests/a'), { ...valid, totalMinor: 1 }));
    await assertSucceeds(setDoc(doc(user('buyer-1'), 'users/buyer-1/orderRequests/a'), valid));
    const current = { ...valid, schemaVersion: 2, acceptedTotalMinor: 49900,
      couponCode: 'TN-VALIDCODE' };
    await assertSucceeds(setDoc(doc(user('buyer-1'), 'users/buyer-1/orderRequests/v2'), current));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/orderRequests/b'),
      { ...current, acceptedTotalMinor: -1 }));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/orderRequests/c'),
      { ...current, couponCode: 'bad code' }));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/orderRequests/d'),
      { ...current, promotionDiscountMinor: 100 }));
    await assertFails(setDoc(doc(user('buyer-1'), 'users/buyer-1/orderRequests/e'),
      { ...valid, couponCode: 'TN-VALIDCODE' }));
    await assertFails(updateDoc(doc(user('buyer-1'), 'users/buyer-1/orderRequests/a'), { status: 'PROCESSED' }));
  });
});

describe('review moderation', () => {
  test('trusted review and operation records stay callable-only for buyers and scoped admins', async () => {
    const pending = { schemaVersion: 1, actorUid: 'buyer-1', orderId: 'ord-1',
      itemId: '1', moderationStatus: 'PENDING', rating: 5, verifiedPurchase: true };
    await seed('trustedCustomerReviews/vr_private', pending);
    await seed('customerReviewOperations/op_private', { actorUid: 'buyer-1' });
    await seed('adminReviewOperations/op_admin_private', { actorUid: 'admin-user' });
    await seed('verifiedReviewContributions/vr_private', { rating: 5, state: 'ACTIVE' });
    await seed('reviewModerationEvents/vr_private_return', { action: 'HIDE_REVIEW' });
    for (const client of [publicClient(), user('buyer-1'), user('buyer-2'), admin()]) {
      await assertFails(getDoc(doc(client, 'trustedCustomerReviews/vr_private')));
      await assertFails(getDoc(doc(client, 'customerReviewOperations/op_private')));
      await assertFails(setDoc(doc(client, 'trustedCustomerReviews/vr_new'), pending));
      await assertFails(setDoc(doc(client, 'customerReviewOperations/op_new'), pending));
      for (const path of ['adminReviewOperations/op_admin_private',
        'verifiedReviewContributions/vr_private',
        'reviewModerationEvents/vr_private_return']) {
        await assertFails(getDoc(doc(client, path)));
        await assertFails(setDoc(doc(client, path), pending));
      }
    }
  });
  test('approved projection is public, while pending rejected and hidden projections stay denied', async () => {
    for (const status of ['PUBLISHED', 'PENDING', 'REJECTED', 'HIDDEN'])
      await seed(`products/shirt-1/reviews/vr_${status}`, { status, rating: 5,
        reviewerName: 'Verified Customer', verifiedPurchase: true });
    await assertSucceeds(getDoc(doc(publicClient(), 'products/shirt-1/reviews/vr_PUBLISHED')));
    for (const status of ['PENDING', 'REJECTED', 'HIDDEN'])
      await assertFails(getDoc(doc(publicClient(), `products/shirt-1/reviews/vr_${status}`)));
    await assertFails(setDoc(doc(user('buyer-1'), 'products/shirt-1/reviews/vr_new'),
      { status: 'PUBLISHED', rating: 5 }));
    await assertFails(setDoc(doc(admin(), 'products/shirt-1'), { verifiedReviewRating: {
      schemaVersion: 1, sum: 5, count: 1, average: 5 } }));
  });
  test('published reviews are public while pending reviews are private to their author', async () => {
    await seed('products/shirt-1/reviews/review-1', {
      userId: 'buyer-1',
      status: 'PUBLISHED',
      rating: 5,
    });
    await seed('products/shirt-1/reviews/review-2', {
      userId: 'buyer-1',
      status: 'PENDING',
      rating: 4,
    });

    await assertSucceeds(getDoc(doc(publicClient(), 'products/shirt-1/reviews/review-1')));
    await assertFails(getDoc(doc(publicClient(), 'products/shirt-1/reviews/review-2')));
    await assertSucceeds(getDoc(doc(user('buyer-1'), 'products/shirt-1/reviews/review-2')));
    assert.ok(true);
  });
});

describe('B5 scoped admin roles', () => {
  test('scoped admin cannot bypass audited server mutations on managed paths', async () => {
    for (const pathName of [
      'products/p', 'products/p/variants/v', 'products/p/reviews/r',
      'categories/c', 'brands/b', 'banners/banner',
      'homeSections/section', 'homeSections/section/items/item',
      'inventory/sku', 'coupons/code', 'coupons/code/redemptions/redemption',
    ]) {
      await assertFails(setDoc(doc(admin(), pathName), { status: 'ACTIVE' }));
    }
    await seed('products/draft-scoped', { status: 'DRAFT' });
    await seed('inventory/sku-scoped', { available: 1 });
    await seed('coupons/code-scoped', { active: true });
    await assertSucceeds(getDoc(doc(admin(), 'products/draft-scoped')));
    await assertSucceeds(getDoc(doc(admin(), 'inventory/sku-scoped')));
    await assertSucceeds(getDoc(doc(admin(), 'coupons/code-scoped')));
  });

  test('inventory movement, operation result and migration records remain server-only', async () => {
    for (const pathName of ['stockMovements/movement-1',
      'inventoryOperationResults/operation-1', 'inventoryMigration/c5']) {
      await seed(pathName, { schemaVersion: 1 });
      await assertFails(getDoc(doc(admin(), pathName)));
      await assertFails(getDoc(doc(user('buyer-1'), pathName)));
      await assertFails(setDoc(doc(admin(), pathName), { schemaVersion: 2 }));
      await assertFails(setDoc(doc(user('buyer-1'), pathName), { schemaVersion: 2 }));
    }
  });

  test('role claim alone, grant alone, legacy boolean and editable profile cannot grant access', async () => {
    const legacy = testEnvironment.authenticatedContext('legacy-admin', { admin: true }).firestore();
    const claimOnly = testEnvironment.authenticatedContext('claim-only', { trennexRole: 'admin' }).firestore();
    const grantOnly = user('admin-user');
    await assertFails(setDoc(doc(legacy, 'products/forged'), { status: 'ACTIVE' }));
    await assertFails(setDoc(doc(claimOnly, 'products/forged'), { status: 'ACTIVE' }));
    await assertFails(setDoc(doc(grantOnly, 'products/forged'), { status: 'ACTIVE' }));
    await seed('users/buyer-1', { role: 'admin', trennexRole: 'admin' });
    await assertFails(setDoc(doc(user('buyer-1'), 'products/forged'), { status: 'ACTIVE' }));
    await assertFails(getDoc(doc(user('buyer-1'), 'adminRoleGrants/admin-user')));
    await assertFails(setDoc(doc(admin(), 'adminRoleGrants/other'), { active: true, scopes: ['catalog'] }));
    await assertFails(setDoc(doc(admin(), 'adminAuditLogs/forged'), { state: 'SUCCEEDED' }));
  });

  test('scopes separate catalog, inventory, orders and audit access', async () => {
    await seed('adminRoleGrants/admin-user', { targetUid: 'admin-user', version: 2,
      operationState: 'SUCCEEDED', active: true, scopes: ['catalog'] });
    await seed('products/draft', { status: 'DRAFT' });
    await seed('orders/order-1', { userId: 'buyer-1' });
    await assertSucceeds(getDoc(doc(admin(), 'products/draft')));
    await assertFails(setDoc(doc(admin(), 'products/new'), { status: 'ACTIVE' }));
    await assertFails(setDoc(doc(admin(), 'inventory/sku'), { available: 1 }));
    await assertFails(getDoc(doc(admin(), 'orders/order-1')));
    await assertFails(getDoc(doc(admin(), 'adminAuditLogs/log-1')));
    await assertFails(setDoc(doc(admin(), 'orders/order-2'), { userId: 'buyer-1' }));
  });

  test('revocation removes access even while a stale token still has the admin claim', async () => {
    await seed('products/first', { status: 'DRAFT' });
    await assertSucceeds(getDoc(doc(admin(), 'products/first')));
    await seed('inventory/sku', { available: 1 });
    await seed('adminRoleGrants/admin-user', { targetUid: 'admin-user', version: 2,
      operationState: 'SUCCEEDED', active: false, scopes: ['catalog'] });
    await assertFails(getDoc(doc(admin(), 'products/first')));
    await assertFails(setDoc(doc(admin(), 'products/second'), { status: 'ACTIVE' }));
    await assertFails(getDoc(doc(admin(), 'inventory/sku')));
  });

  test('pending and malformed grants cannot authorize catalog writes', async () => {
    const ref = doc(admin(), 'products/should-stay-denied');
    for (const grant of [
      { targetUid: 'admin-user', version: 2, operationState: 'PENDING',
        active: true, scopes: ['catalog'] },
      { targetUid: 'admin-user', version: 2, operationState: 'INCOMPLETE',
        active: true, scopes: ['catalog'] },
      { targetUid: 'another-user', version: 2, operationState: 'SUCCEEDED',
        active: true, scopes: ['catalog'] },
      { targetUid: 'admin-user', version: 0, operationState: 'SUCCEEDED',
        active: true, scopes: ['catalog'] },
    ]) {
      await seed('adminRoleGrants/admin-user', grant);
      await assertFails(setDoc(ref, { status: 'ACTIVE' }));
    }
  });

  test('admin cannot read customer profile or cart or alter trusted orders directly', async () => {
    await seed('users/buyer-1', { name: 'Buyer' });
    await seed('users/buyer-1/cartItems/sku', { productId: 'shirt' });
    await seed('orders/order-1', { userId: 'buyer-1', totalMinor: 1000 });
    await assertFails(getDoc(doc(admin(), 'users/buyer-1')));
    await assertFails(getDoc(doc(admin(), 'users/buyer-1/cartItems/sku')));
    await assertFails(getDoc(doc(admin(), 'orders/order-1')));
    await assertFails(updateDoc(doc(admin(), 'orders/order-1'), { totalMinor: 1 }));
  });

  test('only the declared public app configuration is readable without a scoped grant', async () => {
    await seed('appConfig/public', { catalogVersion: 1 });
    await seed('appConfig/internal', { secret: 'not-public' });
    await assertSucceeds(getDoc(doc(publicClient(), 'appConfig/public')));
    await assertFails(getDoc(doc(publicClient(), 'appConfig/internal')));
    await assertFails(getDoc(doc(user('buyer-1'), 'appConfig/internal')));
    await assertFails(getDoc(doc(admin(), 'appConfig/internal')));
    await assertFails(setDoc(doc(admin(), 'appConfig/public'), { secret: 'forbidden' }));
  });
});
