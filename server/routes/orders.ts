import { Router, Response } from 'express';
import crypto from 'crypto';
import { getSupabaseAdmin } from '../supabase';
import { isSupabaseConfigured } from '../config';
import { checkDbWrite, logDbWrite, isStrictPersistence, PersistenceError } from '../dbWrite';
import { sendPushForNotification } from './push';
import { optionalAuth, requireAuth, requireOwner, AuthenticatedRequest } from '../middleware/auth';
import { orderLookupRateLimiter, queueRateLimiter, feedbackRateLimiter, canUserAccessOrder } from '../middleware/orderAccess';
import { calculateOrderPrice, sanitizePrintOptions, validatePageRange } from '../pricing';
import { getActivePricing } from './pricing';
import { getServerUploadedFileMeta, forgetCachedFile } from './upload';
import { BACKUP_BUCKET } from '../backup';
import { config } from '../config';
import { backupOrderPaymentsBeforeOrderDelete } from './payments';
import { deductPaperForOrder } from './paperStock';
import { Order, OrderStatus, PrintOptions, OrderExtraFile } from '../../src/types/printease';

const MAX_EXTRA_FILES = 9;
import {
  ORDER_RETENTION_DAYS,
  ORDER_RETENTION_MS,
  computeOwnerDashboardStats,
  isOrderExpired,
} from '../../src/utils/orderUtils';

const router = Router();

// In-memory store for orders when Supabase is not configured (starts empty — no demo/seed orders)
export const inMemoryOrders: Map<string, Order> = new Map();
const deletedOrderIds: Set<string> = new Set();

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ORDER_ID_REGEX = /^[a-zA-Z0-9_#-]{2,100}$/;

function toNullableUuid(value: unknown): string | null {
  return typeof value === 'string' && UUID_REGEX.test(value.trim()) ? value.trim() : null;
}

function isSafeOrderId(value: string): boolean {
  return SAFE_ORDER_ID_REGEX.test(value);
}

const PROGRESSIVE_PAID_STATUSES = new Set<OrderStatus>([
  'PAID',
  'RECEIVED',
  'PRINTING',
  'BINDING',
  'READY_FOR_PICKUP',
  'COMPLETED',
]);

let lastAutoPurgeAt = 0;
const AUTO_PURGE_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Automatically purges orders older than 7 days from both in-memory store and Supabase.
 */
export async function purgeExpiredOrders(force = false): Promise<number> {
  const now = Date.now();
  if (!force && now - lastAutoPurgeAt < AUTO_PURGE_INTERVAL_MS) {
    return 0;
  }
  lastAutoPurgeAt = now;

  const cutoffIso = new Date(now - ORDER_RETENTION_MS).toISOString();
  let purgedCount = 0;

  // 1. Purge expired in-memory orders
  const seen = new Set<string>();
  for (const [key, order] of Array.from(inMemoryOrders.entries())) {
    if (isOrderExpired(order, now)) {
      inMemoryOrders.delete(key);
      if (order?.id && !seen.has(order.id)) {
        seen.add(order.id);
        purgedCount += 1;
      }
    }
  }

  // Remember which files customers keep BEFORE their orders go. If that fails, delete nothing this time.
  if (!(await keepFilesOfPaidOrders())) return purgedCount;

  // 2. Purge expired orders in Supabase (older than 7 days)
  // Always snapshot linked payment rows first so payment history is NEVER lost even on older FK schemas
  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data: expiringRows } = await supabase
        .from('orders')
        .select('id, order_id')
        .lt('created_at', cutoffIso);

      if (Array.isArray(expiringRows) && expiringRows.length > 0) {
        await backupOrderPaymentsBeforeOrderDelete(
          expiringRows.map((r: any) => String(r.order_id || '')).filter(Boolean)
        );
      }

      const { data: deletedRows, error } = await supabase
        .from('orders')
        .delete()
        .lt('created_at', cutoffIso)
        .select('id, order_id');

      if (!error && Array.isArray(deletedRows)) {
        for (const row of deletedRows) {
          if (row?.id) deletedOrderIds.add(String(row.id));
          if (row?.order_id) deletedOrderIds.add(String(row.order_id));
        }
        purgedCount = Math.max(purgedCount, deletedRows.length);
      } else if (error) {
        console.warn('[AUTO_PURGE_SUPABASE_WARNING]', error.message);
      }
    } catch (err) {
      console.warn('[AUTO_PURGE_WARNING]', err);
    }
  }

  await cancelStaleUnpaidOrders(now);
  await purgeUnpaidAndExpiredFiles(now);
  await purgeOrphanStorageFiles();

  return purgedCount;
}

const FILE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const SHOP_PAID = new Set(['PAID', 'SUCCESS']);

/**
 * Files a customer has paid to print stay in "My Files" until that customer deletes them.
 * Marks them (uploaded_files.keep_for_customer) so they outlive the 7-day order list.
 * Returns false if the check could not be completed.
 */
export async function keepFilesOfPaidOrders(): Promise<boolean> {
  if (!isSupabaseConfigured()) return true;
  try {
    const supabase = getSupabaseAdmin();
    const { data: paidOrders, error } = await supabase
      .from('orders')
      .select('user_id, file_id, options')
      .in('payment_status', Array.from(SHOP_PAID))
      .not('user_id', 'is', null);
    if (error) throw error;

    const ownerOfFile = new Map<string, string>();
    for (const o of paidOrders || []) {
      const extras = (o as any).options?.extra_files;
      for (const id of [o.file_id, ...(Array.isArray(extras) ? extras.map((f: any) => f?.file_id) : [])]) {
        if (id) ownerOfFile.set(String(id), String(o.user_id));
      }
    }
    const allIds = Array.from(ownerOfFile.keys());
    for (let i = 0; i < allIds.length; i += 100) {
      const { data: files, error: filesErr } = await supabase
        .from('uploaded_files')
        .select('id, user_id')
        .in('id', allIds.slice(i, i + 100))
        .eq('keep_for_customer', false)
        .eq('is_deleted', false);
      if (filesErr) throw filesErr;
      for (const f of files || []) {
        const userId = ownerOfFile.get(String(f.id));
        if (f.user_id && f.user_id !== userId) continue; // somebody else's file (e.g. the shop's own upload)
        const { error: keepErr } = await supabase
          .from('uploaded_files')
          .update({ keep_for_customer: true, user_id: userId })
          .eq('id', f.id);
        if (keepErr) throw keepErr;
      }
    }
    return true;
  } catch (err: any) {
    console.warn('[KEEP_FILES_WARNING]', err?.message || err);
    return false;
  }
}

/**
 * Deletes customer documents from storage:
 *  - files never paid for: older than the unpaid limit and not used by any PAID order, and
 *  - files older than 7 days that belong to no customer account.
 * Files kept by a customer are only deleted by that customer. The shop never receives unpaid files.
 */
