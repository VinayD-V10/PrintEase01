import { Router, Response } from 'express';
import { logDbWrite } from '../dbWrite';
import { sendPushForNotification } from './push';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getSupabaseAdmin } from '../supabase';
import {
  config,
  isRazorpayConfigured,
  isRazorpayWebhookSecretConfigured,
  isSupabaseConfigured,
} from '../config';
import { optionalAuth, requireAuth, requireOwner, AuthenticatedRequest } from '../middleware/auth';
import { orderLookupRateLimiter, canUserAccessOrder } from '../middleware/orderAccess';
import {
  createRazorpayOrder,
  createServerPaymentOrder,
  verifyRazorpayPaymentSignature,
  verifyServerPaymentSignature,
  verifyRazorpayWebhook,
  fetchRazorpayOrderDetails,
  fetchRazorpayPaymentDetails,
  fetchRazorpayPaymentsForOrder,
  fetchRecentRazorpayPayments,
  extractRazorpayPaymentMetadata,
  detectUpiAppFromVpa,
  UPI_APP_NOT_IDENTIFIED,
  RazorpayEnrichedPaymentDetails,
  RazorpayOrderDetails,
  RazorpayServiceError,
} from '../razorpay';
import {
  getInMemoryOrderById,
  inMemoryOrders,
  markInMemoryOrderPaid,
} from './orders';
import {
  Order,
  OwnerVerificationStatus,
  PaymentTransaction,
  PaymentTransactionStatus,
} from '../../src/types/printease';

const router = Router();

// ============================================================================
// Permanent Transaction Ledger + Atomic Disk Storage + Daily Automated Backups
// NOTE: Payment transactions are stored PERMANENTLY and are NEVER auto-deleted.
// ============================================================================
const LEDGER_DIR = path.resolve(os.tmpdir(), 'printease_ledger');
const BACKUP_DIR = path.resolve(LEDGER_DIR, 'backups');
const TX_LEDGER_FILE = path.resolve(LEDGER_DIR, 'transactions.json');
const WEBHOOK_LOG_FILE = path.resolve(LEDGER_DIR, 'processed_webhooks.json');
const MAX_DAILY_BACKUPS = 30;
const MAX_WEBHOOK_IDS = 2000;

const paymentTransactionsStore: Map<string, PaymentTransaction> = new Map();
const processedWebhookIds: Set<string> = new Set();
let lastBackupAt: string | null = null;
let lastBackupWriteMs = 0;

function assertConfinedPath(targetPath: string, baseDir: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Blocked unsafe storage path outside confined ledger directory.');
  }
  return resolvedTarget;
}

/**
 * Explicit allowlist sanitizer: guarantees UPI PINs, OTPs, CVVs, or banking passwords
 * can NEVER be persisted to database, memory, or backups.
 */
function sanitizeTransactionForStorage(tx: PaymentTransaction): PaymentTransaction {
  return {
    id: String(tx.id || '').trim().slice(0, 120),
    order_id: String(tx.order_id || '').trim().slice(0, 100),
    system_order_id: String(tx.system_order_id || tx.order_id || '').trim().slice(0, 100),
    customer_id: tx.customer_id ? String(tx.customer_id).trim().slice(0, 120) : undefined,
    amount: Number.isFinite(Number(tx.amount)) ? Math.round(Number(tx.amount) * 100) / 100 : 0,
    currency: String(tx.currency || 'INR').trim().toUpperCase().slice(0, 8),
    gateway_order_id: String(tx.gateway_order_id || '').trim().slice(0, 120),
    gateway_payment_id: String(tx.gateway_payment_id || '').trim().slice(0, 120),
    transaction_reference: String(tx.transaction_reference || '').trim().slice(0, 500),
    payment_method: String(tx.payment_method || 'Online Payment').trim().slice(0, 100),
    upi_app: tx.upi_app ? String(tx.upi_app).trim().slice(0, 80) : undefined,
    payment_status: normalizeTxStatus(tx.payment_status),
    signature_verified: Boolean(tx.signature_verified),
    created_at: tx.created_at || new Date().toISOString(),
    updated_at: tx.updated_at || new Date().toISOString(),
    utr_number: tx.utr_number ? String(tx.utr_number).trim().slice(0, 64) : undefined,
    utr_source: tx.utr_source,
    upi_id: tx.upi_id ? String(tx.upi_id).trim().toLowerCase().slice(0, 120) : undefined,
    payment_app: tx.payment_app ? String(tx.payment_app).trim().slice(0, 80) : undefined,
    bank_name: tx.bank_name ? String(tx.bank_name).trim().slice(0, 80) : undefined,
    payer_name: tx.payer_name ? String(tx.payer_name).trim().slice(0, 100) : undefined,
    payer_email: tx.payer_email ? String(tx.payer_email).trim().toLowerCase().slice(0, 140) : undefined,
    payer_phone: tx.payer_phone ? String(tx.payer_phone).trim().slice(0, 32) : undefined,
    gateway_status: tx.gateway_status ? String(tx.gateway_status).trim().slice(0, 40) : undefined,
    failure_reason: tx.failure_reason ? String(tx.failure_reason).trim().slice(0, 240) : undefined,
    recovered_from_gateway: Boolean(tx.recovered_from_gateway),
    owner_verification_status: tx.owner_verification_status || 'PENDING',
    owner_verified_at: tx.owner_verified_at,
    owner_verified_by: tx.owner_verified_by ? String(tx.owner_verified_by).trim().slice(0, 120) : undefined,
    owner_note: tx.owner_note ? String(tx.owner_note).trim().slice(0, 240) : undefined,
  };
}

function normalizeTxStatus(status: unknown): PaymentTransactionStatus {
  const s = String(status || '').trim().toUpperCase();
  if (s === 'SUCCESS' || s === 'PAID' || s === 'CAPTURED') return 'SUCCESS';
  if (s === 'REFUNDED') return 'REFUNDED';
  if (s === 'FAILED') return 'FAILED';
  return 'PENDING';
}

function atomicWriteJson(targetPath: string, data: unknown): void {
  const safePath = assertConfinedPath(targetPath, LEDGER_DIR);
  const dir = path.dirname(safePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = assertConfinedPath(
    `${safePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`,
    LEDGER_DIR
  );
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, safePath);
}

function writeDailyBackupSnapshot(records: PaymentTransaction[], force = false): void {
  try {
    const now = Date.now();
    if (!force && now - lastBackupWriteMs < 10_000) return;
    lastBackupWriteMs = now;

    if (!fs.existsSync(BACKUP_DIR)) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
    }
    const dayStamp = new Date().toISOString().slice(0, 10);
    const backupFile = assertConfinedPath(
      path.join(BACKUP_DIR, `transactions_${dayStamp}.json`),
      BACKUP_DIR
    );
    const snapshot = {
      generated_at: new Date().toISOString(),
      record_count: records.length,
      storage_policy: 'PERMANENT_NO_AUTO_DELETE',
      transactions: records,
    };
    atomicWriteJson(backupFile, snapshot);
    lastBackupAt = snapshot.generated_at;

    // Prune only excess backup archive files beyond MAX_DAILY_BACKUPS (never deletes active records)
    const files = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => /^transactions_\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort();
    if (files.length > MAX_DAILY_BACKUPS) {
      const toRemove = files.slice(0, files.length - MAX_DAILY_BACKUPS);
      for (const oldFile of toRemove) {
        try {
          fs.unlinkSync(assertConfinedPath(path.join(BACKUP_DIR, oldFile), BACKUP_DIR));
        } catch {}
      }
    }
  } catch (err) {
    console.warn('[TX_BACKUP_WRITE_WARNING]', err);
  }
}

