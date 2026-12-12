import { rateLimit } from 'express-rate-limit';
import type { AuthUser } from './auth';

export const orderLookupRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 60, // allows legitimate status polling while blocking brute-force ID guessing
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many order lookup requests. Please wait a few minutes and try again.' },
});

export function canUserAccessOrder(order: any, user: AuthUser): boolean {
  if (!order || !user) return false;
  if (user.role === 'admin' || user.role === 'staff') {
    return true;
  }
  if (order.user_id && user.id && String(order.user_id) === String(user.id)) {
    return true;
  }
  const verifiedEmail = (user.email || '').trim().toLowerCase();
  if (verifiedEmail && String(order.customer_email || '').trim().toLowerCase() === verifiedEmail) {
    return true;
  }
  return false;
}

/**
 * Queue-time polling limiter: counted per logged-in user (not per IP), because many students
 * share one campus Wi-Fi IP. Must run AFTER requireAuth so req.user is set.
 */
export const queueRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req: any) => `user:${String(req.user?.id || req.user?.email || 'anon')}`,
  message: { error: 'Too many requests. Please wait a minute and try again.' },
});

/** Feedback limiter (per user): stops spam submissions. */
export const feedbackRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req: any) => `user:${String(req.user?.id || req.user?.email || 'anon')}`,
  message: { error: 'Too many requests. Please wait a few minutes and try again.' },
});
