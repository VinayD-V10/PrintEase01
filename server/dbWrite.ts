import { isSupabaseConfigured } from './config';

/**
 * In production every important save MUST reach the database.
 * Before this helper, failed saves were only logged and the data was kept in
 * server memory — which is wiped when Render restarts — so orders vanished and
 * the owner's sales report showed ₹0.
 */
export function isStrictPersistence(): boolean {
  return (process.env.NODE_ENV || '').trim() === 'production' && isSupabaseConfigured();
}

export class PersistenceError extends Error {
  status = 503;
  constructor(message: string) {
    super(message);
    this.name = 'PersistenceError';
  }
}

type DbError = { message?: string; code?: string; details?: string; hint?: string } | null | undefined;

/**
 * Call after every Supabase insert/update/upsert/delete.
 * - Always logs the full error.
 * - In production, throws so the request fails instead of pretending it worked.
 */
export function checkDbWrite(
  table: string,
  action: string,
  error: DbError,
  userMessage = 'Could not save your data. Please try again in a moment.'
): void {
  if (!error) return;
  console.error('[DB_WRITE_ERROR]', JSON.stringify({
    table,
    action,
    code: error.code,
    message: error.message,
    details: error.details,
    hint: error.hint,
  }));
  if (isStrictPersistence()) {
    throw new PersistenceError(userMessage);
  }
}

/** Same as checkDbWrite, for exceptions thrown by the Supabase client itself. */
export function checkDbException(table: string, action: string, err: unknown, userMessage?: string): void {
  const e = err as any;
  checkDbWrite(table, action, { message: e?.message || String(err), code: e?.code }, userMessage);
}

/**
 * Optional, non-critical writes (e.g. notifications): log only, never block the main action.
 */
export function logDbWrite(table: string, action: string, error: DbError): void {
  if (!error) return;
  console.error('[DB_WRITE_ERROR]', JSON.stringify({ table, action, code: error.code, message: error.message }));
}
