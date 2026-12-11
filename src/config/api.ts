/**
 * PrintEase Centralized Frontend API Configuration & Client
 *
 * Architecture:
 * - Frontend: React/Vite hosted on Vercel (https://printease1.vercel.app)
 * - Backend: Node.js + Express hosted on Render (https://printease-g150.onrender.com)
 * - Environment variable: VITE_API_BASE_URL (baked via .env.production or Vercel env)
 * - Localhost / preview development: uses relative '/api' (same-origin Express) or optional dev override
 * - Production: strictly uses VITE_API_BASE_URL and ignores localStorage URL overrides
 * - Cross-origin Bearer token and credentials management
 * - Safe response validation (prevents "Unexpected token '<'" from HTML 404 pages)
 */

const STORAGE_KEY_BACKEND_URL = 'printease_backend_url';
const STORAGE_KEY_TOKEN = 'printease_token';

/**
 * True only in local Vite development mode (hidden in production builds)
 */
export const IS_DEV_MODE = Boolean(import.meta.env.DEV);

/**
 * Standard API route path constants
 */
export const API_ENDPOINTS = {
  HEALTH: '/api/health',
  SEND_OTP: '/api/auth/send-otp',
  VERIFY_OTP: '/api/auth/verify-otp',
  SIGNUP: '/api/auth/signup',
  LOGIN: '/api/auth/login',
  LOGOUT: '/api/auth/logout',
  SHOP_STATUS: '/api/shop-status',
  PRICING: '/api/pricing',
  UPLOAD: '/api/upload',
  ORDERS: '/api/orders',
  NOTIFICATIONS: '/api/notifications',
  WALLET: '/api/wallet',
} as const;

/**
 * Detects whether the current frontend is running on GitHub Pages
 */
export function isGitHubPages(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.hostname.endsWith('github.io');
}

/**
 * Normalizes a configured backend base URL (fixes typos like "https:/host.com" missing a slash)
 */
function normalizeBaseUrl(raw: string): string {
  let trimmed = raw.trim();
  if (!trimmed) return '';
  // Fix accidental single-slash protocol typo (e.g. "https:/example.com" -> "https://example.com")
  trimmed = trimmed.replace(/^(https?):\/(?!\/)/i, '$1://');
  // Strip trailing slash
  trimmed = trimmed.replace(/\/+$/, '');
  // Only accept valid http(s) absolute URLs or root-relative paths
  if (!/^https?:\/\/[^/\s]+/i.test(trimmed) && !trimmed.startsWith('/')) {
    return '';
  }
  return trimmed;
}

function isLocalOrPreviewHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.run.app')
  );
}

/**
 * Retrieves the configured backend API Base URL.
 * Order of precedence:
 * 1. Local dev ONLY: runtime override stored in localStorage ('printease_backend_url')
 * 2. Local / AI Studio preview hosts use their built-in same-origin Express server ('')
 * 3. Vite environment variable: VITE_API_BASE_URL or VITE_API_URL (from .env.production / Vercel)
 * 4. Production build fallback (non-local/preview host): 'https://printease-g150.onrender.com'
 * 5. Default empty string '' for same-domain serving
 */
export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    if (IS_DEV_MODE) {
      const custom = window.localStorage.getItem(STORAGE_KEY_BACKEND_URL);
      if (custom && custom.trim()) {
        return normalizeBaseUrl(custom);
      }
    }
    if (isLocalOrPreviewHost()) {
      return '';
    }
  }

  const envUrl = (import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL || '').trim();
  if (envUrl) {
    return normalizeBaseUrl(envUrl);
  }

  if (import.meta.env.PROD && !isLocalOrPreviewHost()) {
    return 'https://printease-g150.onrender.com';
  }

  return '';
}

/**
 * Persists a custom backend API URL at runtime (local development only)
 */
export function setApiBaseUrl(url: string | null): void {
  if (!IS_DEV_MODE || typeof window === 'undefined') return;
  if (!url || !url.trim()) {
    window.localStorage.removeItem(STORAGE_KEY_BACKEND_URL);
  } else {
    const normalized = normalizeBaseUrl(url);
    if (normalized) {
      window.localStorage.setItem(STORAGE_KEY_BACKEND_URL, normalized);
    }
  }
}

/**
 * Checks if the backend URL is properly configured for the current environment
 */
