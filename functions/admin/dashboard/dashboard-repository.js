const { Timestamp } = require('firebase-admin/firestore');
const { MAX_LIST_ITEMS, SUPPORTED_ORDER_STATUSES } = require('./dashboard-validation');
const { nonnegativeCount } = require('./dashboard-metrics');

async function count(query) {
  return nonnegativeCount((await query.count().get()).data().count);
}

function applicableOrders(db) {
  return db.collection('orders').where('schemaVersion', 'in', [1, 2])
    .where('status', 'in', SUPPORTED_ORDER_STATUSES)
    .where('currency', '==', 'INR').where('payment.method', '==', 'COD')
    .orderBy('placedAt', 'desc');
}

async function loadCatalog(db) {
  const [activeProducts, categories, brands, variants] = await Promise.all([
    count(db.collection('products').where('status', '==', 'ACTIVE')),
    count(db.collection('categories').where('active', '==', true)),
    count(db.collection('brands').where('active', '==', true)),
    count(db.collectionGroup('variants')),
  ]);
  return { activeProducts, categories, brands, variants };
}

async function loadInventory(db, threshold) {
  const inventory = db.collection('inventory');
  const [total, inStock, lowStock, outOfStock, alertsSnapshot] = await Promise.all([
    count(inventory),
    count(inventory.where('available', '>', threshold)),
    count(inventory.where('available', '>=', 1).where('available', '<=', threshold)),
    count(inventory.where('available', '==', 0)),
    inventory.where('available', '>=', 0).where('available', '<=', threshold)
      .orderBy('available', 'asc').limit(MAX_LIST_ITEMS).get(),
  ]);
  const alerts = alertsSnapshot.docs.flatMap((doc) => {
    const record = doc.data();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(doc.id)
        || typeof record.productId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(record.productId)
        || !Number.isSafeInteger(record.available) || record.available < 0
        || record.available > threshold) return [];
    return [{ variantId: doc.id, productId: record.productId,
      available: record.available }];
  });
  return { total, inStock, lowStock, outOfStock, alerts };
}

async function loadOrders(db, window) {
  const orders = applicableOrders(db);
  const [total, cancelled, recentSnapshot, ...daily] = await Promise.all([
    count(orders),
    count(db.collection('orders').where('schemaVersion', 'in', [1, 2])
      .where('status', '==', 'CANCELLED').where('currency', '==', 'INR')
      .where('payment.method', '==', 'COD').orderBy('placedAt', 'desc')),
    orders.limit(MAX_LIST_ITEMS).get(),
    ...window.dates.map((date) => {
      const start = new Date(`${date}T00:00:00.000Z`);
      const end = new Date(start);
      end.setUTCDate(end.getUTCDate() + 1);
      return count(db.collection('orders').where('schemaVersion', 'in', [1, 2])
        .where('status', 'in', SUPPORTED_ORDER_STATUSES)
        .where('currency', '==', 'INR').where('payment.method', '==', 'COD')
        .where('placedAt', '>=', Timestamp.fromDate(start))
        .where('placedAt', '<', Timestamp.fromDate(end)));
    }),
  ]);
  const recent = recentSnapshot.docs.map((doc) => {
    const order = doc.data();
    const placedAt = order.placedAt?.toDate?.();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(doc.id)
        || !(placedAt instanceof Date) || !Number.isFinite(placedAt.getTime())) {
      throw new Error('Invalid recent order.');
    }
    return { orderId: doc.id, status: order.status,
      placedAt: placedAt.toISOString(),
      totalMinor: Number.isSafeInteger(order.totalMinor) && order.totalMinor >= 0
        ? order.totalMinor : null };
  });
  return { total, cancelled, daily, recent };
}
async function loadRecentOrders(db) {
  const snapshot = await applicableOrders(db).limit(MAX_LIST_ITEMS).get();
  return snapshot.docs.map((doc) => {
    const order = doc.data();
    const placedAt = order.placedAt?.toDate?.();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(doc.id)
        || !(placedAt instanceof Date) || !Number.isFinite(placedAt.getTime()))
      throw new Error('Invalid recent order.');
    return { orderId: doc.id, status: order.status,
      placedAt: placedAt.toISOString(),
      totalMinor: Number.isSafeInteger(order.totalMinor) && order.totalMinor >= 0
        ? order.totalMinor : null };
  });
}

async function loadPromotions(db) {
  const banners = db.collection('banners');
  const [activeBanners, inactiveBanners] = await Promise.all([
    count(banners.where('active', '==', true)),
    count(banners.where('active', '==', false)),
  ]);
  return { activeBanners, inactiveBanners };
}

module.exports = { loadCatalog, loadInventory, loadOrders,
  loadRecentOrders, loadPromotions };