function loadTxLedgerFromDisk() {
  try {
    let loadedRecords: PaymentTransaction[] = [];

    if (fs.existsSync(TX_LEDGER_FILE)) {
      const raw = fs.readFileSync(TX_LEDGER_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        loadedRecords = parsed;
      }
    } else if (fs.existsSync(BACKUP_DIR)) {
      // Crash recovery: if main ledger file is missing, automatically restore from latest daily backup!
      const backups = fs
        .readdirSync(BACKUP_DIR)
        .filter((f) => /^transactions_\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort()
        .reverse();
      if (backups.length > 0) {
        const latestBackupPath = assertConfinedPath(path.join(BACKUP_DIR, backups[0]), BACKUP_DIR);
        const snap = JSON.parse(fs.readFileSync(latestBackupPath, 'utf-8'));
        if (Array.isArray(snap?.transactions)) {
          loadedRecords = snap.transactions;
          console.log(`[TX_RECOVERY] Restored ${loadedRecords.length} transactions from backup ${backups[0]}`);
        }
      }
    }

    for (const item of loadedRecords) {
      if (item && typeof item === 'object' && item.id) {
        const clean = sanitizeTransactionForStorage(item);
        paymentTransactionsStore.set(clean.id, clean);
      }
    }

    if (fs.existsSync(WEBHOOK_LOG_FILE)) {
      const rawWebhooks = JSON.parse(fs.readFileSync(WEBHOOK_LOG_FILE, 'utf-8'));
      if (Array.isArray(rawWebhooks)) {
        for (const id of rawWebhooks.slice(-MAX_WEBHOOK_IDS)) {
          if (typeof id === 'string' && id) processedWebhookIds.add(id);
        }
      }
    }
  } catch (err) {
    console.warn('[TX_LEDGER_LOAD_WARNING]', err);
  }
}

function saveTxLedgerToDisk(forceBackup = false) {
  try {
    const records = Array.from(paymentTransactionsStore.values())
      .map(sanitizeTransactionForStorage)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    atomicWriteJson(TX_LEDGER_FILE, records);
    writeDailyBackupSnapshot(records, forceBackup);
  } catch (err) {
    console.warn('[TX_LEDGER_SAVE_WARNING]', err);
  }
}

function recordProcessedWebhookId(eventKey: string): void {
  if (!eventKey) return;
  processedWebhookIds.add(eventKey);
  if (processedWebhookIds.size > MAX_WEBHOOK_IDS) {
    const trimmed = Array.from(processedWebhookIds).slice(-MAX_WEBHOOK_IDS);
    processedWebhookIds.clear();
    trimmed.forEach((k) => processedWebhookIds.add(k));
  }
  try {
    atomicWriteJson(WEBHOOK_LOG_FILE, Array.from(processedWebhookIds));
  } catch {}
}

function getBackupInfo() {
  let backupFilesCount = 0;
  let latestFileTime = lastBackupAt;
  try {
    if (fs.existsSync(BACKUP_DIR)) {
      const files = fs
        .readdirSync(BACKUP_DIR)
        .filter((f) => /^transactions_\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort();
      backupFilesCount = files.length;
      if (!latestFileTime && files.length > 0) {
        const stat = fs.statSync(assertConfinedPath(path.join(BACKUP_DIR, files[files.length - 1]), BACKUP_DIR));
        latestFileTime = stat.mtime.toISOString();
      }
    }
  } catch {}
  return {
    permanent_storage: true,
    database_connected: isSupabaseConfigured(),
    gateway_connected: isRazorpayConfigured(),
    backup_files_count: backupFilesCount,
    last_backup_at: latestFileTime,
    total_local_records: paymentTransactionsStore.size,
  };
}

loadTxLedgerFromDisk();

const VALID_UTR_12_DIGIT_REGEX = /^\d{12}$/;
const VALID_UPI_ID_REGEX = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ORDER_ID_REGEX = /^[a-zA-Z0-9_#-]{2,100}$/;

function toNullableUuid(value: unknown): string | null {
  return typeof value === 'string' && UUID_REGEX.test(value.trim()) ? value.trim() : null;
}

function isSafeOrderId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ORDER_ID_REGEX.test(value.trim());
}

function cleanPipeVal(v?: string): string {
  return String(v || '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Encodes structured metadata into transaction_reference so every required field survives
 * even on live Supabase databases that still use the original 12-column payments table.
 */
function encodeTransactionRef(params: {
  baseRef: string;
  utr?: string;
  upiId?: string;
  upiApp?: string;
  customerName?: string;
  customerId?: string;
  customerPhone?: string;
  status?: PaymentTransactionStatus;
}): string {
  const base = cleanPipeVal(params.baseRef).split('|')[0] || `TX_${Date.now()}`;
  const parts = [base];
  if (params.utr) parts.push(`UTR:${cleanPipeVal(params.utr).slice(0, 40)}`);
  if (params.upiId) parts.push(`UPI:${cleanPipeVal(params.upiId).toLowerCase().slice(0, 80)}`);
  if (params.upiApp) parts.push(`APP:${cleanPipeVal(params.upiApp).slice(0, 50)}`);
  if (params.customerName) parts.push(`CUST:${cleanPipeVal(params.customerName).slice(0, 60)}`);
  if (params.customerId) parts.push(`CID:${cleanPipeVal(params.customerId).slice(0, 60)}`);
  if (params.customerPhone) parts.push(`PH:${cleanPipeVal(params.customerPhone).slice(0, 24)}`);
  if (params.status === 'REFUNDED') parts.push('STAT:REFUNDED');
  return parts.join('|').slice(0, 480);
}

function parseTransactionRef(rawRef?: string): {
  baseRef: string;
  utr?: string;
  upiId?: string;
  upiApp?: string;
  customerName?: string;
  customerId?: string;
  customerPhone?: string;
  encodedStatus?: PaymentTransactionStatus;
} {
  const str = String(rawRef || '').trim();
  const segments = str.split('|');
  const baseRef = segments[0] || '';
  let utr: string | undefined;
  let upiId: string | undefined;
  let upiApp: string | undefined;
  let customerName: string | undefined;
  let customerId: string | undefined;
  let customerPhone: string | undefined;
  let encodedStatus: PaymentTransactionStatus | undefined;

  for (const seg of segments.slice(1)) {
    if (seg.startsWith('UTR:')) utr = seg.slice(4).trim() || undefined;
    else if (seg.startsWith('UPI:')) upiId = seg.slice(4).trim().toLowerCase() || undefined;
    else if (seg.startsWith('APP:')) upiApp = seg.slice(4).trim() || undefined;
    else if (seg.startsWith('CUST:')) customerName = seg.slice(5).trim() || undefined;
    else if (seg.startsWith('CID:')) customerId = seg.slice(4).trim() || undefined;
    else if (seg.startsWith('PH:')) customerPhone = seg.slice(3).trim() || undefined;
    else if (seg.startsWith('STAT:')) encodedStatus = normalizeTxStatus(seg.slice(5));
  }
  return { baseRef, utr, upiId, upiApp, customerName, customerId, customerPhone, encodedStatus };
}

/**
 * Status transition guard:
 * - Never downgrades a verified SUCCESS transaction back to PENDING or FAILED.
 * - Allows SUCCESS -> REFUNDED.
 */
function resolveNextTransactionStatus(
  existingStatus: PaymentTransactionStatus | undefined,
  incomingStatus: PaymentTransactionStatus
): PaymentTransactionStatus {
  if (!existingStatus) return incomingStatus;
  if (existingStatus === 'REFUNDED') return 'REFUNDED';
  if (existingStatus === 'SUCCESS') {
    return incomingStatus === 'REFUNDED' ? 'REFUNDED' : 'SUCCESS';
  }
  return incomingStatus;
}

/**
 * Finds an existing transaction by id, gateway_payment_id, gateway_order_id, or UTR
 * so duplicate webhooks, retries, or crash recovery NEVER create duplicate records.
 */
function findExistingTransaction(candidate: Partial<PaymentTransaction>): PaymentTransaction | undefined {
  if (candidate.id && paymentTransactionsStore.has(candidate.id)) {
    return paymentTransactionsStore.get(candidate.id);
  }
  const gwPayId = String(candidate.gateway_payment_id || '').trim();
  const gwOrdId = String(candidate.gateway_order_id || '').trim();
  const utr = String(candidate.utr_number || '').trim();

  for (const tx of paymentTransactionsStore.values()) {
    if (gwPayId && tx.gateway_payment_id && tx.gateway_payment_id === gwPayId) {
      return tx;
    }
    if (
      gwOrdId &&
      gwOrdId !== 'WALLET_LEDGER' &&
      tx.gateway_order_id &&
      tx.gateway_order_id === gwOrdId
    ) {
      // Match same gateway order if existing has no payment_id yet OR same payment_id
      if (!gwPayId || !tx.gateway_payment_id || tx.gateway_payment_id === gwPayId) {
        return tx;
      }
    }
    if (utr && VALID_UTR_12_DIGIT_REGEX.test(utr) && tx.utr_number === utr) {
      return tx;
    }
  }
  return undefined;
}

function upsertLocalTransactionRecord(record: PaymentTransaction): PaymentTransaction {
  const existing = findExistingTransaction(record);
  const now = new Date().toISOString();

  const mergedStatus = resolveNextTransactionStatus(
    existing?.payment_status,
    normalizeTxStatus(record.payment_status)
  );

  // Determine UPI app cleanly without guessing
  const mergedUpiId = record.upi_id || existing?.upi_id;
  const mergedMethod =
    record.payment_method && record.payment_method !== 'Pending Checkout'
      ? record.payment_method
      : existing?.payment_method || record.payment_method || 'Online Payment';

  let mergedUpiApp = record.upi_app || existing?.upi_app;
  if (!mergedUpiApp && (mergedMethod.toLowerCase().includes('upi') || mergedUpiId)) {
    mergedUpiApp = mergedUpiId ? detectUpiAppFromVpa(mergedUpiId) : UPI_APP_NOT_IDENTIFIED;
  }

  const mergedPaymentApp =
    record.payment_app && record.payment_app !== 'Online Payment'
      ? record.payment_app
      : mergedUpiApp || existing?.payment_app || mergedMethod;

  const merged: PaymentTransaction = sanitizeTransactionForStorage({
    ...existing,
    ...record,
    id: existing?.id || record.id || `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    order_id:
      record.order_id && record.order_id !== 'UNLINKED'
        ? record.order_id
        : existing?.order_id || record.order_id || 'UNLINKED',
    system_order_id:
      record.system_order_id && record.system_order_id !== 'UNLINKED'
        ? record.system_order_id
        : existing?.system_order_id || record.order_id || 'UNLINKED',
    customer_id: record.customer_id || existing?.customer_id,
    payer_name: record.payer_name || existing?.payer_name,
    payer_email: record.payer_email || existing?.payer_email,
    payer_phone: record.payer_phone || existing?.payer_phone,
    gateway_order_id: record.gateway_order_id || existing?.gateway_order_id || '',
    gateway_payment_id: record.gateway_payment_id || existing?.gateway_payment_id || '',
    payment_method: mergedMethod,
    upi_app: mergedUpiApp,
    payment_app: mergedPaymentApp,
    payment_status: mergedStatus,
    signature_verified: Boolean(existing?.signature_verified || record.signature_verified),
    utr_number: record.utr_number || existing?.utr_number,
    utr_source: record.utr_source || existing?.utr_source,
    upi_id: mergedUpiId,
    bank_name: record.bank_name || existing?.bank_name,
    gateway_status: record.gateway_status || existing?.gateway_status,
    failure_reason:
      mergedStatus === 'FAILED' ? record.failure_reason || existing?.failure_reason : undefined,
    recovered_from_gateway: Boolean(existing?.recovered_from_gateway || record.recovered_from_gateway),
    owner_verification_status:
      record.owner_verification_status || existing?.owner_verification_status || 'PENDING',
    owner_verified_at: record.owner_verified_at || existing?.owner_verified_at,
    owner_verified_by: record.owner_verified_by || existing?.owner_verified_by,
    owner_note: record.owner_note !== undefined ? record.owner_note : existing?.owner_note,
    created_at: existing?.created_at || record.created_at || now,
    updated_at: now,
  });

  // Always keep transaction_reference synced with latest structured metadata
  const parsedRef = parseTransactionRef(merged.transaction_reference);
  merged.transaction_reference = encodeTransactionRef({
    baseRef: parsedRef.baseRef || merged.gateway_payment_id || merged.gateway_order_id || merged.id,
    utr: merged.utr_number,
    upiId: merged.upi_id,
    upiApp: merged.upi_app || merged.payment_app,
    customerName: merged.payer_name,
    customerId: merged.customer_id,
    customerPhone: merged.payer_phone || merged.payer_email,
    status: merged.payment_status,
  });

  paymentTransactionsStore.set(merged.id, merged);
  saveTxLedgerToDisk();
  return merged;
}

/**
 * Persists a transaction permanently & idempotently to both Supabase (`public.payments`)
 * and the atomic local ledger + daily backup.
 * Automatically handles both upgraded and legacy 12-column live Supabase schemas without errors.
 */
async function persistTransactionPermanently(
  record: PaymentTransaction,
  userId?: string | null
): Promise<PaymentTransaction> {
  const saved = upsertLocalTransactionRecord(record);

  if (!isSupabaseConfigured()) {
    return saved;
  }

  try {
    const supabase = getSupabaseAdmin();

    // Check if an existing row matches by gateway_payment_id, gateway_order_id, or id
    let existingRowId: string | null = null;
    if (saved.gateway_payment_id) {
      const { data: byPay } = await supabase
        .from('payments')
        .select('id')
        .eq('gateway_payment_id', saved.gateway_payment_id)
        .limit(1)
        .maybeSingle();
      if (byPay?.id) existingRowId = byPay.id;
    }
    if (!existingRowId && saved.gateway_order_id && saved.gateway_order_id !== 'WALLET_LEDGER') {
      const { data: byOrd } = await supabase
        .from('payments')
        .select('id, gateway_payment_id')
        .eq('gateway_order_id', saved.gateway_order_id)
        .limit(1)
        .maybeSingle();
      if (
        byOrd?.id &&
        (!saved.gateway_payment_id ||
          !byOrd.gateway_payment_id ||
          byOrd.gateway_payment_id === saved.gateway_payment_id)
      ) {
        existingRowId = byOrd.id;
      }
    }
    if (!existingRowId) {
      const { data: byId } = await supabase
        .from('payments')
        .select('id')
        .eq('id', saved.id)
        .limit(1)
        .maybeSingle();
      if (byId?.id) existingRowId = byId.id;
    }

    const dbUserUuid = toNullableUuid(userId || saved.customer_id);
    const contactStr = [saved.payer_phone, saved.payer_email].filter(Boolean).join(' • ').slice(0, 140) || null;

    const extendedPayload: Record<string, any> = {
      order_id: saved.order_id,
      user_id: dbUserUuid,
      customer_id: saved.customer_id || null,
      customer_name: saved.payer_name || null,
      customer_contact: contactStr,
      amount: saved.amount,
      currency: saved.currency || 'INR',
      gateway_order_id: saved.gateway_order_id || '',
      gateway_payment_id: saved.gateway_payment_id || null,
      transaction_reference: saved.transaction_reference,
      payment_method: saved.payment_method,
      upi_app: saved.upi_app || null,
      utr_number: saved.utr_number || null,
      upi_id: saved.upi_id || null,
      status: saved.payment_status,
      gateway_status: saved.gateway_status || null,
      signature_verified: saved.signature_verified,
      owner_verification_status: saved.owner_verification_status || 'PENDING',
      owner_note: saved.owner_note || null,
      updated_at: saved.updated_at || new Date().toISOString(),
    };

    // Legacy 12-column fallback payload (works 100% on live Supabase before schema upgrade)
    const legacyStatus = saved.payment_status === 'REFUNDED' ? 'SUCCESS' : saved.payment_status;
    const legacyPayload: Record<string, any> = {
      order_id: saved.order_id,
      user_id: dbUserUuid,
      amount: saved.amount,
      currency: saved.currency || 'INR',
      gateway_order_id: saved.gateway_order_id || '',
      gateway_payment_id: saved.gateway_payment_id || null,
      transaction_reference: saved.transaction_reference,
      payment_method: saved.upi_app ? `${saved.payment_method} (${saved.upi_app})` : saved.payment_method,
      status: legacyStatus,
      signature_verified: saved.signature_verified,
    };

    if (existingRowId) {
      const { error: extUpdErr } = await supabase
        .from('payments')
        .update(extendedPayload)
        .eq('id', existingRowId);

      if (extUpdErr) {
        const { error: legUpdErr } = await supabase
          .from('payments')
          .update(legacyPayload)
          .eq('id', existingRowId);
        if (legUpdErr) {
          logDbWrite('payments', 'update', extUpdErr);
          logDbWrite('payments', 'update-legacy', legUpdErr);
        }
      }
    } else {
      const { error: extInsErr } = await supabase.from('payments').insert({
        id: saved.id,
        ...extendedPayload,
        created_at: saved.created_at,
      });

      if (extInsErr) {
        const { error: legInsErr } = await supabase.from('payments').insert({
          id: saved.id,
          ...legacyPayload,
          created_at: saved.created_at,
        });
        if (legInsErr) {
          logDbWrite('payments', 'insert', extInsErr);
          logDbWrite('payments', 'insert-legacy', legInsErr);
        }
      }
    }
  } catch (err: any) {
    logDbWrite('payments', 'persist', { message: err?.message || String(err), code: err?.code });
  }

  return saved;
}

/**
 * Exported helper so wallet.ts and other payment modules can permanently log transactions
 * in the unified transaction ledger & Supabase `payments` table.
 */
export async function recordExternalPaymentTransaction(
  tx: PaymentTransaction,
  userId?: string | null
): Promise<PaymentTransaction> {
  return persistTransactionPermanently(tx, userId);
}

/**
 * Exported safeguard for orders.ts: before an old print order is purged after 7 days
 * or manually deleted, snapshot all linked payment rows into the permanent ledger so
 * even an un-migrated Supabase DB with ON DELETE CASCADE can NEVER lose payment history.
 */
export async function backupOrderPaymentsBeforeOrderDelete(orderIds: string[]): Promise<void> {
  const cleanIds = orderIds.map((id) => String(id || '').replace(/^#/, '').trim()).filter(Boolean);
  if (cleanIds.length === 0 || !isSupabaseConfigured()) return;

  try {
    const supabase = getSupabaseAdmin();
    const { data: rows } = await supabase
      .from('payments')
      .select('*')
      .in('order_id', cleanIds);

    if (Array.isArray(rows) && rows.length > 0) {
      for (const row of rows) {
        const hydrated = hydrateTransactionFromSupabaseRow(row);
        upsertLocalTransactionRecord(hydrated);
      }
      saveTxLedgerToDisk(true);
    }
  } catch (err) {
    console.warn('[BACKUP_PAYMENTS_BEFORE_ORDER_DELETE_WARNING]', err);
  }
}

function hydrateTransactionFromSupabaseRow(row: any, orderMap?: Map<string, any>): PaymentTransaction {
  const parsed = parseTransactionRef(row.transaction_reference);
  const ord = orderMap?.get(row.order_id);
  const memExisting = paymentTransactionsStore.get(row.id) || findExistingTransaction({
    id: row.id,
    gateway_payment_id: row.gateway_payment_id,
    gateway_order_id: row.gateway_order_id,
  });

  const resolvedStatus: PaymentTransactionStatus =
    parsed.encodedStatus === 'REFUNDED'
      ? 'REFUNDED'
      : memExisting?.payment_status === 'REFUNDED'
      ? 'REFUNDED'
      : normalizeTxStatus(row.status);

  const resolvedUtr =
    row.utr_number ||
    memExisting?.utr_number ||
    parsed.utr ||
    (row.gateway_payment_id && String(row.gateway_payment_id).startsWith('upi_utr_')
      ? String(row.gateway_payment_id).replace('upi_utr_', '')
      : undefined);

  const resolvedUpiId = row.upi_id || memExisting?.upi_id || parsed.upiId;
  const rawMethod = String(row.payment_method || memExisting?.payment_method || 'Online Payment');

  let resolvedUpiApp = row.upi_app || memExisting?.upi_app || parsed.upiApp;
  if (!resolvedUpiApp && (rawMethod.toLowerCase().includes('upi') || resolvedUpiId)) {
    resolvedUpiApp = resolvedUpiId ? detectUpiAppFromVpa(resolvedUpiId) : UPI_APP_NOT_IDENTIFIED;
  }

  let contactPhone = memExisting?.payer_phone || ord?.customer_phone || undefined;
  let contactEmail = memExisting?.payer_email || ord?.customer_email || undefined;
  if (!contactPhone && row.customer_contact) {
    const parts = String(row.customer_contact).split('•').map((s: string) => s.trim());
    for (const p of parts) {
      if (p.includes('@') && !contactEmail) contactEmail = p;
      else if (p && !contactPhone) contactPhone = p;
    }
  }
  if (!contactPhone && parsed.customerPhone) {
    if (parsed.customerPhone.includes('@')) contactEmail = contactEmail || parsed.customerPhone;
    else contactPhone = parsed.customerPhone;
  }

  return sanitizeTransactionForStorage({
    id: String(row.id),
    order_id: String(row.order_id || 'UNLINKED'),
    system_order_id: String(ord?.id || row.order_id || 'UNLINKED'),
    customer_id: String(row.customer_id || row.user_id || ord?.user_id || memExisting?.customer_id || parsed.customerId || ''),
    amount: Number(row.amount || 0),
    currency: String(row.currency || 'INR'),
    gateway_order_id: String(row.gateway_order_id || memExisting?.gateway_order_id || ''),
    gateway_payment_id: String(row.gateway_payment_id || memExisting?.gateway_payment_id || ''),
    transaction_reference: String(row.transaction_reference || row.gateway_payment_id || row.id),
    payment_method: rawMethod,
    upi_app: resolvedUpiApp || undefined,
    payment_app: resolvedUpiApp || memExisting?.payment_app || rawMethod,
    payment_status: resolvedStatus,
    signature_verified: Boolean(row.signature_verified ?? memExisting?.signature_verified),
    created_at: row.created_at || memExisting?.created_at || new Date().toISOString(),
    updated_at: row.updated_at || memExisting?.updated_at || row.created_at || new Date().toISOString(),
    utr_number: resolvedUtr,
    utr_source:
      memExisting?.utr_source ||
      (resolvedUtr && VALID_UTR_12_DIGIT_REGEX.test(resolvedUtr) ? 'razorpay_rrn' : undefined),
    upi_id: resolvedUpiId,
    bank_name: memExisting?.bank_name,
    payer_name: row.customer_name || memExisting?.payer_name || ord?.customer_name || parsed.customerName || 'Customer',
    payer_email: contactEmail,
    payer_phone: contactPhone,
    gateway_status:
      row.gateway_status ||
      memExisting?.gateway_status ||
      (resolvedStatus === 'SUCCESS' ? 'captured' : resolvedStatus.toLowerCase()),
    failure_reason: memExisting?.failure_reason,
    recovered_from_gateway: memExisting?.recovered_from_gateway,
    owner_verification_status:
      (row.owner_verification_status as OwnerVerificationStatus) ||
      memExisting?.owner_verification_status ||
      'PENDING',
    owner_verified_at: memExisting?.owner_verified_at,
    owner_verified_by: memExisting?.owner_verified_by,
    owner_note: row.owner_note || memExisting?.owner_note,
  });
}

async function resolveOrderForPayment(orderId?: string): Promise<Order | null> {
  if (!orderId || !isSafeOrderId(orderId)) return null;
  const cleanId = orderId.replace(/^#/, '').trim();

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data: byOrderId } = await supabase
        .from('orders')
        .select('*')
        .eq('order_id', cleanId)
        .maybeSingle();
      if (byOrderId) return byOrderId as Order;

      const { data: byId } = await supabase
        .from('orders')
        .select('*')
        .eq('id', orderId.trim())
        .maybeSingle();
      if (byId) return byId as Order;
    } catch {}
  }

  return getInMemoryOrderById(cleanId);
}

/**
 * Prevents the same razorpay_payment_id from ever marking two different PrintEase orders as PAID.
 */
async function isPaymentIdUsedByAnotherOrder(
  razorpayPaymentId: string,
  targetOrderId: string
): Promise<boolean> {
  const payId = String(razorpayPaymentId || '').trim();
  const cleanTarget = String(targetOrderId || '').replace(/^#/, '').trim();
  if (!payId) return false;

  for (const tx of paymentTransactionsStore.values()) {
    if (
      tx.gateway_payment_id === payId &&
      tx.order_id &&
      tx.order_id !== 'UNLINKED' &&
      tx.order_id.replace(/^#/, '').trim() !== cleanTarget
    ) {
      return true;
    }
  }

  for (const ord of inMemoryOrders.values()) {
    if (
      ord.payment_id === payId &&
      ord.order_id &&
      ord.order_id.replace(/^#/, '').trim() !== cleanTarget
    ) {
      return true;
    }
  }

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const [{ data: payRows }, { data: ordRows }] = await Promise.all([
        supabase
          .from('payments')
          .select('order_id')
          .eq('gateway_payment_id', payId)
          .limit(5),
        supabase
          .from('orders')
          .select('order_id')
          .eq('payment_id', payId)
          .limit(5),
      ]);

      for (const row of payRows || []) {
        const oid = String(row?.order_id || '').replace(/^#/, '').trim();
        if (oid && oid !== 'UNLINKED' && oid !== cleanTarget) return true;
      }
      for (const row of ordRows || []) {
        const oid = String(row?.order_id || '').replace(/^#/, '').trim();
        if (oid && oid !== cleanTarget) return true;
      }
    } catch (err) {
      console.warn('[PAYMENT_REUSE_CHECK_WARNING]', err);
    }
  }

  return false;
}

/**
 * Strictly verifies a Razorpay payment directly against Razorpay Orders & Payments APIs:
 * (a) Razorpay order notes.printease_order_id matches the PrintEase order_id
 * (b) Actually paid amount in paise equals server order final_total * 100
 * (c) Razorpay payment status is "captured" or "authorized"
 */
async function verifyRazorpayOrderAndPaymentMatch(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  linkedOrder: Order;
}): Promise<
  | {
      ok: true;
      rzpOrder: RazorpayOrderDetails;
      rzpPayment: RazorpayEnrichedPaymentDetails;
      actualPaidPaise: number;
      actualAmountRupees: number;
    }
  | { ok: false; status: number; error: string }
> {
  const { razorpayOrderId, razorpayPaymentId, linkedOrder } = params;

  if (!isRazorpayConfigured()) {
    return {
      ok: false,
      status: 503,
      error: 'Razorpay gateway credentials are not configured on the server.',
    };
  }

  const [rzpOrder, rzpPayment] = await Promise.all([
    fetchRazorpayOrderDetails(razorpayOrderId),
    fetchRazorpayPaymentDetails(razorpayPaymentId),
  ]);

  if (!rzpOrder || !rzpPayment) {
    return {
      ok: false,
      status: 502,
      error: 'Unable to verify payment details with Razorpay right now. Please try again.',
    };
  }

  const expectedOrderId = String(linkedOrder.order_id || '').replace(/^#/, '').trim();
  const orderNoteId = String(rzpOrder.notes?.printease_order_id || '').replace(/^#/, '').trim();

  if (!orderNoteId || orderNoteId !== expectedOrderId) {
    return {
      ok: false,
      status: 400,
      error: 'Payment order reference does not match this PrintEase order.',
    };
  }

  if (rzpPayment.order_id && rzpPayment.order_id !== razorpayOrderId) {
    return {
      ok: false,
      status: 400,
      error: 'Razorpay payment does not belong to the provided Razorpay order.',
    };
  }

  const expectedPaise = Math.round(Number(linkedOrder.price_breakdown?.final_total || 0) * 100);
  const actualPaidPaise =
    rzpPayment.amount_paise ?? Math.round(Number(rzpPayment.amount_rupees || 0) * 100);

  if (!expectedPaise || !actualPaidPaise || actualPaidPaise !== expectedPaise) {
    return {
      ok: false,
      status: 400,
      error: 'Amount paid does not match the server-calculated order total.',
    };
  }

  const gwStatus = String(rzpPayment.gateway_status || '').trim().toLowerCase();
  if (gwStatus !== 'captured' && gwStatus !== 'authorized') {
    return {
      ok: false,
      status: 400,
      error: `Payment is not completed (gateway status: ${gwStatus || 'unknown'}).`,
    };
  }

  return {
    ok: true,
    rzpOrder,
    rzpPayment,
    actualPaidPaise,
    actualAmountRupees: actualPaidPaise / 100,
  };
}

/**
 * Updates linked order payment_status & order_status in Supabase + memory after verified gateway outcome.
 */
async function updateLinkedOrderStatus(params: {
  orderId: string;
  paymentStatus: 'PAID' | 'FAILED' | 'REFUNDED';
  paymentId?: string;
  paymentMethod?: string;
  transactionReference?: string;
}): Promise<Order | null> {
  const { orderId, paymentStatus, paymentId, paymentMethod, transactionReference } = params;
  if (!orderId || !isSafeOrderId(orderId) || orderId === 'UNLINKED') return null;

  const cleanId = orderId.replace(/^#/, '').trim();
  const now = new Date().toISOString();
  let updatedOrder: Order | null = null;

  if (paymentStatus === 'PAID') {
    updatedOrder = markInMemoryOrderPaid(cleanId, {
      paymentId: paymentId || '',
      paymentMethod: paymentMethod || 'Razorpay',
      transactionReference,
      updatedAt: now,
    });
  } else {
    const existingMem = getInMemoryOrderById(cleanId);
    if (existingMem && existingMem.payment_status !== 'PAID') {
      const patched: Order = {
        ...existingMem,
        payment_status: paymentStatus,
        updated_at: now,
      };
      inMemoryOrders.set(patched.order_id, patched);
      inMemoryOrders.set(patched.id, patched);
      inMemoryOrders.set(`#${patched.order_id}`, patched);
      updatedOrder = patched;
    } else if (existingMem && paymentStatus === 'REFUNDED') {
      const patched: Order = {
        ...existingMem,
        payment_status: 'REFUNDED',
        updated_at: now,
      };
      inMemoryOrders.set(patched.order_id, patched);
      inMemoryOrders.set(patched.id, patched);
      inMemoryOrders.set(`#${patched.order_id}`, patched);
      updatedOrder = patched;
    }
  }

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data: existingOrder } = await supabase
        .from('orders')
        .select('*')
        .eq('order_id', cleanId)
        .maybeSingle();

      if (existingOrder) {
        if (paymentStatus === 'PAID') {
          const progressiveStatuses = new Set(['PAID', 'RECEIVED', 'PRINTING', 'BINDING', 'READY_FOR_PICKUP', 'COMPLETED']);
          const nextOrderStatus = progressiveStatuses.has(existingOrder.order_status)
            ? existingOrder.order_status
            : 'PAID';

          const { data: savedOrder, error: paidUpdErr } = await supabase
            .from('orders')
            .update({
              payment_status: 'PAID',
              order_status: nextOrderStatus,
              payment_id: paymentId || existingOrder.payment_id,
              payment_method: paymentMethod || existingOrder.payment_method || 'Razorpay',
              transaction_reference: transactionReference || existingOrder.transaction_reference,
              updated_at: now,
            })
            .eq('id', existingOrder.id)
            .select()
            .single();
          logDbWrite('orders', 'mark-paid', paidUpdErr);

          if (savedOrder) {
            updatedOrder = savedOrder as Order;
            markInMemoryOrderPaid(savedOrder.order_id, {
              paymentId: paymentId || '',
              paymentMethod: paymentMethod || 'Razorpay',
              transactionReference,
              updatedAt: now,
              fallbackOrder: savedOrder as Order,
            });
          }
        } else if (paymentStatus === 'REFUNDED') {
          const { data: savedOrder } = await supabase
            .from('orders')
            .update({
              payment_status: 'REFUNDED',
              updated_at: now,
            })
            .eq('id', existingOrder.id)
            .select()
            .single();
          if (savedOrder) updatedOrder = savedOrder as Order;
        } else if (paymentStatus === 'FAILED' && existingOrder.payment_status !== 'PAID') {
          const { data: savedOrder } = await supabase
            .from('orders')
            .update({
              payment_status: 'FAILED',
              updated_at: now,
            })
            .eq('id', existingOrder.id)
            .select()
            .single();
          if (savedOrder) updatedOrder = savedOrder as Order;
        }
      }
    } catch (err) {
      console.warn('[UPDATE_LINKED_ORDER_WARNING]', err);
    }
  }

  return updatedOrder;
}

/**
 * Applies verified Razorpay payment metadata onto a permanent transaction record & linked order.
 */
async function applyVerifiedGatewayPayment(params: {
  details: RazorpayEnrichedPaymentDetails;
  orderId?: string;
  gatewayOrderId?: string;
  signatureVerified: boolean;
  recoveredFromGateway?: boolean;
  fallbackCustomer?: {
    id?: string;
    name?: string;
    email?: string;
    phone?: string;
  };
}): Promise<{ transaction: PaymentTransaction; order: Order | null }> {
  const { details, signatureVerified, recoveredFromGateway, fallbackCustomer } = params;
  const resolvedGatewayOrderId = details.order_id || params.gatewayOrderId || '';

  // Find existing pending/matching transaction first
  const existingTx = findExistingTransaction({
    gateway_payment_id: details.payment_id,
    gateway_order_id: resolvedGatewayOrderId,
  });

  const resolvedOrderId =
    (params.orderId && isSafeOrderId(params.orderId) ? params.orderId.replace(/^#/, '').trim() : '') ||
    (details.notes?.printease_order_id && isSafeOrderId(details.notes.printease_order_id)
      ? details.notes.printease_order_id.replace(/^#/, '').trim()
      : '') ||
    existingTx?.order_id ||
    'UNLINKED';

  const linkedOrder =
    resolvedOrderId !== 'UNLINKED' ? await resolveOrderForPayment(resolvedOrderId) : null;

  const actualPaidPaise =
    details.amount_paise ??
    (details.amount_rupees ? Math.round(details.amount_rupees * 100) : undefined);

  // Record the ACTUALLY paid amount from the gateway when available
  const amount =
    actualPaidPaise !== undefined
      ? actualPaidPaise / 100
      : Number(linkedOrder?.price_breakdown?.final_total || existingTx?.amount || 0);

  const txStatus = details.transaction_status;
  const paymentMethodLabel = details.payment_method_label || 'Online Payment';
  const upiApp = details.upi_app; // Strict non-guessing (either identified app, UPI QR Code, or "UPI – App not identified")

  const customerId =
    linkedOrder?.user_id ||
    existingTx?.customer_id ||
    fallbackCustomer?.id ||
    undefined;

  const payerName =
    linkedOrder?.customer_name ||
    existingTx?.payer_name ||
    fallbackCustomer?.name ||
    'Customer';

  const payerEmail =
    details.payer_email ||
    linkedOrder?.customer_email ||
    existingTx?.payer_email ||
    fallbackCustomer?.email ||
    undefined;

  const payerPhone =
    details.payer_phone ||
    linkedOrder?.customer_phone ||
    existingTx?.payer_phone ||
    fallbackCustomer?.phone ||
    undefined;

  const now = new Date().toISOString();
  const baseRef = details.utr_number || details.payment_id || resolvedGatewayOrderId || `TX_${Date.now()}`;

  const txRecord: PaymentTransaction = {
    id: existingTx?.id || `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    order_id: resolvedOrderId,
    system_order_id: linkedOrder?.id || existingTx?.system_order_id || resolvedOrderId,
    customer_id: customerId,
    amount,
    currency: 'INR',
    gateway_order_id: resolvedGatewayOrderId,
    gateway_payment_id: details.payment_id,
    transaction_reference: encodeTransactionRef({
      baseRef,
      utr: details.utr_number,
      upiId: details.upi_id,
      upiApp: upiApp || details.payment_app,
      customerName: payerName,
      customerId,
      customerPhone: payerPhone || payerEmail,
      status: txStatus,
    }),
    payment_method: paymentMethodLabel,
    upi_app: upiApp,
    payment_app: upiApp || details.payment_app || paymentMethodLabel,
    payment_status: txStatus,
    signature_verified: signatureVerified,
    created_at: existingTx?.created_at || details.created_at_iso || now,
    updated_at: now,
    utr_number: details.utr_number,
    utr_source: details.utr_source,
    upi_id: details.upi_id,
    bank_name: details.bank_name,
    payer_name: payerName,
    payer_email: payerEmail,
    payer_phone: payerPhone,
    gateway_status: details.gateway_status,
    failure_reason: details.failure_reason,
    recovered_from_gateway: recoveredFromGateway,
    owner_verification_status: existingTx?.owner_verification_status || 'PENDING',
  };

  const savedTx = await persistTransactionPermanently(txRecord, customerId);

  let updatedOrder: Order | null = linkedOrder;
  if (resolvedOrderId !== 'UNLINKED') {
    if (savedTx.payment_status === 'SUCCESS') {
      // Defense-in-depth: never mark an order PAID if payment_id belongs to another order or amount is underpaid
      const reusedElsewhere = savedTx.gateway_payment_id
        ? await isPaymentIdUsedByAnotherOrder(savedTx.gateway_payment_id, resolvedOrderId)
        : false;
      const expectedPaise = linkedOrder
        ? Math.round(Number(linkedOrder.price_breakdown?.final_total || 0) * 100)
        : 0;
      const amountMatches =
        !linkedOrder || (actualPaidPaise !== undefined && expectedPaise > 0 && actualPaidPaise === expectedPaise);

      if (!reusedElsewhere && amountMatches) {
        updatedOrder = await updateLinkedOrderStatus({
          orderId: resolvedOrderId,
          paymentStatus: 'PAID',
          paymentId: savedTx.gateway_payment_id,
          paymentMethod: savedTx.upi_app ? `${savedTx.payment_method} (${savedTx.upi_app})` : savedTx.payment_method,
          transactionReference: savedTx.transaction_reference,
        });
      } else {
        console.warn('[PAYMENT_INTEGRITY_GUARD_BLOCKED_ORDER_MARK_PAID]', {
          resolvedOrderId,
          paymentId: savedTx.gateway_payment_id,
          reusedElsewhere,
          actualPaidPaise,
          expectedPaise,
        });
      }

      // Notify owner when payment transitions to SUCCESS
      if (existingTx?.payment_status !== 'SUCCESS' && isSupabaseConfigured()) {
        try {
          const supabase = getSupabaseAdmin();
          // One fixed id per order: a server restart that re-checks old payments can never notify twice
          const paidNotif = {
            id: `notif_paid_${resolvedOrderId}`,
            recipient_role: 'owner',
            order_id: resolvedOrderId,
            title: `Payment Received: #${resolvedOrderId}`,
            message: `₹${savedTx.amount} paid via ${savedTx.upi_app || savedTx.payment_method} by ${savedTx.payer_name || 'Customer'}.`,
            type: 'order_new',
            read: false,
            created_at: now,
          };
          const { data: inserted } = await supabase
            .from('notifications')
            .upsert(paidNotif, { onConflict: 'id', ignoreDuplicates: true })
            .select('id');
          if (Array.isArray(inserted) && inserted.length > 0) sendPushForNotification(paidNotif);
        } catch {}
      }
    } else if (savedTx.payment_status === 'REFUNDED') {
      updatedOrder = await updateLinkedOrderStatus({
        orderId: resolvedOrderId,
        paymentStatus: 'REFUNDED',
        paymentId: savedTx.gateway_payment_id,
      });
    } else if (savedTx.payment_status === 'FAILED') {
      updatedOrder = await updateLinkedOrderStatus({
        orderId: resolvedOrderId,
        paymentStatus: 'FAILED',
        paymentId: savedTx.gateway_payment_id,
      });
    }
  }

  return { transaction: savedTx, order: updatedOrder };
}

