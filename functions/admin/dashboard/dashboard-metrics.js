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
  const totalPlacedOrders = nonnegativeCount(raw.total);
  const cancelledOrders = nonnegativeCount(raw.cancelled);
  if (cancelledOrders > totalPlacedOrders) throw new Error('Inconsistent order aggregates.');
  const activity = window.dates.map((date, index) => ({
    date, count: nonnegativeCount(raw.daily[index]),
  }));
  const totalInWindow = activity.reduce((sum, day) => sum + day.count, 0);
  if (!Number.isSafeInteger(totalInWindow) || totalInWindow > totalPlacedOrders)
    throw new Error('Inconsistent order aggregates.');
  // Indexed counts cannot prove every historical order's pricing arithmetic.
  const value = totalPlacedOrders === 0
    ? { available: true, minor: 0, currency: 'INR' }
    : { available: false, reason: 'UNVERIFIED_ORDER_INTEGRITY' };
  return {
    totalPlacedOrders, cancelledOrders,
    nonCancelledOrders: totalPlacedOrders - cancelledOrders,
    cohortIntegrity: 'QUERY_MATCHED_UNVERIFIED',
    activity,
    placedOrderValue: value,
    nonCancelledOrderValue: value,
    collectedPaymentValue: { available: false, reason: 'NO_SETTLEMENT_LEDGER' },
  };
}

module.exports = { utcWindow, nonnegativeCount, inventorySummary, orderSummary };
