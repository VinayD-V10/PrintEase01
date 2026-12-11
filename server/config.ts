import crypto from 'crypto';
import dotenv from 'dotenv';
dotenv.config();

const nodeEnv = (process.env.NODE_ENV || 'development').trim();
const isProduction = nodeEnv === 'production';

const rawJwtSecret = (process.env.JWT_SECRET || '').trim();
if (isProduction && !rawJwtSecret) {
  console.error(
    '[FATAL_SECURITY_ERROR] JWT_SECRET environment variable is missing in production. Set JWT_SECRET before starting the server.'
  );
  throw new Error('JWT_SECRET environment variable is required when NODE_ENV=production.');
}

const rawOwnerEmail = (process.env.OWNER_EMAIL || '').trim().toLowerCase();
if (!rawOwnerEmail) {
  console.warn(
    '[SECURITY_WARNING] OWNER_EMAIL environment variable is not set. No user will be granted owner privileges.'
  );
}

const ephemeralDevJwtSecret = isProduction ? '' : crypto.randomBytes(32).toString('hex');

export interface ServerConfig {
  port: number;
  nodeEnv: string;
  isProduction: boolean;
  frontendUrl: string;
  allowedOrigins: string[];
  supabase: {
    url: string;
    anonKey: string;
    serviceRoleKey: string;
    storageBucket: string;
  };
  razorpay: {
    keyId: string;
    keySecret: string;
    webhookSecret: string;
  };
  ownerEmail: string;
  jwtSecret: string;
}

const DEFAULT_FRONTEND_URL = 'https://printease1.vercel.app';
const rawFrontendUrls = (process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL)
  .split(',')
  .map((entry) => entry.trim().replace(/\/+$/, ''))
  .filter(Boolean);

export const config: ServerConfig = {
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv,
  isProduction,
  frontendUrl: rawFrontendUrls[0] || DEFAULT_FRONTEND_URL,
  allowedOrigins: rawFrontendUrls.length > 0 ? rawFrontendUrls : [DEFAULT_FRONTEND_URL],
  supabase: {
    url: (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim(),
    anonKey: (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim(),
    serviceRoleKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
    storageBucket: (process.env.SUPABASE_STORAGE_BUCKET || 'print-documents').trim(),
  },
  razorpay: {
    keyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
    keySecret: (process.env.RAZORPAY_KEY_SECRET || '').trim(),
    webhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
  },
  ownerEmail: rawOwnerEmail,
  jwtSecret: rawJwtSecret || ephemeralDevJwtSecret,
};

/**
 * Exact owner email check driven strictly by OWNER_EMAIL environment variable.
 * If OWNER_EMAIL is not configured, nobody is granted owner status.
 */
export function isConfiguredOwnerEmail(email?: string | null): boolean {
  if (!config.ownerEmail) return false;
  const clean = String(email || '').trim().toLowerCase();
  return clean !== '' && clean === config.ownerEmail;
}

export function isSupabaseConfigured(): boolean {
  return Boolean(config.supabase.url && (config.supabase.serviceRoleKey || config.supabase.anonKey));
}

export function isRazorpayConfigured(): boolean {
  return Boolean(config.razorpay.keyId && config.razorpay.keySecret);
}

export function isRazorpayWebhookSecretConfigured(): boolean {
  return Boolean(config.razorpay.webhookSecret);
}