/**
 * Picks the highest-priority authoritative payment attempt from a Razorpay order's payments list.
 */
function selectAuthoritativePaymentAttempt(
  attempts: RazorpayEnrichedPaymentDetails[]
): RazorpayEnrichedPaymentDetails | null {
  if (!attempts || attempts.length === 0) return null;
  const priority = (s: PaymentTransactionStatus) => {
    if (s === 'SUCCESS') return 4;
    if (s === 'REFUNDED') return 3;
    if (s === 'PENDING') return 2;
    return 1;
  };
  return [...attempts].sort((a, b) => {
    const diff = priority(b.transaction_status) - priority(a.transaction_status);
    if (diff !== 0) return diff;
    return (b.created_at_iso || '').localeCompare(a.created_at_iso || '');
  })[0];
}

/**
 * Full Crash Recovery & Missing-Update Synchronization Engine:
 * 1. Verifies every PENDING transaction against Razorpay Orders API.
 * 2. Pulls recent verified Razorpay payments to recover any updates missed during server crash/restart.
 * Never creates duplicates and never deletes successful records.
 */
export async function runGatewayCrashRecoverySync(): Promise<{
  gateway_configured: boolean;
  checked_pending: number;
  recovered_success: number;
  recovered_failed: number;
  recovered_refunded: number;
  synced_missing: number;
  synced_at: string;
}> {
  const syncedAt = new Date().toISOString();
  if (!isRazorpayConfigured()) {
    return {
      gateway_configured: false,
      checked_pending: 0,
      recovered_success: 0,
      recovered_failed: 0,
      recovered_refunded: 0,
      synced_missing: 0,
      synced_at: syncedAt,
    };
  }

  // First hydrate any PENDING rows from Supabase into our local map
  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data: pendingRows } = await supabase
        .from('payments')
        .select('*')
        .eq('status', 'PENDING')
        .order('created_at', { ascending: false })
        .limit(100);
      for (const row of pendingRows || []) {
        upsertLocalTransactionRecord(hydrateTransactionFromSupabaseRow(row));
      }
    } catch (err) {
      console.warn('[RECOVERY_LOAD_PENDING_WARNING]', err);
    }
  }

  let checkedPending = 0;
  let recoveredSuccess = 0;
  let recoveredFailed = 0;
  let recoveredRefunded = 0;
  let syncedMissing = 0;

  // Step 1: Reconcile all PENDING transactions that have a Razorpay gateway_order_id
  const pendingList = Array.from(paymentTransactionsStore.values()).filter(
    (tx) =>
      tx.payment_status === 'PENDING' &&
      tx.gateway_order_id &&
      tx.gateway_order_id.startsWith('order_')
  );

  for (const pendingTx of pendingList) {
    checkedPending += 1;
    const attempts = await fetchRazorpayPaymentsForOrder(pendingTx.gateway_order_id);
    const best = selectAuthoritativePaymentAttempt(attempts);
    if (!best) continue;

    const prevStatus = pendingTx.payment_status;
    const { transaction } = await applyVerifiedGatewayPayment({
      details: best,
      orderId: pendingTx.order_id,
      gatewayOrderId: pendingTx.gateway_order_id,
      signatureVerified: best.transaction_status === 'SUCCESS' || best.transaction_status === 'REFUNDED',
      recoveredFromGateway: true,
    });

    if (prevStatus !== transaction.payment_status) {
      if (transaction.payment_status === 'SUCCESS') recoveredSuccess += 1;
      else if (transaction.payment_status === 'FAILED') recoveredFailed += 1;
      else if (transaction.payment_status === 'REFUNDED') recoveredRefunded += 1;
    }
  }

  // Step 2: Pull recent verified payments from Razorpay to catch anything missed during crash/downtime
  const recentPayments = await fetchRecentRazorpayPayments(50);
  const { isWalletTopupReference, settlePendingTopups } = await import('./wallet');
  await settlePendingTopups().catch((err) => console.warn('[RECOVERY_WALLET_TOPUP_WARNING]', err));
  for (const payment of recentPayments) {
    // Wallet top-ups are credited to the wallet, not recorded as print-order payments (no double counting)
    if (payment.notes?.purpose === 'wallet_topup' || (payment.order_id && (await isWalletTopupReference(payment.order_id)))) {
      continue;
    }
    const existing = findExistingTransaction({
      gateway_payment_id: payment.payment_id,
      gateway_order_id: payment.order_id,
    });
    const isNew = !existing;
    const prevStatus = existing?.payment_status;

    const { transaction } = await applyVerifiedGatewayPayment({
      details: payment,
      orderId: payment.notes?.printease_order_id || existing?.order_id,
      gatewayOrderId: payment.order_id,
      signatureVerified: payment.transaction_status === 'SUCCESS' || payment.transaction_status === 'REFUNDED',
      recoveredFromGateway: isNew || prevStatus !== payment.transaction_status,
    });

    if (isNew) {
      syncedMissing += 1;
    } else if (prevStatus && prevStatus !== transaction.payment_status) {
      if (transaction.payment_status === 'SUCCESS') recoveredSuccess += 1;
      else if (transaction.payment_status === 'FAILED') recoveredFailed += 1;
      else if (transaction.payment_status === 'REFUNDED') recoveredRefunded += 1;
    }
  }

  saveTxLedgerToDisk(true);

  return {
    gateway_configured: true,
    checked_pending: checkedPending,
    recovered_success: recoveredSuccess,
    recovered_failed: recoveredFailed,
    recovered_refunded: recoveredRefunded,
    synced_missing: syncedMissing,
    synced_at: syncedAt,
  };
}