export async function purgeUnpaidAndExpiredFiles(now = Date.now()): Promise<number> {
  if (!isSupabaseConfigured()) return 0;
  // 2 extra hours so a file is never removed while its order can still be paid
  const unpaidCutoffIso = new Date(now - (UNPAID_CANCEL_HOURS + 2) * 60 * 60 * 1000).toISOString();
  const retentionCutoffMs = now - FILE_RETENTION_MS;
  let removed = 0;
  try {
    const supabase = getSupabaseAdmin();
    const { data: candidates, error } = await supabase
      .from('uploaded_files')
      .select('id, storage_path, created_at')
      .lt('created_at', unpaidCutoffIso)
      .or('keep_for_customer.eq.false,user_id.is.null,is_deleted.eq.true')
      .order('created_at', { ascending: true })
      .limit(1000);
    if (error || !Array.isArray(candidates) || candidates.length === 0) return 0;

    // Files used by a paid order inside the 7-day window must stay
    const { data: paidOrders, error: ordersErr } = await supabase
      .from('orders')
      .select('file_id, options, payment_status')
      .in('payment_status', Array.from(SHOP_PAID))
      .gte('created_at', new Date(retentionCutoffMs).toISOString());
    if (ordersErr) return 0; // never delete when we cannot see which files are paid
    const paidFileIds = new Set<string>();
    for (const o of paidOrders || []) {
      if (o.file_id) paidFileIds.add(String(o.file_id));
      const extras = (o as any).options?.extra_files;
      if (Array.isArray(extras)) extras.forEach((f: any) => f?.file_id && paidFileIds.add(String(f.file_id)));
    }

    const toDelete = candidates.filter(
      (f: any) => new Date(f.created_at).getTime() < retentionCutoffMs || !paidFileIds.has(String(f.id))
    );
    if (toDelete.length === 0) return 0;

    const paths = toDelete.map((f: any) => f.storage_path).filter(Boolean);
    for (let i = 0; i < paths.length; i += 100) {
      const { error: rmErr } = await supabase.storage.from(config.supabase.storageBucket).remove(paths.slice(i, i + 100));
      if (rmErr) {
        console.warn('[FILE_PURGE_STORAGE_WARNING]', rmErr.message);
        return 0; // keep the records so we try again next time
      }
    }
    const ids = toDelete.map((f: any) => String(f.id));
    const { error: delErr } = await supabase.from('uploaded_files').delete().in('id', ids);
    if (delErr) console.warn('[FILE_PURGE_DB_WARNING]', delErr.message);
    ids.forEach((id) => forgetCachedFile(id));
    removed = ids.length;
    console.log(`[FILE_PURGE] deleted ${removed} file(s) (unpaid, or without a customer account)`);
  } catch (err) {
    console.warn('[FILE_PURGE_WARNING]', err);
  }
  return removed;
}

/**
 * Removes stray files from storage that no upload record points to any more
 * (left behind by old versions, failed uploads or test runs). The database function
 * storage_orphan_files() only returns files older than the unpaid window and never a file
 * used by a paid order from the last 7 days.
 */
export async function purgeOrphanStorageFiles(): Promise<number> {
  if (!isSupabaseConfigured()) return 0;
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('storage_orphan_files', { min_age_hours: UNPAID_CANCEL_HOURS + 2 });
    if (error || !Array.isArray(data) || data.length === 0) {
      if (error) console.warn('[ORPHAN_PURGE_LOOKUP_WARNING]', error.message);
      return 0;
    }
    const byBucket = new Map<string, string[]>();
    for (const row of data as Array<{ bucket_id: string; name: string }>) {
      if (!row?.bucket_id || !row?.name) continue;
      if (row.bucket_id === BACKUP_BUCKET) continue; // data backups have their own 14-day clean-up
      if (!byBucket.has(row.bucket_id)) byBucket.set(row.bucket_id, []);
      byBucket.get(row.bucket_id)!.push(row.name);
    }
    let removed = 0;
    for (const [bucket, names] of byBucket) {
      for (let i = 0; i < names.length; i += 100) {
        const chunk = names.slice(i, i + 100);
        const { error: rmErr } = await supabase.storage.from(bucket).remove(chunk);
        if (rmErr) {
          console.warn('[ORPHAN_PURGE_WARNING]', bucket, rmErr.message);
          break;
        }
        removed += chunk.length;
      }
    }
    if (removed) console.log(`[ORPHAN_PURGE] removed ${removed} stray file(s) from storage`);
    return removed;
  } catch (err) {
    console.warn('[ORPHAN_PURGE_WARNING]', err);
    return 0;
  }
}

// Unpaid orders are cancelled automatically after this many hours (owner can change with UNPAID_CANCEL_HOURS)
export const UNPAID_CANCEL_HOURS = Math.max(1, Number(process.env.UNPAID_CANCEL_HOURS) || 24);
const UNPAID_CANCEL_NOTE = `Cancelled automatically: not paid within ${UNPAID_CANCEL_HOURS} hours.`;

/** Marks orders that were never paid as CANCELLED so they stop cluttering the owner's list. */
export async function cancelStaleUnpaidOrders(now = Date.now()): Promise<number> {
  const cutoffMs = now - UNPAID_CANCEL_HOURS * 60 * 60 * 1000;
  const cutoffIso = new Date(cutoffMs).toISOString();
  const nowIso = new Date(now).toISOString();
  let cancelled = 0;

  for (const order of new Set(inMemoryOrders.values())) {
    if (
      order.order_status === 'PENDING_PAYMENT' &&
      order.payment_status !== 'PAID' &&
      new Date(order.created_at).getTime() < cutoffMs
    ) {
      order.order_status = 'CANCELLED';
      order.status_note = UNPAID_CANCEL_NOTE;
      order.updated_at = nowIso;
      cancelled += 1;
    }
  }

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data, error } = await supabase
        .from('orders')
        .update({ order_status: 'CANCELLED', status_note: UNPAID_CANCEL_NOTE, updated_at: nowIso })
        .eq('order_status', 'PENDING_PAYMENT')
        .neq('payment_status', 'PAID')
        .lt('created_at', cutoffIso)
        .select('order_id');
      if (error) console.warn('[AUTO_CANCEL_UNPAID_WARNING]', error.message);
      else cancelled = Math.max(cancelled, Array.isArray(data) ? data.length : 0);
    } catch (err) {
      console.warn('[AUTO_CANCEL_UNPAID_WARNING]', err);
    }
  }

  if (cancelled > 0) console.log(`[AUTO_CANCEL_UNPAID] cancelled ${cancelled} unpaid order(s)`);
  return cancelled;
}

