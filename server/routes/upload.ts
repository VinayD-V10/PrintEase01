import { Router, Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import multer from 'multer';
import {
  validateAndInspectFile,
  uploadToPrivateStorage,
  getDocumentSignedUrl,
  SIGNED_URL_TTL_SECONDS,
  downloadFromPrivateStorage,
  findStoragePathByFileId,
} from '../storage';
import { optionalAuth, requireAuth, AuthenticatedRequest, AuthUser } from '../middleware/auth';
import { getSupabaseAdmin } from '../supabase';
import { isSupabaseConfigured } from '../config';
import { checkDbWrite } from '../dbWrite';
import type { PageCountSource } from '../pageCount';

const router = Router();

const SAFE_FILE_ID_REGEX = /^[a-zA-Z0-9_-]{3,120}$/;
const UPLOAD_CACHE_DIR = path.resolve(os.tmpdir(), 'printease_uploads');

try {
  fs.mkdirSync(UPLOAD_CACHE_DIR, { recursive: true });
} catch {
  // Ignore if temp dir creation is restricted
}

export interface UploadedFileEntry {
  buffer: Buffer;
  mimeType: string;
  originalName: string;
  pageCount: number;
  pageCountSource?: PageCountSource;
  size: number;
  storagePath?: string;
  userId?: string | null;
}

export interface ServerUploadedFileMeta {
  fileId: string;
  userId: string | null;
  originalName: string;
  mimeType: string;
  size: number;
  pageCount: number;
  pageCountSource: PageCountSource;
  storagePath?: string;
}

// In-memory buffer store for uploaded files
export const inMemoryUploadedFiles = new Map<string, UploadedFileEntry>();

function isSafeFileId(fileId: string): boolean {
  return SAFE_FILE_ID_REGEX.test(fileId);
}

function sanitizeDownloadFilename(name: string): string {
  const base = path.basename(name || 'document').replace(/[\r\n"\\\/]/g, '_').trim();
  return base || 'document';
}

function inferMimeFromFilename(filename: string, fallback = 'application/octet-stream'): string {
  const ext = path.extname(filename || '').toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.doc') return 'application/msword';
  if (ext === '.txt') return 'text/plain';
  return fallback;
}

function getConfinedCachePaths(fileId: string): { dataPath: string; metaPath: string } | null {
  if (!isSafeFileId(fileId)) return null;
  const dataPath = path.resolve(UPLOAD_CACHE_DIR, `${fileId}.bin`);
  const metaPath = path.resolve(UPLOAD_CACHE_DIR, `${fileId}.json`);
  if (!dataPath.startsWith(UPLOAD_CACHE_DIR + path.sep) || !metaPath.startsWith(UPLOAD_CACHE_DIR + path.sep)) {
    return null;
  }
  return { dataPath, metaPath };
}

function saveToDiskCache(
  fileId: string,
  buffer: Buffer,
  meta: {
    mimeType: string;
    originalName: string;
    pageCount: number;
    pageCountSource?: PageCountSource;
    size: number;
    storagePath?: string;
    userId?: string | null;
  }
): void {
  const paths = getConfinedCachePaths(fileId);
  if (!paths) return;
  try {
    fs.mkdirSync(UPLOAD_CACHE_DIR, { recursive: true });
    fs.writeFileSync(paths.dataPath, buffer);
    fs.writeFileSync(paths.metaPath, JSON.stringify(meta));
  } catch (err) {
    console.warn('[UPLOAD_DISK_CACHE_WRITE_WARNING]', err);
  }
}

function readFromDiskCache(fileId: string): UploadedFileEntry | null {
  const paths = getConfinedCachePaths(fileId);
  if (!paths) return null;
  try {
    if (!fs.existsSync(paths.dataPath)) return null;
    const buffer = fs.readFileSync(paths.dataPath);
    let meta: any = {};
    if (fs.existsSync(paths.metaPath)) {
      meta = JSON.parse(fs.readFileSync(paths.metaPath, 'utf8'));
    }
    return {
      buffer,
      mimeType: meta.mimeType || 'application/octet-stream',
      originalName: meta.originalName || `${fileId}`,
      pageCount: Number(meta.pageCount || 1),
      pageCountSource: meta.pageCountSource || 'exact',
      size: buffer.length,
      storagePath: meta.storagePath,
      userId: meta.userId || null,
    };
  } catch {
    return null;
  }
}

/**
 * Authoritative server-side lookup for uploaded file metadata (used during order creation & access control).
 * Never trusts client-provided page counts or ownership claims.
 */
export async function getServerUploadedFileMeta(fileId: string): Promise<ServerUploadedFileMeta | null> {
  const cleanId = String(fileId || '').trim();
  if (!isSafeFileId(cleanId)) return null;

  const mem = inMemoryUploadedFiles.get(cleanId);
  if (mem) {
    return {
      fileId: cleanId,
      userId: mem.userId || null,
      originalName: mem.originalName,
      mimeType: mem.mimeType,
      size: mem.size,
      pageCount: Math.max(1, Number(mem.pageCount || 1)),
      pageCountSource: mem.pageCountSource || 'exact',
      storagePath: mem.storagePath,
    };
  }

  const disk = readFromDiskCache(cleanId);
  if (disk) {
    inMemoryUploadedFiles.set(cleanId, disk);
    return {
      fileId: cleanId,
      userId: disk.userId || null,
      originalName: disk.originalName,
      mimeType: disk.mimeType,
      size: disk.size,
      pageCount: Math.max(1, Number(disk.pageCount || 1)),
      pageCountSource: disk.pageCountSource || 'exact',
      storagePath: disk.storagePath,
    };
  }

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data: record } = await supabase
        .from('uploaded_files')
        .select('id, user_id, original_name, mime_type, file_size, page_count, page_count_source, storage_path')
        .eq('id', cleanId)
        .eq('is_deleted', false)
        .maybeSingle();

      if (record) {
        return {
          fileId: cleanId,
          userId: record.user_id || null,
          originalName: record.original_name || cleanId,
          mimeType: record.mime_type || inferMimeFromFilename(record.original_name || ''),
          size: Number(record.file_size || 0),
          pageCount: Math.max(1, Number(record.page_count || 1)),
          pageCountSource: (record.page_count_source as PageCountSource) || 'exact',
          storagePath: record.storage_path || undefined,
        };
      }
    } catch (err) {
      console.warn('[UPLOAD_META_LOOKUP_WARNING]', err);
    }
  }

  return null;
}