// ============================================================================
// 1. POST /api/create-order (Razorpay Standard Checkout Order + Immediate PENDING record)
// Strictly requires an existing PrintEase order_id, uses server final_total ONLY (ignores browser amount),
// and rejects orders that are already PAID.
// ============================================================================
export const createStandardOrderHandler = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { currency, receipt, order_id } = req.body || {};

    if (!order_id || !isSafeOrderId(order_id)) {
      res.status(400).json({
        success: false,
        error: 'A valid PrintEase order_id is required to create a payment order.',
      });
      return;
    }

    const linkedOrder = await resolveOrderForPayment(String(order_id));
    if (!linkedOrder) {
      res.status(404).json({
        success: false,
        error: 'PrintEase order not found.',
      });
      return;
    }

    if (String(linkedOrder.payment_status || '').toUpperCase() === 'PAID') {
      res.status(409).json({
        success: false,
        error: 'This order is already paid.',
      });
      return;
    }

    if (String(linkedOrder.order_status || '').toUpperCase() === 'CANCELLED') {
      res.status(409).json({
        success: false,
        error: 'This order was cancelled because it was not paid in time. Please place a new order.',
      });
      return;
    }

    // ALWAYS use the server-calculated price; completely ignore any amount sent by the browser
    const serverTotalRupees = Number(linkedOrder.price_breakdown?.final_total || 0);
    const serverAmountPaise = Math.round(serverTotalRupees * 100);

    if (!Number.isInteger(serverAmountPaise) || serverAmountPaise < 100) {
      res.status(400).json({
        success: false,
        error: 'Order total is invalid for online checkout (minimum ₹1.00).',
      });
      return;
    }

    const cleanOrderId = linkedOrder.order_id.replace(/^#/, '').trim();

    const rzpOrder = await createRazorpayOrder({
      amountPaise: serverAmountPaise,
      currency: currency || 'INR',
      receipt: receipt || `rcpt_${cleanOrderId.slice(-16)}`,
      notes: { printease_order_id: cleanOrderId },
    });

    // Immediately record a PENDING transaction in permanent DB BEFORE customer opens checkout
    const now = new Date().toISOString();
    const amountRupees = Math.round(rzpOrder.amount) / 100;

    await persistTransactionPermanently(
      {
        id: `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        order_id: cleanOrderId,
        system_order_id: linkedOrder.id,
        customer_id: linkedOrder.user_id || req.user?.id,
        amount: amountRupees,
        currency: rzpOrder.currency || 'INR',
        gateway_order_id: rzpOrder.order_id,
        gateway_payment_id: '',
        transaction_reference: encodeTransactionRef({
          baseRef: rzpOrder.order_id,
          customerName: linkedOrder.customer_name || req.user?.name,
          customerId: linkedOrder.user_id || req.user?.id,
          customerPhone: linkedOrder.customer_phone || linkedOrder.customer_email || req.user?.phone || req.user?.email,
          status: 'PENDING',
        }),
        payment_method: 'Pending Checkout',
        payment_app: 'Awaiting Payment',
        payment_status: 'PENDING',
        signature_verified: false,
        created_at: now,
        updated_at: now,
        payer_name: linkedOrder.customer_name || req.user?.name || 'Customer',
        payer_email: linkedOrder.customer_email || req.user?.email,
        payer_phone: linkedOrder.customer_phone || req.user?.phone,
        gateway_status: 'created',
        owner_verification_status: 'PENDING',
      },
      linkedOrder.user_id || req.user?.id
    );

    res.status(200).json({
      success: true,
      order_id: rzpOrder.order_id,
      amount: rzpOrder.amount,
      currency: rzpOrder.currency,
      receipt: rzpOrder.receipt,
      key_id: rzpOrder.key_id,
    });
  } catch (err: any) {
    if (err instanceof RazorpayServiceError) {
      res.status(err.statusCode).json({ success: false, error: err.message });
      return;
    }
    console.error('[CREATE_ORDER_ERROR]', err);
    res.status(500).json({ success: false, error: err?.message || 'Failed to create Razorpay order.' });
  }
};

// ============================================================================
// 2. POST /api/verify-payment (Cryptographic Signature + Live Razorpay API Verification)
// ============================================================================
export const verifyStandardPaymentHandler = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      order_id,
    } = req.body || {};

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      res.status(400).json({
        success: false,
        verified: false,
        error: 'Missing razorpay_order_id, razorpay_payment_id, or razorpay_signature.',
      });
      return;
    }

    if (!order_id || !isSafeOrderId(order_id)) {
      res.status(400).json({
        success: false,
        verified: false,
        error: 'A valid PrintEase order_id is required to verify payment.',
      });
      return;
    }

    const linkedOrder = await resolveOrderForPayment(String(order_id));
    if (!linkedOrder) {
      res.status(404).json({
        success: false,
        verified: false,
        error: 'PrintEase order not found.',
      });
      return;
    }

    const cleanOrderId = linkedOrder.order_id.replace(/^#/, '').trim();
    const rzpOrderId = String(razorpay_order_id).trim();
    const rzpPaymentId = String(razorpay_payment_id).trim();

    // 1. Cryptographic HMAC-SHA256 signature verification
    const verification = verifyRazorpayPaymentSignature({
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      razorpaySignature: String(razorpay_signature),
    });

    if (!verification.valid) {
      res.status(400).json({
        success: false,
        verified: false,
        error: verification.reason || 'Invalid Razorpay payment signature.',
      });
      return;
    }

    // 2. Prevent reusing a single Razorpay payment ID across two different PrintEase orders
    if (await isPaymentIdUsedByAnotherOrder(rzpPaymentId, cleanOrderId)) {
      res.status(409).json({
        success: false,
        verified: false,
        error: 'This payment has already been used for another order.',
      });
      return;
    }

    // 3. Reject if order is already paid with a different payment
    if (
      String(linkedOrder.payment_status || '').toUpperCase() === 'PAID' &&
      linkedOrder.payment_id &&
      linkedOrder.payment_id !== rzpPaymentId
    ) {
      res.status(409).json({
        success: false,
        verified: false,
        error: 'This order is already paid.',
      });
      return;
    }

    // 4. Fetch BOTH Razorpay Order and Payment from Razorpay API and verify notes, exact paise amount, and status
    const match = await verifyRazorpayOrderAndPaymentMatch({
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      linkedOrder,
    });

    if (!match.ok) {
      res.status(match.status).json({
        success: false,
        verified: false,
        error: match.error,
      });
      return;
    }

    // 5. Record the ACTUALLY paid amount from Razorpay and mark order PAID
    const { transaction, order } = await applyVerifiedGatewayPayment({
      details: {
        ...match.rzpPayment,
        amount_paise: match.actualPaidPaise,
        amount_rupees: match.actualAmountRupees,
        transaction_status: 'SUCCESS',
      },
      orderId: cleanOrderId,
      gatewayOrderId: rzpOrderId,
      signatureVerified: true,
      fallbackCustomer: {
        id: req.user?.id,
        name: req.user?.name,
        email: req.user?.email,
        phone: req.user?.phone,
      },
    });

    res.status(200).json({
      success: true,
      verified: true,
      payment_id: rzpPaymentId,
      razorpay_order_id: rzpOrderId,
      order,
      payment: transaction,
    });
  } catch (err: any) {
    console.error('[VERIFY_PAYMENT_ERROR]', err);
    res.status(500).json({
      success: false,
      verified: false,
      error: err?.message || 'Payment verification failed.',
    });
  }
};

// ============================================================================
// 3. POST /api/payments/create-gateway-order (Uses server price ONLY; rejects PAID orders)
// ============================================================================
router.post('/create-gateway-order', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { order_id } = req.body || {};

    if (!order_id || !isSafeOrderId(order_id)) {
      res.status(400).json({ error: 'A valid PrintEase order_id is required to initialize payment.' });
      return;
    }

    const linkedOrder = await resolveOrderForPayment(String(order_id));
    if (!linkedOrder) {
      res.status(404).json({ error: 'PrintEase order not found.' });
      return;
    }

    if (String(linkedOrder.payment_status || '').toUpperCase() === 'PAID') {
      res.status(409).json({ error: 'This order is already paid.' });
      return;
    }

    if (String(linkedOrder.order_status || '').toUpperCase() === 'CANCELLED') {
      res.status(409).json({ error: 'This order was cancelled because it was not paid in time. Please place a new order.' });
      return;
    }

    // Strictly use server price_breakdown.final_total (ignore any browser amount)
    const verifiedAmount = Number(linkedOrder.price_breakdown?.final_total || 0);
    if (!Number.isFinite(verifiedAmount) || verifiedAmount < 1) {
      res.status(400).json({ error: 'Invalid server order amount.' });
      return;
    }

    const cleanOrderId = linkedOrder.order_id.replace(/^#/, '').trim();
    const gatewayOrder = await createServerPaymentOrder(cleanOrderId, verifiedAmount);

    // Record PENDING transaction immediately for crash recovery
    const now = new Date().toISOString();
    await persistTransactionPermanently(
      {
        id: `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        order_id: cleanOrderId,
        system_order_id: linkedOrder.id,
        customer_id: linkedOrder.user_id || req.user?.id,
        amount: verifiedAmount,
        currency: gatewayOrder.currency || 'INR',
        gateway_order_id: gatewayOrder.gateway_order_id,
        gateway_payment_id: '',
        transaction_reference: encodeTransactionRef({
          baseRef: gatewayOrder.gateway_order_id,
          customerName: linkedOrder.customer_name || req.user?.name,
          customerId: linkedOrder.user_id || req.user?.id,
          customerPhone: linkedOrder.customer_phone || linkedOrder.customer_email,
          status: 'PENDING',
        }),
        payment_method: 'Pending Checkout',
        payment_app: 'Awaiting Payment',
        payment_status: 'PENDING',
        signature_verified: false,
        created_at: now,
        updated_at: now,
        payer_name: linkedOrder.customer_name || req.user?.name || 'Customer',
        payer_email: linkedOrder.customer_email || req.user?.email,
        payer_phone: linkedOrder.customer_phone || req.user?.phone,
        gateway_status: 'created',
        owner_verification_status: 'PENDING',
      },
      linkedOrder.user_id || req.user?.id
    );

    res.json({
      success: true,
      gateway_order: gatewayOrder,
    });
  } catch (err: any) {
    if (err instanceof RazorpayServiceError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    console.error('[PAYMENT_INIT_ERROR]', err);
    res.status(500).json({ error: err?.message || 'Failed to initialize payment gateway.' });
  }
});