export function getInMemoryOrderById(orderId: string): Order | null {
  const cleanId = orderId.replace(/^#/, '').trim();
  if (deletedOrderIds.has(orderId) || deletedOrderIds.has(cleanId)) {
    return null;
  }
  const found =
    inMemoryOrders.get(orderId) ||
    inMemoryOrders.get(cleanId) ||
    inMemoryOrders.get(`#${cleanId}`) ||
    null;
  if (found && isOrderExpired(found)) {
    return null;
  }
  return found;
}

export function markInMemoryOrderPaid(
  orderId: string,
  details: {
    paymentId: string;
    paymentMethod?: string;
    transactionReference?: string;
    updatedAt?: string;
    fallbackOrder?: Order;
  }
): Order | null {
  const cleanId = orderId.replace(/^#/, '').trim();
  const existing = getInMemoryOrderById(cleanId) || details.fallbackOrder;
  if (!existing) {
    return null;
  }

  const now = details.updatedAt || new Date().toISOString();
  const nextOrderStatus: OrderStatus = PROGRESSIVE_PAID_STATUSES.has(existing.order_status)
    ? existing.order_status
    : 'PAID';

  const updated: Order = {
    ...existing,
    payment_status: 'PAID',
    order_status: nextOrderStatus,
    payment_id: details.paymentId || existing.payment_id,
    payment_method: details.paymentMethod || existing.payment_method || 'Razorpay',
    transaction_reference: details.transactionReference || existing.transaction_reference,
    updated_at: now,
  };

  inMemoryOrders.set(updated.order_id, updated);
  inMemoryOrders.set(updated.id, updated);
  inMemoryOrders.set(`#${updated.order_id}`, updated);
  return updated;
}



/**
 * Order ID = "PE" + 6 random digits, e.g. PE482915 (easy to type on the pickup keypad).
 * Older orders keep their old IDs and still work.
 * Order details always need login + ownership, and pickup needs the PIN, so short IDs are safe.
 */
export function generateOrderId(): string {
  return `PE${crypto.randomInt(100000, 1000000)}`;
}

/** Tables that remember an order ID; a new ID must not match any of them (even after old orders are deleted). */
const ORDER_ID_TABLES = ['orders', 'payments', 'wallet_transactions', 'order_feedback'] as const;

async function isOrderIdTaken(orderId: string): Promise<boolean> {
  if (inMemoryOrders.has(orderId)) return true;
  if (!isSupabaseConfigured()) return false;
  const supabase = getSupabaseAdmin();
  const results = await Promise.all(
    ORDER_ID_TABLES.map((table) =>
      supabase.from(table).select('order_id', { count: 'exact', head: true }).eq('order_id', orderId)
    )
  );
  for (const r of results) {
    if (r.error) {
      // Can't be sure it's free: treat as taken and try another number
      console.warn('[ORDER_ID_CHECK_WARNING]', r.error.message);
      return true;
    }
    if ((r.count || 0) > 0) return true;
  }
  return false;
}

/** Picks a PE + 6 digit ID that has never been used. */
export async function generateUniqueOrderId(): Promise<string> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const candidate = generateOrderId();
    if (!(await isOrderIdTaken(candidate))) return candidate;
  }
  // Practically never happens (900,000 possible IDs): fall back to 8 digits so the order still goes through
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidate = `PE${crypto.randomInt(10000000, 100000000)}`;
    if (!(await isOrderIdTaken(candidate))) return candidate;
  }
  throw new PersistenceError('Could not create an order number right now. Please try again.');
}

function generatePickupCode(): string {
  return crypto.randomInt(1000, 9999).toString();
}

/**
 * Shared order creation & price locking handler for:
 * - POST /api/orders
 * - POST /api/orders/calculate-and-lock
 */
