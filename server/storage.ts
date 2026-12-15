import path from 'path';
import crypto from 'crypto';
import { PDFDocument } from 'pdf-lib';
import { countDocxPages, countDocPages, countTextPages, type PageCountSource } from './pageCount';
import { getSupabaseAdmin } from './supabase';
import { config, isSupabaseConfigured } from './config';
import { isStrictPersistence, PersistenceError } from './dbWrite';

export const ALLOWED_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
];

export const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB

export interface ValidatedFile {
  fileId: string;
  originalName: string;
  sanitizedName: string;
  storagePath: string;
  mimeType: string;
  size: number;
  pageCount: number;
  pageCountSource: PageCountSource;
  buffer: Buffer;
  hash: string;
}

const EXT_TO_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.txt': 'text/plain',
};

/**
 * Validates file buffer, mime type, size, and page count
 */
export async function validateAndInspectFile(
  fileBuffer: Buffer,
  originalFilename: string,
  declaredMimeType: string
): Promise<ValidatedFile> {
  if (!fileBuffer || fileBuffer.length === 0) {
    throw new Error('This file is empty. Please choose another file.');
  }

  if (fileBuffer.length > MAX_FILE_SIZE) {
    throw new Error('This file is too large. Maximum allowed size is 50 MB.');
  }

  const ext = path.extname(originalFilename).toLowerCase();
  const allowedExtensions = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.docx', '.doc', '.txt'];
  if (!allowedExtensions.includes(ext)) {
    throw new Error(`This file type (${ext || 'unknown'}) is not supported. Please upload a PDF, photo (JPG/PNG), Word file, or TXT file.`);
  }

  const resolvedMimeType =
    declaredMimeType && declaredMimeType !== 'application/octet-stream'
      ? declaredMimeType
      : EXT_TO_MIME[ext] || 'application/octet-stream';

  // Calculate SHA-256 hash
  const hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

  // Determine page count (server is the only source of truth for pricing)
  let pageCount = 1;
  let pageCountSource: PageCountSource = 'image';
  if (ext === '.pdf' || resolvedMimeType === 'application/pdf') {
    try {
      const pdfDoc = await PDFDocument.load(fileBuffer, { ignoreEncryption: true });
      pageCount = Math.max(1, pdfDoc.getPageCount());
      pageCountSource = 'exact';
    } catch {
      // Some unusual PDFs can't be parsed; accept them but flag the count so the owner checks it.
      pageCount = 1;
      pageCountSource = 'estimated';
    }
  } else if (ext === '.docx') {
    ({ pageCount, pageCountSource } = await countDocxPages(fileBuffer));
  } else if (ext === '.doc') {
    ({ pageCount, pageCountSource } = countDocPages(fileBuffer));
  } else if (ext === '.txt' || resolvedMimeType === 'text/plain') {
    ({ pageCount, pageCountSource } = countTextPages(fileBuffer));
  }

  const sanitizedBase = path.basename(originalFilename, ext).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50) || 'document';
  const fileId = `doc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const sanitizedName = `${sanitizedBase}_${fileId}${ext}`;
  const now = new Date();
  const storagePath = `uploads/${now.getFullYear()}/${now.getMonth() + 1}/${sanitizedName}`;

  return {
    fileId,
    originalName: originalFilename,
    sanitizedName,
    storagePath,
    mimeType: resolvedMimeType,
    size: fileBuffer.length,
    pageCount,
    pageCountSource,
    buffer: fileBuffer,
    hash,
  };
}

/**
 * Uploads file to private Supabase Storage bucket
 */
let bucketCheckedOnce = false;

export async function uploadToPrivateStorage(
  validated: ValidatedFile,
  userId?: string
): Promise<{ storagePath: string; fileId: string; storedInCloud: boolean }> {
  const bucketName = config.supabase.storageBucket;
  const fileId = validated.fileId;

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();

      // Best-effort bucket check, once per server start (it was an extra slow round trip on every upload);
      // never let listBuckets/createBucket permission errors block upload to an existing bucket
      if (!bucketCheckedOnce) try {
        bucketCheckedOnce = true;
        const { data: buckets } = await supabase.storage.listBuckets();
        if (Array.isArray(buckets) && !buckets.some((b) => b.name === bucketName)) {
          await supabase.storage.createBucket(bucketName, {
            public: false,
            fileSizeLimit: MAX_FILE_SIZE,
          });
        }
      } catch (bucketErr: any) {
        console.warn('[STORAGE_BUCKET_CHECK_SKIPPED]', bucketErr?.message || bucketErr);
      }

      // Upload actual binary buffer
      const { error: uploadError } = await supabase.storage
        .from(bucketName)
        .upload(validated.storagePath, validated.buffer, {
          contentType: validated.mimeType,
          upsert: true,
        });

      if (uploadError) {
        console.error('[SUPABASE_STORAGE_UPLOAD_ERROR]', uploadError);
        throw new Error(`Failed to upload to secure storage: ${uploadError.message}`);
      }

      // No link is handed out at upload time: files are only served through the
      // login-checked download route (or a 60-second signed link created at that moment).
      return {
        storagePath: validated.storagePath,
        fileId,
        storedInCloud: true,
      };
    } catch (err: any) {
      console.error('[STORAGE_WARNING] Supabase upload failed:', err.message);
      if (isStrictPersistence()) {
        // In production a file kept only in server memory is lost on restart — fail clearly instead.
        throw new PersistenceError('Could not store your file securely. Please try uploading again.');
      }
    }
  }

  return {
    storagePath: validated.storagePath,
    fileId,
    storedInCloud: false,
  };
}

/**
 * Downloads the actual binary file bytes directly from Supabase Storage
 */
export async function downloadFromPrivateStorage(
  storagePath: string
): Promise<{ buffer: Buffer; mimeType?: string } | null> {
  if (!isSupabaseConfigured() || !storagePath) {
    return null;
  }
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.storage
      .from(config.supabase.storageBucket)
      .download(storagePath);

    if (error || !data) {
      return null;
    }

    const arrayBuffer = await data.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuffer),
      mimeType: data.type || undefined,
    };
  } catch (err) {
    console.warn('[STORAGE_DIRECT_DOWNLOAD_WARNING]', err);
    return null;
  }
}

/**
 * Fallback lookup in Supabase Storage bucket when DB metadata row is missing
 */
export async function findStoragePathByFileId(fileId: string): Promise<string | null> {
  if (!isSupabaseConfigured() || !fileId) {
    return null;
  }
  try {
    const supabase = getSupabaseAdmin();
    const now = new Date();
    const foldersToCheck = new Set<string>();
    // Check current month and previous month (covers 7-day retention across month boundaries)
    const currFolder = `uploads/${now.getFullYear()}/${now.getMonth() + 1}`;
    foldersToCheck.add(currFolder);
    const prevDate = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
    foldersToCheck.add(`uploads/${prevDate.getFullYear()}/${prevDate.getMonth() + 1}`);

    for (const folder of foldersToCheck) {
      const { data: items } = await supabase.storage
        .from(config.supabase.storageBucket)
        .list(folder, { limit: 200, search: fileId });

      const matched = items?.find((item) => item.name.includes(fileId));
      if (matched) {
        return `${folder}/${matched.name}`;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Signed document links expire after 60 seconds: long enough to start the download, too short to share. */
export const SIGNED_URL_TTL_SECONDS = 60;

/**
 * Generates a short-lived signed URL, only after the caller's login and ownership were checked
 */
export async function getDocumentSignedUrl(
  storagePath: string,
  expiresInSeconds = SIGNED_URL_TTL_SECONDS,
  downloadFilename?: string
): Promise<string | null> {
  if (!isSupabaseConfigured()) {
    return null;
  }
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.storage
      .from(config.supabase.storageBucket)
      .createSignedUrl(
        storagePath,
        expiresInSeconds,
        downloadFilename ? { download: downloadFilename } : undefined
      );

    if (error || !data) {
      return null;
    }
    return data.signedUrl;
  } catch {
    return null;
  }
}
