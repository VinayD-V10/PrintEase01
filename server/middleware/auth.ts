import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { getSupabaseAdmin } from '../supabase';
import { config, isConfiguredOwnerEmail, isSupabaseConfigured } from '../config';
import { User, UserRole } from '../../src/types/printease';

export type AuthUser = User;

export interface AuthenticatedRequest extends Request {
  user?: User;
  rawToken?: string;
}

/**
 * Extracts Bearer token from Authorization header or cookie
 */
export function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7).trim();
  }
  if (req.cookies && req.cookies['printease_token']) {
    return req.cookies['printease_token'];
  }
  return null;
}

// In-memory auth session store ONLY for non-production local development when Supabase is not configured
export const inMemoryTokens: Map<string, User> = new Map();

// Short cache of verified logins: the app refreshes orders every 10 s, and checking the token with
// Supabase (Tokyo) from the server (Oregon) costs two slow round trips each time.
const VERIFIED_TOKEN_TTL_MS = 60 * 1000;
const MAX_CACHED_TOKENS = 1000;
const verifiedTokenCache = new Map<string, { user: User; until: number }>();

function tokenCacheKey(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function jwtExpiryMs(token: string): number {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] || '', 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

/** Forget a cached login at once (logout). */
export function forgetVerifiedToken(token: string): void {
  if (token) verifiedTokenCache.delete(tokenCacheKey(token));
}

/**
 * Resolves user strictly from verified Supabase token (or in-memory dev token ONLY when NODE_ENV !== 'production' and Supabase is unconfigured).
 * A token verified in the last minute is reused (never past the token's own expiry).
 */
export async function authenticateToken(token: string): Promise<User | null> {
  if (!token) return null;
  if (!isSupabaseConfigured()) return verifyTokenUncached(token);

  const key = tokenCacheKey(token);
  const now = Date.now();
  const hit = verifiedTokenCache.get(key);
  if (hit && hit.until > now) return hit.user;
  if (hit) verifiedTokenCache.delete(key);

  const user = await verifyTokenUncached(token);
  if (user && user.status === 'active') {
    const exp = jwtExpiryMs(token);
    const until = Math.min(now + VERIFIED_TOKEN_TTL_MS, exp || now + VERIFIED_TOKEN_TTL_MS);
    if (until > now) {
      if (verifiedTokenCache.size >= MAX_CACHED_TOKENS) {
        const oldest = verifiedTokenCache.keys().next().value;
        if (oldest) verifiedTokenCache.delete(oldest);
      }
      verifiedTokenCache.set(key, { user, until });
    }
  }
  return user;
}

async function verifyTokenUncached(token: string): Promise<User | null> {

  if (!isSupabaseConfigured()) {
    if (config.isProduction) {
      return null;
    }
    return inMemoryTokens.get(token) || null;
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data: authData, error: authErr } = await supabase.auth.getUser(token);

    if (authErr || !authData?.user) {
      // Never fall back to in-memory tokens when Supabase is configured or in production
      return null;
    }

    const authUser = authData.user;
    const email = authUser.email?.toLowerCase().trim() || '';

    // Check user profile in public.users table
    const { data: profile } = await supabase
      .from('users')
      .select('*')
      .eq('id', authUser.id)
      .maybeSingle();

    const isDesignatedOwner = isConfiguredOwnerEmail(email);
    const role: UserRole = isDesignatedOwner
      ? 'admin'
      : profile?.role === 'staff'
      ? 'staff'
      : 'customer';

    const user: User = {
      id: authUser.id,
      name: profile?.name || authUser.user_metadata?.name || email.split('@')[0] || 'PrintEase User',
      email,
      phone: profile?.phone || authUser.phone || authUser.user_metadata?.phone || '',
      role,
      status: (profile?.status as any) || 'active',
      created_at: profile?.created_at || authUser.created_at || new Date().toISOString(),
      verified: Boolean(authUser.email_confirmed_at || authUser.confirmed_at),
    };

    return user;
  } catch (err) {
    console.warn('[AUTH_MIDDLEWARE_ERROR] Token validation failed:', err);
    return null;
  }
}

/**
 * Optional Authentication Middleware
 * Attaches verified user to req.user if a valid token is present
 */
export async function optionalAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);
  if (!token) {
    return next();
  }

  const user = await authenticateToken(token);
  if (user) {
    req.user = user;
    req.rawToken = token;
  }
  next();
}

/**
 * Strict Authentication Guard (401 Unauthorized if token missing or invalid)
 */
export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please log in.' });
    return;
  }

  const user = await authenticateToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired session token. Please log in again.' });
    return;
  }

  req.user = user;
  req.rawToken = token;
  next();
}

/**
 * Strict Owner / Administrator Authorization Guard
 * Ensures only verified owner (exact OWNER_EMAIL) or authorized staff can access the route.
 * Rejects unauthenticated with 401 and regular customers with 403 Forbidden.
 */
export async function requireOwner(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Owner access denied.' });
    return;
  }

  const user = await authenticateToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired session. Owner access denied.' });
    return;
  }

  if (user.role !== 'admin' && user.role !== 'staff') {
    res.status(403).json({
      error: 'Forbidden. This action requires authorized Owner or Administrator privileges.',
    });
    return;
  }

  req.user = user;
  req.rawToken = token;
  next();
}