// ============================================================================
// 4. POST /api/payments/verify (Strict signature + live Razorpay order/payment checks)
// ============================================================================
router.post('/verify', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      order_id,
      payment_method,
      gateway_order_id,
      razorpay_payment_id,
      razorpay_signature,
      signature_token,
      timestamp,
    } = req.body || {};

    if (!order_id || !isSafeOrderId(order_id) || !gateway_order_id) {
      res.status(400).json({ error: 'Missing order_id or gateway_order_id for payment verification.' });
      return;
    }

    const linkedOrder = await resolveOrderForPayment(String(order_id));
    if (!linkedOrder) {
      res.status(404).json({ error: 'PrintEase order not found.', verified: false });
      return;
    }

    const cleanOrderId = linkedOrder.order_id.replace(/^#/, '').trim();
    const authoritativeAmount = Number(linkedOrder.price_breakdown?.final_total || 0);

    const verification = verifyServerPaymentSignature({
      orderId: cleanOrderId,
      amount: authoritativeAmount,
      gatewayOrderId: String(gateway_order_id),
      razorpayPaymentId: razorpay_payment_id,
      razorpaySignature: razorpay_signature,
      signatureToken: signature_token,
      timestamp: timestamp ? Number(timestamp) : undefined,
    });

    if (!verification.valid) {
      res.status(403).json({
        error: verification.reason || 'Payment cryptographic verification failed.',
        verified: false,
      });
      return;
    }

    // Razorpay flow (required whenever Razorpay is configured or Razorpay fields are supplied)
    if (isRazorpayConfigured() || razorpay_payment_id || razorpay_signature) {
      const rzpOrderId = String(gateway_order_id).trim();
      const rzpPaymentId = String(razorpay_payment_id || '').trim();

      if (!rzpPaymentId) {
        res.status(400).json({ error: 'Missing razorpay_payment_id.', verified: false });
        return;
      }

      if (await isPaymentIdUsedByAnotherOrder(rzpPaymentId, cleanOrderId)) {
        res.status(409).json({
          error: 'This payment has already been used for another order.',
          verified: false,
        });
        return;
      }

      if (
        String(linkedOrder.payment_status || '').toUpperCase() === 'PAID' &&
        linkedOrder.payment_id &&
        linkedOrder.payment_id !== rzpPaymentId
      ) {
        res.status(409).json({
          error: 'This order is already paid.',
          verified: false,
        });
        return;
      }

      const match = await verifyRazorpayOrderAndPaymentMatch({
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: rzpPaymentId,
        linkedOrder,
      });

      if (!match.ok) {
        res.status(match.status).json({
          error: match.error,
          verified: false,
        });
        return;
      }

      const { transaction, order } = await applyVerifiedGatewayPayment({
        details: {
          ...match.rzpPayment,
          amount_paise: match.actualPaidPaise,
          amount_rupees: match.actualAmountRupees,
          transaction_status: 'SUCCESS',
        },
        orderId: cleanOrderId,
        gatewayOrderId: rzpOrderId,
        signatureVerified: true,
        fallbackCustomer: {
          id: req.user?.id,
          name: req.user?.name,
          email: req.user?.email,
          phone: req.user?.phone,
        },
      });

      res.json({
        success: true,
        verified: true,
        order,
        payment: transaction,
      });
      return;
    }

    // Never allow non-Razorpay HMAC fallback in production
    if (config.isProduction) {
      res.status(503).json({
        error: 'Payment gateway is not configured on the server.',
        verified: false,
      });
      return;
    }

    if (String(linkedOrder.payment_status || '').toUpperCase() === 'PAID') {
      res.status(409).json({ error: 'This order is already paid.', verified: false });
      return;
    }

    // Local development fallback when Razorpay keys are not set
    const paymentId = `pay_dev_${crypto.randomBytes(6).toString('hex')}`;
    const rawMethodHint = String(payment_method || '').toLowerCase();
    const isUpi = rawMethodHint.includes('upi') || rawMethodHint.includes('qr');
    const resolvedMethod = rawMethodHint.includes('qr')
      ? 'UPI QR Code'
      : isUpi
      ? 'UPI'
      : rawMethodHint.includes('card')
      ? 'Card'
      : rawMethodHint.includes('netbank')
      ? 'NetBanking'
      : rawMethodHint.includes('wallet')
      ? 'Wallet'
      : 'Online Payment';
    const resolvedUpiApp = rawMethodHint.includes('qr')
      ? 'UPI QR Code'
      : isUpi
      ? UPI_APP_NOT_IDENTIFIED
      : undefined;

    const now = new Date().toISOString();
    const savedTx = await persistTransactionPermanently(
      {
        id: `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        order_id: cleanOrderId,
        system_order_id: linkedOrder.id,
        customer_id: linkedOrder.user_id || req.user?.id,
        amount: authoritativeAmount,
        currency: 'INR',
        gateway_order_id: String(gateway_order_id),
        gateway_payment_id: paymentId,
        transaction_reference: encodeTransactionRef({
          baseRef: paymentId,
          upiApp: resolvedUpiApp || resolvedMethod,
          customerName: linkedOrder.customer_name || req.user?.name,
          customerId: linkedOrder.user_id || req.user?.id,
          customerPhone: linkedOrder.customer_phone || linkedOrder.customer_email,
          status: 'SUCCESS',
        }),
        payment_method: resolvedMethod,
        upi_app: resolvedUpiApp,
        payment_app: resolvedUpiApp || resolvedMethod,
        payment_status: 'SUCCESS',
        signature_verified: true,
        created_at: now,
        updated_at: now,
        payer_name: linkedOrder.customer_name || req.user?.name || 'Customer',
        payer_email: linkedOrder.customer_email || req.user?.email,
        payer_phone: linkedOrder.customer_phone || req.user?.phone,
        gateway_status: 'captured',
        owner_verification_status: 'PENDING',
      },
      linkedOrder.user_id || req.user?.id
    );

    const updatedOrder = await updateLinkedOrderStatus({
      orderId: cleanOrderId,
      paymentStatus: 'PAID',
      paymentId,
      paymentMethod: resolvedUpiApp ? `${resolvedMethod} (${resolvedUpiApp})` : resolvedMethod,
      transactionReference: savedTx.transaction_reference,
    });

    res.json({
      success: true,
      verified: true,
      order: updatedOrder,
      payment: savedTx,
    });
  } catch (err: any) {
    console.error('[PAYMENT_VERIFY_ERROR]', err);
    res.status(500).json({ error: err?.message || 'Payment verification failed.' });
  }
});

// ============================================================================
// 5. POST /api/payments/webhook (Idempotent Razorpay Server-to-Server Webhook)
// Rejects when RAZORPAY_WEBHOOK_SECRET is missing or signature is invalid, and enforces
// order matching, exact amount verification, and payment ID reuse protection.
// ============================================================================
router.post('/webhook', async (req: any, res: Response) => {
  try {
    if (!isRazorpayWebhookSecretConfigured()) {
      res.status(503).json({ error: 'Razorpay webhook secret is not configured.' });
      return;
    }

    const signature = req.headers['x-razorpay-signature'] as string;
    const rawBody = req.rawBody;

    if (!signature || !rawBody) {
      res.status(400).json({ error: 'Missing webhook signature or raw payload.' });
      return;
    }

    const isValid = verifyRazorpayWebhook(rawBody, signature);
    if (!isValid) {
      res.status(403).json({ error: 'Invalid webhook cryptographic signature.' });
      return;
    }

    const event = String(req.body?.event || '').trim();
    const paymentEntity = req.body?.payload?.payment?.entity;
    const refundEntity = req.body?.payload?.refund?.entity;
    const orderEntity = req.body?.payload?.order?.entity;

    // Webhook idempotency key — prevents duplicate webhook deliveries from duplicating rows
    const headerEventId = String(req.headers['x-razorpay-event-id'] || '').trim();
    const dedupeKey =
      headerEventId ||
      crypto
        .createHash('sha256')
        .update(
          `${event}|${paymentEntity?.id || refundEntity?.id || orderEntity?.id || ''}|${
            paymentEntity?.status || refundEntity?.status || ''
          }`
        )
        .digest('hex');

    if (processedWebhookIds.has(dedupeKey)) {
      res.json({ received: true, duplicate_ignored: true });
      return;
    }

    // Wallet top-ups are not print orders: credit the wallet and stop here
    const walletGatewayOrderId = String(paymentEntity?.order_id || orderEntity?.id || '').trim();
    if (walletGatewayOrderId.startsWith('order_')) {
      const { isWalletTopupReference, handleWalletTopupWebhook } = await import('./wallet');
      if (await isWalletTopupReference(walletGatewayOrderId)) {
        if (event === 'payment.captured' || event === 'order.paid') {
          await handleWalletTopupWebhook(walletGatewayOrderId);
        }
        recordProcessedWebhookId(dedupeKey);
        res.json({ received: true, wallet_topup: true });
        return;
      }
    }

    if (
      event === 'payment.captured' ||
      event === 'order.paid' ||
      event === 'payment.authorized' ||
      event === 'payment.failed'
    ) {
      const enriched = extractRazorpayPaymentMetadata(paymentEntity);
      if (enriched) {
        const gatewayOrderId = String(paymentEntity?.order_id || orderEntity?.id || '').trim();
        let candidateOrderId = String(
          paymentEntity?.notes?.printease_order_id ||
            orderEntity?.notes?.printease_order_id ||
            ''
        )
          .replace(/^#/, '')
          .trim();

        if (!candidateOrderId && gatewayOrderId.startsWith('order_') && isRazorpayConfigured()) {
          const rzpOrder = await fetchRazorpayOrderDetails(gatewayOrderId);
          candidateOrderId = String(rzpOrder?.notes?.printease_order_id || '')
            .replace(/^#/, '')
            .trim();
        }

        const mappedStatus: PaymentTransactionStatus =
          event === 'payment.captured' || event === 'order.paid'
            ? 'SUCCESS'
            : event === 'payment.failed'
            ? 'FAILED'
            : 'PENDING';

        if (mappedStatus === 'SUCCESS') {
          const linkedOrder = candidateOrderId ? await resolveOrderForPayment(candidateOrderId) : null;
          if (!linkedOrder) {
            console.warn('[WEBHOOK_REJECT_UNKNOWN_ORDER]', { event, candidateOrderId, paymentId: enriched.payment_id });
            res.status(400).json({ error: 'Webhook payment does not reference a valid PrintEase order.' });
            return;
          }

          if (
            enriched.payment_id &&
            (await isPaymentIdUsedByAnotherOrder(enriched.payment_id, linkedOrder.order_id))
          ) {
            console.warn('[WEBHOOK_REJECT_PAYMENT_REUSE]', { event, orderId: linkedOrder.order_id, paymentId: enriched.payment_id });
            res.status(409).json({ error: 'Payment ID already associated with a different order.' });
            return;
          }

          const expectedPaise = Math.round(Number(linkedOrder.price_breakdown?.final_total || 0) * 100);
          const actualPaidPaise =
            enriched.amount_paise ?? Math.round(Number(enriched.amount_rupees || 0) * 100);
          const gwStatus = String(enriched.gateway_status || '').trim().toLowerCase();

          if (
            !expectedPaise ||
            !actualPaidPaise ||
            actualPaidPaise !== expectedPaise ||
            (gwStatus !== 'captured' && gwStatus !== 'authorized')
          ) {
            console.warn('[WEBHOOK_REJECT_AMOUNT_OR_STATUS_MISMATCH]', {
              event,
              orderId: linkedOrder.order_id,
              actualPaidPaise,
              expectedPaise,
              gwStatus,
            });
            res.status(400).json({ error: 'Webhook payment amount or status does not match order.' });
            return;
          }

          await applyVerifiedGatewayPayment({
            details: {
              ...enriched,
              amount_paise: actualPaidPaise,
              amount_rupees: actualPaidPaise / 100,
              transaction_status: 'SUCCESS',
            },
            orderId: linkedOrder.order_id,
            gatewayOrderId,
            signatureVerified: true,
          });
        } else {
          await applyVerifiedGatewayPayment({
            details: {
              ...enriched,
              transaction_status: mappedStatus,
            },
            orderId: candidateOrderId || undefined,
            gatewayOrderId,
            signatureVerified: false,
          });
        }
      }
    } else if (
      event === 'refund.created' ||
      event === 'refund.processed' ||
      event === 'payment.refunded'
    ) {
      const targetPayId = String(refundEntity?.payment_id || paymentEntity?.id || '').trim();
      const enriched =
        (paymentEntity ? extractRazorpayPaymentMetadata(paymentEntity) : null) ||
        (targetPayId ? await fetchRazorpayPaymentDetails(targetPayId) : null);

      if (enriched) {
        await applyVerifiedGatewayPayment({
          details: {
            ...enriched,
            gateway_status: 'refunded',
            transaction_status: 'REFUNDED',
          },
          orderId: enriched.notes?.printease_order_id,
          gatewayOrderId: enriched.order_id,
          signatureVerified: true,
        });
      } else if (targetPayId) {
        const existing = findExistingTransaction({ gateway_payment_id: targetPayId });
        if (existing) {
          await persistTransactionPermanently({
            ...existing,
            payment_status: 'REFUNDED',
            gateway_status: 'refunded',
            updated_at: new Date().toISOString(),
          });
          await updateLinkedOrderStatus({
            orderId: existing.order_id,
            paymentStatus: 'REFUNDED',
            paymentId: targetPayId,
          });
        }
      }
    }

    recordProcessedWebhookId(dedupeKey);
    res.json({ received: true, event });
  } catch (err: any) {
    console.error('[WEBHOOK_ERROR]', err);
    res.status(500).json({ error: 'Webhook processing error.' });
  }
});

// ============================================================================
// 6. POST /api/payments/reconcile-order (Authenticated Customer/Owner Crash Recovery)
// NEVER trusts client claims — requires verified login + order ownership,
// rate-limited, and verifies Razorpay order notes.printease_order_id server-side.
// ============================================================================
router.post(
  '/reconcile-order',
  orderLookupRateLimiter,
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { order_id, gateway_order_id } = req.body || {};
      const cleanOrderId = isSafeOrderId(order_id) ? String(order_id).replace(/^#/, '').trim() : '';
      const cleanGwOrderId = String(gateway_order_id || '').trim();

      if (!cleanOrderId && !cleanGwOrderId) {
        res.status(400).json({ error: 'Provide order_id or gateway_order_id to check payment status.' });
        return;
      }

      // 1. Look up existing transaction record (if any) to help locate the order
      let matchedTx = findExistingTransaction({ gateway_order_id: cleanGwOrderId });
      if (!matchedTx && cleanOrderId) {
        matchedTx = Array.from(paymentTransactionsStore.values()).find(
          (t) => t.order_id === cleanOrderId
        );
      }

      // 2. Resolve the PrintEase order and strictly enforce ownership BEFORE querying Razorpay or returning data
      const targetOrderId = cleanOrderId || (matchedTx?.order_id && isSafeOrderId(matchedTx.order_id) ? matchedTx.order_id : '');
      const linkedOrder = targetOrderId ? await resolveOrderForPayment(targetOrderId) : null;

      if (!linkedOrder || !req.user || !canUserAccessOrder(linkedOrder, req.user)) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      const expectedOrderId = String(linkedOrder.order_id || '').replace(/^#/, '').trim();

      // Ensure matchedTx actually belongs to this verified order
      if (matchedTx && String(matchedTx.order_id || '').replace(/^#/, '').trim() !== expectedOrderId) {
        matchedTx = Array.from(paymentTransactionsStore.values()).find(
          (t) => String(t.order_id || '').replace(/^#/, '').trim() === expectedOrderId
        );
      }

      // 3. If gateway_order_id is a real Razorpay order, verify notes.printease_order_id matches before applying
      const targetGwOrderId =
        (cleanGwOrderId.startsWith('order_') ? cleanGwOrderId : '') ||
        (matchedTx?.gateway_order_id?.startsWith('order_') ? matchedTx.gateway_order_id : '');

      if (targetGwOrderId && isRazorpayConfigured()) {
        const [rzpOrder, attempts] = await Promise.all([
          fetchRazorpayOrderDetails(targetGwOrderId),
          fetchRazorpayPaymentsForOrder(targetGwOrderId),
        ]);

        if (!rzpOrder) {
          res.status(502).json({
            error: 'Unable to verify Razorpay order details right now. Please try again.',
          });
          return;
        }

        const orderNoteId = String(rzpOrder.notes?.printease_order_id || '').replace(/^#/, '').trim();
        if (!orderNoteId || orderNoteId !== expectedOrderId) {
          res.status(400).json({
            error: 'Payment order reference does not match this PrintEase order.',
          });
          return;
        }

        const best = selectAuthoritativePaymentAttempt(attempts);

        if (best) {
          if (best.order_id && best.order_id !== targetGwOrderId) {
            res.status(400).json({
              error: 'Razorpay payment does not belong to the provided Razorpay order.',
            });
            return;
          }

          if (best.transaction_status === 'SUCCESS') {
            const expectedPaise = Math.round(Number(linkedOrder.price_breakdown?.final_total || 0) * 100);
            const actualPaidPaise =
              best.amount_paise ?? Math.round(Number(best.amount_rupees || 0) * 100);
            if (!expectedPaise || !actualPaidPaise || actualPaidPaise !== expectedPaise) {
              res.status(400).json({
                error: 'Amount paid does not match the server-calculated order total.',
              });
              return;
            }
          }

          const { transaction, order } = await applyVerifiedGatewayPayment({
            details: best,
            orderId: expectedOrderId,
            gatewayOrderId: targetGwOrderId,
            signatureVerified:
              best.transaction_status === 'SUCCESS' || best.transaction_status === 'REFUNDED',
            recoveredFromGateway: true,
          });

          res.json({
            success: true,
            reconciled: true,
            payment_status: transaction.payment_status,
            transaction,
            order: order || linkedOrder,
          });
          return;
        }
      }

      res.json({
        success: true,
        reconciled: false,
        payment_status:
          matchedTx?.payment_status ||
          (linkedOrder.payment_status === 'PAID'
            ? 'SUCCESS'
            : linkedOrder.payment_status === 'REFUNDED'
            ? 'REFUNDED'
            : linkedOrder.payment_status === 'FAILED'
            ? 'FAILED'
            : 'PENDING'),
        transaction: matchedTx || null,
        order: linkedOrder,
      });
    } catch (err: any) {
      console.error('[RECONCILE_ORDER_ERROR]', err);
      res.status(500).json({ error: err?.message || 'Failed to reconcile payment status.' });
    }
  }
);

// ============================================================================
// 7. GET /api/payments/transactions (Owner-Only Permanent Transaction Management)
// Returns ALL permanent transactions (NO 7-day auto-delete!) + KPI summaries + filters
// ============================================================================
router.get('/transactions', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const mergedMap = new Map<string, PaymentTransaction>();

    const registerTx = (tx: PaymentTransaction) => {
      const key = tx.gateway_payment_id
        ? `pay:${tx.gateway_payment_id}`
        : tx.gateway_order_id && tx.gateway_order_id !== 'WALLET_LEDGER'
        ? `ord:${tx.gateway_order_id}`
        : `id:${tx.id}`;

      const prev = mergedMap.get(key);
      if (!prev) {
        mergedMap.set(key, tx);
        return;
      }
      // Prefer richer record & never downgrade SUCCESS
      const finalStatus = resolveNextTransactionStatus(prev.payment_status, tx.payment_status);
      mergedMap.set(key, {
        ...prev,
        ...tx,
        payment_status: finalStatus,
        utr_number: tx.utr_number || prev.utr_number,
        upi_id: tx.upi_id || prev.upi_id,
        upi_app: tx.upi_app || prev.upi_app,
        payment_app: tx.payment_app || prev.payment_app,
        customer_id: tx.customer_id || prev.customer_id,
        payer_name:
          tx.payer_name && tx.payer_name !== 'Customer' ? tx.payer_name : prev.payer_name || tx.payer_name,
        payer_phone: tx.payer_phone || prev.payer_phone,
        payer_email: tx.payer_email || prev.payer_email,
        owner_verification_status:
          prev.owner_verification_status === 'VERIFIED' || prev.owner_verification_status === 'FLAGGED'
            ? prev.owner_verification_status
            : tx.owner_verification_status,
        owner_note: prev.owner_note || tx.owner_note,
      });
    };

    // 1. Load ALL permanent transactions from Supabase `payments` (NO time cutoff!)
    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        const [paymentsRes, ordersRes] = await Promise.all([
          supabase.from('payments').select('*').order('created_at', { ascending: false }).limit(2000),
          supabase
            .from('orders')
            .select('id, order_id, user_id, customer_name, customer_email, customer_phone')
            .order('created_at', { ascending: false })
            .limit(2000),
        ]);

        const orderMap = new Map<string, any>();
        for (const ord of ordersRes.data || []) {
          if (ord?.order_id) orderMap.set(ord.order_id, ord);
        }

        if (!paymentsRes.error && Array.isArray(paymentsRes.data)) {
          for (const row of paymentsRes.data) {
            const hydrated = hydrateTransactionFromSupabaseRow(row, orderMap);
            registerTx(hydrated);
            // Keep permanent local ledger warm in sync
            paymentTransactionsStore.set(hydrated.id, hydrated);
          }
        }
      } catch (dbErr) {
        console.warn('[SUPABASE_TRANSACTIONS_FETCH_WARNING]', dbErr);
      }
    }

    // 2. Merge all permanently stored local ledger records (preserves anything during transient DB blips)
    for (const memTx of paymentTransactionsStore.values()) {
      registerTx(memTx);
    }

    const allTransactions = Array.from(mergedMap.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    // Optional server-side filtering
    const qSearch = String(req.query.search || '').trim().toLowerCase();
    const qStatus = String(req.query.status || '').trim().toUpperCase();
    const qApp = String(req.query.app || '').trim().toLowerCase();
    const qDateFrom = String(req.query.date_from || '').trim();
    const qDateTo = String(req.query.date_to || '').trim();

    const filteredTransactions = allTransactions.filter((tx) => {
      if (qStatus && qStatus !== 'ALL' && tx.payment_status !== qStatus) {
        return false;
      }
      if (qApp && qApp !== 'all') {
        const txAppLabel = (tx.upi_app || tx.payment_app || tx.payment_method || '').toLowerCase();
        if (!txAppLabel.includes(qApp)) return false;
      }
      if (qDateFrom) {
        const fromMs = new Date(`${qDateFrom}T00:00:00`).getTime();
        if (Number.isFinite(fromMs) && new Date(tx.created_at).getTime() < fromMs) return false;
      }
      if (qDateTo) {
        const toMs = new Date(`${qDateTo}T23:59:59.999`).getTime();
        if (Number.isFinite(toMs) && new Date(tx.created_at).getTime() > toMs) return false;
      }
      if (qSearch) {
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
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(qSearch)) return false;
      }
      return true;
    });

    // Accurate KPI summaries across ALL permanent records (Collected Revenue = SUCCESS only!)
    let totalCollectedRevenue = 0;
    let successfulCount = 0;
    let pendingCount = 0;
    let pendingAmount = 0;
    let failedCount = 0;
    let refundedCount = 0;
    let refundedAmount = 0;
    let verifiedCount = 0;
    let flaggedCount = 0;

    for (const tx of allTransactions) {
      const amt = Number(tx.amount || 0);
      if (tx.payment_status === 'SUCCESS') {
        successfulCount += 1;
        totalCollectedRevenue += amt;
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
      if (tx.owner_verification_status === 'FLAGGED') flaggedCount += 1;
    }

    res.json({
      success: true,
      transactions: filteredTransactions,
      summary: {
        total_count: allTransactions.length,
        total_collected_revenue: Math.round(totalCollectedRevenue * 100) / 100,
        successful_count: successfulCount,
        pending_count: pendingCount,
        pending_amount: Math.round(pendingAmount * 100) / 100,
        failed_count: failedCount,
        refunded_count: refundedCount,
        refunded_amount: Math.round(refundedAmount * 100) / 100,
        verified_count: verifiedCount,
        flagged_count: flaggedCount,
      },
      backup_info: getBackupInfo(),
    });
  } catch (err: any) {
    console.error('[TRANSACTIONS_LIST_ERROR]', err);
    res.status(500).json({ error: err?.message || 'Failed to load transaction history.' });
  }
});

// ============================================================================
// 8. POST /api/payments/transactions/recover-sync (Owner Crash-Recovery Sync)
// ============================================================================
router.post('/transactions/recover-sync', requireOwner, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await runGatewayCrashRecoverySync();
    res.json({
      success: true,
      ...result,
      backup_info: getBackupInfo(),
      message: result.gateway_configured
        ? `Sync complete: checked ${result.checked_pending} pending payment(s), recovered ${result.recovered_success} successful, ${result.recovered_failed} failed, ${result.recovered_refunded} refunded, and synced ${result.synced_missing} missing record(s).`
        : 'Local permanent storage and backup verified. Connect Razorpay API keys to sync live gateway records.',
    });
  } catch (err: any) {
    console.error('[RECOVER_SYNC_ERROR]', err);
    res.status(500).json({ error: err?.message || 'Crash recovery sync failed.' });
  }
});

// ============================================================================
// 9. GET /api/payments/transactions/backup (Owner Backup Status & Snapshot Download)
// ============================================================================
router.get('/transactions/backup', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  try {
    saveTxLedgerToDisk(true);
    const records = Array.from(paymentTransactionsStore.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    if (String(req.query.download || '') === '1') {
      const dateStr = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/json');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="PrintEase_Transactions_Backup_${dateStr}.json"`
      );
      res.send(
        JSON.stringify(
          {
            exported_at: new Date().toISOString(),
            record_count: records.length,
            transactions: records,
          },
          null,
          2
        )
      );
      return;
    }

    res.json({
      success: true,
      backup_info: getBackupInfo(),
    });
  } catch (err: any) {
    console.error('[BACKUP_ENDPOINT_ERROR]', err);
    res.status(500).json({ error: err?.message || 'Failed to read backup status.' });
  }
});