const createAndLockOrderHandler = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      customer_name,
      customer_email,
      customer_phone,
      file_id,
      options,
    } = req.body || {};

    if (!file_id) {
      res.status(400).json({ error: 'Missing required file_id for print order.' });
      return;
    }

    // Authoritative server-side file lookup: NEVER fall back to client-sent page_count or file metadata.
    const serverFile = await getServerUploadedFileMeta(String(file_id));
    if (!serverFile) {
      res.status(400).json({
        error: 'Uploaded document was not found on the server. Please upload your file again.',
      });
      return;
    }

    // If file is owned by a specific authenticated user, prevent another customer from hijacking it
    if (
      serverFile.userId &&
      req.user &&
      req.user.role !== 'admin' &&
      req.user.role !== 'staff' &&
      serverFile.userId !== req.user.id
    ) {
      res.status(403).json({ error: 'You cannot create an order using another user\'s file.' });
      return;
    }

    const resolvedFileName = serverFile.originalName || 'document.pdf';
    const resolvedFileSize = serverFile.size;
    const resolvedMimeType = serverFile.mimeType || 'application/pdf';
    const mainPageCount = serverFile.pageCount;
    let resolvedPageCountSource = serverFile.pageCountSource || 'exact';

    if (!mainPageCount || mainPageCount < 1) {
      res.status(400).json({ error: 'Could not determine valid page count for the uploaded document.' });
      return;
    }

    // Extra files printed with the same settings (max 9 more). Every file is checked on the server.
    const rawExtraIds: unknown = req.body?.extra_file_ids;
    if (rawExtraIds !== undefined && !Array.isArray(rawExtraIds)) {
      res.status(400).json({ error: 'Invalid list of extra files.' });
      return;
    }
    const extraIds = Array.from(
      new Set(((rawExtraIds as unknown[]) || []).map((v) => String(v || '').trim()).filter(Boolean))
    ).filter((id) => id !== String(serverFile.fileId) && id !== String(file_id));
    if (extraIds.length > MAX_EXTRA_FILES) {
      res.status(400).json({ error: `You can add up to ${MAX_EXTRA_FILES + 1} files in one order.` });
      return;
    }
    const extraFiles: OrderExtraFile[] = [];
    for (const extraId of extraIds) {
      const meta = await getServerUploadedFileMeta(extraId);
      if (!meta || !meta.pageCount || meta.pageCount < 1) {
        res.status(400).json({ error: 'One of your files was not found on the server. Please upload it again.' });
        return;
      }
      if (
        meta.userId &&
        req.user &&
        req.user.role !== 'admin' &&
        req.user.role !== 'staff' &&
        meta.userId !== req.user.id
      ) {
        res.status(403).json({ error: 'You cannot create an order using another user\'s file.' });
        return;
      }
      if (meta.pageCountSource === 'estimated') resolvedPageCountSource = 'estimated';
      extraFiles.push({
        file_id: String(meta.fileId),
        file_name: meta.originalName || 'document',
        page_count: meta.pageCount,
        mime_type: meta.mimeType,
        file_size: meta.size,
      });
    }
    // Pages are numbered straight through all files (file 1 first, then file 2, ...)
    const resolvedPageCount = mainPageCount + extraFiles.reduce((sum, f) => sum + f.page_count, 0);

    // Never trust options exactly as sent by the browser: keep only known values
    const safeOptions: PrintOptions = sanitizePrintOptions(options);
    const pageRangeError = validatePageRange(resolvedPageCount, safeOptions.page_range);
    if (pageRangeError) {
      res.status(400).json({ error: pageRangeError });
      return;
    }
    if (safeOptions.color_type === 'MIXED') {
      const colorRangeError = validatePageRange(resolvedPageCount, safeOptions.custom_color_pages);
      if (!safeOptions.custom_color_pages || colorRangeError) {
        res.status(400).json({ error: colorRangeError || 'Please choose which pages should be printed in colour.' });
        return;
      }
    }

    // 1. Authoritative server-side price calculation using active shop pricing & server-verified page count
    const activePricing = await getActivePricing();
    const priceBreakdown = calculateOrderPrice(resolvedPageCount, safeOptions, activePricing);
    if (extraFiles.length > 0) safeOptions.extra_files = extraFiles;
    // Store the server's own counts (never the browser's)
    safeOptions.color_pages_count = priceBreakdown.color_pages_count;
    safeOptions.bw_pages_count = priceBreakdown.bw_pages_count;

    const orderId = await generateUniqueOrderId();
    const systemId = `ord_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const pickupCode = generatePickupCode();

    const isOwnerCaller = req.user?.role === 'admin' || req.user?.role === 'staff';
    const resolvedEmail =
      req.user?.email && !isOwnerCaller
        ? req.user.email.trim().toLowerCase()
        : (customer_email || req.user?.email || '').trim().toLowerCase();

    const newOrder: Order = {
      id: systemId,
      order_id: orderId,
      user_id: req.user?.id || undefined,
      customer_name: (customer_name || req.user?.name || 'Student Customer').trim(),
      customer_email: resolvedEmail,
      customer_phone: (customer_phone || req.user?.phone || '').trim(),
      file_id: serverFile.fileId,
      file_name: resolvedFileName,
      file_size: resolvedFileSize,
      mime_type: resolvedMimeType,
      page_count: resolvedPageCount,
      options: safeOptions,
      price_breakdown: priceBreakdown,
      price_locked: true,
      payment_status: 'UNPAID',
      order_status: 'PENDING_PAYMENT',
      pickup_code: pickupCode,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      file_expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      retention_choice: safeOptions.retention_choice || 'SEVEN_DAYS',
      storage_place: 'PrintEase Secure Supabase Storage Vault',
    };

    // 2. Persist in Supabase orders table
    if (isSupabaseConfigured()) {
      {
        const supabase = getSupabaseAdmin();
        const { error: insertErr } = await supabase.from('orders').insert({
          id: newOrder.id,
          order_id: newOrder.order_id,
          user_id: toNullableUuid(newOrder.user_id),
          customer_name: newOrder.customer_name,
          customer_email: newOrder.customer_email,
          customer_phone: newOrder.customer_phone,
          file_id: newOrder.file_id,
          file_name: newOrder.file_name,
          file_size: newOrder.file_size,
          mime_type: newOrder.mime_type,
          page_count: newOrder.page_count,
          page_count_source: resolvedPageCountSource,
          options: newOrder.options,
          price_breakdown: newOrder.price_breakdown,
          price_locked: true,
          payment_status: 'UNPAID',
          order_status: 'PENDING_PAYMENT',
          pickup_code: newOrder.pickup_code,
          created_at: newOrder.created_at,
          updated_at: newOrder.updated_at,
        });
        // Production: if the order can't be saved, tell the customer instead of pretending it worked
        checkDbWrite('orders', 'insert', insertErr, 'Could not save your order. Please try again.');
      }
    }

    inMemoryOrders.set(newOrder.order_id, newOrder);
    inMemoryOrders.set(newOrder.id, newOrder);

    res.status(201).json({
      success: true,
      order: { ...newOrder, page_count_source: resolvedPageCountSource },
    });
  } catch (err: any) {
    console.error('[ORDER_CREATION_ERROR]', err);
    res.status(err?.status === 503 ? 503 : 500).json({ error: err.message || 'Failed to create order.' });
  }
};

router.post('/', optionalAuth, createAndLockOrderHandler);
router.post('/calculate-and-lock', optionalAuth, createAndLockOrderHandler);

/**
 * Shared helper to fetch all non-expired orders (Supabase + non-seed in-memory fallback)
 * Automatically runs 7-day auto-purge and reconciles paid orders.
 */
async function fetchActiveOrders(options: {
  isOwner: boolean;
  userId?: string;
  queryEmail?: string;
}): Promise<Order[]> {
  await purgeExpiredOrders(false);

  const now = Date.now();
  const cutoffIso = new Date(now - ORDER_RETENTION_MS).toISOString();

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      let query = supabase
        .from('orders')
        .select('*')
        .gte('created_at', cutoffIso)
        .order('created_at', { ascending: false });

      if (!options.isOwner) {
        const safeUserUuid = toNullableUuid(options.userId);
        const safeEmail = (options.queryEmail || '').trim().toLowerCase();
        if (safeUserUuid && safeEmail) {
          // Run two safe parameterized queries instead of raw .or() string interpolation
          const [byUserRes, byEmailRes] = await Promise.all([
            supabase
              .from('orders')
              .select('*')
              .gte('created_at', cutoffIso)
              .eq('user_id', safeUserUuid)
              .order('created_at', { ascending: false }),
            supabase
              .from('orders')
              .select('*')
              .gte('created_at', cutoffIso)
              .eq('customer_email', safeEmail)
              .order('created_at', { ascending: false }),
          ]);
          const mergedMap = new Map<string, any>();
          for (const row of [...(byUserRes.data || []), ...(byEmailRes.data || [])]) {
            if (row?.id && !deletedOrderIds.has(row.id) && !deletedOrderIds.has(row.order_id)) {
              mergedMap.set(row.id, row);
            }
          }
          const combined = Array.from(mergedMap.values()).sort(
            (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
          );
          if (isStrictPersistence() && (byUserRes.error || byEmailRes.error)) {
            const e = byUserRes.error || byEmailRes.error;
            console.error('[ORDERS_FETCH_ERROR]', e?.code, e?.message);
            throw new PersistenceError('Could not load orders from the database.');
          }
          return await reconcileSupabaseOrders(supabase, combined, false);
        } else if (safeUserUuid) {
          query = query.eq('user_id', safeUserUuid);
        } else if (safeEmail) {
          query = query.eq('customer_email', safeEmail);
        } else {
          return [];
        }
      }

      const { data, error } = await query;
      if (error && isStrictPersistence()) {
        console.error('[ORDERS_FETCH_ERROR]', error.code, error.message);
        throw new PersistenceError('Could not load orders from the database.');
      }
      if (!error && data) {
        const filteredRows = data.filter(
          (row: any) =>
            !isOrderExpired(row, now) &&
            !deletedOrderIds.has(String(row.id)) &&
            !deletedOrderIds.has(String(row.order_id))
        );
        return await reconcileSupabaseOrders(supabase, filteredRows, options.isOwner && !isStrictPersistence());
      }
    } catch (e) {
      if (e instanceof PersistenceError) throw e;
      console.warn('[ORDERS_FETCH_WARNING]', e);
      if (isStrictPersistence()) {
        throw new PersistenceError('Could not load orders from the database.');
      }
    }
  }

  // In-memory fallback (filtered by 7-day retention & deletions)
  const list = Array.from(new Set(inMemoryOrders.values()))
    .filter(
      (o) =>
        !isOrderExpired(o, now) &&
        !deletedOrderIds.has(o.id) &&
        !deletedOrderIds.has(o.order_id)
    )
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  if (options.isOwner) {
    return list;
  }
  const safeEmail = (options.queryEmail || '').trim().toLowerCase();
  return list.filter(
    (o) =>
      (safeEmail && o.customer_email?.toLowerCase() === safeEmail) ||
      (options.userId && o.user_id === options.userId)
  );
}

async function reconcileSupabaseOrders(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  rows: any[],
  includeNonSeedMemoryOrders: boolean
): Promise<Order[]> {
  const pendingOrderIds = rows
    .filter((o: any) => o.payment_status !== 'PAID' || o.order_status === 'PENDING_PAYMENT')
    .map((o: any) => o.order_id)
    .filter(Boolean);

  const successfulPaymentByOrderId = new Map<string, any>();
  if (pendingOrderIds.length > 0) {
    try {
      const { data: paidRows } = await supabase
        .from('payments')
        .select('order_id, gateway_payment_id, payment_method, transaction_reference, status')
        .in('order_id', pendingOrderIds)
        .eq('status', 'SUCCESS');
      for (const row of paidRows || []) {
        if (row?.order_id) {
          successfulPaymentByOrderId.set(row.order_id, row);
        }
      }
    } catch {}
  }

  const reconciled: Order[] = await Promise.all(
    rows.map(async (ord: any) => {
      const mem = getInMemoryOrderById(ord.order_id || ord.id);
      const paymentRow = successfulPaymentByOrderId.get(ord.order_id);
      const hasPaidEvidence =
        ord.payment_status === 'PAID' ||
        Boolean(ord.payment_id) ||
        Boolean(ord.transaction_reference) ||
        Boolean(paymentRow) ||
        mem?.payment_status === 'PAID';

      if (hasPaidEvidence && (ord.payment_status !== 'PAID' || ord.order_status === 'PENDING_PAYMENT')) {
        const nextStatus: OrderStatus = PROGRESSIVE_PAID_STATUSES.has(ord.order_status)
          ? ord.order_status
          : mem && PROGRESSIVE_PAID_STATUSES.has(mem.order_status)
          ? mem.order_status
          : 'PAID';
        const healed: Order = {
          ...ord,
          payment_status: 'PAID',
          order_status: nextStatus,
          payment_id: ord.payment_id || paymentRow?.gateway_payment_id || mem?.payment_id || null,
          payment_method: ord.payment_method || paymentRow?.payment_method || mem?.payment_method || 'Razorpay',
          transaction_reference:
            ord.transaction_reference || paymentRow?.transaction_reference || mem?.transaction_reference || null,
        };
        try {
          const { error: healErr } = await supabase
            .from('orders')
            .update({
              payment_status: 'PAID',
              order_status: nextStatus,
              payment_id: healed.payment_id,
              payment_method: healed.payment_method,
              transaction_reference: healed.transaction_reference,
              updated_at: new Date().toISOString(),
            })
            .eq('id', ord.id);
          logDbWrite('orders', 'heal-paid-status', healErr);
        } catch {}
        return healed;
      }
      return ord as Order;
    })
  );

  // Merge any real in-memory orders not yet persisted in Supabase so they never vanish
  if (includeNonSeedMemoryOrders) {
    const existingKeys = new Set<string>();
    for (const o of reconciled) {
      if (o.id) existingKeys.add(o.id);
      if (o.order_id) existingKeys.add(o.order_id);
    }

    const now = Date.now();
    for (const memOrder of new Set(inMemoryOrders.values())) {
      if (
        !deletedOrderIds.has(memOrder.id) &&
        !deletedOrderIds.has(memOrder.order_id) &&
        !isOrderExpired(memOrder, now) &&
        !existingKeys.has(memOrder.id) &&
        !existingKeys.has(memOrder.order_id)
      ) {
        reconciled.push(memOrder);
        existingKeys.add(memOrder.id);
        existingKeys.add(memOrder.order_id);
      }
    }

    reconciled.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  return reconciled;
}

/**
 * Exported analytics handler for GET /api/reports/analytics
 */
export const getOwnerAnalyticsHandler = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const orders = await fetchActiveOrders({ isOwner: true });
    const stats = computeOwnerDashboardStats(orders);
    res.json({
      success: true,
      stats,
      retention_days: ORDER_RETENTION_DAYS,
    });
  } catch (err: any) {
    console.error('[ANALYTICS_ERROR]', err);
    res.status(500).json({ error: err.message || 'Failed to calculate owner analytics.' });
  }
};

/**
 * Exported cleanup handler for POST /api/orders/cleanup-expired and POST /api/files/cleanup
 */
export const cleanupExpiredOrdersHandler = async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const purgedCount = await purgeExpiredOrders(true);
    res.json({
      success: true,
      purged_count: purgedCount,
      message:
        purgedCount > 0
          ? `Purged ${purgedCount} order(s) older than ${ORDER_RETENTION_DAYS} days.`
          : `All orders are within the ${ORDER_RETENTION_DAYS}-day retention window.`,
    });
  } catch (err: any) {
    console.error('[ORDER_CLEANUP_ERROR]', err);
    res.status(500).json({ error: err.message || 'Failed to purge expired orders.' });
  }
};

router.post('/cleanup-expired', requireOwner, cleanupExpiredOrdersHandler);

/**
 * GET /api/orders
 * Requires verified login (401 if unauthenticated).
 * - Verified Owner/Staff: returns all shop orders within the 7-day retention window
 * - Logged-in Customer: returns ONLY their own orders (matched by verified user_id or verified email)
 * Query parameters like ?role=owner or ?email= are strictly ignored.
 */
router.get('/', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  const isOwner = user.role === 'admin' || user.role === 'staff';
  const verifiedEmail = (user.email || '').trim().toLowerCase();

  try {
    const allOrders = await fetchActiveOrders({
      isOwner,
      userId: user.id,
      queryEmail: verifiedEmail,
    });
    // The shop sees an order (and its file) only after the customer has paid
    const orders = isOwner
      ? allOrders.filter((o) => ['PAID', 'SUCCESS', 'REFUNDED'].includes(String(o.payment_status || '').toUpperCase()))
      : allOrders;
    res.json({ orders, loaded_at: new Date().toISOString() });
  } catch (err: any) {
    console.error('[ORDERS_LIST_ERROR]', err);
    res.status(err?.status === 503 ? 503 : 500).json({
      error: err?.message || 'Could not load orders from the server.',
    });
  }
});

/**
 * DELETE /api/orders/:id
 * Allows authorized Owner / Admin to manually delete any order within the 7-day window
 */
router.delete('/:id', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawId = String(req.params.id || '').trim();
    const cleanId = rawId.replace(/^#/, '').trim();

    if (!rawId || !isSafeOrderId(rawId)) {
      res.status(400).json({ error: 'Invalid order identifier.' });
      return;
    }

    let deletedSomething = false;

    // 1. Delete from Supabase using safe parameterized queries
    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        let targetRow: any = null;

        const { data: byId } = await supabase
          .from('orders')
          .select('id, order_id')
          .eq('id', rawId)
          .maybeSingle();
        targetRow = byId;

        if (!targetRow) {
          const { data: byOrderId } = await supabase
            .from('orders')
            .select('id, order_id')
            .eq('order_id', cleanId)
            .maybeSingle();
          targetRow = byOrderId;
        }

        if (targetRow?.id) {
          if (targetRow.order_id) {
            await backupOrderPaymentsBeforeOrderDelete([String(targetRow.order_id)]);
            await keepFilesOfPaidOrders();
          }
          const { error: delErr } = await supabase.from('orders').delete().eq('id', targetRow.id);
          if (delErr) {
            console.warn('[SUPABASE_ORDER_DELETE_ERROR]', delErr.message);
            res.status(500).json({ error: 'Failed to delete order from database.' });
            return;
          }
          deletedOrderIds.add(String(targetRow.id));
          if (targetRow.order_id) deletedOrderIds.add(String(targetRow.order_id));
          deletedSomething = true;
        }
      } catch (dbErr) {
        console.warn('[SUPABASE_ORDER_DELETE_WARNING]', dbErr);
      }
    }

    // 2. Delete matching entries from in-memory map
    for (const [key, ord] of Array.from(inMemoryOrders.entries())) {
      if (
        key === rawId ||
        key === cleanId ||
        key === `#${cleanId}` ||
        ord.id === rawId ||
        ord.id === cleanId ||
        ord.order_id === rawId ||
        ord.order_id === cleanId
      ) {
        deletedOrderIds.add(ord.id);
        deletedOrderIds.add(ord.order_id);
        inMemoryOrders.delete(key);
        deletedSomething = true;
      }
    }

    // Record requested identifiers as deleted so stale caches/syncs don't resurrect it
    deletedOrderIds.add(rawId);
    deletedOrderIds.add(cleanId);

    res.json({
      success: true,
      deleted: deletedSomething,
      deleted_id: cleanId,
      message: `Order #${cleanId} has been deleted.`,
    });
  } catch (err: any) {
    console.error('[ORDER_DELETE_ERROR]', err);
    res.status(500).json({ error: err.message || 'Failed to delete order.' });
  }
});

