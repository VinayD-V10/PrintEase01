/**
 * Push notification subscriptions.
 *
 * GET  /api/push/public-key   -> key the browser needs to subscribe (public, not secret)
 * POST /api/push/subscribe    -> save this device for the logged-in user
 * POST /api/push/unsubscribe  -> forget this device (used on logout)
 *
 * sendPushForNotification(row) is called right after an in-app notification is saved,
 * so the same message also pops up on the phone / computer, even when the app is closed.
 */
import { Router, Response } from 'express';
import { getSupabaseAdmin } from '../supabase';
import { isSupabaseConfigured } from '../config';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth';
import { getVapidKeys, sendWebPush, PushMessage } from '../webPush';
import { logDbWrite } from '../dbWrite';

const router = Router();

interface StoredSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  user_id: string;
  email: string;
  role: string;
}

// Local development without a database
const memorySubs = new Map<string, StoredSubscription>();

const MAX_ENDPOINT_LEN = 2048;
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

function isAllowedPushEndpoint(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    // Only real browser push services (stops the server being used to call other sites)
    return (
      h === 'fcm.googleapis.com' ||
      h === 'android.googleapis.com' ||
      h.endsWith('.push.services.mozilla.com') ||
      h.endsWith('.push.apple.com') ||
      h.endsWith('.notify.windows.com') ||
      h.endsWith('.push.microsoft.com')
    );
  } catch {
    return false;
  }
}

router.get('/public-key', async (_req, res: Response) => {
  try {
    const keys = await getVapidKeys();
    res.json({ publicKey: keys.publicKey });
  } catch (e: any) {
    console.error('[PUSH_KEY_ERROR]', e?.message);
    res.status(503).json({ error: 'Notifications are not available right now.' });
  }
});

router.post('/subscribe', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  const sub = req.body?.subscription || req.body || {};
  const endpoint = String(sub.endpoint || '');
  const p256dh = String(sub.keys?.p256dh || '');
  const auth = String(sub.keys?.auth || '');

  if (!endpoint || endpoint.length > MAX_ENDPOINT_LEN || !isAllowedPushEndpoint(endpoint)) {
    res.status(400).json({ error: 'This browser’s notification service is not supported.' });
    return;
  }
  if (!B64URL.test(p256dh) || !B64URL.test(auth) || p256dh.length > 200 || auth.length > 100) {
    res.status(400).json({ error: 'Invalid notification keys.' });
    return;
  }

  const row: StoredSubscription = {
    endpoint,
    p256dh,
    auth,
    user_id: user.id,
    email: (user.email || '').trim().toLowerCase(),
    role: user.role,
  };

  if (isSupabaseConfigured()) {
    const { error } = await getSupabaseAdmin()
      .from('push_subscriptions')
      .upsert({ ...row, user_agent: String(req.headers['user-agent'] || '').slice(0, 300), updated_at: new Date().toISOString() }, { onConflict: 'endpoint' });
    logDbWrite('push_subscriptions', 'upsert', error);
    if (error) {
      res.status(500).json({ error: 'Could not turn on notifications. Please try again.' });
      return;
    }
  } else {
    memorySubs.set(endpoint, row);
  }
  res.json({ success: true });
});

router.post('/unsubscribe', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const endpoint = String(req.body?.endpoint || '');
  if (!endpoint) {
    res.json({ success: true });
    return;
  }
  if (isSupabaseConfigured()) {
    const { error } = await getSupabaseAdmin().from('push_subscriptions').delete().eq('endpoint', endpoint).eq('user_id', req.user!.id);
    logDbWrite('push_subscriptions', 'delete', error);
  } else if (memorySubs.get(endpoint)?.user_id === req.user!.id) {
    memorySubs.delete(endpoint);
  }
  res.json({ success: true });
});

// ---------------------------------------------------------------- sending

async function findSubscriptions(target: { role?: string; email?: string }): Promise<StoredSubscription[]> {
  const role = String(target.role || '').toLowerCase();
  const email = String(target.email || '').trim().toLowerCase();

  if (!isSupabaseConfigured()) {
    return Array.from(memorySubs.values()).filter((s) =>
      role === 'owner' ? s.role === 'admin' || s.role === 'staff' : role === 'all' ? true : email !== '' && s.email === email,
    );
  }

  const supabase = getSupabaseAdmin();
  let query = supabase.from('push_subscriptions').select('endpoint, p256dh, auth, user_id, email, role').limit(200);
  if (role === 'owner') query = query.in('role', ['admin', 'staff']);
  else if (role === 'all') query = query.limit(500);
  else if (email) query = query.eq('email', email);
  else return [];

  const { data, error } = await query;
  if (error) {
    console.warn('[PUSH_LOOKUP_WARNING]', error.message);
    return [];
  }
  return (data || []) as StoredSubscription[];
}

async function forgetSubscription(endpoint: string) {
  if (isSupabaseConfigured()) {
    const { error } = await getSupabaseAdmin().from('push_subscriptions').delete().eq('endpoint', endpoint);
    logDbWrite('push_subscriptions', 'delete-expired', error);
  } else {
    memorySubs.delete(endpoint);
  }
}

export async function sendPushTo(target: { role?: string; email?: string }, message: PushMessage): Promise<number> {
  const subs = await findSubscriptions(target);
  let delivered = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        const status = await sendWebPush(s, message);
        if (status === 404 || status === 410) await forgetSubscription(s.endpoint); // app removed / permission off
        else if (status >= 200 && status < 300) delivered++;
        else console.warn('[PUSH_SEND_WARNING]', status, new URL(s.endpoint).hostname);
      } catch (e: any) {
        console.warn('[PUSH_SEND_ERROR]', e?.message);
      }
    }),
  );
  return delivered;
}

/** Mirror an in-app notification row as a phone notification. Never throws. */
export function sendPushForNotification(row: {
  recipient_role?: string | null;
  recipient_email?: string | null;
  title?: string | null;
  message?: string | null;
  order_id?: string | null;
}): void {
  const role = String(row.recipient_role || '').toLowerCase();
  const target = role === 'owner' || role === 'all' ? { role } : { email: row.recipient_email || '' };
  sendPushTo(target, {
    title: String(row.title || 'PrintEase'),
    body: String(row.message || ''),
    url: '/',
    tag: row.order_id ? `order-${row.order_id}` : undefined,
  }).catch((e) => console.warn('[PUSH_ERROR]', e?.message));
}

export default router;