/**
 * Checks whether the authenticated user is allowed to access a given uploaded file.
 * Allowed ONLY for:
 *  - Verified shop owner/staff (role === 'admin' || role === 'staff')
 *  - The authenticated user who uploaded the file (uploader user_id === user.id)
 *  - The customer who placed an order referencing this file_id
 */
const SHOP_PAID_STATUSES = new Set(['PAID', 'SUCCESS']);

function orderUsesFile(order: any, fileId: string): boolean {
  if (!order) return false;
  if (order.file_id === fileId) return true;
  const extras = order.options?.extra_files;
  return Array.isArray(extras) && extras.some((f: any) => f?.file_id === fileId);
}

/**
 * True when at least one PAID order uses this file. The shop only receives a customer's
 * document after payment: before that it is visible to nobody but the customer.
 */
export async function isFileInPaidOrder(fileId: string): Promise<boolean> {
  try {
    const { inMemoryOrders } = await import('./orders');
    for (const order of new Set(inMemoryOrders.values())) {
      if (orderUsesFile(order, fileId) && SHOP_PAID_STATUSES.has(String(order.payment_status || '').toUpperCase())) {
        return true;
      }
    }
  } catch {
    // orders module not ready
  }

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const [mainRes, extraRes] = await Promise.all([
        supabase.from('orders').select('payment_status').eq('file_id', fileId).limit(10),
        supabase
          .from('orders')
          .select('payment_status')
          .contains('options', { extra_files: [{ file_id: fileId }] })
          .limit(10),
      ]);
      const rows = [...(mainRes.data || []), ...(extraRes.data || [])];
      return rows.some((r: any) => SHOP_PAID_STATUSES.has(String(r.payment_status || '').toUpperCase()));
    } catch (err) {
      console.warn('[FILE_PAID_CHECK_WARNING]', err);
    }
  }
  return false;
}

/** Removes a file from this server's memory and disk caches. */
export function forgetCachedFile(fileId: string): void {
  inMemoryUploadedFiles.delete(fileId);
  const paths = getConfinedCachePaths(fileId);
  if (!paths) return;
  for (const p of [paths.dataPath, paths.metaPath]) {
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore
    }
  }
}