export function isBackendConfigured(): boolean {
  if (!isGitHubPages()) return true;
  const base = getApiBaseUrl();
  return Boolean(base && (base.startsWith('http://') || base.startsWith('https://')));
}

/**
 * Constructs a fully qualified API URL from a relative route path
 */
export function apiUrl(endpoint: string): string {
  const cleanPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const base = getApiBaseUrl();
  if (!base) {
    return cleanPath;
  }
  if (base.endsWith('/api') && cleanPath.startsWith('/api/')) {
    return `${base.slice(0, -4)}${cleanPath}`;
  }
  return `${base}${cleanPath}`;
}

/**
 * Bearer Token Management for Cross-Origin Authentication
 */
export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(STORAGE_KEY_TOKEN) || null;
}

export function setStoredToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  if (!token) {
    window.localStorage.removeItem(STORAGE_KEY_TOKEN);
  } else {
    window.localStorage.setItem(STORAGE_KEY_TOKEN, token);
  }
}

export function clearStoredToken(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(STORAGE_KEY_TOKEN);
}

/**
 * Safe JSON extractor for API responses.
 * Prevents "Unexpected token '<', "<!doctype " is not valid JSON" parsing crashes.
 */
export async function parseApiResponse<T = any>(response: Response): Promise<T> {
  const contentType = response.headers.get('content-type') || '';
  const text = await response.text();

  // If the server returned an HTML error page (e.g. SPA fallback or proxy error)
  if (text.trim().startsWith('<') || text.includes('<!DOCTYPE') || contentType.includes('text/html')) {
    if (response.status === 404) {
      throw new Error('Could not reach the server right now. Please refresh and try again.');
    }
    throw new Error('Something went wrong on the server. Please try again in a moment.');
  }

  if (!text.trim()) {
    return {} as T;
  }

  try {
    return JSON.parse(text) as T;
  } catch (err) {
    console.error('[API JSON Parse Error] Raw response was not valid JSON:', text.slice(0, 150));
    throw new Error('Could not connect properly. Please try again.');
  }
}

/**
 * Centralized fetch client for all PrintEase frontend API requests.
 */
export async function apiFetch(endpoint: string, init: RequestInit = {}): Promise<Response> {
  // Guard against making relative calls on GitHub Pages
  if (isGitHubPages() && !getApiBaseUrl()) {
    const errorMsg =
      'Server address is not configured yet. Please check your settings.';
    console.error(`[PrintEase Configuration Error] Relative request to "${endpoint}" blocked on GitHub Pages.`);
    throw new Error(errorMsg);
  }

  const cleanPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const base = getApiBaseUrl();
  const url = apiUrl(cleanPath);
  const headers = new Headers(init.headers || {});

  // Add JSON content type if body is present and not FormData
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  // Attach stored token if not already present
  if (!headers.has('Authorization')) {
    const token = getStoredToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  try {
    const isCrossOrigin =
      Boolean(url.startsWith('http://') || url.startsWith('https://')) &&
      typeof window !== 'undefined' &&
      !url.startsWith(window.location.origin);
    const credentialsMode = init.credentials || (isCrossOrigin ? 'include' : 'same-origin');

    const response = await fetch(url, {
      ...init,
      headers,
      credentials: credentialsMode,
    });

    // Only retry same-origin in local/preview full-stack environments where a local Express server exists
    if (response.status === 404 && base && isCrossOrigin && isLocalOrPreviewHost()) {
      try {
        const localResponse = await fetch(cleanPath, {
          ...init,
          headers,
          credentials: 'same-origin',
        });
        if (localResponse.status !== 404) {
          return localResponse;
        }
      } catch {
        // Return original response if same-origin fallback is unavailable
      }
    }

    return response;
  } catch (netErr: any) {
    if (base && isLocalOrPreviewHost() && typeof window !== 'undefined' && !url.startsWith(window.location.origin)) {
      try {
        return await fetch(cleanPath, {
          ...init,
          headers,
          credentials: 'same-origin',
        });
      } catch {
        // Fall through to standard error below
      }
    }
    if (netErr?.name === 'TypeError' && netErr?.message?.includes('Failed to fetch')) {
      console.warn(`[API Connection Notice] Server connection check at: ${url}`);
      throw new Error('Could not connect to the server. Please check your internet connection and try again.');
    }
    throw netErr;
  }
}
