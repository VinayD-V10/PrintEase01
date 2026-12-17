/**
 * Full data backups of PrintEase.
 *
 * A backup is one JSON file with every row of the app's tables plus the list of accounts
 * (no passwords, no secret keys). Files go to the private storage bucket "backups", which only
 * the server can read; the owner downloads them through a 60-second link.
 *
 * - backupIfDue(): runs hourly; makes a backup when the newest one is older than 24 hours.
 * - The newest KEEP_BACKUPS files are kept, older ones are removed.
 */
import { getSupabaseAdmin } from './supabase';
import { isSupabaseConfigured } from './config';

export const BACKUP_BUCKET = 'backups';
const KEEP_BACKUPS = 14; // two weeks of daily backups (~0.4 MB each)
const BACKUP_EVERY_MS = 24 * 60 * 60 * 1000;
const PAGE = 1000;

/** Every table that holds shop data. Left out on purpose: app_secrets (server keys) and
 *  push_subscriptions (phones re-link by themselves after a restore). */
const TABLES = [
  'users',
  'orders',
  'payments',
  'wallets',
  'wallet_transactions',
  'uploaded_files',
  'order_feedback',
  'notifications',
  'pricing_settings',
  'shop_settings',
  'paper_stock',
  'owner_payment_settings',
] as const;

/** Columns never written to a backup file. */
const SECRET_COLUMNS: Record<string, string[]> = {
  owner_payment_settings: ['gateway_webhook_secret'],
};

export interface BackupInfo {
  name: string;
  size: number;
  created_at: string;
}

let bucketReady = false;
async function ensureBucket() {
  if (bucketReady) return;
  const supabase = getSupabaseAdmin();
  const { data } = await supabase.storage.getBucket(BACKUP_BUCKET);
  if (!data) {
    const { error } = await supabase.storage.createBucket(BACKUP_BUCKET, { public: false });
    if (error && !/already exists/i.test(error.message)) throw new Error(`Could not create backup folder: ${error.message}`);
  } else if ((data as any).public) {
    throw new Error('The backups folder is public. Make it private before backing up.');
  }
  bucketReady = true;
}

async function readWholeTable(table: string): Promise<any[]> {
  const supabase = getSupabaseAdmin();
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from(table).select('*').range(from, from + PAGE - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  const hidden = SECRET_COLUMNS[table] || [];
  if (hidden.length) {
    for (const row of rows) for (const col of hidden) if (col in row) row[col] = row[col] ? '[removed from backup]' : row[col];
  }
  return rows;
}

async function readAccounts(): Promise<any[]> {
  const supabase = getSupabaseAdmin();
  const out: any[] = [];
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`accounts: ${error.message}`);
    const users = data?.users || [];
    for (const u of users) {
      out.push({
        id: u.id,
        email: u.email,
        phone: u.phone || null,
        created_at: u.created_at,
        last_sign_in_at: u.last_sign_in_at || null,
        email_confirmed_at: u.email_confirmed_at || null,
        user_metadata: u.user_metadata || {},
      });
    }
    if (users.length < 1000) break;
  }
  return out;
}

export async function listBackups(): Promise<BackupInfo[]> {
  if (!isSupabaseConfigured()) return [];
  await ensureBucket();
  const { data, error } = await getSupabaseAdmin()
    .storage.from(BACKUP_BUCKET)
    .list('', { limit: 100, sortBy: { column: 'name', order: 'desc' } });
  if (error) throw new Error(error.message);
  return (data || [])
    .filter((f: any) => f.name?.endsWith('.json'))
    .map((f: any) => ({ name: f.name, size: Number(f.metadata?.size || 0), created_at: f.created_at || '' }));
}

/** Makes one backup file now. Returns its details. */
export async function createBackup(reason: 'daily' | 'manual' = 'manual'): Promise<BackupInfo> {
  if (!isSupabaseConfigured()) throw new Error('The database is not connected.');
  await ensureBucket();

  const tables: Record<string, any[]> = {};
  const counts: Record<string, number> = {};
  for (const t of TABLES) {
    tables[t] = await readWholeTable(t);
    counts[t] = tables[t].length;
  }
  const accounts = await readAccounts();

  const now = new Date();
  const doc = {
    app: 'PrintEase',
    kind: 'full-data-backup',
    format_version: 1,
    created_at: now.toISOString(),
    reason,
    note:
      'All shop data. Not included: passwords, secret keys, phone notification links, and customer document files (those are deleted after 7 days by design).',
    counts: { ...counts, accounts: accounts.length },
    accounts,
    tables,
  };

  const stamp = now.toISOString().replace(/[:]/g, '-').replace(/\..+$/, '');
  const name = `printease-backup-${stamp}.json`;
  const body = Buffer.from(JSON.stringify(doc), 'utf8');
  const { error } = await getSupabaseAdmin()
    .storage.from(BACKUP_BUCKET)
    .upload(name, body, { contentType: 'application/json', upsert: false });
  if (error) throw new Error(`Could not save the backup: ${error.message}`);

  // Keep only the newest backups
  try {
    const all = await listBackups();
    const old = all.slice(KEEP_BACKUPS).map((b) => b.name);
    if (old.length) await getSupabaseAdmin().storage.from(BACKUP_BUCKET).remove(old);
  } catch (e: any) {
    console.warn('[BACKUP_PRUNE_WARNING]', e?.message);
  }

  console.log(`[BACKUP] saved ${name} (${Math.round(body.length / 1024)} KB, ${reason})`);
  return { name, size: body.length, created_at: now.toISOString() };
}

/** Called hourly: makes the daily backup when it is due. Never throws. */
export async function backupIfDue(): Promise<void> {
  if (!isSupabaseConfigured()) return;
  try {
    const all = await listBackups();
    const newest = all[0];
    const newestMs = newest ? new Date(newest.created_at).getTime() : 0;
    if (!newest || !Number.isFinite(newestMs) || Date.now() - newestMs >= BACKUP_EVERY_MS) {
      await createBackup('daily');
    }
  } catch (e: any) {
    console.warn('[BACKUP_WARNING]', e?.message || e);
  }
}

/** A 60-second download link for one backup file. */
export async function getBackupDownloadUrl(name: string): Promise<string> {
  if (!/^printease-backup-[0-9T-]+\.json$/.test(name)) throw new Error('Unknown backup file.');
  const { data, error } = await getSupabaseAdmin()
    .storage.from(BACKUP_BUCKET)
    .createSignedUrl(name, 60, { download: name });
  if (error || !data?.signedUrl) throw new Error(error?.message || 'Could not make a download link.');
  return data.signedUrl;
}
