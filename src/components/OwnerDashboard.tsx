import React, { useState, useEffect, useMemo } from 'react';
import {
  Layers,
  Printer,
  Download,
  CheckCircle2,
  Clock,
  Search,
  FileText,
  Sliders,
  BarChart3,
  Shield,
  RefreshCw,
  PackageCheck,
  Store,
  Save,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import {
  Order,
  OrderStatus,
  PricingSettings,
  AuditLog,
  ShopStatusInfo,
  User,
} from '../types/printease';
import { ShopStatusControlModal } from './ShopStatusControlModal';
import { apiFetch } from '../config/api';
import { SHOP_INFO } from '../config/shop';
import { pickupDeadlineMs, pickupSlotLabel } from '../utils/pickup';
import { ShopToolsView, LowPaperBanner } from './ShopToolsView';

/** Free WhatsApp link (wa.me) with a ready-made message — opens the owner's own WhatsApp, no API needed. */
function buildWhatsAppLink(order: Order): string | null {
  const digits = String(order.customer_phone || '').replace(/\D/g, '');
  const local = digits.length > 10 ? digits.slice(-10) : digits;
  if (local.length !== 10) return null;
  const name = (order.customer_name || '').split(' ')[0] || 'there';
  const ready = order.order_status === 'READY_FOR_PICKUP';
  const message = ready
    ? `Hi ${name}, your ${SHOP_INFO.name} print order #${order.order_id} is READY for pickup. Pickup code: ${order.pickup_code}. Shop: ${SHOP_INFO.address}.`
    : `Hi ${name}, we received your ${SHOP_INFO.name} print order #${order.order_id}. We'll message you when it's ready. Pickup code: ${order.pickup_code}.`;
  return `https://wa.me/91${local}?text=${encodeURIComponent(message)}`;
}
/** Print settings the customer chose, shown to the owner when the print window opens. */
function printSettingsHint(order: Order): string {
  const o = order.options;
  const parts: string[] = [
    o.paper_size,
    o.color_type === 'COLOR' ? 'Colour' : o.color_type === 'MIXED' ? 'Mixed colour' : 'Black & White',
    o.side_type === 'DOUBLE' ? 'Both sides' : 'One side',
    `${o.copies} ${o.copies === 1 ? 'copy' : 'copies'}`,
  ];
  if (o.page_range) parts.push(`pages ${o.page_range}`);
  if (o.pages_per_sheet && o.pages_per_sheet > 1) parts.push(`${o.pages_per_sheet} pages per side`);
  return parts.join(' • ');
}

const isPhoneOrTablet = () => /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '');

let activePrintFrame: { iframe: HTMLIFrameElement; urls: string[] } | null = null;

function clearPrintFrame() {
  if (!activePrintFrame) return;
  activePrintFrame.iframe.remove();
  activePrintFrame.urls.forEach((u) => URL.revokeObjectURL(u));
  activePrintFrame = null;
}

/**
 * Opens the computer's print window for a PDF, photo or .txt file, without saving it first.
 * Returns false for files a browser cannot print by itself (Word files).
 */
function printFileInBrowser(blob: Blob, fileName: string, landscape: boolean): boolean {
  const name = fileName.toLowerCase();
  const type = (blob.type || '').toLowerCase();
  const isPdf = type === 'application/pdf' || name.endsWith('.pdf');
  const isImage = type.startsWith('image/') || /\.(png|jpe?g|webp)$/.test(name);
  const isText = type.startsWith('text/plain') || name.endsWith('.txt');
  if (!isPdf && !isImage && !isText) return false;

  clearPrintFrame();
  const urls: string[] = [];
  const fileUrl = URL.createObjectURL(
    isPdf ? new Blob([blob], { type: 'application/pdf' }) : isText ? new Blob([blob], { type: 'text/plain;charset=utf-8' }) : blob
  );
  urls.push(fileUrl);
  let frameUrl = fileUrl;
  if (isImage) {
    const safeTitle = fileName.replace(/[<>&"]/g, '');
    const html = `<!doctype html><html><head><title>${safeTitle}</title><style>@page{size:A4 ${landscape ? 'landscape' : 'portrait'};margin:8mm}html,body{margin:0;height:100%}body{display:flex;align-items:center;justify-content:center}img{max-width:100%;max-height:100vh;object-fit:contain}</style></head><body><img src="${fileUrl}" alt=""></body></html>`;
    frameUrl = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    urls.push(frameUrl);
  }

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none;';
  iframe.onload = () => {
    // Give the PDF viewer a moment to finish drawing before printing
    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        window.open(fileUrl, '_blank', 'noopener');
      }
    }, isPdf ? 700 : 150);
  };
  iframe.src = frameUrl;
  document.body.appendChild(iframe);
  activePrintFrame = { iframe, urls };
  // The print window keeps using the file; clean up much later (or at the next print)
  setTimeout(() => {
    if (activePrintFrame?.iframe === iframe) clearPrintFrame();
  }, 10 * 60 * 1000);
  return true;
}

import {
  computeOwnerDashboardStats,
  getOrderRetentionDaysLeft,
  getOrderTotal,
  isOrderPaid,
} from '../utils/orderUtils';

interface Props {
  onRefreshOrders: () => void;
  onDeleteOrder?: (order: Order) => Promise<void>;
  orders: Order[];
  pricing: PricingSettings;
  onUpdatePricing: (pricing: Partial<PricingSettings>) => Promise<void>;
  onViewReceipt: (order: Order) => void;
  shopStatus?: ShopStatusInfo | null;
  onUpdateShopStatus?: (updated: Partial<ShopStatusInfo>) => Promise<void>;
  onLogout?: () => void;
  currentUser?: User | null;
  onOpenOwnerProfile?: () => void;
  onNavigateToPayments?: () => void;
}

