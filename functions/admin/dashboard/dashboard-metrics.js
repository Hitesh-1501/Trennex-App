const { SUPPORTED_ORDER_STATUSES } = require('./dashboard-validation');

function utcWindow(now, days) {
  const end = new Date(now);
  if (!Number.isFinite(end.getTime())) throw new Error('Invalid dashboard clock.');
  end.setUTCHours(0, 0, 0, 0);
  end.setUTCDate(end.getUTCDate() + 1);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - days);
  const dates = Array.from({ length: days }, (_, index) => {
    const date = new Date(start);
    date.setUTCDate(date.getUTCDate() + index);
    return date.toISOString().slice(0, 10);
  });
  return { start, end, dates };
}

function nonnegativeCount(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid aggregate count.');
  return value;
}

function safeMoney(value, matchedCount) {
  return Number.isSafeInteger(value) && value >= 0 && matchedCount >= 0
    ? { available: true, minor: value, currency: 'INR' }
    : { available: false, reason: 'INVALID_ORDER_VALUE' };
}

function inventorySummary(raw, threshold) {
  const totalTrackedVariants = nonnegativeCount(raw.total);
  const inStockCount = nonnegativeCount(raw.inStock);
  const lowStockCount = nonnegativeCount(raw.lowStock);
  const outOfStockCount = nonnegativeCount(raw.outOfStock);
  const classified = inStockCount + lowStockCount + outOfStockCount;
  if (classified > totalTrackedVariants) throw new Error('Inconsistent inventory aggregates.');
  return { lowStockThreshold: threshold, totalTrackedVariants, inStockCount,
    lowStockCount, outOfStockCount, unclassifiedCount: totalTrackedVariants - classified };
}

function orderSummary(raw, window) {
  const totalApplicableOrders = nonnegativeCount(raw.total);
  const activity = window.dates.map((date, index) => ({
    date, count: nonnegativeCount(raw.daily[index]),
  }));
  const totalInWindow = activity.reduce((sum, day) => sum + day.count, 0);
  if (totalInWindow > totalApplicableOrders) throw new Error('Inconsistent order aggregates.');
  const value = raw.valueCount === totalApplicableOrders
    ? safeMoney(raw.valueMinor, raw.valueCount)
    : { available: false, reason: 'INCOMPLETE_ORDER_VALUE' };
  return {
    totalApplicableOrders,
    countsByStatus: Object.fromEntries(SUPPORTED_ORDER_STATUSES.map((status) =>
      [status, status === 'CONFIRMED' ? totalApplicableOrders : 0])),
    activity,
    applicableOrderValue: value,
    collectedPaymentValue: { available: false, reason: 'NO_SETTLEMENT_LEDGER' },
  };
}

module.exports = { utcWindow, nonnegativeCount, inventorySummary, orderSummary };