function fileAccessDeniedMessage(user: AuthUser): string {
  return user.role === 'admin' || user.role === 'staff'
    ? 'This file is not paid for yet. The shop gets it only after the customer pays.'
    : 'You do not have permission to access this file.';
}

async function canUserAccessFile(
  fileId: string,
  user: AuthUser,
  knownUploaderId?: string | null,
  purpose: 'read' | 'delete' = 'read'
): Promise<boolean> {
  if (user.role === 'admin' || user.role === 'staff') {
    if (purpose === 'delete') return true;
    // The uploader can always open their own file; the shop only after payment
    if (knownUploaderId && knownUploaderId === user.id) return true;
    return isFileInPaidOrder(fileId);
  }

  if (knownUploaderId && knownUploaderId === user.id) {
    return true;
  }

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();

      if (knownUploaderId === undefined) {
        const { data: fileRow } = await supabase
          .from('uploaded_files')
          .select('user_id')
          .eq('id', fileId)
          .maybeSingle();
        if (fileRow?.user_id && fileRow.user_id === user.id) {
          return true;
        }
      }

      // Also permit the customer who placed an order with this file_id
      const { data: linkedOrders } = await supabase
        .from('orders')
        .select('user_id, customer_email')
        .eq('file_id', fileId)
        .limit(5);

      if (Array.isArray(linkedOrders)) {
        const verifiedEmail = (user.email || '').trim().toLowerCase();
        const ownsOrder = linkedOrders.some((ord: any) => {
          if (ord.user_id && ord.user_id === user.id) return true;
          if (verifiedEmail && String(ord.customer_email || '').trim().toLowerCase() === verifiedEmail) {
            return true;
          }
          return false;
        });
        if (ownsOrder) return true;
      }
    } catch (err) {
      console.warn('[FILE_ACCESS_CHECK_WARNING]', err);
    }
  }

  return false;
}

// Configure Multer with memory storage (accepts both 'file' and 'document' field names)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB
  },
});

const uploadMiddleware = upload.fields([
  { name: 'file', maxCount: 1 },
  { name: 'document', maxCount: 1 },
]);

/**
 * POST /api/upload (and alias POST /api/upload/upload)
 * Multipart file upload: validates document and stores in private Supabase Storage + local cache
 */
const handleUploadPost = [
  optionalAuth,
  (req: AuthenticatedRequest, res: Response, next: any) => {
    uploadMiddleware(req, res, (err: any) => {
      if (err) {
        res.status(400).json({ error: err.message || 'Could not read your file. Please try again.' });
        return;
      }
      next();
    });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const filesMap = req.files as Record<string, Express.Multer.File[]> | undefined;
      const uploadedFile = req.file || filesMap?.file?.[0] || filesMap?.document?.[0];

      if (!uploadedFile) {
        res.status(400).json({ error: 'Please choose a file to upload.' });
        return;
      }

      const uploaderUserId = req.user?.id || null;
      // multer decodes file names as latin1; convert back to UTF-8 so names with
      // "—", "₹" or Indian-language letters don't turn into "â€”" style garbage.
      const rawName = uploadedFile.originalname || 'document.pdf';
      const decodedName = Buffer.from(rawName, 'latin1').toString('utf8');
      const originalName = decodedName.includes('\uFFFD') ? rawName : decodedName;
      const mimeType = uploadedFile.mimetype || inferMimeFromFilename(originalName);

      // 1. Inspect and validate file
      const validated = await validateAndInspectFile(uploadedFile.buffer, originalName, mimeType);

      // 2. Upload to private Supabase Storage bucket
      const uploadResult = await uploadToPrivateStorage(validated, uploaderUserId || undefined);

      const fileEntry: UploadedFileEntry = {
        buffer: uploadedFile.buffer,
        mimeType: validated.mimeType,
        originalName: validated.originalName,
        pageCount: validated.pageCount,
        pageCountSource: validated.pageCountSource,
        size: validated.size,
        storagePath: uploadResult.storagePath,
        userId: uploaderUserId,
      };

      // Cache in-memory and in confined temp disk cache for immediate owner download reliability
      inMemoryUploadedFiles.set(uploadResult.fileId, fileEntry);
      saveToDiskCache(uploadResult.fileId, uploadedFile.buffer, {
        mimeType: validated.mimeType,
        originalName: validated.originalName,
        pageCount: validated.pageCount,
        pageCountSource: validated.pageCountSource,
        size: validated.size,
        storagePath: uploadResult.storagePath,
        userId: uploaderUserId,
      });

      // 3. Record metadata (including uploader user_id) in uploaded_files table
      if (isSupabaseConfigured()) {
        const supabase = getSupabaseAdmin();
        const { error: metaErr } = await supabase.from('uploaded_files').insert({
          id: uploadResult.fileId,
          user_id: uploaderUserId,
          original_name: validated.originalName,
          stored_name: validated.sanitizedName,
          storage_path: uploadResult.storagePath,
          mime_type: validated.mimeType,
          file_size: validated.size,
          page_count: validated.pageCount,
          page_count_source: validated.pageCountSource,
          created_at: new Date().toISOString(),
          is_deleted: false,
        });
        checkDbWrite('uploaded_files', 'insert', metaErr, 'Could not save your file details. Please upload again.');
      }

      const sevenDaysLater = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      res.json({
        success: true,
        file_id: uploadResult.fileId,
        file_name: validated.originalName,
        original_name: validated.originalName,
        file_size: validated.size,
        mime_type: validated.mimeType,
        page_count: validated.pageCount,
        page_count_source: validated.pageCountSource,
        storage_path: uploadResult.storagePath,
        stored_in_cloud: uploadResult.storedInCloud,
        expires_at: sevenDaysLater,
        created_at: new Date().toISOString(),
      });
    } catch (err: any) {
      console.error('[UPLOAD_ERROR]', err);
      res.status(err?.status === 503 ? 503 : 400).json({ error: err.message || 'Could not upload your file. Please try again.' });
    }
  },
];