/**
 * GET /api/orders/:id
 * Requires verified login and rate limiting.
 * Only the verified shop owner or the customer who placed the order can view it (including pickup_code).
 * Everyone else receives 404.
 */
// ---------------------------------------------------------------------------
// Ratings: a customer can rate a COMPLETED order once (1-5 stars + optional comment)
// ---------------------------------------------------------------------------
const inMemoryFeedback: Map<string, { order_id: string; user_id: string | null; customer_name: string; rating: number; comment: string | null; created_at: string }> = new Map();

function cleanFeedbackComment(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 500) : null;
}

async function findFeedback(orderId: string) {
  if (isSupabaseConfigured()) {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('order_feedback')
      .select('order_id, rating, comment, created_at')
      .eq('order_id', orderId)
      .maybeSingle();
    if (error) {
      if (isStrictPersistence()) throw new PersistenceError('Could not load the rating right now.');
      console.warn('[FEEDBACK_READ_WARNING]', error.message);
    } else if (data) {
      return data;
    }
  }
  const mem = inMemoryFeedback.get(orderId);
  return mem ? { order_id: mem.order_id, rating: mem.rating, comment: mem.comment, created_at: mem.created_at } : null;
}

/** Owner: average rating + latest comments. */
router.get('/feedback-summary', requireOwner, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    let rows: any[] = [];
    if (isSupabaseConfigured()) {
      const supabase = getSupabaseAdmin();
      const { data, error } = await supabase
        .from('order_feedback')
        .select('order_id, customer_name, rating, comment, created_at')
        .order('created_at', { ascending: false })
        .limit(500);
      if (error) throw new PersistenceError('Could not load ratings right now.');
      rows = data || [];
    } else {
      rows = Array.from(inMemoryFeedback.values()).sort((a, b) => b.created_at.localeCompare(a.created_at));
    }
    const count = rows.length;
    const average = count ? Math.round((rows.reduce((s, r) => s + Number(r.rating || 0), 0) / count) * 10) / 10 : null;
    const stars = [1, 2, 3, 4, 5].map((n) => rows.filter((r) => Number(r.rating) === n).length);
    res.json({
      count,
      average,
      stars,
      recent: rows.slice(0, 10).map((r) => ({
        order_id: r.order_id,
        customer_name: String(r.customer_name || '').split(' ')[0] || 'Student',
        rating: r.rating,
        comment: r.comment,
        created_at: r.created_at,
      })),
    });
  } catch (err: any) {
    console.error('[FEEDBACK_SUMMARY_ERROR]', err);
    res.status(err?.status === 503 ? 503 : 500).json({ error: 'Could not load ratings right now.' });
  }
});