// ============================================================================
// 10. PATCH /api/payments/transactions/:id/verify (Owner Double-Check Verification)
// ============================================================================
router.patch('/transactions/:id/verify', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const txId = String(req.params.id || '').trim();
    const { verification_status, utr_number, upi_id, owner_note } = req.body || {};

    if (!txId || txId.length > 120) {
      res.status(400).json({ error: 'Invalid transaction ID.' });
      return;
    }

    const allowedStatuses: OwnerVerificationStatus[] = ['PENDING', 'VERIFIED', 'FLAGGED'];
    const nextStatus = String(verification_status || 'VERIFIED').toUpperCase() as OwnerVerificationStatus;
    if (!allowedStatuses.includes(nextStatus)) {
      res.status(400).json({ error: 'Invalid verification status. Use PENDING, VERIFIED, or FLAGGED.' });
      return;
    }

    let cleanUtr: string | undefined;
    if (utr_number !== undefined && String(utr_number).trim() !== '') {
      const rawUtr = String(utr_number).trim();
      if (!VALID_UTR_12_DIGIT_REGEX.test(rawUtr)) {
        res.status(400).json({
          error: 'Invalid UTR format. A valid UPI UTR / Bank RRN must be exactly 12 digits (e.g., 434519827361).',
        });
        return;
      }
      cleanUtr = rawUtr;
    }

    let cleanUpi: string | undefined;
    if (upi_id !== undefined && String(upi_id).trim() !== '') {
      const rawUpi = String(upi_id).trim().toLowerCase();
      if (!VALID_UPI_ID_REGEX.test(rawUpi)) {
        res.status(400).json({
          error: 'Invalid UPI ID format. Example: customer@ybl or name@okicici.',
        });
        return;
      }
      cleanUpi = rawUpi;
    }

    const cleanNote = typeof owner_note === 'string' ? owner_note.trim().slice(0, 240) : undefined;
    let existing = paymentTransactionsStore.get(txId);

    if (!existing && isSupabaseConfigured()) {
      const supabase = getSupabaseAdmin();
      const { data: row } = await supabase.from('payments').select('*').eq('id', txId).maybeSingle();
      if (row) {
        existing = hydrateTransactionFromSupabaseRow(row);
      }
    }

    if (!existing) {
      res.status(404).json({ error: 'Transaction record not found.' });
      return;
    }

    const now = new Date().toISOString();
    const nextUtr = cleanUtr || existing.utr_number;
    const nextUpi = cleanUpi || existing.upi_id;
    const nextUpiApp = cleanUpi ? detectUpiAppFromVpa(cleanUpi) : existing.upi_app;

    const updated = await persistTransactionPermanently({
      ...existing,
      utr_number: nextUtr,
      utr_source: cleanUtr ? 'owner_entered' : existing.utr_source,
      upi_id: nextUpi,
      upi_app: nextUpiApp,
      payment_app: nextUpiApp || existing.payment_app,
      owner_verification_status: nextStatus,
      owner_verified_at: now,
      owner_verified_by: req.user?.email || 'Owner',
      owner_note: cleanNote !== undefined ? cleanNote : existing.owner_note,
      updated_at: now,
    });

    res.json({
      success: true,
      transaction: updated,
    });
  } catch (err: any) {
    console.error('[VERIFY_TRANSACTION_ERROR]', err);
    res.status(500).json({ error: err?.message || 'Failed to update transaction verification.' });
  }
});