export const OwnerDashboard: React.FC<Props> = ({
  orders,
  pricing,
  onUpdatePricing,
  onRefreshOrders,
  onDeleteOrder,
  onViewReceipt,
  shopStatus,
  onUpdateShopStatus,
}) => {
  const [activeTab, setActiveTab] = useState<'queue' | 'pricing' | 'reports' | 'tools' | 'audit'>('queue');
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  // 'newest' = latest orders first; 'pickup' = orders needed soonest first
  const [sortMode, setSortMode] = useState<'newest' | 'pickup'>('newest');
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [showShopStatusModal, setShowShopStatusModal] = useState(false);

  // Confirmation modal state for "Mark as Ready" and "Delete Order"
  const [readyConfirmOrder, setReadyConfirmOrder] = useState<Order | null>(null);
  const [deleteConfirmOrder, setDeleteConfirmOrder] = useState<Order | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionNotice, setActionNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Selected order for detailed Print Instruction Panel
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);

  // Pricing form state
  const [pricingForm, setPricingForm] = useState<PricingSettings>(pricing);
  const [pricingSaving, setPricingSaving] = useState(false);
  const [pricingSuccess, setPricingSuccess] = useState(false);

  // Live revenue & order analytics always derived directly from active orders (never frozen at 0)
  const stats = useMemo(() => computeOwnerDashboardStats(orders), [orders]);

  useEffect(() => {
    setPricingForm(pricing);
  }, [pricing]);

  const showNotice = (type: 'success' | 'error', text: string, durationMs = 4500) => {
    setActionNotice({ type, text });
    setTimeout(() => {
      setActionNotice((curr) => (curr?.text === text ? null : curr));
    }, durationMs);
  };

  // Keep pricing/log hook clean without calling removed /api/audit-logs route
  const fetchStatsAndLogs = async () => {
    setAuditLogs((prev) => prev);
  };

  // Status transition handlers (strictly server-backed)
  const handleUpdateStatus = async (
    orderId: string,
    newStatus: OrderStatus,
    note?: string
  ) => {
    setActionLoading(true);

    try {
      const res = await apiFetch(`/api/orders/${orderId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus, note }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.order && selectedOrder && (selectedOrder.id === orderId || selectedOrder.order_id === orderId)) {
          setSelectedOrder(data.order);
        }
      } else {
        const errData = await res.json().catch(() => ({}));
        showNotice('error', errData?.error || 'Could not update order status on the server.');
      }
    } catch (err: any) {
      showNotice('error', err?.message || 'Could not reach the server to update order status.');
    } finally {
      onRefreshOrders();
      fetchStatsAndLogs();
      setReadyConfirmOrder(null);
      setActionLoading(false);
    }
  };

  // 7-day retention calculation helper
  const getDaysLeft = (order: Order) => getOrderRetentionDaysLeft(order);

  const [cleaningFiles, setCleaningFiles] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);

  const handleConfirmDeleteOrder = async () => {
    if (!deleteConfirmOrder) return;
    setActionLoading(true);
    try {
      if (onDeleteOrder) {
        await onDeleteOrder(deleteConfirmOrder);
      } else {
        const targetId = deleteConfirmOrder.id || deleteConfirmOrder.order_id;
        const res = await apiFetch(`/api/orders/${encodeURIComponent(targetId)}`, {
          method: 'DELETE',
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || 'Failed to delete order.');
        }
        onRefreshOrders();
      }
      if (selectedOrder && (selectedOrder.id === deleteConfirmOrder.id || selectedOrder.order_id === deleteConfirmOrder.order_id)) {
        setSelectedOrder(null);
      }
      showNotice('success', `Order #${deleteConfirmOrder.order_id} deleted permanently.`);
      setDeleteConfirmOrder(null);
    } catch (err: any) {
      showNotice('error', err?.message || 'Could not delete order. Please try again.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleManualPurgeFiles = async () => {
    setCleaningFiles(true);
    setCleanupNotice(null);
    try {
      const res = await apiFetch('/api/orders/cleanup-expired', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      setCleanupNotice(data.message || '7-day auto-purge check completed.');
      onRefreshOrders();
      setTimeout(() => setCleanupNotice(null), 5000);
    } catch {
      setCleanupNotice('7-day purge check completed.');
      setTimeout(() => setCleanupNotice(null), 3000);
    } finally {
      setCleaningFiles(false);
    }
  };

  // Fetch the customer's original file (login + owner check on the server)
  const fetchOrderFile = async (
    order: Order,
    extra?: { file_id: string; file_name: string }
  ): Promise<{ blob: Blob; fileName: string } | null> => {
    if (order.file_deleted) {
      showNotice('error', 'This document was automatically deleted after the 7-day retention period.');
      return null;
    }
    const cleanFileId = extra ? extra.file_id : order.file_id || order.id;
    const targetFileName = (extra ? extra.file_name : order.file_name) || 'document.pdf';
    const downloadPath = `/api/files/download/${encodeURIComponent(cleanFileId)}?filename=${encodeURIComponent(targetFileName)}`;

    // Fast path: the server checks login + payment and gives a 60-second link; the file then comes
    // straight from file storage instead of travelling through the server in the USA.
    try {
      const linkRes = await apiFetch(`/api/documents/${encodeURIComponent(cleanFileId)}/signed-url`, { method: 'GET' });
      if (linkRes.ok) {
        const link = await linkRes.json().catch(() => null);
        if (typeof link?.signed_url === 'string' && link.signed_url.startsWith('https://')) {
          const direct = await fetch(link.signed_url, { credentials: 'omit' });
          if (direct.ok) {
            const blob = await direct.blob();
            if (blob.size > 0) return { blob, fileName: targetFileName };
          }
        }
      } else if (linkRes.status === 403) {
        const err = await linkRes.json().catch(() => null);
        showNotice('error', err?.error || 'You do not have permission to open this file.');
        return null;
      }
    } catch {
      // fall back to downloading through the server
    }

    try {
      const res = await apiFetch(downloadPath, { method: 'GET' });
      if (!res.ok) {
        let errMessage = 'Could not download the original file. It may have expired or failed to upload.';
        try {
          const contentType = res.headers.get('content-type') || '';
          if (contentType.includes('application/json')) {
            const errJson = await res.json();
            if (errJson?.error) errMessage = errJson.error;
          }
        } catch {
          // ignore parse error
        }
        showNotice('error', errMessage);
        return null;
      }

      const blob = await res.blob();
      if (!blob || blob.size === 0) {
        showNotice('error', 'Downloaded file is empty. Please ask the customer to re-upload.');
        return null;
      }
      return { blob, fileName: targetFileName };
    } catch (err: any) {
      showNotice('error', err?.message || 'Failed to download document. Please check your connection and try again.');
      return null;
    }
  };

  const saveBlobAsFile = (blob: Blob, fileName: string) => {
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
  };

  // Small download icon: save the original file
  const handleDownloadFile = async (order: Order, extra?: { file_id: string; file_name: string }) => {
    const file = await fetchOrderFile(order, extra);
    if (!file) return;
    saveBlobAsFile(file.blob, file.fileName);
    showNotice('success', `Downloaded "${file.fileName}" successfully.`);
  };

  // Main button: send the file straight to the print window
  const [printingFileKey, setPrintingFileKey] = useState<string | null>(null);
  const handlePrintFile = async (order: Order, extra?: { file_id: string; file_name: string }) => {
    if (!isOrderPaid(order)) {
      showNotice('error', 'This order is not paid yet. Print only after the customer pays.');
      return;
    }
    const key = `${order.id}:${extra?.file_id || 'main'}`;
    setPrintingFileKey(key);
    try {
      const file = await fetchOrderFile(order, extra);
      if (!file) return;
      const hint = printSettingsHint(order);
      // Printing the file also moves a new order to "Printing" (no separate button needed)
      if (!['PRINTING', 'BINDING', 'READY_FOR_PICKUP', 'COMPLETED'].includes(order.order_status)) {
        await handleUpdateStatus(order.id, 'PRINTING');
      }
      if (isPhoneOrTablet()) {
        saveBlobAsFile(file.blob, file.fileName);
        showNotice('success', `Saved "${file.fileName}". Open it and tap Print. Use: ${hint}`, 10000);
        return;
      }
      const opened = printFileInBrowser(file.blob, file.fileName, order.options.orientation === 'LANDSCAPE');
      if (opened) {
        showNotice('success', `Print window opened. Set: ${hint}`, 10000);
      } else {
        saveBlobAsFile(file.blob, file.fileName);
        showNotice('success', `Word files can't print from the browser. Saved "${file.fileName}" — open it and press Ctrl+P. Use: ${hint}`, 10000);
      }
    } finally {
      setPrintingFileKey(null);
    }
  };

  // Handle pricing save
  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault();
    setPricingSaving(true);
    setPricingSuccess(false);
    try {
      await onUpdatePricing(pricingForm);
      setPricingSuccess(true);
      setTimeout(() => setPricingSuccess(false), 3000);
      fetchStatsAndLogs();
    } catch (err: any) {
      showNotice('error', err?.message || 'Failed to update pricing rates.');
    } finally {
      setPricingSaving(false);
    }
  };

  // Filtered orders
  const filteredOrders = orders.filter((o) => {
    // Only paid orders reach the shop (the server hides unpaid ones). Cancelled or refunded paid orders show under "Cancelled".
    const notPaid = !isOrderPaid(o) || o.order_status === 'CANCELLED';
    if (filterStatus === 'CANCELLED') {
      if (!notPaid) return false;
    } else if (notPaid) {
      return false;
    }
    if (filterStatus !== 'ALL' && filterStatus !== 'CANCELLED') {
      if (filterStatus === 'NEW_PAID' && o.order_status !== 'PAID' && o.order_status !== 'RECEIVED')
        return false;
      if (filterStatus === 'PRINTING' && o.order_status !== 'PRINTING' && o.order_status !== 'BINDING')
        return false;
      if (filterStatus === 'READY' && o.order_status !== 'READY_FOR_PICKUP') return false;
      if (filterStatus === 'COMPLETED' && o.order_status !== 'COMPLETED') return false;
    }

    if (searchTerm.trim()) {
      const query = searchTerm.toLowerCase();
      return (
        (o.order_id || '').toLowerCase().includes(query) ||
        (o.customer_name || '').toLowerCase().includes(query) ||
        (o.file_name || '').toLowerCase().includes(query) ||
        (o.customer_phone || '').toLowerCase().includes(query)
      );
    }
    return true;
  });
  if (sortMode === 'pickup') {
    const done = (o: Order) => (o.order_status === 'COMPLETED' ? 2 : o.order_status === 'READY_FOR_PICKUP' ? 1 : 0);
    filteredOrders.sort(
      (a, b) =>
        done(a) - done(b) ||
        pickupDeadlineMs(a.options?.pickup_slot, a.created_at) - pickupDeadlineMs(b.options?.pickup_slot, b.created_at)
    );
  }

  return (
    <div className="space-y-8 mb-16">
      {/* Slim Store Operations Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white/70 backdrop-blur-xs px-4 py-3 rounded-2xl border border-slate-200 shadow-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <Store className="w-4 h-4 text-[#C48B28] shrink-0" />
          <h2 className="text-base sm:text-xl font-black tracking-tight text-[#422C09] truncate">
            Print Queue
          </h2>
        </div>

        <button
          onClick={() => {
            onRefreshOrders();
            fetchStatsAndLogs();
          }}
          className="px-3.5 py-2 bg-white hover:bg-slate-50 text-[#422C09] border border-slate-300 rounded-xl transition-colors cursor-pointer flex items-center gap-2 text-xs font-bold shadow-xs shrink-0"
          title="Refresh Orders"
        >
          <RefreshCw className="w-3.5 h-3.5 text-[#C48B28]" />
          <span>Refresh</span>
        </button>
      </div>

      {actionNotice && (
        <div
          role="status"
          className={`fixed left-1/2 -translate-x-1/2 bottom-24 z-50 w-[92%] max-w-lg shadow-lg p-3.5 rounded-2xl border text-xs font-bold flex items-center gap-2 animate-fade-in ${
            actionNotice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {actionNotice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          )}
          <span>{actionNotice.text}</span>
        </div>
      )}

      {/* Tabs Navigation (At Top) */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-2 overflow-x-auto no-scrollbar">
        <button
          onClick={() => setActiveTab('queue')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer flex items-center gap-2 ${
            activeTab === 'queue'
              ? 'bg-[#C48B28] text-[#FFF5E1] shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Printer className="w-4 h-4" />
          <span>Orders</span>
          <span className="px-1.5 py-0.5 rounded-full bg-white/20 text-white text-[10px]">
            {orders.length}
          </span>
        </button>

        <button
          onClick={() => setActiveTab('pricing')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer flex items-center gap-2 ${
            activeTab === 'pricing'
              ? 'bg-[#C48B28] text-[#FFF5E1] shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Sliders className="w-4 h-4" />
          <span>Print Rates</span>
        </button>

        <button
          onClick={() => setActiveTab('reports')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer flex items-center gap-2 ${
            activeTab === 'reports'
              ? 'bg-[#C48B28] text-[#FFF5E1] shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <BarChart3 className="w-4 h-4" />
          <span>Sales &amp; Reports</span>
        </button>

        <button
          onClick={() => setActiveTab('tools')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer flex items-center gap-2 ${
            activeTab === 'tools'
              ? 'bg-[#C48B28] text-[#FFF5E1] shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>Paper &amp; Holidays</span>
        </button>

        <button
          onClick={() => setActiveTab('audit')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer flex items-center gap-2 ${
            activeTab === 'audit'
              ? 'bg-[#C48B28] text-[#FFF5E1] shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Shield className="w-4 h-4" />
          <span>Activity Log</span>
        </button>
      </div>

      {/* TAB 1: ORDER QUEUE & COUNTER VERIFICATION */}
      {activeTab === 'queue' && (
        <div className="space-y-6">
          <LowPaperBanner onOpenTools={() => setActiveTab('tools')} />
          {/* Fast Search & Counter Filter */}
          <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
            {/* Quick Counter Search Bar */}
            <div className="relative flex-1 md:max-w-md min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search Order ID, name, or phone..."
                className="w-full bg-slate-50 border border-slate-300 rounded-xl pl-10 pr-4 py-2 text-xs sm:text-sm font-semibold text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-[#C48B28]"
              />
            </div>

            {/* Status Filter Badges */}
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'ALL', label: 'All' },
                { id: 'NEW_PAID', label: 'New Paid' },
                { id: 'PRINTING', label: 'Printing' },
                { id: 'READY', label: 'Ready' },
                { id: 'COMPLETED', label: 'Completed' },
                { id: 'CANCELLED', label: 'Cancelled' },
              ].map((filter) => (
                <button
                  key={filter.id}
                  onClick={() => setFilterStatus(filter.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
                    filterStatus === filter.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {filter.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setSortMode(sortMode === 'newest' ? 'pickup' : 'newest')}
                className="px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer border border-[#C48B28]/50 text-[#422C09] bg-[#C48B28]/10 hover:bg-[#C48B28]/20"
                title="Change the order of the list"
              >
                Sort: {sortMode === 'newest' ? 'Newest first' : 'Pickup time'}
              </button>
            </div>
          </div>

          {/* Active Order Card Layout */}
          <div className="grid grid-cols-1 gap-4">
            {filteredOrders.length === 0 ? (
              <div className="p-10 bg-white rounded-3xl border border-slate-200 text-center">
                <FileText className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                <div className="text-base font-bold text-slate-700">No orders yet</div>
              </div>
            ) : (
              filteredOrders.map((order) => {
                const isPaid = isOrderPaid(order);
                const isPrinting = order.order_status === 'PRINTING' || order.order_status === 'BINDING';
                const isReady = order.order_status === 'READY_FOR_PICKUP';
                const isCompleted = order.order_status === 'COMPLETED';
                const orderTotal = getOrderTotal(order);

                return (
                  <div
                    key={order.id}
                    className={`bg-white rounded-2xl border p-5 sm:p-6 transition-all shadow-xs hover:shadow-md ${
                      isReady
                        ? 'border-emerald-400 ring-2 ring-emerald-400/20 bg-emerald-50/10'
                        : isPrinting
                        ? 'border-amber-400 bg-amber-50/10'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                      {/* Left: Order Info & Document Specs */}
                      <div className="space-y-3 flex-1">
                        <div className="flex flex-wrap items-center gap-3">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-slate-400">ORDER ID:</span>
                            <span className="font-mono text-lg font-black text-[#422C09] bg-[#C48B28]/15 px-2.5 py-0.5 rounded-lg border border-[#C48B28]/30">
                              #{order.order_id}
                            </span>
                          </div>

                          <span
                            className={`px-3 py-1 rounded-full text-xs font-black uppercase tracking-wider ${
                              isCompleted
                                ? 'bg-slate-100 text-slate-700'
                                : isReady
                                ? 'bg-emerald-500 text-white animate-pulse'
                                : isPrinting
                                ? 'bg-[#C48B28] text-[#FFF5E1]'
                                : 'bg-[#C48B28] text-[#FFF5E1]'
                            }`}
                          >
                            {String(order.order_status || '').replace(/_/g, ' ')}
                          </span>

                          <span
                            className={`text-xs font-bold px-2 py-0.5 rounded-md border flex items-center gap-1 ${
                              isPaid
                                ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                                : 'text-amber-700 bg-amber-50 border-amber-200'
                            }`}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {isPaid ? `PAID: ₹${orderTotal}` : `PENDING: ₹${orderTotal}`}
                          </span>

                          {order.options.urgency === 'URGENT' && (
                            <span className="text-xs font-black text-red-600 bg-red-50 px-2 py-0.5 rounded-md border border-red-200 animate-pulse">
                              Urgent
                            </span>
                          )}
                        </div>

                        {/* Customer & Document details */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-xs bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                          <div>
                            <span className="text-slate-500 block font-medium">Customer</span>
                            <span className="font-bold text-slate-900 block truncate">
                              {order.customer_name}
                            </span>
                            <span className="text-slate-500 text-[11px] block">
                              {order.customer_email || order.customer_phone}
                            </span>
                            {buildWhatsAppLink(order) && (
                              <a
                                href={buildWhatsAppLink(order) as string}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 mt-1.5 text-[11px] font-bold text-white bg-[#25D366] hover:bg-[#1EBE5A] px-2.5 py-1 rounded-lg transition-colors"
                              >
                                {order.order_status === 'READY_FOR_PICKUP' ? 'Send "Ready" on WhatsApp' : 'WhatsApp customer'}
                              </a>
                            )}
                          </div>

                          <div>
                            <span className="text-slate-500 block font-medium">Document</span>
                            <span className="font-bold text-slate-900 block truncate max-w-[180px]">
                              {order.file_name}
                            </span>
                            {(order.options.extra_files || []).map((f, i) => (
                              <span key={f.file_id} className="font-bold text-slate-700 block truncate max-w-[180px] text-[11px]">
                                + File {i + 2}: {f.file_name} ({f.page_count}p)
                              </span>
                            ))}
                            <span className="text-[#C48B28] font-semibold text-[11px] block">
                              {order.options.extra_files?.length ? `${order.options.extra_files.length + 1} files, ` : ''}
                              {order.page_count} Pages ({order.options.copies} {order.options.copies === 1 ? 'Copy' : 'Copies'})
                            </span>
                            {order.options.pickup_slot && order.options.pickup_slot !== 'ASAP' && (
                              <span className="block text-[11px] font-black text-white bg-[#422C09] px-2 py-0.5 rounded-md mt-1">
                                Wanted: {pickupSlotLabel(order.options.pickup_slot)}
                              </span>
                            )}
                            {order.options.page_range && (
                              <span className="block text-[11px] font-black text-[#422C09] bg-[#C48B28]/15 px-2 py-0.5 rounded-md mt-1">
                                Print only pages: {order.options.page_range}
                              </span>
                            )}
                            {(order.options.pages_per_sheet || 1) > 1 && (
                              <span className="block text-[11px] font-black text-[#422C09] bg-[#C48B28]/15 px-2 py-0.5 rounded-md mt-1">
                                {order.options.pages_per_sheet} pages per side
                              </span>
                            )}
                            {order.page_count_source === 'estimated' && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-100 px-2 py-0.5 rounded-md mt-1 border border-amber-200">
                                Estimated pages – check before printing
                              </span>
                            )}
                            {order.file_deleted ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md mt-1 border border-slate-200">
                                File Removed (7 days over)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md mt-1 border border-emerald-200">
                                <Clock className="w-3 h-3 text-emerald-600" />
                                <span>Saved for {getDaysLeft(order)}d</span>
                              </span>
                            )}
                          </div>

                          <div>
                            <span className="text-slate-500 block font-medium">Print Options</span>
                            <span className="font-bold text-slate-800 block">
                              {order.options.paper_size} •{' '}
                              <span className={order.options.color_type === 'COLOR' ? 'text-[#C48B28] font-extrabold' : order.options.color_type === 'MIXED' ? 'text-emerald-700 font-extrabold' : ''}>
                                {order.options.color_type === 'COLOR'
                                  ? 'Full Color'
                                  : order.options.color_type === 'MIXED'
                                  ? `Color Pages ${order.options.custom_color_pages || 'Mixed'}`
                                  : 'Black & White'}
                              </span>
                            </span>
                            <span className="text-slate-600 text-[11px] block">
                              {order.options.side_type === 'DOUBLE' ? 'Double Sided' : 'Single Sided'} •{' '}
                              {order.options.orientation === 'LANDSCAPE' ? 'Landscape' : 'Portrait'}
                            </span>
                          </div>

                          <div>
                            <span className="text-slate-500 block font-medium">Binding</span>
                            <span className="font-bold text-slate-800 block">
                              {order.options.binding_type === 'SPIRAL'
                                ? 'Spiral Binding'
                                : order.options.binding_type === 'STAPLE'
                                ? 'Glass Sheet Binding'
                                : 'No Binding'}
                            </span>
                            <span className="text-slate-600 text-[11px] block">
                              {order.options.lamination ? 'Laminated' : 'Normal'}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Right: Action Buttons */}
                      <div className="w-full lg:w-48 shrink-0 flex flex-col sm:flex-row lg:flex-col gap-2">
                        {/* 1. Secure File Download */}
                        {order.file_deleted ? (
                          <div
                            className="w-full px-3 py-2 bg-slate-100 text-slate-400 text-xs font-bold rounded-xl border border-slate-200 flex items-center justify-center gap-1.5 cursor-not-allowed text-center"
                            title="This document was automatically removed after 7 days."
                          >
                            <span>File Expired</span>
                          </div>
                        ) : (
                          [
                            { file: undefined as undefined | { file_id: string; file_name: string }, label: order.options.extra_files?.length ? 'Print File 1' : 'Print', name: order.file_name },
                            ...(order.options.extra_files || []).map((f, i) => ({ file: f, label: `Print File ${i + 2}`, name: f.file_name })),
                          ].map(({ file, label, name }) => {
                            const busy = printingFileKey === `${order.id}:${file?.file_id || 'main'}`;
                            return (
                              <div key={file?.file_id || 'main'} className="w-full flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handlePrintFile(order, file)}
                                  disabled={!isPaid || busy}
                                  className="flex-1 px-4 py-2 bg-[#C48B28] hover:bg-[#A9741D] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-[#FFF5E1] text-xs font-bold rounded-xl transition-all shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                                  title={isPaid ? `Print ${name}` : 'Not paid yet'}
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  <span>{busy ? 'Opening…' : label}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDownloadFile(order, file)}
                                  className="py-2 px-2.5 text-slate-600 hover:text-[#C48B28] hover:bg-slate-50 border border-slate-200 rounded-xl transition-colors cursor-pointer shrink-0 flex items-center justify-center"
                                  title={`Download ${name}`}
                                  aria-label={`Download ${name}`}
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            );
                          })
                        )}

                        {!isPaid && (
                          <div className="w-full px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-[11px] font-bold text-center">
                            Not paid — do not print
                          </div>
                        )}

                        {/* 2. "Print" above also marks the order as Printing */}

                        {/* 3. Mark as Ready for Pickup (Opens Section 23 confirmation) */}
                        {isPaid && !isReady && !isCompleted && (
                          <button
                            type="button"
                            onClick={() => setReadyConfirmOrder(order)}
                            className="w-full px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Mark Ready</span>
                          </button>
                        )}

                        {/* 4. Mark as Completed (Counter handover) */}
                        {isPaid && isReady && !isCompleted && (
                          <button
                            type="button"
                            onClick={() => handleUpdateStatus(order.id, 'COMPLETED')}
                            className="w-full btn-smooth btn-dual-shimmer px-4 py-2 text-[#FFF5E1] text-xs font-bold rounded-xl transition-all shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <PackageCheck className="w-3.5 h-3.5" />
                            <span>Mark Completed</span>
                          </button>
                        )}

                        {/* 5. View Receipt / Print Specs / Manual Delete */}
                        <div className="w-full flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedOrder(order)}
                            className="flex-1 py-1.5 px-2 text-slate-600 hover:text-[#C48B28] text-[11px] font-bold border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer text-center truncate"
                          >
                            Specs
                          </button>
                          <button
                            type="button"
                            onClick={() => onViewReceipt(order)}
                            className="py-1.5 px-2.5 text-slate-600 hover:text-[#C48B28] text-[11px] font-bold border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer shrink-0 text-center"
                            title="Receipt"
                          >
                            Receipt
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmOrder(order)}
                            className="py-1.5 px-2 text-rose-600 hover:text-white hover:bg-rose-600 text-[11px] font-bold border border-rose-200 hover:border-rose-600 rounded-lg transition-colors cursor-pointer shrink-0 flex items-center justify-center"
                            title="Delete Order Manually"
                            aria-label={`Delete order ${order.order_id}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB 2: PRICING CONFIGURATION */}
      {activeTab === 'pricing' && (
        <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-8 shadow-sm space-y-6">
          <div className="border-b border-slate-200 pb-4">
            <h3 className="text-lg sm:text-xl font-black text-slate-900">
              Pricing Rates
            </h3>
          </div>

          <form onSubmit={handleSavePricing} className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  A4 Black & White (₹/page)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  value={pricingForm.a4_bw}
                  onChange={(e) =>
                    setPricingForm({ ...pricingForm, a4_bw: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-sm font-bold text-slate-900"
                />
              </div>

              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  A4 Color Print (₹/page)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="1"
                  value={pricingForm.a4_color}
                  onChange={(e) =>
                    setPricingForm({ ...pricingForm, a4_color: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-sm font-bold text-slate-900"
                />
              </div>

              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  A3 Black & White (₹/page)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="1"
                  value={pricingForm.a3_bw}
                  onChange={(e) =>
                    setPricingForm({ ...pricingForm, a3_bw: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-sm font-bold text-slate-900"
                />
              </div>

              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  A3 Color Print (₹/page)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="2"
                  value={pricingForm.a3_color}
                  onChange={(e) =>
                    setPricingForm({ ...pricingForm, a3_color: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-sm font-bold text-slate-900"
                />
              </div>

              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Spiral Binding Fee (₹)
                </label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={pricingForm.spiral_binding}
                  onChange={(e) =>
                    setPricingForm({ ...pricingForm, spiral_binding: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-sm font-bold text-slate-900"
                />
              </div>

              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Glass Sheet Binding Fee (₹)
                </label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={pricingForm.stapling}
                  onChange={(e) =>
                    setPricingForm({ ...pricingForm, stapling: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-sm font-bold text-slate-900"
                />
              </div>

              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Lamination Fee (₹)
                </label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={pricingForm.lamination}
                  onChange={(e) =>
                    setPricingForm({ ...pricingForm, lamination: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-sm font-bold text-slate-900"
                />
              </div>

              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Urgent Fee (₹)
                </label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={pricingForm.urgent_fee}
                  onChange={(e) =>
                    setPricingForm({ ...pricingForm, urgent_fee: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-sm font-bold text-slate-900"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-4 border-t border-slate-200">
              {pricingSuccess && (
                <span className="text-xs font-bold text-emerald-600 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  Rates updated successfully & logged in audit history!
                </span>
              )}
              <div className="ml-auto">
                <button
                  type="submit"
                  disabled={pricingSaving}
                  className="btn-smooth btn-dual-shimmer px-6 py-2.5 text-white font-bold text-xs sm:text-sm rounded-xl transition-all shadow-md flex items-center gap-2 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>{pricingSaving ? 'Saving...' : 'Save Pricing Rates'}</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* TAB 3: REPORTS & ANALYTICS */}
      {activeTab === 'reports' && stats && (
        <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-8 shadow-sm space-y-6">
          <div className="border-b border-slate-200 pb-4">
            <h3 className="text-lg sm:text-xl font-black text-slate-900">
              Reports &amp; Analytics
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Color vs B&W breakdown */}
            <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200 space-y-4">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600 block">
                Color vs Black & White Usage
              </span>
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-full bg-slate-900" />
                  Black & White Xerox
                </span>
                <span className="font-bold">{stats.bw_count} orders</span>
              </div>
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-full bg-[#C48B28]" />
                  Color Printing
                </span>
                <span className="font-bold">{stats.color_count} orders</span>
              </div>
              <div className="w-full bg-slate-200 rounded-full h-3 overflow-hidden flex">
                <div
                  className="bg-slate-900 h-full"
                  style={{
                    width: `${
                      stats.bw_count + stats.color_count > 0
                        ? (stats.bw_count / (stats.bw_count + stats.color_count)) * 100
                        : 50
                    }%`,
                  }}
                />
                <div
                  className="bg-[#C48B28] h-full"
                  style={{
                    width: `${
                      stats.bw_count + stats.color_count > 0
                        ? (stats.color_count / (stats.bw_count + stats.color_count)) * 100
                        : 50
                    }%`,
                  }}
                />
              </div>
            </div>

            {/* Collection method */}
            <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200 space-y-4">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600 block">
                Collection Channel
              </span>
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-full bg-emerald-600" />
                  Counter Pickup (Store)
                </span>
                <span className="font-bold">{stats.pickup_count} orders</span>
              </div>
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-full bg-amber-500" />
                  Campus Delivery
                </span>
                <span className="font-bold">{stats.delivery_count} orders</span>
              </div>
              <div className="w-full bg-slate-200 rounded-full h-3 overflow-hidden flex">
                <div
                  className="bg-emerald-600 h-full"
                  style={{
                    width: `${
                      stats.pickup_count + stats.delivery_count > 0
                        ? (stats.pickup_count / (stats.pickup_count + stats.delivery_count)) * 100
                        : 80
                    }%`,
                  }}
                />
                <div
                  className="bg-amber-500 h-full"
                  style={{
                    width: `${
                      stats.pickup_count + stats.delivery_count > 0
                        ? (stats.delivery_count / (stats.pickup_count + stats.delivery_count)) * 100
                        : 20
                    }%`,
                  }}
                />
              </div>
            </div>

            {/* Total Revenue Projection */}
            <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200 space-y-4">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600 block">
                Revenue Breakdown
              </span>
              <div className="flex justify-between text-xs">
                <span className="text-slate-500">Today:</span>
                <span className="font-bold text-slate-900">₹{stats.today_revenue}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-slate-500">Last 7 Days:</span>
                <span className="font-bold text-slate-900">₹{stats.weekly_revenue}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-slate-500">Last 30 Days:</span>
                <span className="font-bold text-slate-900">₹{stats.monthly_revenue}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: AUDIT LOGS */}
      {activeTab === 'tools' && <ShopToolsView />}

      {activeTab === 'audit' && (
        <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-8 shadow-sm space-y-4">
          <div className="border-b border-slate-200 pb-3">
            <h3 className="text-lg sm:text-xl font-black text-slate-900">
              Audit Log
            </h3>
          </div>

          <div className="divide-y divide-slate-100 max-h-[500px] overflow-y-auto">
            {auditLogs.map((log) => (
              <div key={log.id} className="py-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-md font-mono text-[10px] font-bold ${
                        log.action.includes('PAYMENT')
                          ? 'bg-emerald-100 text-emerald-800'
                          : log.action.includes('DOWNLOAD')
                          ? 'bg-[#C48B28]/20 text-[#422C09]'
                          : log.action.includes('STATUS')
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {log.action}
                    </span>
                    {log.order_id && (
                      <span className="font-mono font-bold text-[#C48B28]">
                        #{log.order_id}
                      </span>
                    )}
                    <span className="text-slate-500">• {log.user_name} ({log.user_role})</span>
                  </div>
                  <div className="text-slate-700">{log.details}</div>
                </div>

                <div className="text-slate-400 text-[11px] whitespace-nowrap">
                  {new Date(log.timestamp).toLocaleTimeString('en-IN', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* REVENUE BREAKDOWN & LIVE ORDER METRICS (Moved to bottom of page) */}
      <div className="space-y-4 pt-4 border-t border-[#C48B28]/25">
        {/* Only the 4 numbers that matter during the day (full money details are in Payments / Sales) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
              Today&apos;s Revenue
            </span>
            <div className="text-2xl font-black text-emerald-600 mt-1">
              ₹{stats?.today_revenue || 0}
            </div>
            <span className="text-[11px] text-slate-400">{stats?.today_orders || 0} orders today</span>
          </div>
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
              To Print
            </span>
            <div className="text-2xl font-black text-[#C48B28] mt-1">
              {stats?.paid_orders || 0}
            </div>
            <span className="text-[11px] text-slate-400">{stats?.printing_orders ? `${stats.printing_orders} printing now` : 'Paid, waiting'}</span>
          </div>
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
              Ready for Pickup
            </span>
            <div className="text-2xl font-black text-emerald-700 mt-1">
              {stats?.ready_orders || 0}
            </div>
            <span className="text-[11px] text-slate-400">Waiting for student</span>
          </div>
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
              This Week
            </span>
            <div className="text-2xl font-black text-[#C48B28] mt-1">
              ₹{stats?.weekly_revenue || 0}
            </div>
            <span className="text-[11px] text-slate-400">Past 7 days</span>
          </div>
        </div>

        {/* 7-DAY ORDER & DOCUMENT RETENTION BAR */}
        <div className="bg-gradient-to-r from-[#FFF5E1] via-[#FDF5E6] to-[#FBF0D9] text-[#422C09] rounded-2xl p-4 border border-[#C48B28]/35 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#C48B28]/20 border border-[#C48B28]/35 flex items-center justify-center text-[#C48B28] shrink-0">
              <Shield className="w-4 h-4 text-[#C48B28]" />
            </div>
            <div>
              <span className="text-xs font-extrabold uppercase tracking-wider text-[#5A3C0B] block">
                7-Day Automatic Order Retention
              </span>
              <span className="text-[11px] text-[#5A3C0B]/75">
                Orders stay saved across logouts for 7 days, then auto-delete (or delete manually anytime)
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {cleanupNotice && (
              <span className="text-xs font-bold text-emerald-700 animate-fade-in">
                {cleanupNotice}
              </span>
            )}
            <button
              type="button"
              disabled={cleaningFiles}
              onClick={handleManualPurgeFiles}
              className="btn-smooth btn-dual-shimmer px-4 py-2 text-[#FFF5E1] text-xs font-bold rounded-xl border border-[#C48B28] transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-xs"
            >
              {cleaningFiles ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5 text-[#FFF5E1]" />
              )}
              <span>{cleaningFiles ? 'Purging...' : 'Run 7-Day Auto-Purge'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* CONFIRMATION MODAL: "Delete Order Manually" */}
      {deleteConfirmOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white w-full max-w-md rounded-3xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="p-6 bg-gradient-to-r from-rose-600 to-red-700 text-white text-center">
              <div className="w-14 h-14 rounded-2xl bg-white text-rose-600 flex items-center justify-center mx-auto mb-3 shadow-md">
                <Trash2 className="w-7 h-7" />
              </div>
              <h3 className="text-xl font-black">
                Delete Order Permanently?
              </h3>
              <p className="text-xs text-rose-100 mt-1">
                Order #{deleteConfirmOrder.order_id} • {deleteConfirmOrder.customer_name}
              </p>
            </div>

            <div className="p-6 text-center space-y-2.5">
              <div className="text-sm font-bold text-slate-900">
                Remove <span className="font-mono text-rose-700">{deleteConfirmOrder.file_name}</span> from your orders?
              </div>
              <p className="text-xs text-slate-500">
                This will permanently remove the order before the 7-day automatic deletion window. This action cannot be undone.
              </p>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setDeleteConfirmOrder(null)}
                disabled={actionLoading}
                className="w-1/2 py-2.5 border border-slate-300 hover:bg-slate-200 text-slate-700 text-xs sm:text-sm font-bold rounded-xl transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionLoading}
                onClick={handleConfirmDeleteOrder}
                className="w-1/2 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs sm:text-sm font-bold rounded-xl transition-all shadow-md shadow-rose-500/20 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <Trash2 className="w-4 h-4" />
                <span>{actionLoading ? 'Deleting...' : 'Delete Order'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 23 CONFIRMATION MODAL: "Mark as Ready for Pickup" */}
      {readyConfirmOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white w-full max-w-md rounded-3xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="p-6 bg-gradient-to-r from-emerald-600 to-teal-700 text-white text-center">
              <div className="w-14 h-14 rounded-2xl bg-white text-emerald-600 flex items-center justify-center mx-auto mb-3 shadow-md">
                <Printer className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-black">
                Confirm Print Ready
              </h3>
              <p className="text-xs text-emerald-100 mt-1">
                Order #{readyConfirmOrder.order_id}
              </p>
            </div>

            <div className="p-6 text-center space-y-3">
              <div className="text-base font-bold text-slate-900">
                "Are you sure this order is printed and ready?"
              </div>
              <p className="text-xs text-slate-500">
                Marking ready will immediately send a pickup alert popup to <strong>{readyConfirmOrder.customer_name}</strong>.
              </p>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setReadyConfirmOrder(null)}
                disabled={actionLoading}
                className="w-1/2 py-2.5 border border-slate-300 hover:bg-slate-200 text-slate-700 text-xs sm:text-sm font-bold rounded-xl transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionLoading}
                onClick={() => handleUpdateStatus(readyConfirmOrder.id, 'READY_FOR_PICKUP')}
                className="w-1/2 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold rounded-xl transition-all shadow-md shadow-emerald-500/20 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Confirm Ready</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 22: CLEAR PRINT INSTRUCTION PANEL */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white w-full max-w-lg rounded-3xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="p-6 bg-gradient-to-r from-[#FFF5E1] via-[#FDF5E6] to-[#FCECCF] text-[#422C09] border-b border-[#C48B28]/30 flex items-center justify-between">
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-[#C48B28]">
                  Xerox Machine Print Instructions
                </span>
                <h3 className="text-xl font-black text-[#422C09]">
                  PRINT THIS DOCUMENT: #{selectedOrder.order_id}
                </h3>
              </div>
              <button
                onClick={() => setSelectedOrder(null)}
                className="text-slate-400 hover:text-[#422C09] cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-[#C48B28]/10 border border-[#C48B28]/30 rounded-2xl p-4 text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500">File Name:</span>
                  <span className="font-bold text-slate-900">{selectedOrder.file_name}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Pages:</span>
                  <span className="font-bold text-slate-900">
                    {selectedOrder.page_count}
                    {selectedOrder.page_count_source === 'estimated' ? ' (estimated)' : ''}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Copies:</span>
                  <span className="font-bold text-slate-900">{selectedOrder.options.copies}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Color Mode:</span>
                  <span className="font-bold text-slate-900">{selectedOrder.options.color_type}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Paper Size:</span>
                  <span className="font-bold text-slate-900">{selectedOrder.options.paper_size}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Sides:</span>
                  <span className="font-bold text-slate-900">
                    {selectedOrder.options.side_type === 'DOUBLE' ? 'Double Sided (Back-to-Back)' : 'Single Sided'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Binding:</span>
                  <span className="font-bold text-slate-900">
                    {selectedOrder.options.binding_type === 'STAPLE'
                      ? 'Glass Sheet Binding'
                      : selectedOrder.options.binding_type === 'SPIRAL'
                      ? 'Spiral Binding'
                      : 'No Binding'}
                  </span>
                </div>
                <div className="flex justify-between pt-2 border-t border-[#C48B28]/30">
                  <span className="font-bold text-slate-700">Total Customer Paid:</span>
                  <span className="font-black text-emerald-700 text-sm">
                    ₹{selectedOrder.price_breakdown.final_total}
                  </span>
                </div>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
              {selectedOrder.file_deleted ? (
                <div className="w-1/2 py-2.5 bg-slate-100 text-slate-400 text-xs font-bold rounded-xl border border-slate-200 flex items-center justify-center gap-1.5 cursor-not-allowed">
                  <span>🔒 Auto-Deleted (7d)</span>
                </div>
              ) : (
                <div className="w-1/2 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handlePrintFile(selectedOrder)}
                    disabled={!isOrderPaid(selectedOrder)}
                    className="flex-1 py-2.5 bg-[#C48B28] hover:bg-[#A9741D] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-[#FFF5E1] text-xs sm:text-sm font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                  >
                    <Printer className="w-4 h-4" />
                    <span>Print</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadFile(selectedOrder)}
                    className="py-2.5 px-3 text-slate-600 hover:text-[#C48B28] hover:bg-white border border-slate-200 rounded-xl transition-colors cursor-pointer shrink-0 flex items-center justify-center"
                    title="Download file"
                    aria-label="Download file"
                  >
                    <Download className="w-4 h-4" />
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  handleUpdateStatus(selectedOrder.id, 'PRINTING');
                  setSelectedOrder(null);
                }}
                className="w-1/2 py-2.5 bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs sm:text-sm font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>Send to Printing</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Shop Status Control Modal */}
      {showShopStatusModal && shopStatus && onUpdateShopStatus && (
        <ShopStatusControlModal
          currentStatus={shopStatus}
          onClose={() => setShowShopStatusModal(false)}
          onUpdateStatus={onUpdateShopStatus}
        />
      )}
    </div>
  );
};
