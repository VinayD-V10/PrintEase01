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
