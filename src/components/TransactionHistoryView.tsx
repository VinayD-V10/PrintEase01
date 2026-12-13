import React, { useState, useEffect, useMemo } from 'react';
import {
  Search,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Copy,
  Check,
  RefreshCw,
  Download,
  FileSpreadsheet,
  Plus,
  X,
  ShieldCheck,
  IndianRupee,
  Calendar,
  Smartphone,
  Building2,
  FileText,
  XCircle,
  RotateCcw,
  Eye,
  Database,
  Filter,
} from 'lucide-react';
import {
  Order,
  OwnerVerificationStatus,
  PaymentTransaction,
  PaymentTransactionStatus,
} from '../types/printease';
import { apiFetch } from '../config/api';

interface Props {
  orders: Order[];
  onViewReceipt?: (order: Order) => void;
}

interface TransactionSummary {
  total_count: number;
  total_collected_revenue: number;
  successful_count: number;
  pending_count: number;
  pending_amount: number;
  failed_count: number;
  refunded_count: number;
  refunded_amount: number;
  verified_count: number;
  flagged_count: number;
}

interface BackupInfo {
  permanent_storage: boolean;
  database_connected: boolean;
  gateway_connected: boolean;
  backup_files_count: number;
  last_backup_at: string | null;
  total_local_records: number;
}

const UPI_APP_NOT_IDENTIFIED = 'UPI – App not identified';

const APP_FILTER_OPTIONS = [
  { value: 'ALL', label: 'All Payment Apps' },
  { value: 'Google Pay', label: 'Google Pay' },
  { value: 'PhonePe', label: 'PhonePe' },
  { value: 'Paytm', label: 'Paytm' },
  { value: 'BHIM UPI', label: 'BHIM UPI' },
  { value: 'UPI QR Code', label: 'UPI QR Code' },
  { value: UPI_APP_NOT_IDENTIFIED, label: UPI_APP_NOT_IDENTIFIED },
  { value: 'Other UPI', label: 'Other UPI Apps' },
  { value: 'PrintEase Wallet', label: 'PrintEase Wallet' },
  { value: 'Card', label: 'Card' },
  { value: 'NetBanking', label: 'NetBanking' },
];

type DatePreset = 'ALL' | 'TODAY' | '7D' | '30D' | 'CUSTOM';

/**
 * Neutralizes CSV / Excel formula injection attacks (=, +, -, @, tab, CR)
 * before exporting customer-supplied fields to spreadsheets.
 */