async function loadAccessibleOrder(req: AuthenticatedRequest, res: Response): Promise<Order | null> {
  const rawId = String(req.params.id || '').trim();
  const cleanId = rawId.replace(/^#/, '').trim();
  const user = req.user!;
  if (!rawId || !isSafeOrderId(rawId)) {
    res.status(400).json({ error: 'Invalid order identifier.' });
    return null;
  }
  const all = await fetchActiveOrders({ isOwner: true, userId: user.id, queryEmail: user.email });
  const order = all.find((o: any) => o.id === rawId || o.order_id === cleanId);
  if (!order || !canUserAccessOrder(order, user)) {
    res.status(404).json({ error: `Order #${cleanId} not found.` });
    return null;
  }
  return order;
}

router.get('/:id/feedback', requireAuth, feedbackRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const order = await loadAccessibleOrder(req, res);
    if (!order) return;
    res.json({ feedback: await findFeedback(order.order_id) });
  } catch (err: any) {
    res.status(err?.status === 503 ? 503 : 500).json({ error: 'Could not load the rating right now.' });
  }
});

router.post('/:id/feedback', requireAuth, feedbackRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.user!;
    if (user.role === 'admin' || user.role === 'staff') {
      res.status(403).json({ error: 'Only the customer can rate an order.' });
      return;
    }
    const order = await loadAccessibleOrder(req, res);
    if (!order) return;
    if (order.order_status !== 'COMPLETED') {
      res.status(400).json({ error: 'You can rate your order after you pick it up.' });
      return;
    }
    const rating = Number(req.body?.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      res.status(400).json({ error: 'Please choose 1 to 5 stars.' });
      return;
    }
    if (await findFeedback(order.order_id)) {
      res.status(409).json({ error: 'You have already rated this order. Thank you!' });
      return;
    }
    const row = {
      order_id: order.order_id,
      user_id: toNullableUuid(user.id),
      customer_name: String(order.customer_name || '').slice(0, 100),
      rating,
      comment: cleanFeedbackComment(req.body?.comment),
      created_at: new Date().toISOString(),
    };
    if (isSupabaseConfigured()) {
      const supabase = getSupabaseAdmin();
      const { error } = await supabase.from('order_feedback').insert(row);
      if (error && /duplicate|unique/i.test(error.message || '')) {
        res.status(409).json({ error: 'You have already rated this order. Thank you!' });
        return;
      }
      checkDbWrite('order_feedback', 'insert', error, 'Could not save your rating. Please try again.');
    }
    inMemoryFeedback.set(order.order_id, row);
    res.status(201).json({
      success: true,
      feedback: { order_id: row.order_id, rating: row.rating, comment: row.comment, created_at: row.created_at },
    });
  } catch (err: any) {
    console.error('[FEEDBACK_SAVE_ERROR]', err);
    res.status(err?.status === 503 ? 503 : 500).json({ error: err?.status === 503 ? err.message : 'Could not save your rating.' });
  }
});

