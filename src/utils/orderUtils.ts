import { DashboardStats, Order, OrderStatus } from '../types/printease';

export const ORDER_RETENTION_DAYS = 7;
export const ORDER_RETENTION_MS = ORDER_RETENTION_DAYS * 24 * 60 * 60 * 1000;

const PAID_ORDER_STATUSES = new Set<OrderStatus>([
  'PAID',
  'RECEIVED',
  'PRINTING',
  'BINDING',
  'READY_FOR_PICKUP',
  'COMPLETED',
]);

export function isOrderPaid(order?: Partial<Order> | null): boolean {
  if (!order) return false;
  // The payment status from the server is the truth: printing an order does not make it paid
  if (order.payment_status) return order.payment_status === 'PAID';
  // Very old records without a payment status
  if (order.payment_id || order.transaction_reference) return true;
  if (order.order_status && PAID_ORDER_STATUSES.has(order.order_status)) return true;
  return false;
}

export function getOrderTotal(order?: Partial<Order> | null): number {
  const raw = order?.price_breakdown?.final_total;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export function isOrderExpired(order?: { created_at?: string } | null, nowMs: number = Date.now()): boolean {
  if (!order?.created_at) return false;
  const createdMs = new Date(order.created_at).getTime();
  if (!Number.isFinite(createdMs)) return false;
  return nowMs - createdMs >= ORDER_RETENTION_MS;
}

export function pruneExpiredOrders(orders: Order[], nowMs: number = Date.now()): Order[] {
  return orders.filter((order) => !isOrderExpired(order, nowMs));
}

export function getOrderRetentionDaysLeft(order?: { created_at?: string } | null, nowMs: number = Date.now()): number {
  if (!order?.created_at) return ORDER_RETENTION_DAYS;
  const createdMs = new Date(order.created_at).getTime();
  if (!Number.isFinite(createdMs)) return ORDER_RETENTION_DAYS;
  const expiresMs = createdMs + ORDER_RETENTION_MS;
  const msLeft = expiresMs - nowMs;
  if (msLeft <= 0) return 0;
  return Math.max(1, Math.ceil(msLeft / (24 * 60 * 60 * 1000)));
}

export function isSameLocalDay(dateIso?: string, referenceMs: number = Date.now()): boolean {
  if (!dateIso) return false;
  const d = new Date(dateIso);
  if (Number.isNaN(d.getTime())) return false;
  const ref = new Date(referenceMs);
  return (
    d.getFullYear() === ref.getFullYear() &&
    d.getMonth() === ref.getMonth() &&
    d.getDate() === ref.getDate()
  );
}

export function computeOwnerDashboardStats(orders: Order[], nowMs: number = Date.now()): DashboardStats {
  const activeOrders = pruneExpiredOrders(orders, nowMs);
  const paidOrders = activeOrders.filter((o) => isOrderPaid(o));

  const todayOrders = activeOrders.filter((o) => isSameLocalDay(o.created_at, nowMs));
  const todayPaidOrders = paidOrders.filter((o) => isSameLocalDay(o.created_at, nowMs));

  const sevenDaysAgo = nowMs - ORDER_RETENTION_MS;
  const thirtyDaysAgo = nowMs - 30 * 24 * 60 * 60 * 1000;

  const weeklyPaidOrders = paidOrders.filter((o) => {
    const t = new Date(o.created_at).getTime();
    return Number.isFinite(t) && t >= sevenDaysAgo;
  });

  const monthlyPaidOrders = paidOrders.filter((o) => {
    const t = new Date(o.created_at).getTime();
    return Number.isFinite(t) && t >= thirtyDaysAgo;
  });

  const walletPaidOrders = paidOrders.filter((o) =>
    String(o.payment_method || '').toLowerCase().includes('wallet')
  );
  const onlinePaidOrders = paidOrders.filter(
    (o) => !String(o.payment_method || '').toLowerCase().includes('wallet')
  );
  const refundedOrders = activeOrders.filter((o) => o.payment_status === 'REFUNDED');

  const sumTotal = (list: Order[]) =>
    Math.round(list.reduce((sum, o) => sum + getOrderTotal(o), 0) * 100) / 100;

  const totalPaidRevenue = sumTotal(paidOrders);
  const todayRevenue = sumTotal(todayPaidOrders);
  const weeklyRevenue = sumTotal(weeklyPaidOrders);
  const monthlyRevenue = sumTotal(monthlyPaidOrders);

  return {
    total_orders: activeOrders.length,
    today_orders: todayOrders.length,
    paid_orders: paidOrders.filter(
      (o) => o.order_status === 'PAID' || o.order_status === 'RECEIVED' || o.order_status === 'PENDING_PAYMENT'
    ).length,
    printing_orders: activeOrders.filter(
      (o) => o.order_status === 'PRINTING' || o.order_status === 'BINDING'
    ).length,
    ready_orders: activeOrders.filter((o) => o.order_status === 'READY_FOR_PICKUP').length,
    completed_orders: activeOrders.filter((o) => o.order_status === 'COMPLETED').length,
    pending_orders: activeOrders.filter(
      (o) => o.order_status !== 'COMPLETED' && o.order_status !== 'CANCELLED'
    ).length,
    total_customers: new Set(
      activeOrders.map((o) => o.customer_email || o.customer_phone || o.customer_name).filter(Boolean)
    ).size,
    today_revenue: todayRevenue,
    weekly_revenue: weeklyRevenue || totalPaidRevenue,
    monthly_revenue: monthlyRevenue || totalPaidRevenue,
    online_payments_revenue: sumTotal(onlinePaidOrders),
    online_payments_count: onlinePaidOrders.length,
    wallet_payments_revenue: sumTotal(walletPaidOrders),
    wallet_payments_count: walletPaidOrders.length,
    refunds_amount: sumTotal(refundedOrders),
    bw_count: activeOrders.filter((o) => o.options?.color_type === 'BW').length,
    color_count: activeOrders.filter(
      (o) => o.options?.color_type === 'COLOR' || o.options?.color_type === 'MIXED'
    ).length,
    pickup_count: activeOrders.filter((o) => o.options?.collection_type !== 'DELIVERY').length,
    delivery_count: activeOrders.filter((o) => o.options?.collection_type === 'DELIVERY').length,
  };
}
