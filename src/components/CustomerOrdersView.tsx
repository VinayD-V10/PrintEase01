import React, { useState } from 'react';
import {
  FileText,
  Download,
  Plus,
  ArrowRight,
  RotateCcw,
} from 'lucide-react';
import { Order, User } from '../types/printease';
import { QueueStatusBadge } from './QueueStatusBadge';
import { OrderRating } from './OrderRating';
import { StoredFilesView } from './StoredFilesView';
import { useT } from '../i18n';
import { pickupSlotLabel } from '../utils/pickup';

// Must match the server's UNPAID_CANCEL_HOURS default
const UNPAID_CANCEL_HOURS = 24;

interface Props {
  orders: Order[];
  currentUser?: User | null;
  onSelectOrder: (orderId: string) => void;
  onViewReceipt: (order: Order) => void;
  onNewPrint: () => void;
  onRefreshOrders?: () => void;
  /** Open the payment window for an order that was placed but not paid yet */
  onPayOrder?: (order: Order) => void;
  initialTab?: 'orders' | 'files';
}

export const CustomerOrdersView: React.FC<Props> = ({
  orders,
  onSelectOrder,
  onViewReceipt,
  onNewPrint,
  onPayOrder,
  onRefreshOrders,
  initialTab = 'orders',
}) => {
  const [tab, setTab] = useState<'orders' | 'files'>(initialTab);
  const { t } = useT();
  const handleRepeatPrint = (order: Order) => {
    try {
      const draft = {
        options: order.options,
        customerName: order.customer_name,
        customerEmail: order.customer_email,
        customerPhone: order.customer_phone,
        uploadedFileData: order.file_deleted
          ? null
          : {
              file_id: order.file_id,
              original_name: order.file_name,
              mime_type: order.mime_type,
              file_size: order.file_size,
              page_count: order.options.extra_files?.length
                ? Math.max(1, order.page_count - order.options.extra_files.reduce((sum, f) => sum + f.page_count, 0))
                : order.page_count,
            },
        extraFiles: order.file_deleted
          ? []
          : (order.options.extra_files || []).map((f) => ({
              file_id: f.file_id,
              original_name: f.file_name,
              file_size: f.file_size || 0,
              mime_type: f.mime_type || 'application/octet-stream',
              page_count: f.page_count,
            })),
      };
      localStorage.setItem('printease_order_draft', JSON.stringify(draft));
    } catch (e) {
      console.warn('Could not store repeat draft:', e);
    }
    onNewPrint();
  };

  return (
    <div className="max-w-5xl mx-auto space-y-5 mb-12">
      <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-white border border-slate-200 shadow-sm" role="tablist">
        {(['orders', 'files'] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`py-2.5 rounded-xl text-sm font-bold transition-colors cursor-pointer ${
              tab === id ? 'bg-[#422C09] text-[#FFF5E1]' : 'text-[#5A3C0B] hover:bg-[#FFF5E1]'
            }`}
          >
            {id === 'orders' ? 'My Orders' : 'My Files'}
          </button>
        ))}
      </div>

      {tab === 'files' ? (
        <StoredFilesView onStartPrintNew={onNewPrint} onRefreshOrders={onRefreshOrders} />
      ) : (
        <>
      {/* Header Bar */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <FileText className="w-5 h-5 text-[#C48B28] shrink-0" />
          <h2 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight truncate">
            My Orders
          </h2>
          <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-black bg-[#C48B28]/15 text-[#422C09]">
            {orders.length}
          </span>
        </div>

        <button
          onClick={onNewPrint}
          className="btn-smooth btn-dual-shimmer px-4 py-2 text-[#FFF5E1] text-xs font-bold rounded-xl transition-all shadow-xs flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          <Plus className="w-3.5 h-3.5 text-[#FFF5E1]" />
          <span>Upload Document</span>
        </button>
      </div>

      {orders.length === 0 ? (
        <div className="bg-[#FFF5E1]/90 rounded-3xl border border-[#C48B28]/30 p-8 sm:p-12 text-center shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-[#C48B28]/15 text-[#C48B28] flex items-center justify-center mx-auto mb-3">
            <FileText className="w-7 h-7" />
          </div>
          <h3 className="text-base sm:text-lg font-bold text-[#422C09] mb-4">No Orders Found</h3>
          <button
            onClick={onNewPrint}
            className="btn-smooth btn-dual-shimmer px-6 py-3 text-[#FFF5E1] font-bold text-sm rounded-xl transition-colors cursor-pointer"
          >
            Upload Document
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {orders.map((order) => {
            const isPaid =
              order.payment_status === 'PAID' ||
              Boolean(order.payment_id) ||
              Boolean(order.transaction_reference) ||
              ['PAID', 'RECEIVED', 'PRINTING', 'BINDING', 'READY_FOR_PICKUP', 'COMPLETED'].includes(
                order.order_status
              );
            const effectiveOrderStatus =
              isPaid && order.order_status === 'PENDING_PAYMENT' ? 'PAID' : order.order_status;
            const effectivePaymentStatus = isPaid ? 'PAID' : order.payment_status || 'UNPAID';
            const isReady = effectiveOrderStatus === 'READY_FOR_PICKUP';
            const isCompleted = effectiveOrderStatus === 'COMPLETED';
            const isCancelled = effectiveOrderStatus === 'CANCELLED';
            const awaitingPayment = !isPaid && effectiveOrderStatus === 'PENDING_PAYMENT';
            const cancelAt = new Date(new Date(order.created_at).getTime() + UNPAID_CANCEL_HOURS * 3600_000);

            return (
              <div
                key={order.id}
                className={`bg-white rounded-2xl border p-5 sm:p-6 transition-all hover:shadow-md flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                  isReady
                    ? 'border-emerald-400 bg-emerald-50/20 ring-2 ring-emerald-400/20'
                    : 'border-[#C48B28]/30'
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-base font-black text-[#C48B28]">
                      #{order.order_id}
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-black uppercase tracking-wider ${
                        isCompleted
                          ? 'bg-slate-100 text-slate-700'
                          : isReady
                          ? 'bg-emerald-500 text-white animate-pulse'
                          : effectiveOrderStatus === 'PAID'
                          ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                          : effectiveOrderStatus === 'PRINTING'
                          ? 'bg-[#C48B28] text-[#FFF5E1]'
                          : 'bg-[#C48B28]/20 text-[#422C09]'
                      }`}
                    >
                      {t(`status.${effectiveOrderStatus}`)}
                    </span>
                    <span className="text-xs text-slate-400">
                      • {new Date(order.created_at).toLocaleDateString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </span>
                  </div>

                  {isPaid && !isCompleted && (
                    <QueueStatusBadge orderId={order.order_id} orderStatus={effectiveOrderStatus} compact />
                  )}

                  {awaitingPayment && (
                    <div className="inline-flex flex-wrap items-center gap-2 text-[11px] font-bold text-amber-900 bg-amber-50 border border-amber-200 px-2.5 py-1.5 rounded-lg">
                      <span>
                        Not paid yet. Pay before{' '}
                        {cancelAt.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}{' '}
                        or it will be cancelled.
                      </span>
                      {onPayOrder && (
                        <button
                          type="button"
                          onClick={() => onPayOrder(order)}
                          className="px-3 py-1 rounded-md bg-[#C48B28] hover:bg-[#A9741D] text-[#FFF5E1] cursor-pointer"
                        >
                          Pay now ₹{order.price_breakdown.final_total}
                        </button>
                      )}
                    </div>
                  )}

                  {isCancelled && (
                    <div className="text-[11px] font-bold text-slate-600 bg-slate-100 px-2.5 py-1.5 rounded-lg">
                      {order.status_note || 'This order was cancelled.'} Use "Repeat" to order it again.
                    </div>
                  )}

                  {isPaid && order.options.pickup_slot && order.options.pickup_slot !== 'ASAP' && !isCompleted && (
                    <div className="text-[11px] font-bold text-[#422C09]">
                      Pickup: {pickupSlotLabel(order.options.pickup_slot)}
                    </div>
                  )}

                  {isCompleted && <OrderRating orderId={order.order_id} />}

                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 truncate max-w-full sm:max-w-md">
                      {order.file_name}
                      {order.options.extra_files?.length ? (
                        <span className="text-slate-500 font-semibold"> + {order.options.extra_files.length} more {order.options.extra_files.length === 1 ? 'file' : 'files'}</span>
                      ) : null}
                    </div>

                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>
                        {order.options.page_range
                          ? `Pages ${order.options.page_range}`
                          : `${order.page_count} Pages`}
                        {(order.options.pages_per_sheet || 1) > 1 ? ` (${order.options.pages_per_sheet} per side)` : ''}
                      </span>
                      <span>• {order.options.copies} Copies</span>
                      <span>• {order.options.paper_size} {order.options.color_type === 'MIXED' ? `Color P${order.options.custom_color_pages || 'Mixed'}` : order.options.color_type}</span>
                      <span>• {order.options.binding_type === 'STAPLE' ? 'Glass Sheet Binding' : order.options.binding_type === 'SPIRAL' ? 'Spiral Binding' : 'No Binding'}</span>
                      <span className="font-bold text-slate-800">
                        Total: ₹{order.price_breakdown.final_total}{' '}
                        <span className={isPaid ? 'text-emerald-700' : 'text-amber-700'}>
                          ({effectivePaymentStatus}{isPaid ? ' ✓' : ''})
                        </span>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 md:pt-0 border-t md:border-t-0 border-slate-100 shrink-0">
                  <button
                    onClick={() => handleRepeatPrint(order)}
                    className="p-2.5 sm:px-3 text-xs font-bold text-[#422C09] hover:text-[#C48B28] bg-white hover:bg-[#FFF5E1] border border-[#C48B28]/40 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer shadow-2xs"
                    title="Repeat print"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-[#C48B28]" />
                    <span>Repeat</span>
                  </button>

                  <button
                    onClick={() => onViewReceipt(order)}
                    className="p-2.5 sm:px-3 text-xs font-bold text-[#422C09] hover:text-[#C48B28] bg-[#FFF5E1] hover:bg-[#FDF6E8] border border-[#C48B28]/40 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer"
                    title="View Receipt"
                  >
                    <Download className="w-4 h-4 text-[#C48B28]" />
                    <span>Receipt</span>
                  </button>

                  <button
                    onClick={() => onSelectOrder(order.order_id)}
                    className={`px-4 py-2.5 text-xs font-bold rounded-xl transition-all flex items-center gap-1.5 cursor-pointer shadow-xs ${
                      isReady
                        ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                        : 'bg-[#C48B28] hover:bg-[#A9741D] text-[#FFF5E1]'
                    }`}
                  >
                    <span>Track</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
        </>
      )}
    </div>
  );
};