// Printer speed used for ready-time estimates (pages per minute). Owner can tune with PRINT_PAGES_PER_MINUTE.
const PAGES_PER_MINUTE = Math.max(1, Number(process.env.PRINT_PAGES_PER_MINUTE) || 20);
const QUEUE_STATUSES = new Set(['PAID', 'RECEIVED', 'PRINTING', 'BINDING']);

function orderWorkPages(o: any): number {
  const sides = Number(o?.price_breakdown?.printed_sides ?? o?.page_count ?? 1);
  const copies = Number(o?.options?.copies ?? 1);
  return Math.max(1, sides) * Math.max(1, copies);
}

/**
 * Queue position and estimated ready time for one order.
 * Only the owner or that order's customer may ask (same rule as viewing the order).
 */
router.get('/:id/queue', requireAuth, queueRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
  const rawId = String(req.params.id || '').trim();
  const cleanId = rawId.replace(/^#/, '').trim();
  const user = req.user!;
  if (!rawId || !isSafeOrderId(rawId)) {
    res.status(400).json({ error: 'Invalid order identifier.' });
    return;
  }
  try {
    const all = await fetchActiveOrders({ isOwner: true, userId: user.id, queryEmail: user.email });
    const order = all.find((o: any) => o.id === rawId || o.order_id === cleanId);
    if (!order || !canUserAccessOrder(order, user)) {
      res.status(404).json({ error: `Order #${cleanId} not found.` });
      return;
    }

    const status = String(order.order_status || '');
    if (status === 'READY_FOR_PICKUP' || status === 'COMPLETED') {
      res.json({ status, ready: true, ordersAhead: 0, pagesAhead: 0, estimatedReadyAt: null });
      return;
    }
    // Being in a queue status (PAID → BINDING) already means the order was paid
    if (!QUEUE_STATUSES.has(status)) {
      res.json({ status, ready: false, inQueue: false, ordersAhead: null, pagesAhead: null, estimatedReadyAt: null });
      return;
    }

    const myTime = new Date(order.created_at).getTime();
    const ahead = all.filter(
      (o: any) =>
        o.id !== order.id &&
        QUEUE_STATUSES.has(String(o.order_status)) &&
        new Date(o.created_at).getTime() < myTime
    );
    const pagesAhead = ahead.reduce((sum: number, o: any) => sum + orderWorkPages(o), 0);
    const minutes = Math.ceil((pagesAhead + orderWorkPages(order)) / PAGES_PER_MINUTE) + 5;
    res.json({
      status,
      ready: false,
      inQueue: true,
      ordersAhead: ahead.length,
      pagesAhead,
      estimatedReadyAt: new Date(Date.now() + minutes * 60_000).toISOString(),
      estimatedMinutes: minutes,
    });
  } catch (err: any) {
    console.error('[ORDER_QUEUE_ERROR]', err);
    res.status(err?.status === 503 ? 503 : 500).json({ error: 'Could not check the queue right now.' });
  }
});

router.get('/:id', orderLookupRateLimiter, requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const rawId = String(req.params.id || '').trim();
  const cleanId = rawId.replace(/^#/, '').trim();
  const user = req.user!;

  if (!rawId || !isSafeOrderId(rawId)) {
    res.status(400).json({ error: 'Invalid order identifier.' });
    return;
  }

  if (deletedOrderIds.has(rawId) || deletedOrderIds.has(cleanId)) {
    res.status(404).json({ error: `Order #${cleanId} not found.` });
    return;
  }

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      let order: any = null;

      const { data: byId } = await supabase
        .from('orders')
        .select('*')
        .eq('id', rawId)
        .maybeSingle();
      order = byId;

      if (!order) {
        const { data: byOrderId } = await supabase
          .from('orders')
          .select('*')
          .eq('order_id', cleanId)
          .maybeSingle();
        order = byOrderId;
      }

      if (order && !isOrderExpired(order)) {
        // Strict access control: non-owners/non-buyers get 404 (never expose order or pickup_code)
        if (!canUserAccessOrder(order, user)) {
          res.status(404).json({ error: `Order #${cleanId} not found.` });
          return;
        }

        const mem = getInMemoryOrderById(order.order_id || order.id);
        let paymentRow: any = null;
        if (order.payment_status !== 'PAID' || order.order_status === 'PENDING_PAYMENT') {
          const { data: pRow } = await supabase
            .from('payments')
            .select('gateway_payment_id, payment_method, transaction_reference, status')
            .eq('order_id', order.order_id)
            .eq('status', 'SUCCESS')
            .limit(1)
            .maybeSingle();
          paymentRow = pRow;
        }

        const hasPaidEvidence =
          order.payment_status === 'PAID' ||
          Boolean(order.payment_id) ||
          Boolean(order.transaction_reference) ||
          Boolean(paymentRow) ||
          mem?.payment_status === 'PAID';

        if (hasPaidEvidence && (order.payment_status !== 'PAID' || order.order_status === 'PENDING_PAYMENT')) {
          const nextStatus: OrderStatus = PROGRESSIVE_PAID_STATUSES.has(order.order_status)
            ? order.order_status
            : 'PAID';
          const healed = {
            ...order,
            payment_status: 'PAID',
            order_status: nextStatus,
            payment_id: order.payment_id || paymentRow?.gateway_payment_id || mem?.payment_id || null,
            payment_method: order.payment_method || paymentRow?.payment_method || mem?.payment_method || 'Razorpay',
            transaction_reference:
              order.transaction_reference || paymentRow?.transaction_reference || mem?.transaction_reference || null,
          };
          try {
            await supabase
              .from('orders')
              .update({
                payment_status: 'PAID',
                order_status: nextStatus,
                payment_id: healed.payment_id,
                payment_method: healed.payment_method,
                transaction_reference: healed.transaction_reference,
                updated_at: new Date().toISOString(),
              })
              .eq('id', order.id);
          } catch {}
          res.json({ order: healed });
          return;
        }

        res.json({ order });
        return;
      }
    } catch {}
  }

  const memoryOrder =
    inMemoryOrders.get(rawId) ||
    inMemoryOrders.get(cleanId) ||
    inMemoryOrders.get(`#${cleanId}`) ||
    Array.from(inMemoryOrders.values()).find(
      (o) => o.id === rawId || o.order_id === rawId || o.order_id === cleanId || o.id === cleanId
    );

  if (memoryOrder && !isOrderExpired(memoryOrder) && canUserAccessOrder(memoryOrder, user)) {
    res.json({ order: memoryOrder });
    return;
  }

  res.status(404).json({ error: `Order #${cleanId} not found.` });
});