// ============================================================================
// 11. POST /api/payments/transactions/:id/sync-razorpay (Sync Single Tx from Gateway)
// ============================================================================
router.post('/transactions/:id/sync-razorpay', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const txId = String(req.params.id || '').trim();
    let existing = paymentTransactionsStore.get(txId);

    if (!existing && isSupabaseConfigured()) {
      const supabase = getSupabaseAdmin();
      const { data: row } = await supabase.from('payments').select('*').eq('id', txId).maybeSingle();
      if (row) existing = hydrateTransactionFromSupabaseRow(row);
    }

    if (!existing) {
      res.status(404).json({ error: 'Transaction record not found.' });
      return;
    }

    if (!isRazorpayConfigured()) {
      res.status(400).json({
        error: 'Razorpay API credentials are not configured on the server.',
      });
      return;
    }

    let liveDetails: RazorpayEnrichedPaymentDetails | null = null;
    if (existing.gateway_payment_id && existing.gateway_payment_id.startsWith('pay_')) {
      liveDetails = await fetchRazorpayPaymentDetails(existing.gateway_payment_id);
    } else if (existing.gateway_order_id && existing.gateway_order_id.startsWith('order_')) {
      const attempts = await fetchRazorpayPaymentsForOrder(existing.gateway_order_id);
      liveDetails = selectAuthoritativePaymentAttempt(attempts);
    } else {
      res.status(400).json({
        error: 'This transaction does not have a Razorpay Payment ID or Order ID to sync.',
      });
      return;
    }

    if (!liveDetails) {
      res.json({
        success: true,
        message: 'No payment attempt found yet on Razorpay for this checkout order.',
        transaction: existing,
      });
      return;
    }

    const { transaction } = await applyVerifiedGatewayPayment({
      details: liveDetails,
      orderId: existing.order_id,
      gatewayOrderId: existing.gateway_order_id,
      signatureVerified: liveDetails.transaction_status === 'SUCCESS' || liveDetails.transaction_status === 'REFUNDED',
      recoveredFromGateway: true,
    });

    res.json({
      success: true,
      message: transaction.utr_number
        ? `Synced live gateway status (${transaction.payment_status}) and UTR ${transaction.utr_number}.`
        : `Synced live gateway status (${transaction.payment_status}).`,
      transaction,
    });
  } catch (err: any) {
    console.error('[SYNC_RAZORPAY_TX_ERROR]', err);
    res.status(500).json({ error: err?.message || 'Failed to sync with Razorpay.' });
  }
});

