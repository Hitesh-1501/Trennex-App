const repository = require('./dashboard-repository');
const { utcWindow, inventorySummary, orderSummary } = require('./dashboard-metrics');

async function buildDashboard(db, scopes, options, now, source = repository) {
  const allowed = new Set(scopes);
  const sections = {};
  const window = utcWindow(now, options.days);
  const tasks = [];
  if (allowed.has('catalog')) tasks.push(source.loadCatalog(db).then((data) => {
    sections.catalog = data;
  }));
  if (allowed.has('inventory')) tasks.push(source.loadInventory(db, options.lowStockThreshold)
    .then((data) => {
      sections.inventory = { ...inventorySummary(data, options.lowStockThreshold),
        alerts: data.alerts };
    }));
  if (allowed.has('orders')) tasks.push(source.loadOrders(db, window).then((data) => {
    sections.orders = { ...orderSummary(data, window), recent: data.recent };
  }));
  if (allowed.has('promotions')) tasks.push(source.loadPromotions(db).then((data) => {
    sections.promotions = data;
  }));
  await Promise.all(tasks);
  return { sections, window };
}

module.exports = { buildDashboard };
