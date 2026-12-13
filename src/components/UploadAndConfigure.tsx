import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Upload,
  FileText,
  CheckCircle2,
  AlertCircle,
  Copy,
  Layers,
  Sparkles,
  Lock,
  ArrowRight,
  Shield,
  Loader2,
  Trash2,
  Printer,
  FileCheck,
  Clock,
  RotateCcw,
  HardDrive,
  Database,
  FolderLock,
  Check,
  Palette,
  User as UserIcon,
} from 'lucide-react';
import type { PrintOptions, PricingSettings, Order, User, ShopStatusInfo, RetentionChoice } from '../types/printease';
import { StatusBlinkDot } from './StatusBlinkDot';
import { parsePageRange, formatPageRange } from '../utils/pageRange';
import { calculateOrderPrice, validatePageRange } from '../utils/pricing';
import { PICKUP_SLOT_OPTIONS, isPickupSlotAvailable } from '../utils/pickup';
import { useT } from '../i18n';
import { apiFetch } from '../config/api';

interface Props {
  pricing: PricingSettings;
  currentUser: User | null;
  shopStatus?: ShopStatusInfo | null;
  onOrderCreated: (order: Order) => void;
  onOpenAuth: () => void;
}

export const UploadAndConfigure: React.FC<Props> = ({
  pricing,
  currentUser,
  shopStatus,
  onOrderCreated,
  onOpenAuth,
}) => {
  const { t } = useT();
  const [file, setFile] = useState<File | null>(null);
  const [uploadedFileData, setUploadedFileData] = useState<{
    file_id: string;
    original_name: string;
    file_size: number;
    mime_type: string;
    page_count: number;
    page_count_source?: 'exact' | 'estimated' | 'image';
    expires_at?: string;
    retention_choice?: RetentionChoice;
    storage_place?: string;
    details?: string;
  } | null>(null);

  // More files printed with the same settings in this order (max 9 more)
  const [extraFiles, setExtraFiles] = useState<
    { file_id: string; original_name: string; file_size: number; mime_type: string; page_count: number; page_count_source?: string }[]
  >([]);
  const [addingExtra, setAddingExtra] = useState(false);
  const extraInputRef = useRef<HTMLInputElement>(null);
  const MAX_EXTRA_FILES = 9;
  // Pages are numbered straight through all files: file 1 first, then file 2, ...
  const totalPages =
    (uploadedFileData?.page_count || 0) + extraFiles.reduce((sum, f) => sum + (Number(f.page_count) || 0), 0);

  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  // Options state with user-choice storage retention
  const [options, setOptions] = useState<PrintOptions>({
    paper_size: 'A4',
    color_type: 'BW',
    side_type: 'SINGLE',
    copies: 1,
    orientation: 'PORTRAIT',
    binding_type: 'NONE',
    lamination: false,
    urgency: 'NORMAL',
    collection_type: 'PICKUP',
    delivery_address: '',
    special_instructions: '',
    retention_choice: 'PERMANENT',
    custom_color_pages: '',
    page_range: '',
    pages_per_sheet: 1,
    pickup_slot: 'ASAP',
  });
  // 'all' pages or a 'custom' selection like "1-5, 8"
  const [pageMode, setPageMode] = useState<'all' | 'custom'>('all');

  // Customer contact state
  const [customerName, setCustomerName] = useState(currentUser?.name || '');
  const [customerEmail, setCustomerEmail] = useState(currentUser?.email || '');
  const [customerPhone, setCustomerPhone] = useState(currentUser?.phone || '');
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const summaryCardRef = useRef<HTMLDivElement>(null);
  const [isSummaryVisible, setIsSummaryVisible] = useState(false);

  // Track whether the main Calculated Server Price card is already on-screen
  // so the mobile quick-action bar never overlaps it
  useEffect(() => {
    const el = summaryCardRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        setIsSummaryVisible(Boolean(entry && entry.isIntersecting));
      },
      {
        root: null,
        rootMargin: '0px 0px -64px 0px',
        threshold: 0.15,
      }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [uploadedFileData]);

  // 1. Persistent Draft Restoration: NEVER lose user selections on page reload or refresh
  useEffect(() => {
    try {
      const saved = localStorage.getItem('printease_order_draft');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.options) {
          setOptions(parsed.options);
          // "Repeat" / reload: keep the chosen pages selected
          if (String(parsed.options.page_range || '').trim()) setPageMode('custom');
        }
        if (parsed.customerName) setCustomerName(parsed.customerName);
        if (parsed.customerEmail) setCustomerEmail(parsed.customerEmail);
        if (parsed.customerPhone) setCustomerPhone(parsed.customerPhone);
        if (parsed.uploadedFileData) setUploadedFileData(parsed.uploadedFileData);
        if (Array.isArray(parsed.extraFiles)) setExtraFiles(parsed.extraFiles.slice(0, 9));
      }
    } catch (e) {
      console.warn('Could not read saved draft from localStorage:', e);
    }
  }, []);

  // Cleanup active upload section immediately when order payment is verified
  useEffect(() => {
    const handlePaidCleanup = () => {
      setFile(null);
      setUploadedFileData(null);
      setExtraFiles([]);
      setUploadError(null);
      setFormError(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    };
    window.addEventListener('printease_order_paid_cleanup', handlePaidCleanup);
    return () => window.removeEventListener('printease_order_paid_cleanup', handlePaidCleanup);
  }, []);

  // Update contact info whenever currentUser changes
  useEffect(() => {
    if (currentUser) {
      setCustomerName(currentUser.name || '');
      setCustomerEmail(currentUser.email || '');
      setCustomerPhone(currentUser.phone || '');
    }
  }, [currentUser]);

  // Save draft whenever options or contact details change
  useEffect(() => {
    try {
      localStorage.setItem(
        'printease_order_draft',
        JSON.stringify({
          options,
          customerName,
          customerEmail,
          customerPhone,
          uploadedFileData,
          extraFiles,
        })
      );
    } catch (e) {
      // safe ignore in storage-restricted contexts
    }
  }, [options, customerName, customerEmail, customerPhone, uploadedFileData, extraFiles]);

  // Client-side fallback PDF & image page detection (works in VS Code / offline / preview)
  const detectPagesInBrowser = async (selectedFile: File): Promise<number> => {
    const ext = selectedFile.name.split('.').pop()?.toLowerCase() || '';
    if (selectedFile.type === 'application/pdf' || ext === 'pdf') {
      try {
        const [{ PDFDocument }, arrayBuffer] = await Promise.all([
          import('pdf-lib'),
          selectedFile.arrayBuffer(),
        ]);
        const pdf = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
        return Math.max(1, pdf.getPageCount());
      } catch (err) {
        console.warn('Browser PDF parser error, estimating fallback:', err);
        return 1;
      }
    }
    if (selectedFile.type.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
      return 1;
    }
    const sizeKb = selectedFile.size / 1024;
    return Math.max(1, Math.min(100, Math.ceil(sizeKb / 20)));
  };

  // Handle file upload directly to backend storage (never silently fake a missing server file)
  const handleFileUpload = async (selectedFile: File) => {
    setUploadError(null);
    setFile(selectedFile);
    setUploading(true);
    setUploadProgress(20);

    const sevenDaysLater = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);

      setUploadProgress(45);
      const res = await apiFetch('/api/upload', {
        method: 'POST',
        body: formData,
      });

      if (res.ok) {
        const data = await res.json();
        const detectedPages =
          Number(data.page_count) > 0 ? Number(data.page_count) : await detectPagesInBrowser(selectedFile);
        setUploadProgress(100);
        setUploadedFileData({
          ...data,
          file_id: data.file_id,
          original_name: data.original_name || data.file_name || selectedFile.name,
          file_size: Number(data.file_size || selectedFile.size),
          mime_type: data.mime_type || selectedFile.type || 'application/octet-stream',
          page_count: detectedPages,
          page_count_source: data.page_count_source || 'exact',
          expires_at: data.expires_at || sevenDaysLater,
          details:
            data.page_count_source === 'estimated'
              ? `About ${detectedPages} ${detectedPages === 1 ? 'page' : 'pages'} (estimated) • Stored securely (7-Day Retention)`
              : `Verified ${detectedPages} ${detectedPages === 1 ? 'page' : 'pages'} • Stored securely (7-Day Retention)`,
        });
        return;
      }

      // Server responded with an explicit error (e.g., unsupported type or too large)
      let serverError = 'Could not upload your file right now. Please try again.';
      try {
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const errJson = await res.json();
          if (errJson?.error && typeof errJson.error === 'string' && !/HTTP \d+|route not found/i.test(errJson.error)) {
            serverError = errJson.error;
          }
        }
      } catch {
        // Ignore JSON parse error
      }
      setUploadError(serverError);
      setFile(null);
      setUploadedFileData(null);
      setUploadProgress(0);
    } catch (serverErr: any) {
      console.error('Server upload failed:', serverErr);
      setUploadError(
        'Could not upload your file right now. Please check your internet connection and try again.'
      );
      setFile(null);
      setUploadedFileData(null);
      setUploadProgress(0);
    } finally {
      setUploading(false);
    }
  };

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileUpload(e.dataTransfer.files[0]);
    }
  };

  // Upload one more file to print in the same order (same print settings)
  const handleExtraFileUpload = async (selectedFile: File) => {
    if (extraFiles.length >= MAX_EXTRA_FILES) {
      setUploadError(`You can add up to ${MAX_EXTRA_FILES + 1} files in one order.`);
      return;
    }
    setUploadError(null);
    setAddingExtra(true);
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      const res = await apiFetch('/api/upload', { method: 'POST', body: formData });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.file_id) {
        setUploadError(
          (data && typeof data.error === 'string' && data.error) || 'Could not upload this file. Please try again.'
        );
        return;
      }
      const pages = Number(data.page_count) > 0 ? Number(data.page_count) : await detectPagesInBrowser(selectedFile);
      setExtraFiles((list) => [
        ...list,
        {
          file_id: data.file_id,
          original_name: data.original_name || data.file_name || selectedFile.name,
          file_size: Number(data.file_size || selectedFile.size),
          mime_type: data.mime_type || selectedFile.type || 'application/octet-stream',
          page_count: pages,
          page_count_source: data.page_count_source || 'exact',
        },
      ]);
    } catch {
      setUploadError('Could not upload this file. Please check your internet connection and try again.');
    } finally {
      setAddingExtra(false);
      if (extraInputRef.current) extraInputRef.current.value = '';
    }
  };

  const handleRemoveFile = () => {
    setFile(null);
    setUploadedFileData(null);
    setExtraFiles([]);
    setUploadProgress(0);
    setUploadError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    try {
      localStorage.removeItem('printease_order_draft');
    } catch (e) {}
  };

  // Estimated calculation preview for frontend
  const calculateEstimatedTotal = () => {
    const docPages = uploadedFileData ? totalPages : 1;
    const effectiveOptions: PrintOptions = {
      ...options,
      page_range: pageMode === 'custom' ? options.page_range : '',
    };
    // Same calculator the server uses to charge, so the estimate always matches the final price
    const b = calculateOrderPrice(docPages, effectiveOptions, pricing);
    const single =
      (effectiveOptions.pages_per_sheet || 1) > 1
        ? calculateOrderPrice(docPages, { ...effectiveOptions, pages_per_sheet: 1 }, pricing)
        : b;
    return {
      pages: b.selected_pages ?? b.page_count,
      documentPages: docPages,
      printedSides: b.printed_sides ?? b.page_count,
      pagesPerSheet: b.pages_per_sheet ?? 1,
      copies: b.copies,
      rate: b.rate_per_page,
      colorPagesCount: b.color_pages_count ?? 0,
      bwPagesCount: b.bw_pages_count ?? 0,
      colorRate: b.color_rate ?? pricing.a4_color,
      bwRate: b.bw_rate ?? pricing.a4_bw,
      printCost: b.printing_cost,
      bindingCost: b.binding_cost + b.stapling_cost,
      laminationCost: b.lamination_cost,
      urgentCost: b.urgency_cost,
      deliveryCost: b.delivery_cost,
      discount: b.discount,
      total: b.final_total,
      savingFromPagesPerSheet: Math.max(0, Math.round((single.final_total - b.final_total) * 100) / 100),
    };
  };

  const pageRangeError =
    uploadedFileData && pageMode === 'custom'
      ? validatePageRange(totalPages, options.page_range) ||
        (!(options.page_range || '').trim() ? 'Type the pages you want, e.g. 1-5, 8' : null)
      : null;

  const estimated = calculateEstimatedTotal();

  // Submit and lock price on backend (with resilient fallback for local VS Code runs)
  const handleProceedToLock = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!uploadedFileData) {
      setFormError('Please upload a document before proceeding.');
      return;
    }

    if (!customerName.trim()) {
      setFormError('Please enter your full name for order identification.');
      return;
    }
    if (!customerEmail.trim()) {
      setFormError('Please provide an email to receive your pickup receipt.');
      return;
    }
    if (!customerPhone.trim()) {
      setFormError('Please provide a mobile number for SMS/Pickup verification.');
      return;
    }

    setSubmittingOrder(true);
    const selectedColorPages = options.color_type === 'MIXED' && uploadedFileData
      ? parsePageRange(options.custom_color_pages || '', totalPages)
      : [];
    const colorCount = selectedColorPages.length;
    const bwCount = uploadedFileData ? Math.max(0, totalPages - colorCount) : 0;

    if (pageRangeError) {
      setFormError(pageRangeError);
      setSubmittingOrder(false);
      return;
    }

    const payloadOptions: PrintOptions = {
      ...options,
      page_range: pageMode === 'custom' ? (options.page_range || '').trim() : '',
      pages_per_sheet: options.pages_per_sheet || 1,
      pickup_slot:
        options.pickup_slot && isPickupSlotAvailable(options.pickup_slot) ? options.pickup_slot : 'ASAP',
      color_pages_count: options.color_type === 'MIXED' ? colorCount : undefined,
      bw_pages_count: options.color_type === 'MIXED' ? bwCount : undefined,
    };

    try {
      const res = await apiFetch('/api/orders/calculate-and-lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_id: uploadedFileData.file_id,
          extra_file_ids: extraFiles.map((f) => f.file_id),
          options: payloadOptions,
          customer_name: customerName,
          customer_email: customerEmail,
          customer_phone: customerPhone,
        }),
      });

      const data = await res.json().catch(() => null);
      if (res.ok && data?.order) {
        onOrderCreated(data.order);
        return;
      }
      // Show the shop's real reason (never make a fake order the shop doesn't know about)
      setFormError(
        (data && typeof data.error === 'string' && data.error) ||
          'Could not place your order right now. Please try again.'
      );
    } catch (apiErr) {
      console.warn('Order request failed:', apiErr);
      setFormError('Could not reach the shop. Please check your internet connection and try again.');
    } finally {
      setSubmittingOrder(false);
    }
  };

  const triggerMobileFormSubmit = () => {
    const form = formRef.current;
    if (form && typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else if (form) {
      form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    }
  };

  return (
    <div className="bg-[#FFF5E1]/90 rounded-3xl border border-[#C48B28]/25 shadow-xl overflow-hidden mb-8 sm:mb-12 scroll-mt-24">
      <div className="p-4 sm:p-8 bg-gradient-to-r from-[#FFF5E1] via-[#FDF5E6] to-[#FCECCF] text-[#422C09] flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 border-b border-[#C48B28]/30">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-[#C48B28] mb-1">
            <Printer className="w-4 h-4 text-[#C48B28]" />
            Print &amp; Xerox
          </div>
          <h2 className="text-xl sm:text-3xl font-black tracking-tight text-[#422C09]">
            {t('form.title')}
          </h2>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto bg-[#FFF5E1] px-3 py-1.5 rounded-xl border-2 border-[#C48B28]/40 text-xs font-bold text-[#422C09] shadow-xs shrink-0">
          <Shield className="w-4 h-4 text-[#C48B28]" />
          <span>Auto-deletes in 7 days</span>
        </div>
      </div>

      <form ref={formRef} onSubmit={handleProceedToLock} className="p-4 sm:p-8 lg:p-10 space-y-6 sm:space-y-8">
        {/* 1. DOCUMENT UPLOAD SECTION */}
        <div>
          <label className="block text-sm font-bold text-[#422C09] uppercase tracking-wide mb-2 flex flex-wrap items-center justify-between gap-1">
            <span>{t('form.step1')}</span>
            <span className="text-xs font-normal text-slate-500">
              PDF, JPG, PNG, Word, TXT (up to 50MB)
            </span>
          </label>

          {!uploadedFileData ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={onDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-8 sm:p-12 text-center transition-all duration-300 cursor-pointer flex flex-col items-center justify-center ${
                isDragOver
                  ? 'border-[#C48B28] bg-[#C48B28]/15 scale-[1.01]'
                  : 'border-[#C48B28]/40 hover:border-[#C48B28] bg-white/80 hover:bg-[#C48B28]/5'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.txt"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  e.target.value = '';
                  if (chosen) {
                    handleFileUpload(chosen);
                  }
                }}
              />

              <div className="w-16 h-16 rounded-2xl bg-[#C48B28]/15 text-[#C48B28] flex items-center justify-center mb-4 shadow-inner">
                {uploading ? (
                  <Loader2 className="w-8 h-8 animate-spin text-[#C48B28]" />
                ) : (
                  <Upload className="w-8 h-8 text-[#C48B28]" />
                )}
              </div>

              {uploading ? (
                <div className="space-y-2 w-full max-w-xs">
                  <div className="text-sm font-bold text-[#422C09]">
                    Uploading file...
                  </div>
                  <div className="w-full bg-[#C48B28]/20 rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-gradient-to-r from-[#C48B28] to-[#EBC176] h-full transition-all duration-300 rounded-full"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              ) : (
                <>
                  <div className="text-base sm:text-lg font-bold text-[#422C09] mb-1">
                    {t('form.drop')} <span className="text-[#C48B28] font-black underline">{t('form.browse')}</span>
                  </div>
                  <p className="text-xs text-slate-500">
                    PDF, Photo, Word, or TXT • Up to 50MB
                  </p>
                </>
              )}
            </div>
          ) : (
            <div className="bg-white border border-[#C48B28]/30 rounded-2xl p-4 sm:p-5 shadow-2xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:gap-4">
                <div className="flex items-center gap-3 sm:gap-4 min-w-0 flex-1">
                  <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-gradient-to-tr from-[#C48B28] to-[#EBC176] text-[#FFF5E1] flex items-center justify-center shadow-md shrink-0">
                    <FileCheck className="w-6 h-6 text-[#FFF5E1]" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm sm:text-base font-bold text-slate-900 truncate block">
                        {uploadedFileData.original_name}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1 font-medium">
                      <span className="text-[#422C09] font-bold bg-[#C48B28]/20 px-2 py-0.5 rounded-md">
                        {uploadedFileData.page_count_source === 'estimated' ? '≈ ' : ''}
                        {uploadedFileData.page_count} {uploadedFileData.page_count === 1 ? 'Page' : 'Pages'}
                        {uploadedFileData.page_count_source === 'estimated' ? ' (estimated)' : ''}
                      </span>
                      <span>• {(uploadedFileData.file_size / (1024 * 1024)).toFixed(2)} MB</span>
                    </div>
                    {uploadedFileData.page_count_source === 'estimated' && (
                      <p className="mt-1.5 text-[11px] sm:text-xs font-medium text-amber-700">
                        This page count is an estimate. For an exact count and price, upload a PDF.
                      </p>
                    )}
                  </div>
                </div>

                {/* Direct Delete / Change File Button */}
                <button
                  type="button"
                  onClick={handleRemoveFile}
                  className="w-full sm:w-auto px-3.5 py-2.5 sm:py-2 text-xs font-bold text-red-600 hover:text-red-700 hover:bg-red-100/80 bg-red-50 border border-red-200 rounded-xl transition-colors flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                  title="Remove or delete this uploaded file"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Remove / Delete</span>
                </button>
              </div>

              {/* More files in the same order */}
              {extraFiles.length > 0 && (
                <ul className="mt-3 space-y-2">
                  {extraFiles.map((f, i) => (
                    <li
                      key={f.file_id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-800 truncate">
                          File {i + 2}: {f.original_name}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500">
                          {f.page_count_source === 'estimated' ? '≈ ' : ''}
                          {f.page_count} {f.page_count === 1 ? 'page' : 'pages'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setExtraFiles((list) => list.filter((x) => x.file_id !== f.file_id))}
                        className="p-2 rounded-lg text-red-600 hover:bg-red-50 cursor-pointer shrink-0"
                        aria-label={`Remove ${f.original_name}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <input
                  ref={extraInputRef}
                  type="file"
                  className="hidden"
                  accept=".pdf,.doc,.docx,.txt,.jpg,.jpeg,.png,.webp"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleExtraFileUpload(f);
                  }}
                />
                {extraFiles.length < MAX_EXTRA_FILES && (
                  <button
                    type="button"
                    disabled={addingExtra}
                    onClick={() => extraInputRef.current?.click()}
                    className="min-h-[40px] px-3.5 rounded-xl border border-dashed border-[#C48B28] bg-[#FFF5E1] text-[#422C09] text-xs font-bold cursor-pointer disabled:opacity-60"
                  >
                    {addingExtra ? t('form.uploading') : t('form.addFile')}
                  </button>
                )}
                {extraFiles.length > 0 && (
                  <span className="text-xs font-black text-[#422C09]">
                    {t('form.filesTotal', { files: extraFiles.length + 1, pages: totalPages })}
                  </span>
                )}
              </div>
              {extraFiles.length > 0 && (
                <p className="mt-1.5 text-[11px] font-medium text-slate-500">
                  {t('form.filesHint')}
                </p>
              )}
            </div>
          )}

          {uploadError && (
            <div className="mt-3 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
              <span>{uploadError}</span>
            </div>
          )}
        </div>

        {/* 2. PRINT OPTIONS GRID */}
        <div>
          <label className="block text-sm font-bold text-slate-800 uppercase tracking-wide mb-3">
            {t('form.step2')}
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4 items-stretch">
            {/* Color Mode */}
            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 flex flex-col justify-between">
              <div>
                <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-2.5">
                  {t('opt.color')}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setOptions({ ...options, color_type: 'BW' })}
                    className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex flex-col items-center justify-center gap-0.5 text-center ${
                      options.color_type === 'BW'
                        ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                        : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                    }`}
                  >
                    <span>{t('opt.bw')}</span>
                    <span className={`text-[10px] ${options.color_type === 'BW' ? 'text-[#FFF5E1]/90' : 'text-slate-500'}`}>
                      ₹{pricing.a4_bw}/page
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOptions({ ...options, color_type: 'COLOR' })}
                    className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex flex-col items-center justify-center gap-0.5 text-center ${
                      options.color_type === 'COLOR'
                        ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                        : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                    }`}
                  >
                    <span className="font-extrabold">{t('opt.colorPrint')}</span>
                    <span className={`text-[10px] ${options.color_type === 'COLOR' ? 'text-[#FFF5E1]/90' : 'text-slate-500'}`}>
                      ₹{pricing.a4_color}/page
                    </span>
                  </button>
                </div>
              </div>

              {/* Add-on Link for Selective Color Pages (e.g. 1, 2, 3, 5 in Color, 4 in B&W) */}
              <button
                type="button"
                onClick={() => {
                  const defaultPages = uploadedFileData
                    ? (totalPages >= 5 ? '1, 2, 3, 5' : '1')
                    : '1, 2, 3, 5';
                  setOptions({
                    ...options,
                    color_type: options.color_type === 'MIXED' ? 'BW' : 'MIXED',
                    custom_color_pages: options.custom_color_pages || defaultPages,
                  });
                }}
                className={`w-full mt-2.5 py-2 px-2.5 rounded-xl border text-[11px] font-bold transition-all flex items-center justify-between gap-2 cursor-pointer ${
                  options.color_type === 'MIXED'
                    ? 'bg-[#C48B28] text-[#FFF5E1] border-[#C48B28] shadow-sm'
                    : 'bg-white hover:bg-[#C48B28]/10 text-[#422C09] border-[#C48B28]/50'
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <Palette className={`w-3.5 h-3.5 ${options.color_type === 'MIXED' ? 'text-[#FFF5E1]' : 'text-[#C48B28]'} shrink-0`} />
                  <span className="truncate">{t('opt.someColor')}</span>
                </span>
                <span className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded shrink-0 ${
                  options.color_type === 'MIXED' ? 'bg-[#FFF5E1]/20 text-[#FFF5E1]' : 'bg-[#C48B28]/15 text-[#422C09]'
                }`}>
                  {options.color_type === 'MIXED' ? 'ON' : 'SELECT'}
                </span>
              </button>
            </div>

            {/* Paper Size */}
            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-2.5">
                {t('opt.paper')}
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, paper_size: 'A4' })}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center text-center ${
                    options.paper_size === 'A4'
                      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                  }`}
                >
                  {t('opt.a4')}
                </button>
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, paper_size: 'A3' })}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center text-center ${
                    options.paper_size === 'A3'
                      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                  }`}
                >
                  {t('opt.a3')}
                </button>
              </div>
            </div>

            {/* Sides */}
            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-2.5">
                {t('opt.side')}
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, side_type: 'SINGLE' })}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center text-center ${
                    options.side_type === 'SINGLE'
                      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                  }`}
                >
                  {t('opt.single')}
                </button>
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, side_type: 'DOUBLE' })}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center text-center ${
                    options.side_type === 'DOUBLE'
                      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                  }`}
                >
                  {t('opt.double')}
                </button>
              </div>
            </div>

            {/* Copies Stepper */}
            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-2.5">
                {t('opt.copies')}
              </span>
              <div className="flex items-center justify-between bg-white border border-slate-300 rounded-xl p-1 min-h-[44px]">
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, copies: Math.max(1, options.copies - 1) })}
                  className="w-9 h-9 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold flex items-center justify-center transition-colors cursor-pointer"
                  aria-label="Decrease copies"
                >
                  -
                </button>
                <span className="font-extrabold text-sm sm:text-base text-slate-900">
                  {options.copies === 1 ? t('opt.copyOne') : t('opt.copyMany', { n: options.copies })}
                </span>
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, copies: options.copies + 1 })}
                  className="w-9 h-9 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold flex items-center justify-center transition-colors cursor-pointer"
                  aria-label="Increase copies"
                >
                  +
                </button>
              </div>
            </div>
          </div>

          {/* Pages to print & pages per sheet */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 sm:gap-4 mt-3.5 sm:mt-4 items-stretch">
            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 flex flex-col gap-2.5">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block">
                {t('opt.pages')}
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPageMode('all');
                    setOptions({ ...options, page_range: '' });
                  }}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                    pageMode === 'all'
                      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                  }`}
                >
                  {t('opt.allPages')}{uploadedFileData ? ` (${totalPages})` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => setPageMode('custom')}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                    pageMode === 'custom'
                      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                  }`}
                >
                  {t('opt.choosePages')}
                </button>
              </div>
              {pageMode === 'custom' && (
                <div>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={options.page_range || ''}
                    onChange={(e) => setOptions({ ...options, page_range: e.target.value })}
                    placeholder="e.g. 1-5, 8, 10-12"
                    aria-label="Pages to print"
                    className="w-full min-h-[44px] bg-white border border-slate-300 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-[#C48B28]"
                  />
                  <p className={`mt-1.5 text-[11px] font-medium ${pageRangeError ? 'text-red-600' : 'text-slate-500'}`}>
                    {pageRangeError
                      ? pageRangeError
                      : `Printing ${estimated.pages} of ${estimated.documentPages} pages`}
                  </p>
                </div>
              )}
            </div>

            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 flex flex-col gap-2.5">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block">
                {t('opt.pps')}
              </span>
              <div className="grid grid-cols-3 gap-2">
                {([1, 2, 4] as const).map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setOptions({ ...options, pages_per_sheet: n })}
                    className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                      (options.pages_per_sheet || 1) === n
                        ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                        : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                    }`}
                  >
                    {n === 1 ? t('opt.normal') : t('opt.perSide', { n })}
                  </button>
                ))}
              </div>
              <p className="text-[11px] font-medium text-slate-500">
                {(options.pages_per_sheet || 1) > 1
                  ? estimated.savingFromPagesPerSheet > 0
                    ? `Smaller text, ${estimated.printedSides} printed ${estimated.printedSides === 1 ? 'side' : 'sides'} • You save ₹${estimated.savingFromPagesPerSheet}`
                    : `Smaller text, ${estimated.printedSides} printed ${estimated.printedSides === 1 ? 'side' : 'sides'}`
                  : t('opt.ppsHint')}
              </p>
            </div>
          </div>

          {/* Finishing & Value Adds */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4 mt-3.5 sm:mt-4 items-stretch">
            {/* Binding Type */}
            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-2.5">
                {t('opt.binding')}
              </span>
              <select
                value={options.binding_type}
                onChange={(e) => setOptions({ ...options, binding_type: e.target.value as any })}
                className="w-full min-h-[44px] bg-white border border-slate-300 rounded-xl px-3 py-2.5 text-sm sm:text-xs font-semibold text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-[#C48B28] cursor-pointer"
              >
                <option value="NONE">No Binding</option>
                <option value="SPIRAL">Spiral Binding (+₹{pricing.spiral_binding})</option>
                <option value="STAPLE">Glass Sheet Binding (+₹{pricing.stapling})</option>
              </select>
            </div>

            {/* Orientation */}
            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-2.5">
                {t('opt.direction')}
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, orientation: 'PORTRAIT' })}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center text-center ${
                    options.orientation === 'PORTRAIT'
                      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                  }`}
                >
                  Portrait
                </button>
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, orientation: 'LANDSCAPE' })}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center text-center ${
                    options.orientation === 'LANDSCAPE'
                      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                  }`}
                >
                  Landscape
                </button>
              </div>
            </div>

            {/* Lamination Check */}
            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-2.5">
                {t('opt.lamination')}
              </span>
              <label className="min-h-[44px] flex items-center gap-3 bg-white px-3 py-2.5 rounded-xl border border-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.lamination}
                  onChange={(e) => setOptions({ ...options, lamination: e.target.checked })}
                  className="w-4 h-4 text-[#C48B28] focus:ring-[#C48B28] rounded-sm cursor-pointer shrink-0"
                />
                <span className="text-xs font-semibold text-slate-800">
                  Add Lamination (+₹{pricing.lamination})
                </span>
              </label>
            </div>

            {/* Urgency */}
            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 flex flex-col justify-between">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-2.5">
                {t('opt.speed')}
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, urgency: 'NORMAL' })}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center text-center ${
                    options.urgency === 'NORMAL'
                      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                  }`}
                >
                  {t('opt.standard')}
                </button>
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, urgency: 'URGENT' })}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center text-center ${
                    options.urgency === 'URGENT'
                      ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm'
                      : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28]'
                  }`}
                >
                  {t('opt.urgent')} (+₹{pricing.urgent_fee})
                </button>
              </div>
            </div>
          </div>

          {/* Pickup time */}
          <div className="mt-3.5 sm:mt-4 border border-slate-200 rounded-2xl p-4 bg-slate-50/50">
            <span className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-2.5">
              {t('opt.pickup')}
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {PICKUP_SLOT_OPTIONS.map((slot) => {
                const available = isPickupSlotAvailable(slot.id);
                const selected = (options.pickup_slot || 'ASAP') === slot.id;
                return (
                  <button
                    key={slot.id}
                    type="button"
                    disabled={!available}
                    onClick={() => setOptions({ ...options, pickup_slot: slot.id })}
                    className={`min-h-[44px] p-2.5 rounded-xl border text-xs font-bold transition-all flex items-center justify-center text-center ${
                      !available
                        ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed line-through'
                        : selected
                          ? 'border-[#C48B28] bg-[#C48B28] text-[#FFF5E1] shadow-sm cursor-pointer'
                          : 'border-slate-300 bg-white text-[#422C09] hover:border-[#C48B28] cursor-pointer'
                    }`}
                  >
                    {t(`pickup.${slot.id}`)}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] font-medium text-slate-500">
              {t('opt.pickupHint')}
            </p>
          </div>

          {/* Add-on Panel: Selective Page Color Printing (e.g. Pages 1, 2, 3, 5 Color, 4 B&W) */}
          {options.color_type === 'MIXED' && (
            <div className="mt-4 p-4 sm:p-5 rounded-2xl bg-emerald-50/80 border-2 border-emerald-300 shadow-xs animate-fade-in">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-bold shadow-xs shrink-0">
                    <Palette className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-slate-900">
                      Selective Color Pages
                    </h4>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setOptions({ ...options, color_type: 'BW' })}
                  className="text-xs font-bold text-slate-500 hover:text-slate-800 underline self-start sm:self-auto cursor-pointer"
                >
                  Switch to B&amp;W
                </button>
              </div>

              {/* Input for Page Numbers */}
              <div className="space-y-3">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1 mb-1.5">
                    <label className="text-xs font-bold text-slate-800 uppercase tracking-wide">
                      Color Pages (e.g. 1, 2, 3, 5 or 1-3):
                    </label>
                  </div>
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <input
                      type="text"
                      value={options.custom_color_pages || ''}
                      onChange={(e) =>
                        setOptions({
                          ...options,
                          custom_color_pages: e.target.value,
                        })
                      }
                      placeholder="e.g. 1, 2, 3, 5"
                      className="flex-1 px-3.5 py-2.5 bg-white border-2 border-[#C48B28]/50 focus:border-[#C48B28] focus:ring-2 focus:ring-[#C48B28]/20 rounded-xl text-sm font-mono font-bold text-slate-900 shadow-2xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const totalP = uploadedFileData ? totalPages : 5;
                        const example = totalP >= 5 ? '1, 2, 3, 5' : totalP > 1 ? '1' : '1';
                        setOptions({ ...options, custom_color_pages: example });
                      }}
                      className="px-3.5 py-2.5 bg-[#C48B28]/20 hover:bg-[#C48B28]/30 text-[#422C09] rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0 flex items-center justify-center gap-1.5"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[#C48B28]" />
                      <span>Set Example: 1, 2, 3, 5</span>
                    </button>
                  </div>
                </div>

                {/* Interactive Page Chips (if document is uploaded) */}
                {uploadedFileData && totalPages > 0 && (
                  <div>
                    <span className="text-xs font-bold text-slate-700 block mb-1.5">
                      Or tap any page to toggle between Color &amp; B&amp;W:
                    </span>
                    <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-2.5 bg-white rounded-xl border border-emerald-200">
                      {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => {
                        const selectedColorPages = parsePageRange(options.custom_color_pages || '', totalPages);
                        const isColor = selectedColorPages.includes(pageNum);

                        return (
                          <button
                            key={pageNum}
                            type="button"
                            onClick={() => {
                              let newPages: number[];
                              if (isColor) {
                                newPages = selectedColorPages.filter((p) => p !== pageNum);
                              } else {
                                newPages = [...selectedColorPages, pageNum].sort((a, b) => a - b);
                              }
                              setOptions({
                                ...options,
                                custom_color_pages: formatPageRange(newPages),
                              });
                            }}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1 border ${
                              isColor
                                ? 'bg-emerald-600 text-white border-emerald-700 shadow-2xs ring-1 ring-emerald-500'
                                : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
                            }`}
                          >
                            <span>P{pageNum}</span>
                            <span className={`text-[10px] font-black ${isColor ? 'text-emerald-100' : 'text-slate-400'}`}>
                              {isColor ? '🎨 Color' : '📄 B&amp;W'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Real-time Calculation Summary Pill */}
                {(() => {
                  const totalDocPages = uploadedFileData
                    ? totalPages
                    : Math.max(1, parsePageRange(options.custom_color_pages || '', 999).length);
                  const colorPages = parsePageRange(options.custom_color_pages || '', totalDocPages);
                  const colorCount = colorPages.length;
                  const bwCount = Math.max(0, totalDocPages - colorCount);
                  const allPages = Array.from({ length: totalDocPages }, (_, i) => i + 1);
                  const bwPages = allPages.filter((p) => !colorPages.includes(p));

                  const colorRate = options.paper_size === 'A3' ? pricing.a3_color : pricing.a4_color;
                  const bwRate = options.paper_size === 'A3' ? pricing.a3_bw : pricing.a4_bw;
                  const perCopyCost = (colorCount * colorRate) + (bwCount * bwRate);
                  const fullColorCost = totalDocPages * colorRate;
                  const savingsPerCopy = Math.max(0, fullColorCost - perCopyCost);

                  return (
                    <div className="bg-white p-3.5 rounded-xl border border-[#C48B28]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                      <div className="space-y-0.5">
                        <div className="font-extrabold text-slate-900 flex flex-wrap items-center gap-2">
                          <span className="text-[#422C09] bg-[#C48B28]/20 px-2.5 py-0.5 rounded-md border border-[#C48B28]/40">
                            🎨 {colorCount} {colorCount === 1 ? 'Page' : 'Pages'} Color: {colorPages.length > 0 ? colorPages.join(', ') : 'None'} (₹{colorRate}/p)
                          </span>
                          <span className="text-slate-800 bg-slate-100 px-2.5 py-0.5 rounded-md border border-slate-200">
                            📄 {bwCount} {bwCount === 1 ? 'Page' : 'Pages'} B&amp;W: {bwPages.length > 0 ? (bwPages.length > 8 ? `${bwPages.slice(0, 8).join(', ')}...` : bwPages.join(', ')) : 'None'} (₹{bwRate}/p)
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 font-medium">
                          Printing Cost: ₹{perCopyCost.toFixed(2)} per copy ({totalDocPages} total pages)
                        </p>
                      </div>

                      {savingsPerCopy > 0 && (
                        <div className="text-[#422C09] bg-[#C48B28]/25 px-3 py-1.5 rounded-xl border border-[#C48B28]/50 font-extrabold self-start sm:self-auto shrink-0 shadow-2xs">
                          🎉 Saves ₹{(savingsPerCopy * options.copies).toFixed(2)} vs Full Color!
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          )}
        </div>

        {/* 3. CUSTOMER CONTACT DETAILS */}
        <div className="border-t border-slate-200 pt-6">
          <div className="text-sm font-bold text-slate-800 uppercase tracking-wide mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <span>{t('form.step3')}</span>
            {!currentUser ? (
              <button
                type="button"
                onClick={onOpenAuth}
                className="text-xs font-semibold text-[#C48B28] hover:underline cursor-pointer"
              >
                Sign in
              </button>
            ) : (
              <span className="text-xs font-semibold text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200 flex items-center gap-1 max-w-[170px] sm:max-w-xs">
                <strong className="font-extrabold truncate">{currentUser.name}</strong>
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="min-w-0">
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Full Name *
              </label>
              <input
                type="text"
                required
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="e.g. Aarav Patel"
                className="w-full h-11 bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-base sm:text-sm text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-[#C48B28]"
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Email Address *
              </label>
              <input
                type="email"
                required
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                placeholder="e.g. aarav@college.edu"
                className="w-full h-11 bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-base sm:text-sm text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-[#C48B28]"
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Mobile Number *
              </label>
              <input
                type="tel"
                required
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="e.g. +91 98765 43210"
                className="w-full h-11 bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-base sm:text-sm text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-[#C48B28]"
              />
            </div>
          </div>
        </div>

        {/* 4. LIVE ESTIMATED SUMMARY & PRICE FREEZE TRIGGER */}
        <div
          ref={summaryCardRef}
          className="bg-[#422C09] text-[#FFF5E1] rounded-2xl p-5 sm:p-7 flex flex-col lg:flex-row lg:items-center justify-between gap-5 shadow-xl border border-[#C48B28]/35"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-bold text-[#C48B28] uppercase tracking-wider mb-1.5">
              <Lock className="w-4 h-4 text-[#C48B28] shrink-0" />
              <span>{t('form.total')}</span>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <span className="text-3xl sm:text-4xl font-black text-[#FFF5E1] leading-none">
                ₹{estimated.total}
              </span>
              <span className="text-xs text-[#FFF5E1]/80 leading-relaxed">
                {options.color_type === 'MIXED' ? (
                  <>
                    ({estimated.colorPagesCount} Color @ ₹{estimated.colorRate} + {estimated.bwPagesCount} B&amp;W @ ₹{estimated.bwRate} × {estimated.copies} {estimated.copies === 1 ? 'copy' : 'copies'}
                    {estimated.bindingCost > 0 ? ` + ₹${estimated.bindingCost} binding` : ''}
                    {estimated.urgentCost > 0 ? ` + ₹${estimated.urgentCost} urgent` : ''}
                    {estimated.discount > 0 ? ` - ₹${estimated.discount} discount` : ''})
                  </>
                ) : (
                  <>
                    ({estimated.pagesPerSheet > 1
                      ? `${estimated.pages} pages on ${estimated.printedSides} ${estimated.printedSides === 1 ? 'side' : 'sides'}`
                      : `${estimated.pages} ${estimated.pages === 1 ? 'page' : 'pages'}`} × {estimated.copies} {estimated.copies === 1 ? 'copy' : 'copies'} @ ₹{estimated.rate}/{estimated.pagesPerSheet > 1 ? 'side' : 'p'}
                    {estimated.bindingCost > 0 ? ` + ₹${estimated.bindingCost} binding` : ''}
                    {estimated.urgentCost > 0 ? ` + ₹${estimated.urgentCost} urgent` : ''}
                    {estimated.discount > 0 ? ` - ₹${estimated.discount} discount` : ''})
                  </>
                )}
              </span>
            </div>
            {/* Quick Print Estimated Pickup Time */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#5A3C0B] border border-[#C48B28]/40 text-xs font-bold text-[#EBC176]">
                <Clock className="w-3.5 h-3.5 text-[#C48B28] shrink-0" />
                <span>
                  Ready:{' '}
                  <strong className="text-[#FFF5E1]">
                    {options.urgency === 'URGENT' ? '~5–10 mins' : '~15–20 mins'}
                  </strong>
                </span>
              </div>
              {!(shopStatus && (shopStatus.status === 'CLOSED' || shopStatus.accepting_orders === false)) && (
                <div className="inline-flex lg:hidden items-center gap-1.5 px-2.5 py-1 rounded-xl bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 text-[11px] font-bold">
                  <StatusBlinkDot isOpen={true} size="sm" />
                  <span>Shop Open</span>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full lg:w-auto shrink-0">
            {shopStatus && (shopStatus.status === 'CLOSED' || shopStatus.accepting_orders === false) ? (
              <div className="w-full lg:w-auto px-5 py-3.5 bg-rose-600 text-white font-black text-xs sm:text-sm rounded-xl shadow-lg shadow-rose-600/30 flex items-center justify-center gap-2 cursor-not-allowed text-center">
                <StatusBlinkDot isOpen={false} size="sm" />
                <span>Shop Closed right now</span>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full lg:w-auto">
                <div className="hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 text-[11px] font-bold whitespace-nowrap">
                  <StatusBlinkDot isOpen={true} size="sm" />
                  <span>Shop Open</span>
                </div>
                <button
                  type="submit"
                  disabled={submittingOrder || !uploadedFileData}
                  className="btn-smooth btn-dual-shimmer w-full sm:flex-1 lg:w-auto lg:flex-none px-6 sm:px-8 py-3.5 sm:py-4 text-[#FFF5E1] font-extrabold text-sm sm:text-base rounded-2xl shadow-xl shadow-[#422C09]/40 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {submittingOrder ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                      <span>{t('form.preparing')}</span>
                    </>
                  ) : (
                    <>
                      <span>{t('form.reviewPay')}</span>
                      <ArrowRight className="w-5 h-5 text-[#FFF5E1] shrink-0" />
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>

        {formError && (
          <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700 flex items-center gap-2">
            <AlertCircle className="w-5 h-5 shrink-0 text-red-600" />
            <span>{formError}</span>
          </div>
        )}
      </form>

      {/* Mobile Viewport-Docked Quick Action Bar (Portaled to body & auto-hidden when main Price Card is visible) */}
      {uploadedFileData && !isSummaryVisible && typeof document !== 'undefined' &&
        createPortal(
          <div
            className="md:hidden fixed inset-x-0 z-40 bg-[#422C09]/95 backdrop-blur-md border-t border-[#C48B28]/40 px-4 py-2.5 shadow-2xl flex items-center justify-between gap-3"
            style={{
              bottom: 'calc(var(--mobile-nav-height, 64px) + env(safe-area-inset-bottom, 0px))',
            }}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-1.5 flex-wrap">
                <span className="font-black text-lg text-[#FFF5E1] leading-none">₹{estimated.total}</span>
                <span className="text-[11px] text-[#EBC176] font-semibold whitespace-nowrap">
                  ({options.color_type === 'COLOR' ? 'Color' : options.color_type === 'MIXED' ? 'Mixed' : 'B&W'} · {options.copies} {options.copies === 1 ? 'copy' : 'copies'})
                </span>
              </div>
              <span className="text-[11px] text-[#FFF5E1]/75 block truncate mt-0.5">
                {uploadedFileData.original_name}
              </span>
            </div>

            {shopStatus && (shopStatus.status === 'CLOSED' || shopStatus.accepting_orders === false) ? (
              <button
                type="button"
                disabled
                className="px-3 py-2 bg-rose-600 text-white text-[10px] font-black rounded-xl cursor-not-allowed opacity-90 shadow-xs shrink-0"
              >
                Shop Closed
              </button>
            ) : (
              <button
                type="button"
                onClick={triggerMobileFormSubmit}
                disabled={submittingOrder || !uploadedFileData}
                className="btn-smooth btn-dual-shimmer px-4 py-2.5 text-[#FFF5E1] text-xs font-black rounded-xl shadow-md flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
              >
                {submittingOrder ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <>
                    <span>{t('form.reviewPay')}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