function sanitizeSpreadsheetCell(value: unknown): string {
  const str = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  if (!str) return '';
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function escapeCsvCell(value: unknown): string {
  const safe = sanitizeSpreadsheetCell(value);
  return `"${safe.replace(/"/g, '""')}"`;
}

function escapeXml(value: unknown): string {
  const safe = sanitizeSpreadsheetCell(value);
  return safe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatDateOnly(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatTimeOnly(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

function formatShortTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function getAppBadgeStyle(appName?: string): { bg: string; text: string; short: string } {
  const s = String(appName || '').toLowerCase();
  if (s.includes('phonepe')) return { bg: 'bg-[#5F259F]', text: 'text-white', short: 'Pe' };
  if (s.includes('google pay') || s.includes('gpay')) return { bg: 'bg-blue-600', text: 'text-white', short: 'G' };
  if (s.includes('paytm')) return { bg: 'bg-[#00BAF2]', text: 'text-white', short: 'Pm' };
  if (s.includes('bhim')) return { bg: 'bg-orange-600', text: 'text-white', short: 'BH' };
  if (s.includes('amazon')) return { bg: 'bg-amber-600', text: 'text-white', short: 'Az' };
  if (s.includes('qr')) return { bg: 'bg-[#422C09]', text: 'text-[#EBC176]', short: 'QR' };
  if (s.includes('wallet')) return { bg: 'bg-emerald-600', text: 'text-white', short: 'W' };
  if (s.includes('card')) return { bg: 'bg-slate-800', text: 'text-white', short: 'CD' };
  if (s.includes('netbank')) return { bg: 'bg-indigo-700', text: 'text-white', short: 'NB' };
  if (s.includes('not identified')) return { bg: 'bg-slate-500', text: 'text-white', short: 'UPI' };
  return { bg: 'bg-[#C48B28]', text: 'text-white', short: 'UPI' };
}

function getStatusBadge(status: PaymentTransactionStatus) {
  if (status === 'SUCCESS') {
    return {
      label: 'Success',
      classes: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      icon: CheckCircle2,
    };
  }
  if (status === 'PENDING') {
    return {
      label: 'Pending',
      classes: 'bg-amber-50 text-amber-800 border-amber-200',
      icon: Clock,
    };
  }
  if (status === 'REFUNDED') {
    return {
      label: 'Refunded',
      classes: 'bg-blue-50 text-blue-700 border-blue-200',
      icon: RotateCcw,
    };
  }
  return {
    label: 'Failed',
    classes: 'bg-rose-50 text-rose-700 border-rose-200',
    icon: XCircle,
  };
}

function getDisplayUpiApp(tx: PaymentTransaction): string {
  if (tx.upi_app) return tx.upi_app;
  const methodLower = String(tx.payment_method || '').toLowerCase();
  if (methodLower.includes('qr')) return 'UPI QR Code';
  if (methodLower.includes('upi') || tx.upi_id) return UPI_APP_NOT_IDENTIFIED;
  return 'Not Applicable';
}

function getDisplayAppOrMethod(tx: PaymentTransaction): string {
  if (tx.upi_app) return tx.upi_app;
  if (tx.payment_app && tx.payment_app !== 'Online Payment') return tx.payment_app;
  return tx.payment_method || 'Online Payment';
}

function matchesAppFilter(tx: PaymentTransaction, filterVal: string): boolean {
  if (filterVal === 'ALL') return true;
  const displayApp = getDisplayAppOrMethod(tx);
  const method = String(tx.payment_method || '');
  const lower = `${displayApp} ${tx.upi_app || ''} ${method}`.toLowerCase();

  if (filterVal === UPI_APP_NOT_IDENTIFIED) {
    return displayApp === UPI_APP_NOT_IDENTIFIED || tx.upi_app === UPI_APP_NOT_IDENTIFIED;
  }
  if (filterVal === 'Other UPI') {
    const isKnownMajor =
      lower.includes('google pay') ||
      lower.includes('phonepe') ||
      lower.includes('paytm') ||
      lower.includes('bhim') ||
      lower.includes('qr') ||
      lower.includes('not identified');
    return (lower.includes('upi') || lower.includes('amazon') || lower.includes('cred')) && !isKnownMajor;
  }
  return lower.includes(filterVal.toLowerCase());
}

export const TransactionHistoryView: React.FC<Props> = ({ orders, onViewReceipt }) => {
  const [transactions, setTransactions] = useState<PaymentTransaction[]>([]);
  const [serverSummary, setServerSummary] = useState<TransactionSummary | null>(null);
  const [backupInfo, setBackupInfo] = useState<BackupInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | PaymentTransactionStatus>('ALL');
  const [appFilter, setAppFilter] = useState<string>('ALL');
  const [datePreset, setDatePreset] = useState<DatePreset>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Action states
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  // Selected transaction modal
  const [selectedTx, setSelectedTx] = useState<PaymentTransaction | null>(null);
  const [editUtr, setEditUtr] = useState('');
  const [editUpi, setEditUpi] = useState('');
  const [editNote, setEditNote] = useState('');
  const [detailError, setDetailError] = useState<string | null>(null);

  // Manual counter UPI modal
  const [showManualModal, setShowManualModal] = useState(false);
  const [manualName, setManualName] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [manualOrderId, setManualOrderId] = useState('');
  const [manualAmount, setManualAmount] = useState('');
  const [manualUtr, setManualUtr] = useState('');
  const [manualUpi, setManualUpi] = useState('');
  const [manualApp, setManualApp] = useState('PhonePe');
  const [manualNote, setManualNote] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualSubmitting, setManualSubmitting] = useState(false);

  const getAuthHeaders = (): Record<string, string> => {
    const token = localStorage.getItem('printease_token');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  };

  const fetchTransactions = async (showSpinner = true) => {
    if (showSpinner) setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/payments/transactions', {
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Could not load payment transactions.');
      }
      setTransactions(Array.isArray(data?.transactions) ? data.transactions : []);
      if (data?.summary) setServerSummary(data.summary);
      if (data?.backup_info) setBackupInfo(data.backup_info);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to connect to the transaction ledger.');
    } finally {
      if (showSpinner) setLoading(false);
    }
  };

  useEffect(() => {
    fetchTransactions(true);
  }, []);

  const handleCopy = (value: string, key: string) => {
    if (!value) return;
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleDatePresetChange = (preset: DatePreset) => {
    setDatePreset(preset);
    const now = new Date();
    const toYmd = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    if (preset === 'ALL') {
      setDateFrom('');
      setDateTo('');
    } else if (preset === 'TODAY') {
      const today = toYmd(now);
      setDateFrom(today);
      setDateTo(today);
    } else if (preset === '7D') {
      const start = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
      setDateFrom(toYmd(start));
      setDateTo(toYmd(now));
    } else if (preset === '30D') {
      const start = new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000);
      setDateFrom(toYmd(start));
      setDateTo(toYmd(now));
    }
  };

  const clearAllFilters = () => {
    setSearchQuery('');
    setStatusFilter('ALL');
    setAppFilter('ALL');
    setDatePreset('ALL');
    setDateFrom('');
    setDateTo('');
  };

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    statusFilter !== 'ALL' ||
    appFilter !== 'ALL' ||
    Boolean(dateFrom) ||
    Boolean(dateTo);

  // Filter real transactions
  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const fromMs = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
    const toMs = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null;

    return transactions.filter((tx) => {
      if (statusFilter !== 'ALL' && tx.payment_status !== statusFilter) return false;
      if (!matchesAppFilter(tx, appFilter)) return false;

      if (fromMs !== null || toMs !== null) {
        const txMs = new Date(tx.created_at).getTime();
        if (fromMs !== null && txMs < fromMs) return false;
        if (toMs !== null && txMs > toMs) return false;
      }

      if (q) {
        const haystack = [
          tx.id,
          tx.order_id,
          tx.payer_name,
          tx.customer_id,
          tx.payer_phone,
          tx.payer_email,
          tx.utr_number,
          tx.upi_id,
          tx.upi_app,
          tx.payment_app,
          tx.payment_method,
          tx.gateway_payment_id,
          tx.gateway_order_id,
          String(tx.amount),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });
  }, [transactions, searchQuery, statusFilter, appFilter, dateFrom, dateTo]);

  // Compute live KPIs directly from stored transactions (with server summary fallback)
  const kpis = useMemo(() => {
    let collectedRevenue = 0;
    let successCount = 0;
    let pendingCount = 0;
    let pendingAmount = 0;
    let failedCount = 0;
    let refundedCount = 0;
    let refundedAmount = 0;
    let verifiedCount = 0;

    for (const tx of transactions) {
      const amt = Number(tx.amount || 0);
      if (tx.payment_status === 'SUCCESS') {
        successCount += 1;
        collectedRevenue += amt;
      } else if (tx.payment_status === 'PENDING') {
        pendingCount += 1;
        pendingAmount += amt;
      } else if (tx.payment_status === 'FAILED') {
        failedCount += 1;
      } else if (tx.payment_status === 'REFUNDED') {
        refundedCount += 1;
        refundedAmount += amt;
      }
      if (tx.owner_verification_status === 'VERIFIED') verifiedCount += 1;
    }

    return {
      collectedRevenue: Math.round(collectedRevenue * 100) / 100,
      successCount,
      pendingCount,
      pendingAmount: Math.round(pendingAmount * 100) / 100,
      failedCount,
      refundedCount,
      refundedAmount: Math.round(refundedAmount * 100) / 100,
      verifiedCount,
      totalCount: serverSummary?.total_count ?? transactions.length,
    };
  }, [transactions, serverSummary]);

  const filteredRevenue = useMemo(() => {
    return Math.round(
      filteredTransactions
        .filter((tx) => tx.payment_status === 'SUCCESS')
        .reduce((sum, tx) => sum + Number(tx.amount || 0), 0) * 100
    ) / 100;
  }, [filteredTransactions]);

  const handleRecoverAndSyncAll = async () => {
    setSyncingAll(true);
    setBannerMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/payments/transactions/recover-sync', {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Sync failed.');
      }
      if (data?.backup_info) setBackupInfo(data.backup_info);
      setBannerMsg(data?.message || 'Payment sync and recovery completed.');
      await fetchTransactions(false);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not sync payments right now.');
    } finally {
      setSyncingAll(false);
    }
  };

  const handleSyncSingleTx = async (tx: PaymentTransaction) => {
    setSyncingId(tx.id);
    setBannerMsg(null);
    setDetailError(null);
    try {
      const res = await apiFetch(`/api/payments/transactions/${encodeURIComponent(tx.id)}/sync-razorpay`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Could not sync payment status from gateway.');
      }
      if (data?.transaction) {
        setTransactions((prev) =>
          prev.map((item) => (item.id === tx.id ? data.transaction : item))
        );
        if (selectedTx?.id === tx.id) {
          setSelectedTx(data.transaction);
          setEditUtr(data.transaction.utr_number || '');
          setEditUpi(data.transaction.upi_id || '');
        }
      }
      setBannerMsg(data?.message || 'Payment status synced from gateway.');
    } catch (err: any) {
      const msg = err?.message || 'Gateway sync failed.';
      setDetailError(msg);
      setErrorMsg(msg);
    } finally {
      setSyncingId(null);
    }
  };

  const openDetailsModal = (tx: PaymentTransaction) => {
    setSelectedTx(tx);
    setEditUtr(tx.utr_number || '');
    setEditUpi(tx.upi_id || '');
    setEditNote(tx.owner_note || '');
    setDetailError(null);
  };

  const handleVerifyAction = async (
    tx: PaymentTransaction,
    nextStatus: OwnerVerificationStatus,
    overrides?: { utr?: string; upi?: string; note?: string }
  ) => {
    setUpdatingId(tx.id);
    setDetailError(null);
    try {
      const res = await apiFetch(`/api/payments/transactions/${encodeURIComponent(tx.id)}/verify`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          verification_status: nextStatus,
          utr_number: overrides?.utr !== undefined ? overrides.utr : tx.utr_number,
          upi_id: overrides?.upi !== undefined ? overrides.upi : tx.upi_id,
          owner_note: overrides?.note !== undefined ? overrides.note : tx.owner_note,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to save verification.');
      }
      if (data?.transaction) {
        setTransactions((prev) =>
          prev.map((item) => (item.id === tx.id ? data.transaction : item))
        );
        if (selectedTx?.id === tx.id) {
          setSelectedTx(data.transaction);
        }
        setBannerMsg(
          nextStatus === 'VERIFIED'
            ? `Marked transaction ${tx.id} as verified.`
            : nextStatus === 'FLAGGED'
            ? `Flagged transaction ${tx.id} for review.`
            : `Updated transaction ${tx.id} to pending check.`
        );
      }
    } catch (err: any) {
      setDetailError(err?.message || 'Failed to update verification.');
    } finally {
      setUpdatingId(null);
    }
  };

  const handleRecordManualUpi = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    setManualSubmitting(true);
    try {
      const res = await apiFetch('/api/payments/transactions/manual', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          payer_name: manualName,
          payer_phone: manualPhone,
          order_id: manualOrderId,
          amount: Number(manualAmount),
          utr_number: manualUtr,
          upi_id: manualUpi,
          payment_app: manualApp,
          owner_note: manualNote,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Could not record UPI payment.');
      }
      if (data?.transaction) {
        setTransactions((prev) => [data.transaction, ...prev]);
      }
      setShowManualModal(false);
      setManualName('');
      setManualPhone('');
      setManualOrderId('');
      setManualAmount('');
      setManualUtr('');
      setManualUpi('');
      setManualNote('');
      setBannerMsg(data?.message || 'Counter UPI payment recorded permanently.');
    } catch (err: any) {
      setManualError(err?.message || 'Failed to record payment.');
    } finally {
      setManualSubmitting(false);
    }
  };

  const buildExportRows = () => {
    const headers = [
      'Transaction ID',
      'Date',
      'Time',
      'Customer Name',
      'Customer ID',
      'Customer Contact',
      'Order ID',
      'Amount (INR)',
      'Payment Method',
      'UPI Application',
      'UPI Reference ID (UTR)',
      'Payer UPI ID',
      'Payment Status',
      'Gateway Payment ID',
      'Owner Check',
    ];

    const rows = filteredTransactions.map((tx) => [
      tx.id,
      formatDateOnly(tx.created_at),
      formatTimeOnly(tx.created_at),
      tx.payer_name || 'Customer',
      tx.customer_id || 'Guest',
      [tx.payer_phone, tx.payer_email].filter(Boolean).join(' / ') || 'Not provided',
      tx.order_id,
      Number(tx.amount || 0).toFixed(2),
      tx.payment_method || 'Online Payment',
      getDisplayUpiApp(tx),
      tx.utr_number || 'Pending',
      tx.upi_id || '—',
      tx.payment_status,
      tx.gateway_payment_id || '—',
      tx.owner_verification_status || 'PENDING',
    ]);

    return { headers, rows };
  };

  const handleExportCsv = () => {
    if (filteredTransactions.length === 0) return;
    const { headers, rows } = buildExportRows();
    const csvLines = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((row) => row.map(escapeCsvCell).join(',')),
    ];
    const blob = new Blob([`\uFEFF${csvLines.join('\r\n')}`], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PrintEase_Transactions_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleExportExcel = () => {
    if (filteredTransactions.length === 0) return;
    const { headers, rows } = buildExportRows();

    const headerCells = headers
      .map(
        (h) =>
          `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`
      )
      .join('');

    const dataRows = rows
      .map((row) => {
        const cells = row
          .map((cell, idx) => {
            if (idx === 7 && Number.isFinite(Number(cell))) {
              return `<Cell><Data ss:Type="Number">${Number(cell).toFixed(2)}</Data></Cell>`;
            }
            return `<Cell><Data ss:Type="String">${escapeXml(cell)}</Data></Cell>`;
          })
          .join('');
        return `<Row>${cells}</Row>`;
      })
      .join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Header">
      <Font ss:Bold="1" ss:Color="#FFFFFF"/>
      <Interior ss:Color="#422C09" ss:Pattern="Solid"/>
    </Style>
  </Styles>
  <Worksheet ss:Name="Transactions">
    <Table>
      <Row>${headerCells}</Row>
      ${dataRows}
    </Table>
  </Worksheet>
</Workbook>`;

    const blob = new Blob([xml], {
      type: 'application/vnd.ms-excel;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PrintEase_Transactions_${new Date().toISOString().slice(0, 10)}.xls`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const findLinkedOrder = (orderId?: string): Order | undefined => {
    if (!orderId) return undefined;
    const clean = orderId.replace(/^#/, '').trim();
    return orders.find((o) => o.order_id === clean || o.id === clean);
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header & Top Actions */}
      <div className="bg-gradient-to-br from-[#422C09] via-[#5A3C0B] to-[#3B2507] rounded-3xl p-5 sm:p-6 text-[#FFF5E1] shadow-xl border border-[#C48B28]/40">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl sm:text-2xl font-black tracking-tight text-white">
                Payment Transactions
              </h2>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-[11px] font-bold">
                <Database className="w-3 h-3" />
                <span>Saved Permanently</span>
              </span>
            </div>
            <p className="text-xs sm:text-sm text-[#FFF5E1]/80 max-w-2xl">
              Every customer payment is saved immediately with automatic backups and gateway recovery.
              {backupInfo?.last_backup_at && (
                <span className="ml-1 text-[#EBC176] font-semibold">
                  Last backup: {formatDateOnly(backupInfo.last_backup_at)} at{' '}
                  {formatShortTime(backupInfo.last_backup_at)}
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={syncingAll}
              onClick={handleRecoverAndSyncAll}
              className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold shadow-sm transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              title="Verify pending payments and recover any missed gateway updates"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
              <span>{syncingAll ? 'Syncing...' : 'Sync & Recover'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowManualModal(true)}
              className="px-3.5 py-2 rounded-xl bg-[#C48B28] hover:bg-[#b27b1f] text-[#FFF5E1] text-xs font-extrabold shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Record Counter UPI</span>
            </button>

            <button
              type="button"
              disabled={filteredTransactions.length === 0}
              onClick={handleExportCsv}
              className="px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold border border-white/20 transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>

            <button
              type="button"
              disabled={filteredTransactions.length === 0}
              onClick={handleExportExcel}
              className="px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold border border-white/20 transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Excel</span>
            </button>

            <button
              type="button"
              onClick={() => fetchTransactions(true)}
              className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white border border-white/15 transition-all cursor-pointer"
              title="Refresh list"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Feedback Banners */}
      {bannerMsg && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs sm:text-sm font-bold flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{bannerMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerMsg(null)}
            className="text-emerald-700 hover:text-emerald-900 p-1 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs sm:text-sm font-bold flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-rose-700 hover:text-rose-900 p-1 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4 Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* Card 1: Total Collected Revenue */}
        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-[#C48B28]/30 shadow-xs">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Total Collected
            </span>
            <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <IndianRupee className="w-4 h-4" />
            </div>
          </div>
          <div className="font-mono text-2xl sm:text-3xl font-black text-[#422C09]">
            ₹{kpis.collectedRevenue.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            {hasActiveFilters
              ? `Filtered revenue: ₹${filteredRevenue.toLocaleString('en-IN')}`
              : 'Verified successful payments only'}
          </p>
        </div>

        {/* Card 2: Successful Payments */}
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'SUCCESS' ? 'ALL' : 'SUCCESS')}
          className={`text-left bg-white rounded-2xl p-4 sm:p-5 border transition-all cursor-pointer shadow-xs ${
            statusFilter === 'SUCCESS'
              ? 'border-emerald-500 ring-2 ring-emerald-200'
              : 'border-slate-200 hover:border-emerald-300'
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Successful
            </span>
            <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="font-mono text-2xl sm:text-3xl font-black text-emerald-700">
            {kpis.successCount}
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            {kpis.verifiedCount} double-checked by owner
          </p>
        </button>

        {/* Card 3: Pending Payments */}
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'PENDING' ? 'ALL' : 'PENDING')}
          className={`text-left bg-white rounded-2xl p-4 sm:p-5 border transition-all cursor-pointer shadow-xs ${
            statusFilter === 'PENDING'
              ? 'border-amber-500 ring-2 ring-amber-200'
              : 'border-slate-200 hover:border-amber-300'
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Pending
            </span>
            <div className="w-8 h-8 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <div className="font-mono text-2xl sm:text-3xl font-black text-amber-700">
            {kpis.pendingCount}
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            ₹{kpis.pendingAmount.toLocaleString('en-IN')} awaiting confirmation
          </p>
        </button>

        {/* Card 4: Failed & Refunded */}
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'FAILED' ? 'REFUNDED' : statusFilter === 'REFUNDED' ? 'ALL' : 'FAILED')}
          className={`text-left bg-white rounded-2xl p-4 sm:p-5 border transition-all cursor-pointer shadow-xs ${
            statusFilter === 'FAILED' || statusFilter === 'REFUNDED'
              ? 'border-rose-500 ring-2 ring-rose-200'
              : 'border-slate-200 hover:border-rose-300'
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Failed / Refunded
            </span>
            <div className="w-8 h-8 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
              <XCircle className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-2xl sm:text-3xl font-black text-rose-700">
              {kpis.failedCount}
            </span>
            <span className="text-xs font-bold text-blue-700">
              / {kpis.refundedCount} refunded
            </span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            {kpis.refundedAmount > 0
              ? `₹${kpis.refundedAmount.toLocaleString('en-IN')} refunded`
              : 'Click to filter failed or refunded'}
          </p>
        </button>
      </div>

      {/* Search & Filter Controls */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3.5 shadow-xs">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          {/* Search Input */}
          <div className="lg:col-span-5 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search customer name, transaction ID, order ID, UTR, or UPI ID..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#C48B28]/40 focus:border-[#C48B28]"
            />
          </div>

          {/* Payment App Filter */}
          <div className="lg:col-span-3">
            <div className="relative">
              <Smartphone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={appFilter}
                onChange={(e) => setAppFilter(e.target.value)}
                className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#C48B28]/40 focus:border-[#C48B28]"
              >
                {APP_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Date Range Inputs */}
          <div className="lg:col-span-4 grid grid-cols-2 gap-2">
            <div className="relative">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setDatePreset('CUSTOM');
                }}
                aria-label="From date"
                className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-700 focus:outline-none focus:border-[#C48B28]"
              />
            </div>
            <div className="relative">
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setDatePreset('CUSTOM');
                }}
                aria-label="To date"
                className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-700 focus:outline-none focus:border-[#C48B28]"
              />
            </div>
          </div>
        </div>

        {/* Status Pills & Quick Date Presets */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-bold text-slate-400 mr-1 flex items-center gap-1">
              <Filter className="w-3 h-3" /> Status:
            </span>
            {(['ALL', 'SUCCESS', 'PENDING', 'FAILED', 'REFUNDED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  statusFilter === st
                    ? 'bg-[#422C09] text-[#FFF5E1] shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {st === 'ALL'
                  ? 'All'
                  : st === 'SUCCESS'
                  ? 'Success'
                  : st === 'PENDING'
                  ? 'Pending'
                  : st === 'FAILED'
                  ? 'Failed'
                  : 'Refunded'}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-slate-400" />
            {(
              [
                { id: 'ALL', label: 'All Time' },
                { id: 'TODAY', label: 'Today' },
                { id: '7D', label: '7 Days' },
                { id: '30D', label: '30 Days' },
              ] as const
            ).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleDatePresetChange(preset.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  datePreset === preset.id
                    ? 'bg-[#C48B28] text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {preset.label}
              </button>
            ))}

            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="px-2.5 py-1 rounded-lg text-xs font-bold text-rose-600 hover:bg-rose-50 cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Transactions List */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
          <span className="text-xs sm:text-sm font-extrabold text-[#422C09]">
            Showing {filteredTransactions.length} of {transactions.length} permanent transaction(s)
          </span>
          <span className="text-[11px] font-semibold text-slate-500">
            Click any row for complete transaction details
          </span>
        </div>

        {loading ? (
          <div className="p-12 text-center space-y-3">
            <RefreshCw className="w-7 h-7 text-[#C48B28] animate-spin mx-auto" />
            <p className="text-sm font-bold text-slate-600">Loading payment records...</p>
          </div>
        ) : filteredTransactions.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Database className="w-9 h-9 text-slate-300 mx-auto" />
            <h3 className="text-base font-extrabold text-slate-800">
              {transactions.length === 0
                ? 'No payment transactions recorded yet'
                : 'No transactions match your filters'}
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {transactions.length === 0
                ? 'Every real customer payment through Razorpay, UPI, or Wallet will automatically appear here and stay saved permanently.'
                : 'Try clearing your search or date filters to view all recorded transactions.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="mt-2 px-4 py-2 rounded-xl bg-[#422C09] text-[#FFF5E1] text-xs font-bold cursor-pointer"
              >
                Clear All Filters
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredTransactions.map((tx) => {
              const displayApp = getDisplayAppOrMethod(tx);
              const badge = getAppBadgeStyle(displayApp);
              const statusMeta = getStatusBadge(tx.payment_status);
              const StatusIcon = statusMeta.icon;
              const linkedOrder = findLinkedOrder(tx.order_id);

              return (
                <div
                  key={tx.id}
                  onClick={() => openDetailsModal(tx)}
                  className="p-4 sm:px-5 hover:bg-[#FFF5E1]/40 transition-colors cursor-pointer"
                >
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    {/* Left: App Icon + Customer + Order + IDs */}
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className={`w-11 h-11 rounded-2xl ${badge.bg} ${badge.text} font-black text-xs flex items-center justify-center shrink-0 shadow-xs`}
                      >
                        {badge.short}
                      </div>

                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-extrabold text-sm text-slate-900 truncate">
                            {tx.payer_name || 'Customer'}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-mono text-[11px] font-bold">
                            #{tx.order_id}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-bold ${statusMeta.classes}`}
                          >
                            <StatusIcon className="w-3 h-3" />
                            <span>{statusMeta.label}</span>
                          </span>
                          {tx.recovered_from_gateway && (
                            <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                              Recovered
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                          <span className="font-semibold text-[#422C09]">
                            {tx.payment_method}
                            {tx.upi_app ? ` • ${tx.upi_app}` : ''}
                          </span>
                          <span className="text-slate-400">|</span>
                          <span>
                            {formatDateOnly(tx.created_at)} • {formatShortTime(tx.created_at)}
                          </span>
                          {(tx.payer_phone || tx.payer_email) && (
                            <>
                              <span className="text-slate-400 hidden sm:inline">|</span>
                              <span className="truncate max-w-[200px]">
                                {tx.payer_phone || tx.payer_email}
                              </span>
                            </>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] font-mono text-slate-500">
                          <span>TX: {tx.id}</span>
                          {tx.utr_number && (
                            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
                              UTR: {tx.utr_number}
                            </span>
                          )}
                          {tx.gateway_payment_id && (
                            <span className="text-slate-500">GW: {tx.gateway_payment_id}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right: Amount + Quick Actions */}
                    <div
                      className="flex items-center justify-between md:justify-end gap-3 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="text-left md:text-right">
                        <div
                          className={`font-mono text-lg sm:text-xl font-black ${
                            tx.payment_status === 'SUCCESS'
                              ? 'text-emerald-700'
                              : tx.payment_status === 'FAILED'
                              ? 'text-rose-600'
                              : tx.payment_status === 'REFUNDED'
                              ? 'text-blue-700'
                              : 'text-amber-700'
                          }`}
                        >
                          ₹{Number(tx.amount || 0).toFixed(2)}
                        </div>
                        <div className="text-[11px] font-bold">
                          {tx.owner_verification_status === 'VERIFIED' ? (
                            <span className="text-emerald-600">Owner Verified</span>
                          ) : tx.owner_verification_status === 'FLAGGED' ? (
                            <span className="text-rose-600">Flagged Issue</span>
                          ) : (
                            <span className="text-slate-400">Unchecked</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {(tx.gateway_payment_id?.startsWith('pay_') ||
                          tx.gateway_order_id?.startsWith('order_')) && (
                          <button
                            type="button"
                            disabled={syncingId === tx.id}
                            onClick={() => handleSyncSingleTx(tx)}
                            className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
                            title="Sync live status from Razorpay"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${syncingId === tx.id ? 'animate-spin' : ''}`}
                            />
                          </button>
                        )}

                        {linkedOrder && onViewReceipt && (
                          <button
                            type="button"
                            onClick={() => onViewReceipt(linkedOrder)}
                            className="p-2 rounded-xl bg-[#FFF5E1] hover:bg-[#FCECCF] text-[#422C09] border border-[#C48B28]/40 transition-colors cursor-pointer"
                            title="Open Order Receipt"
                          >
                            <FileText className="w-3.5 h-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => openDetailsModal(tx)}
                          className="px-3 py-2 rounded-xl bg-[#422C09] hover:bg-[#5A3C0B] text-[#FFF5E1] text-xs font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Details</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ============================================================== */}
      {/* MODAL 1: Complete Individual Transaction Details               */}
      {/* ============================================================== */}
      {selectedTx && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={() => setSelectedTx(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-xl w-full max-h-[92dvh] overflow-y-auto shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="bg-gradient-to-r from-[#422C09] to-[#5A3C0B] text-[#FFF5E1] p-5 rounded-t-3xl flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#EBC176]">
                    Transaction Details
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                      selectedTx.payment_status === 'SUCCESS'
                        ? 'bg-emerald-500 text-white'
                        : selectedTx.payment_status === 'PENDING'
                        ? 'bg-amber-400 text-[#422C09]'
                        : selectedTx.payment_status === 'REFUNDED'
                        ? 'bg-blue-500 text-white'
                        : 'bg-rose-500 text-white'
                    }`}
                  >
                    {selectedTx.payment_status}
                  </span>
                </div>
                <div className="font-mono text-3xl font-black text-white mt-1">
                  ₹{Number(selectedTx.amount || 0).toFixed(2)}
                </div>
                <p className="text-xs text-[#FFF5E1]/80 mt-0.5">
                  Order #{selectedTx.order_id} • {selectedTx.payer_name || 'Customer'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTx(null)}
                className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-5">
              {/* All 13 Required Transaction Details */}
              <div className="bg-slate-50 rounded-2xl border border-slate-200 divide-y divide-slate-200/80 text-xs sm:text-sm">
                {[
                  { label: 'Unique Transaction ID', value: selectedTx.id, copyable: true, mono: true },
                  { label: 'Order ID', value: `#${selectedTx.order_id}`, copyValue: selectedTx.order_id, copyable: true, mono: true },
                  { label: 'Customer Name', value: selectedTx.payer_name || 'Customer' },
                  { label: 'Customer ID', value: selectedTx.customer_id || 'Guest Checkout', mono: true },
                  {
                    label: 'Customer Contact',
                    value:
                      [selectedTx.payer_phone, selectedTx.payer_email].filter(Boolean).join(' • ') ||
                      'Not collected',
                  },
                  {
                    label: 'Transaction Amount',
                    value: `₹${Number(selectedTx.amount || 0).toFixed(2)} ${selectedTx.currency || 'INR'}`,
                    mono: true,
                    bold: true,
                  },
                  { label: 'Payment Method', value: selectedTx.payment_method || 'Online Payment', bold: true },
                  { label: 'UPI Application Name', value: getDisplayUpiApp(selectedTx), bold: true },
                  {
                    label: 'UPI Reference ID (UTR / RRN)',
                    value: selectedTx.utr_number || 'Not available yet',
                    copyValue: selectedTx.utr_number,
                    copyable: Boolean(selectedTx.utr_number),
                    mono: true,
                  },
                  {
                    label: 'Payer UPI ID',
                    value: selectedTx.upi_id || 'Not provided by gateway',
                    copyValue: selectedTx.upi_id,
                    copyable: Boolean(selectedTx.upi_id),
                    mono: true,
                  },
                  { label: 'Transaction Date', value: formatDateOnly(selectedTx.created_at) },
                  { label: 'Transaction Time', value: formatTimeOnly(selectedTx.created_at) },
                  {
                    label: 'Gateway Payment ID',
                    value: selectedTx.gateway_payment_id || 'Pending',
                    copyValue: selectedTx.gateway_payment_id,
                    copyable: Boolean(selectedTx.gateway_payment_id),
                    mono: true,
                  },
                  {
                    label: 'Gateway Order ID',
                    value: selectedTx.gateway_order_id || '—',
                    copyValue: selectedTx.gateway_order_id,
                    copyable: Boolean(selectedTx.gateway_order_id),
                    mono: true,
                  },
                ].map((row) => (
                  <div key={row.label} className="px-4 py-2.5 flex items-center justify-between gap-3">
                    <span className="text-slate-500 font-semibold shrink-0">{row.label}</span>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`text-right truncate ${row.mono ? 'font-mono text-xs' : ''} ${
                          row.bold ? 'font-extrabold text-[#422C09]' : 'font-semibold text-slate-800'
                        }`}
                      >
                        {row.value}
                      </span>
                      {row.copyable && (
                        <button
                          type="button"
                          onClick={() => handleCopy(row.copyValue || row.value, row.label)}
                          className="p-1 rounded-md hover:bg-slate-200 text-slate-500 cursor-pointer shrink-0"
                          title={`Copy ${row.label}`}
                        >
                          {copiedKey === row.label ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                ))}

                <div className="px-4 py-2.5 flex items-center justify-between gap-3">
                  <span className="text-slate-500 font-semibold">Server Verification</span>
                  <span
                    className={`font-extrabold text-xs flex items-center gap-1 ${
                      selectedTx.signature_verified ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>
                      {selectedTx.signature_verified ? 'Verified by Server' : 'Awaiting Gateway Confirmation'}
                    </span>
                  </span>
                </div>

                {selectedTx.failure_reason && (
                  <div className="px-4 py-2.5 bg-rose-50 text-rose-800 text-xs font-semibold">
                    Failure Reason: {selectedTx.failure_reason}
                  </div>
                )}
              </div>

              {/* Live Gateway Sync Action */}
              {(selectedTx.gateway_payment_id?.startsWith('pay_') ||
                selectedTx.gateway_order_id?.startsWith('order_')) && (
                <button
                  type="button"
                  disabled={syncingId === selectedTx.id}
                  onClick={() => handleSyncSingleTx(selectedTx)}
                  className="w-full py-2.5 px-4 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingId === selectedTx.id ? 'animate-spin' : ''}`} />
                  <span>
                    {syncingId === selectedTx.id
                      ? 'Syncing live status from Razorpay...'
                      : 'Sync Live Status & UTR from Razorpay'}
                  </span>
                </button>
              )}

              {/* Owner Double-Check Form */}
              <div className="space-y-3 pt-2 border-t border-slate-200">
                <h4 className="text-xs font-black uppercase tracking-wider text-[#422C09] flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-[#C48B28]" />
                  <span>Owner Verification Against Bank / UPI App</span>
                </h4>

                {detailError && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">
                    {detailError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      12-Digit UTR Number
                    </label>
                    <input
                      type="text"
                      value={editUtr}
                      onChange={(e) => setEditUtr(e.target.value.replace(/[^\d]/g, '').slice(0, 12))}
                      placeholder="e.g. 434519827361"
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 font-mono text-xs sm:text-sm font-bold text-slate-900 focus:outline-none focus:border-[#C48B28]"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Payer UPI ID
                    </label>
                    <input
                      type="text"
                      value={editUpi}
                      onChange={(e) => setEditUpi(e.target.value)}
                      placeholder="e.g. customer@ybl"
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 font-mono text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-[#C48B28]"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Owner Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value.slice(0, 240))}
                    placeholder="e.g. Matched in bank statement"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-[#C48B28]"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2 pt-1">
                  <button
                    type="button"
                    disabled={updatingId === selectedTx.id}
                    onClick={() =>
                      handleVerifyAction(selectedTx, 'VERIFIED', {
                        utr: editUtr,
                        upi: editUpi,
                        note: editNote,
                      })
                    }
                    className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer flex items-center justify-center gap-1 disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Mark Verified</span>
                  </button>

                  <button
                    type="button"
                    disabled={updatingId === selectedTx.id}
                    onClick={() =>
                      handleVerifyAction(selectedTx, 'PENDING', {
                        utr: editUtr,
                        upi: editUpi,
                        note: editNote,
                      })
                    }
                    className="py-2.5 px-3 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-extrabold cursor-pointer flex items-center justify-center gap-1 disabled:opacity-50"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    <span>Unchecked</span>
                  </button>

                  <button
                    type="button"
                    disabled={updatingId === selectedTx.id}
                    onClick={() =>
                      handleVerifyAction(selectedTx, 'FLAGGED', {
                        utr: editUtr,
                        upi: editUpi,
                        note: editNote,
                      })
                    }
                    className="py-2.5 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold cursor-pointer flex items-center justify-center gap-1 disabled:opacity-50"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Flag Issue</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* MODAL 2: Record Direct Counter UPI Payment                     */}
      {/* ============================================================== */}
      {showManualModal && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={() => setShowManualModal(false)}
        >
          <div
            className="bg-white rounded-3xl max-w-md w-full max-h-[90dvh] overflow-y-auto shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-[#422C09] text-[#FFF5E1] p-5 rounded-t-3xl flex items-center justify-between">
              <div>
                <h3 className="text-base font-black">Record Direct Counter UPI Payment</h3>
                <p className="text-[11px] text-[#FFF5E1]/75 mt-0.5">
                  Save shop counter QR payments permanently with UTR &amp; UPI ID
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRecordManualUpi} className="p-5 space-y-3.5">
              {manualError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">
                  {manualError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Customer Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="e.g. Rahul Sharma"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-[#C48B28]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Amount (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    step="0.01"
                    value={manualAmount}
                    onChange={(e) => setManualAmount(e.target.value)}
                    placeholder="e.g. 45"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 text-xs sm:text-sm font-bold text-slate-900 focus:outline-none focus:border-[#C48B28]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Valid 12-Digit UTR Number *
                </label>
                <input
                  type="text"
                  required
                  maxLength={12}
                  value={manualUtr}
                  onChange={(e) => setManualUtr(e.target.value.replace(/[^\d]/g, '').slice(0, 12))}
                  placeholder="12-digit UTR number (e.g. 434519827361)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 font-mono text-sm font-bold text-slate-900 focus:outline-none focus:border-[#C48B28]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Payer UPI ID *
                </label>
                <input
                  type="text"
                  required
                  value={manualUpi}
                  onChange={(e) => setManualUpi(e.target.value)}
                  placeholder="e.g. rahul98@ybl or name@okicici"
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 font-mono text-sm text-slate-900 focus:outline-none focus:border-[#C48B28]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    UPI App
                  </label>
                  <select
                    value={manualApp}
                    onChange={(e) => setManualApp(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 text-xs sm:text-sm font-bold text-slate-800 focus:outline-none focus:border-[#C48B28]"
                  >
                    <option value="PhonePe">PhonePe</option>
                    <option value="Google Pay">Google Pay</option>
                    <option value="Paytm">Paytm</option>
                    <option value="BHIM UPI">BHIM UPI</option>
                    <option value="UPI QR Code">UPI QR Code</option>
                    <option value="Other UPI">Other UPI</option>
                    <option value={UPI_APP_NOT_IDENTIFIED}>{UPI_APP_NOT_IDENTIFIED}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Order ID (Optional)
                  </label>
                  <input
                    type="text"
                    value={manualOrderId}
                    onChange={(e) => setManualOrderId(e.target.value)}
                    placeholder="e.g. PE482915"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 font-mono text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-[#C48B28]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Customer Phone (Optional)
                  </label>
                  <input
                    type="text"
                    value={manualPhone}
                    onChange={(e) => setManualPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-[#C48B28]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={manualNote}
                    onChange={(e) => setManualNote(e.target.value)}
                    placeholder="Matched on counter QR"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-300 text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-[#C48B28]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={manualSubmitting}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-md cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{manualSubmitting ? 'Saving...' : 'Save Permanently'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