router.post('/', ...(handleUploadPost as any));
router.post('/upload', ...(handleUploadPost as any));

/** Paid orders the shop has not finished printing yet */
const PRINTING_STATUSES = new Set(['PAID', 'RECEIVED', 'PRINTING', 'BINDING']);

/**
 * GET /api/files/mine
 * The logged-in customer's own files: kept ones, plus files used by their current orders.
 */
router.get('/mine', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (!isSupabaseConfigured()) {
    res.json({ files: [] });
    return;
  }
  try {
    const supabase = getSupabaseAdmin();
    const [filesRes, ordersRes] = await Promise.all([
      supabase
        .from('uploaded_files')
        .select('id, original_name, mime_type, file_size, page_count, created_at, keep_for_customer')
        .eq('user_id', req.user!.id)
        .eq('is_deleted', false)
        .order('created_at', { ascending: false })
        .limit(500),
      supabase
        .from('orders')
        .select('order_id, file_id, options, payment_status, order_status')
        .eq('user_id', req.user!.id)
        .order('created_at', { ascending: false }),
    ]);
    if (filesRes.error || ordersRes.error) throw filesRes.error || ordersRes.error;

    const files = (filesRes.data || []).flatMap((f: any) => {
      const orders = (ordersRes.data || []).filter((o: any) => orderUsesFile(o, String(f.id)));
      const paid = orders.filter((o: any) => SHOP_PAID_STATUSES.has(String(o.payment_status || '').toUpperCase()));
      if (!f.keep_for_customer && orders.length === 0) return []; // uploaded but never ordered
      return [
        {
          file_id: f.id,
          file_name: f.original_name,
          mime_type: f.mime_type,
          file_size: Number(f.file_size || 0),
          page_count: f.page_count,
          created_at: f.created_at,
          order_id: (paid[0] || orders[0])?.order_id || null,
          saved: Boolean(f.keep_for_customer) || paid.length > 0,
          printing: paid.some((o: any) => PRINTING_STATUSES.has(String(o.order_status))),
        },
      ];
    });
    res.json({ files });
  } catch (err: any) {
    console.error('[MY_FILES_ERROR]', err?.message || err);
    res.status(500).json({ error: 'Could not load your files. Please try again.' });
  }
});

/**
 * GET /api/files/download/:fileId or /api/upload/download/:fileId
 * Requires verified login; accessible ONLY to the uploader or the shop owner.
 */