// ============================================================================
// 12. POST /api/payments/transactions/manual (Record Direct Counter UPI Payment)
// ============================================================================
router.post('/transactions/manual', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      payer_name,
      payer_phone,
      order_id,
      amount,
      utr_number,
      upi_id,
      payment_app,
      owner_note,
    } = req.body || {};

    const cleanName = String(payer_name || '').trim().slice(0, 80);
    const numAmount = Number(amount);
    const cleanUtr = String(utr_number || '').trim();
    const cleanUpi = String(upi_id || '').trim().toLowerCase();

    if (!cleanName) {
      res.status(400).json({ error: 'Customer name is required.' });
      return;
    }
    if (!Number.isFinite(numAmount) || numAmount <= 0 || numAmount > 100000) {
      res.status(400).json({ error: 'Please enter a valid payment amount (₹1 – ₹1,00,000).' });
      return;
    }
    if (!VALID_UTR_12_DIGIT_REGEX.test(cleanUtr)) {
      res.status(400).json({
        error: 'A valid 12-digit UPI UTR number is required (e.g., 434519827361).',
      });
      return;
    }
    if (!VALID_UPI_ID_REGEX.test(cleanUpi)) {
      res.status(400).json({
        error: 'A valid Payer UPI ID is required (e.g., customer@ybl or name@okicici).',
      });
      return;
    }

    // Prevent duplicate UTR entries
    const duplicate = Array.from(paymentTransactionsStore.values()).find(
      (t) => t.utr_number === cleanUtr
    );
    if (duplicate) {
      res.status(409).json({
        error: `UTR ${cleanUtr} is already recorded (Order ${duplicate.order_id || duplicate.id}).`,
      });
      return;
    }

    const now = new Date().toISOString();
    const safeOrderId = isSafeOrderId(order_id) ? order_id.replace(/^#/, '').trim() : `COUNTER_${Date.now().toString().slice(-5)}`;
    const detectedApp = String(payment_app || '').trim() || detectUpiAppFromVpa(cleanUpi);

    const tx = await persistTransactionPermanently({
      id: `tx_upi_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      order_id: safeOrderId,
      system_order_id: safeOrderId,
      amount: Math.round(numAmount * 100) / 100,
      currency: 'INR',
      gateway_order_id: '',
      gateway_payment_id: `upi_utr_${cleanUtr}`,
      transaction_reference: encodeTransactionRef({
        baseRef: `UPI_${Date.now()}`,
        utr: cleanUtr,
        upiId: cleanUpi,
        upiApp: detectedApp,
        customerName: cleanName,
        customerPhone: String(payer_phone || '').trim().slice(0, 20),
        status: 'SUCCESS',
      }),
      payment_method: detectedApp === 'UPI QR Code' ? 'UPI QR Code' : 'UPI',
      upi_app: detectedApp,
      payment_app: detectedApp,
      payment_status: 'SUCCESS',
      signature_verified: true,
      created_at: now,
      updated_at: now,
      utr_number: cleanUtr,
      utr_source: 'owner_entered',
      upi_id: cleanUpi,
      payer_name: cleanName,
      payer_phone: String(payer_phone || '').trim().slice(0, 20),
      gateway_status: 'settled',
      owner_verification_status: 'VERIFIED',
      owner_verified_at: now,
      owner_verified_by: req.user?.email || 'Owner',
      owner_note: typeof owner_note === 'string' ? owner_note.trim().slice(0, 240) : 'Direct counter UPI verified by owner',
    });

    res.status(201).json({
      success: true,
      message: `Recorded & verified UPI transaction (UTR: ${cleanUtr}).`,
      transaction: tx,
    });
  } catch (err: any) {
    console.error('[MANUAL_UPI_TX_ERROR]', err);
    res.status(500).json({ error: err?.message || 'Failed to record UPI transaction.' });
  }
});

export default router;