/**
 * Common status update handler for PATCH and PUT /api/orders/:id/status
 */
/** True the first time an order reaches Ready/Completed (so paper is only counted once). */
function isFirstTimePrinted(prior: any, nextStatus: OrderStatus): boolean {
  if (nextStatus !== 'READY_FOR_PICKUP' && nextStatus !== 'COMPLETED') return false;
  const prevStatus = String(prior?.order_status || '');
  return !prior?.ready_at && prevStatus !== 'READY_FOR_PICKUP' && prevStatus !== 'COMPLETED';
}

const handleOrderStatusUpdate = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawId = String(req.params.id || '').trim();
    const cleanId = rawId.replace(/^#/, '').trim();
    const rawStatus = req.body.status || req.body.order_status;
    const note = req.body.note || req.body.status_note;

    if (!rawId || !isSafeOrderId(rawId)) {
      res.status(400).json({ error: 'Invalid order identifier.' });
      return;
    }

    if (!rawStatus) {
      res.status(400).json({ error: 'Missing status in request body.' });
      return;
    }

    const order_status = String(rawStatus).toUpperCase() as OrderStatus;
    const validStatuses: OrderStatus[] = [
      'PENDING_PAYMENT',
      'PAID',
      'RECEIVED',
      'PRINTING',
      'BINDING',
      'READY_FOR_PICKUP',
      'COMPLETED',
      'CANCELLED',
    ];

    if (!validStatuses.includes(order_status)) {
      res.status(400).json({ error: `Invalid order status: ${order_status}` });
      return;
    }

    // Printing / ready / completed only after the customer has really paid
    const notPaidMessage =
      'This order is not paid yet. You can start printing only after the customer pays.';
    const needsPayment = PROGRESSIVE_PAID_STATUSES.has(order_status);

    const now = new Date().toISOString();
    const updatePayload: any = {
      order_status,
      updated_at: now,
    };
    if (order_status === 'READY_FOR_PICKUP') updatePayload.ready_at = now;
    if (order_status === 'COMPLETED') updatePayload.completed_at = now;
    if (note) updatePayload.status_note = note;

    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        let targetRow: any = null;

        const PRIOR_FIELDS = 'id, order_status, ready_at, payment_status';
        const { data: byId } = await supabase
          .from('orders')
          .select(PRIOR_FIELDS)
          .eq('id', rawId)
          .maybeSingle();
        targetRow = byId;

        if (!targetRow) {
          const { data: byOrderId } = await supabase
            .from('orders')
            .select(PRIOR_FIELDS)
            .eq('order_id', cleanId)
            .maybeSingle();
          targetRow = byOrderId;
        }

        if (targetRow?.id && needsPayment && String(targetRow.payment_status || '').toUpperCase() !== 'PAID') {
          res.status(409).json({ error: notPaidMessage });
          return;
        }

        if (targetRow?.id) {
          const { data: updated, error } = await supabase
            .from('orders')
            .update(updatePayload)
            .eq('id', targetRow.id)
            .select()
            .single();

          checkDbWrite('orders', 'status-update', error, 'Could not save the new order status. Please try again.');
          if (!error && updated) {
            if (order_status === 'READY_FOR_PICKUP') {
              const readyNotif = {
                id: `notif_ready_${updated.order_id}`, // one "ready" alert per order, never repeated
                recipient_role: 'customer',
                recipient_email: updated.customer_email,
                order_id: updated.order_id,
                title: `Order #${updated.order_id} is Ready!`,
                message: `Your prints are ready for collection at PrintEase, GM University campus. Use pickup code: ${updated.pickup_code}`,
                type: 'order_ready',
                read: false,
                created_at: now,
              };
              const { data: insertedReady, error: notifErr } = await supabase
                .from('notifications')
                .upsert(readyNotif, { onConflict: 'id', ignoreDuplicates: true })
                .select('id');
              logDbWrite('notifications', 'insert', notifErr);
              if (Array.isArray(insertedReady) && insertedReady.length > 0) sendPushForNotification({ ...readyNotif, user_id: updated.user_id });
            }

            // Printed for the first time: take the paper off the stock count
            if (isFirstTimePrinted(targetRow, order_status)) await deductPaperForOrder(updated);

            // Keep in-memory store in sync
            inMemoryOrders.set(updated.order_id, updated);
            inMemoryOrders.set(updated.id, updated);
            inMemoryOrders.set(`#${updated.order_id}`, updated);

            res.json({ success: true, order: updated });
            return;
          }
        }
        if (isStrictPersistence()) {
          res.status(404).json({ error: `Order #${cleanId} not found.` });
          return;
        }
      } catch (dbErr: any) {
        if (dbErr instanceof PersistenceError) throw dbErr;
        console.warn('[SUPABASE_ORDER_UPDATE_FALLBACK]', dbErr);
        if (isStrictPersistence()) throw new PersistenceError('Could not save the new order status. Please try again.');
      }
    }

    // In-memory update (development only when the database is configured)
    const existing =
      inMemoryOrders.get(rawId) ||
      inMemoryOrders.get(cleanId) ||
      inMemoryOrders.get(`#${cleanId}`) ||
      Array.from(inMemoryOrders.values()).find(
        (o) => o.id === rawId || o.order_id === rawId || o.order_id === cleanId || o.id === cleanId
      );

    if (existing && needsPayment && existing.payment_status !== 'PAID') {
      res.status(409).json({ error: notPaidMessage });
      return;
    }

    if (existing) {
      const next: Order = {
        ...existing,
        ...updatePayload,
      };
      inMemoryOrders.set(existing.order_id, next);
      inMemoryOrders.set(existing.id, next);
      inMemoryOrders.set(`#${existing.order_id}`, next);
      if (isFirstTimePrinted(existing, order_status)) await deductPaperForOrder(next);
      res.json({ success: true, order: next });
      return;
    }

    res.status(404).json({ error: `Order #${cleanId} not found.` });
  } catch (err: any) {
    console.error('[ORDER_STATUS_UPDATE_ERROR]', err);
    res.status(err?.status === 503 ? 503 : 500).json({ error: err.message || 'Failed to update order status.' });
  }
};

/**
 * PATCH & PUT /api/orders/:id/status
 * Updates order printing status (PRINTING, READY_FOR_PICKUP, COMPLETED)
 */
router.patch('/:id/status', requireOwner, handleOrderStatusUpdate);
router.put('/:id/status', requireOwner, handleOrderStatusUpdate);

export default router;
