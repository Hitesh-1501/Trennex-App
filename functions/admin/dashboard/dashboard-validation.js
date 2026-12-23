const DEFAULT_LOW_STOCK_THRESHOLD = 5;
const MAX_LIST_ITEMS = 10;
const SUPPORTED_ORDER_STATUSES = Object.freeze([
  'CONFIRMED', 'PACKED', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY',
  'DELIVERY_EXCEPTION', 'DELIVERED', 'CANCELLED',
]);

function parseDashboardRequest(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)
      || Object.keys(data).some((key) => !['days', 'lowStockThreshold'].includes(key))) {
    return null;
  }
  const days = data.days === undefined ? 7 : data.days;
  const lowStockThreshold = data.lowStockThreshold === undefined
    ? DEFAULT_LOW_STOCK_THRESHOLD : data.lowStockThreshold;
  if (![7, 30].includes(days) || !Number.isSafeInteger(lowStockThreshold)
      || lowStockThreshold < 1 || lowStockThreshold > 20) return null;
  return { days, lowStockThreshold };
}

module.exports = { DEFAULT_LOW_STOCK_THRESHOLD, MAX_LIST_ITEMS,
  SUPPORTED_ORDER_STATUSES, parseDashboardRequest };