router.get('/download/:fileId', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const fileId = String(req.params.fileId || '').trim();
    if (!isSafeFileId(fileId)) {
      res.status(400).json({ error: 'Invalid document reference.' });
      return;
    }

    const user = req.user!;
    const requestedName = sanitizeDownloadFilename(
      (req.query.filename as string) || `printease_doc_${fileId}`
    );

    const sendBinary = (buffer: Buffer, fileName: string, mimeType: string) => {
      const safeName = sanitizeDownloadFilename(fileName || requestedName);
      const resolvedMime =
        mimeType && mimeType !== 'application/octet-stream'
          ? mimeType
          : inferMimeFromFilename(safeName);
      res.setHeader('Content-Type', resolvedMime);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
      );
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(buffer);
    };

    // 1. Check in-memory uploaded files buffer
    const memoryFile = inMemoryUploadedFiles.get(fileId);
    if (memoryFile) {
      const allowed = await canUserAccessFile(fileId, user, memoryFile.userId);
      if (!allowed) {
        res.status(403).json({ error: fileAccessDeniedMessage(user) });
        return;
      }
      sendBinary(memoryFile.buffer, memoryFile.originalName || requestedName, memoryFile.mimeType);
      return;
    }

    // 2. Check confined server disk cache
    const diskFile = readFromDiskCache(fileId);
    if (diskFile) {
      const allowed = await canUserAccessFile(fileId, user, diskFile.userId);
      if (!allowed) {
        res.status(403).json({ error: fileAccessDeniedMessage(user) });
        return;
      }
      inMemoryUploadedFiles.set(fileId, diskFile);
      sendBinary(diskFile.buffer, diskFile.originalName || requestedName, diskFile.mimeType);
      return;
    }

    // 3. Fetch real original file bytes from Supabase Storage
    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        let storagePath: string | null = null;
        let originalName = requestedName;
        let mimeType = inferMimeFromFilename(requestedName);
        let recordUserId: string | null = null;

        const { data: record } = await supabase
          .from('uploaded_files')
          .select('storage_path, original_name, mime_type, user_id')
          .eq('id', fileId)
          .maybeSingle();

        if (record) {
          recordUserId = record.user_id || null;
          if (record.storage_path) {
            storagePath = record.storage_path;
          }
          originalName = record.original_name || originalName;
          mimeType = record.mime_type || mimeType;
        }

        // Enforce ownership BEFORE reading or streaming file bytes
        const allowed = await canUserAccessFile(fileId, user, recordUserId);
        if (!allowed) {
          res.status(403).json({ error: fileAccessDeniedMessage(user) });
          return;
        }

        // Fallback: search bucket by fileId if uploaded_files metadata insert had been skipped
        if (!storagePath) {
          storagePath = await findStoragePathByFileId(fileId);
        }

        if (storagePath) {
          const downloaded = await downloadFromPrivateStorage(storagePath);
          if (downloaded && downloaded.buffer.length > 0) {
            const finalMime =
              downloaded.mimeType && downloaded.mimeType !== 'application/octet-stream'
                ? downloaded.mimeType
                : mimeType;
            inMemoryUploadedFiles.set(fileId, {
              buffer: downloaded.buffer,
              mimeType: finalMime,
              originalName,
              pageCount: 1,
              size: downloaded.buffer.length,
              storagePath,
              userId: recordUserId,
            });
            sendBinary(downloaded.buffer, originalName, finalMime);
            return;
          }

          const signedUrl = await getDocumentSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS, sanitizeDownloadFilename(originalName));
          if (signedUrl) {
            res.redirect(signedUrl);
            return;
          }
        }
      } catch (err) {
        console.warn('[STORAGE_DOWNLOAD_LOOKUP_WARNING]', err);
      }
    }

    // 4. Real customer file not found (never disguise a fake PDF as a customer's JPG/PDF)
    res.status(404).json({
      error:
        'Original document file could not be found on the server (it may have expired after 7 days or failed to upload). Please ask the customer to re-upload the file.',
    });
  } catch (err: any) {
    console.error('[DOWNLOAD_FILE_ERROR]', err);
    res.status(500).json({ error: err.message || 'Failed to download document.' });
  }
});

/**
 * GET /api/documents/:fileId/signed-url
 * Requires verified login; accessible ONLY to the uploader or the shop owner.
 */
