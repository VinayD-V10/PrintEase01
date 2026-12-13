import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { config } from './config';

/**
 * Privileged Supabase Admin Client
 * Strictly requires SUPABASE_SERVICE_ROLE_KEY (never falls back to anon key)
 * to bypass RLS for trusted server-side operations:
 * - Managing user profiles & roles
 * - Creating and updating order records
 * - Generating temporary signed URLs for private storage files
 * - Atomic payment ledger updates
 */
let supabaseAdmin: SupabaseClient | null = null;

/**
 * Public/Anon Supabase Client
 * Used for client-level verification and Supabase Auth flows
 */
let supabaseAnon: SupabaseClient | null = null;

if (config.supabase.url) {
  if (config.supabase.serviceRoleKey) {
    supabaseAdmin = createClient(config.supabase.url, config.supabase.serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  } else {
    console.error(
      '[SUPABASE_CONFIG_ERROR] SUPABASE_SERVICE_ROLE_KEY is missing. The Supabase admin client requires SUPABASE_SERVICE_ROLE_KEY and will not fall back to SUPABASE_ANON_KEY.'
    );
  }

  if (config.supabase.anonKey) {
    supabaseAnon = createClient(config.supabase.url, config.supabase.anonKey, {
      auth: {
        // Never auto-renew on the server: that would silently use up a customer's refresh token
        // and log them out of the app. Renewal is done only by POST /api/auth/refresh.
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }
}

export function getSupabaseAdmin(): SupabaseClient {
  if (!supabaseAdmin) {
    if (!config.supabase.url) {
      const msg =
        'Supabase is not configured. Please set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in environment variables.';
      console.error(`[SUPABASE_CONFIG_ERROR] ${msg}`);
      throw new Error(msg);
    }
    if (!config.supabase.serviceRoleKey) {
      const msg =
        'SUPABASE_SERVICE_ROLE_KEY is required for server-side Supabase admin operations (fallback to SUPABASE_ANON_KEY is disabled).';
      console.error(`[SUPABASE_CONFIG_ERROR] ${msg}`);
      throw new Error(msg);
    }
    supabaseAdmin = createClient(config.supabase.url, config.supabase.serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return supabaseAdmin;
}

export function getSupabaseAnon(): SupabaseClient {
  if (!supabaseAnon) {
    if (!config.supabase.url || !config.supabase.anonKey) {
      throw new Error(
        'Supabase auth client is not configured. Please set SUPABASE_URL and SUPABASE_ANON_KEY in environment variables.'
      );
    }
    supabaseAnon = createClient(config.supabase.url, config.supabase.anonKey, {
      auth: {
        // Never auto-renew on the server: that would silently use up a customer's refresh token
        // and log them out of the app. Renewal is done only by POST /api/auth/refresh.
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }
  return supabaseAnon;
}
