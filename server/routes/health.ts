import { Router, Request, Response } from 'express';
import { isSupabaseConfigured, isRazorpayConfigured, config } from '../config';
import { getSupabaseAdmin } from '../supabase';

const router = Router();

/** Project ref from SUPABASE_URL (the part before .supabase.co) — not secret, helps spot a wrong project. */
export function getSupabaseProjectRef(): string | null {
  try {
    const host = new URL(config.supabase.url).hostname;
    return host.endsWith('.supabase.co') ? host.replace('.supabase.co', '') : host;
  } catch {
    return null;
  }
}

const REQUIRED_TABLES = ['orders', 'uploaded_files', 'payments', 'users', 'shop_settings', 'pricing_settings'];

/** Really talks to the database: checks every table the app needs can be read. */
export async function checkDatabase(): Promise<{ ok: boolean; error: string | null; missing: string[] }> {
  if (!isSupabaseConfigured()) {
    return { ok: false, error: 'Supabase is not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing).', missing: [] };
  }
  const supabase = getSupabaseAdmin();
  const missing: string[] = [];
  let firstError: string | null = null;
  await Promise.all(
    REQUIRED_TABLES.map(async (table) => {
      const { error } = await supabase.from(table).select('id', { head: true, count: 'exact' }).limit(1);
      if (error) {
        missing.push(table);
        if (!firstError) firstError = `${table}: ${error.message}`;
      }
    })
  );
  return { ok: missing.length === 0, error: firstError, missing: missing.sort() };
}

router.get('/', async (_req: Request, res: Response) => {
  let database = { ok: false, error: null as string | null, missing: [] as string[] };
  try {
    database = await checkDatabase();
  } catch (err: any) {
    database = { ok: false, error: err?.message || String(err), missing: [] };
  }

  // Always 200 so hosting health checks never block a deploy; read database_ok for the real state.
  res.json({
    ok: true,
    service: 'PrintEase API',
    version: '2.1.0',
    timestamp: new Date().toISOString(),
    environment: config.nodeEnv,
    supabaseConfigured: isSupabaseConfigured(),
    razorpayConfigured: isRazorpayConfigured(),
    database_ok: database.ok,
    database_project: getSupabaseProjectRef(),
    database_error: database.error,
    database_missing_tables: database.missing,
  });
});

export default router;
