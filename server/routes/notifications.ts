import { Router, Response } from 'express';
import { logDbWrite } from '../dbWrite';
import { getSupabaseAdmin } from '../supabase';
import { isSupabaseConfigured } from '../config';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth';

const router = Router();

/**
 * GET /api/notifications
 * Requires verified login. Role and email come strictly from req.user (never query params).
 */
router.get('/', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  const isOwner = user.role === 'admin' || user.role === 'staff';
  const verifiedEmail = (user.email || '').trim().toLowerCase();

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();

      if (isOwner) {
        const { data, error } = await supabase
          .from('notifications')
          .select('*')
          .in('recipient_role', ['owner', 'all'])
          .order('created_at', { ascending: false })
          .limit(20);

        if (!error && data) {
          res.json({ notifications: data });
          return;
        }
      } else {
        // Run separate safe parameterized queries (no .or() string interpolation)
        const [{ data: broadcastRows }, { data: personalRows }] = await Promise.all([
          supabase
            .from('notifications')
            .select('*')
            .eq('recipient_role', 'all')
            .order('created_at', { ascending: false })
            .limit(20),
          verifiedEmail
            ? supabase
                .from('notifications')
                .select('*')
                .eq('recipient_email', verifiedEmail)
                .order('created_at', { ascending: false })
                .limit(20)
            : Promise.resolve({ data: [] as any[] }),
        ]);

        const mergedMap = new Map<string, any>();
        for (const item of [...(broadcastRows || []), ...(personalRows || [])]) {
          if (item?.id) mergedMap.set(String(item.id), item);
        }
        const merged = Array.from(mergedMap.values())
          .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
          .slice(0, 20);

        res.json({ notifications: merged });
        return;
      }
    } catch (e) {
      console.warn('[NOTIFICATIONS_FETCH_WARNING]', e);
    }
  }

  res.json({ notifications: [] });
});

/**
 * PATCH /api/notifications/:id/read
 * Requires login and verifies the notification belongs to the authenticated user.
 */
router.patch('/:id/read', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const id = String(req.params.id || '').trim();
  const user = req.user!;
  const isOwner = user.role === 'admin' || user.role === 'staff';
  const verifiedEmail = (user.email || '').trim().toLowerCase();

  if (!id) {
    res.status(400).json({ error: 'Notification ID is required.' });
    return;
  }

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data: notification } = await supabase
        .from('notifications')
        .select('id, recipient_role, recipient_email')
        .eq('id', id)
        .maybeSingle();

      if (!notification) {
        res.status(404).json({ error: 'Notification not found.' });
        return;
      }

      const recipientEmail = String(notification.recipient_email || '').trim().toLowerCase();
      const recipientRole = String(notification.recipient_role || '').trim().toLowerCase();

      const canMarkRead = isOwner
        ? recipientRole === 'owner' || recipientRole === 'all' || (verifiedEmail !== '' && recipientEmail === verifiedEmail)
        : (verifiedEmail !== '' && recipientEmail === verifiedEmail) || recipientRole === 'all';

      if (!canMarkRead) {
        res.status(403).json({ error: 'You do not have permission to update this notification.' });
        return;
      }

      const { error: readErr } = await supabase.from('notifications').update({ read: true }).eq('id', id);
      logDbWrite('notifications', 'mark-read', readErr);
      res.json({ success: true, id, read: true });
      return;
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to update notification.' });
      return;
    }
  }

  res.json({ success: true, id, read: true });
});

export default router;