router.get('/:fileId/signed-url', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const fileId = String(req.params.fileId || '').trim();
    if (!isSafeFileId(fileId)) {
      res.status(400).json({ error: 'Invalid document reference.' });
      return;
    }

    const user = req.user!;
    const meta = await getServerUploadedFileMeta(fileId);

    if (!isSupabaseConfigured()) {
      if (!meta) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      const allowed = await canUserAccessFile(fileId, user, meta.userId);
      if (!allowed) {
        res.status(403).json({ error: fileAccessDeniedMessage(user) });
        return;
      }
      res.json({
        success: true,
        file_id: fileId,
        file_name: meta.originalName,
        signed_url: `/api/files/download/${fileId}`,
        expires_in_seconds: SIGNED_URL_TTL_SECONDS,
      });
      return;
    }

    const supabase = getSupabaseAdmin();
    const { data: record, error } = await supabase
      .from('uploaded_files')
      .select('id, user_id, original_name, storage_path')
      .eq('id', fileId)
      .maybeSingle();

    const allowed = await canUserAccessFile(fileId, user, record?.user_id ?? meta?.userId ?? null);
    if (!allowed) {
      res.status(403).json({ error: fileAccessDeniedMessage(user) });
      return;
    }

    const storagePath = record?.storage_path || meta?.storagePath || (await findStoragePathByFileId(fileId));
    if ((error && !storagePath) || !storagePath) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const signedUrl = await getDocumentSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS, record?.original_name || meta?.originalName);
    if (!signedUrl) {
      res.status(500).json({ error: 'Could not generate signed access URL for this document.' });
      return;
    }

    res.json({
      success: true,
      file_id: fileId,
      file_name: record?.original_name || meta?.originalName || fileId,
      signed_url: signedUrl,
      expires_in_seconds: SIGNED_URL_TTL_SECONDS,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to retrieve document URL.' });
  }
});

/**
 * DELETE /api/files/:fileId
 * Requires verified login; only the uploader or shop owner can delete the file.
 */
router.delete('/:fileId', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const fileId = String(req.params.fileId || '').trim();
    if (!isSafeFileId(fileId)) {
      res.status(400).json({ error: 'Invalid document reference.' });
      return;
    }

    const user = req.user!;
    const meta = await getServerUploadedFileMeta(fileId);
    let recordUserId: string | null = meta?.userId ?? null;
    let storagePath: string | null = meta?.storagePath ?? null;

    if (isSupabaseConfigured()) {
      const supabase = getSupabaseAdmin();
      const { data: record } = await supabase
        .from('uploaded_files')
        .select('id, user_id, storage_path')
        .eq('id', fileId)
        .maybeSingle();

      if (record) {
        recordUserId = record.user_id ?? recordUserId;
        storagePath = record.storage_path ?? storagePath;
      }
    }

    const allowed = await canUserAccessFile(fileId, user, recordUserId, 'delete');
    if (!allowed) {
      res.status(403).json({ error: 'You do not have permission to delete this file.' });
      return;
    }

    // A customer can't remove a document the shop still has to print
    if (user.role !== 'admin' && user.role !== 'staff' && isSupabaseConfigured()) {
      const supabase = getSupabaseAdmin();
      const inUse = () =>
        supabase.from('orders').select('order_id').in('payment_status', Array.from(SHOP_PAID_STATUSES)).in('order_status', Array.from(PRINTING_STATUSES)).limit(1);
      const [mainRes, extraRes] = await Promise.all([
        inUse().eq('file_id', fileId),
        inUse().contains('options', { extra_files: [{ file_id: fileId }] }),
      ]);
      if (mainRes.error || extraRes.error) {
        res.status(503).json({ error: 'Could not delete the file right now. Please try again.' });
        return;
      }
      if (mainRes.data?.length || extraRes.data?.length) {
        res.status(409).json({ error: 'The shop is still printing this file. You can delete it once your order is ready.' });
        return;
      }
    }

    // Remove from this server's memory and disk caches
    forgetCachedFile(fileId);

    // Remove from Supabase Storage & mark record deleted
    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        const resolvedPath = storagePath || (await findStoragePathByFileId(fileId));
        if (resolvedPath) {
          const { config } = await import('../config');
          const { error: rmErr } = await supabase.storage.from(config.supabase.storageBucket).remove([resolvedPath]);
          if (rmErr) throw rmErr;
        }
        const { error: markErr } = await supabase
          .from('uploaded_files')
          .update({ is_deleted: true, deleted_at: new Date().toISOString() })
          .eq('id', fileId);
        if (markErr) throw markErr;
      } catch (dbErr) {
        console.warn('[FILE_DELETE_WARNING]', dbErr);
        res.status(503).json({ error: 'Could not delete the file. Please try again.' });
        return;
      }
    }

    res.json({
      success: true,
      file_id: fileId,
      message: 'File permanently deleted from server storage.',
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to delete document.' });
  }
});

export default router;
