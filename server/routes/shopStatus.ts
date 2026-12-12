import { Router, Request, Response } from 'express';
import { checkDbWrite } from '../dbWrite';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getSupabaseAdmin } from '../supabase';
import { config, isSupabaseConfigured } from '../config';
import { requireOwner, AuthenticatedRequest } from '../middleware/auth';
import { ShopStatusInfo, ShopMode, ShopHoliday } from '../../src/types/printease';

const router = Router();

const SHOP_STATUS_CACHE_PATH = path.resolve(os.tmpdir(), 'printease_shop_status.json');
const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

export const DEFAULT_SHOP_STATUS: ShopStatusInfo = {
  status: 'OPEN',
  mode: 'AUTO',
  opening_time: '09:00',
  closing_time: '20:00',
  message: 'Shop is open and ready for print orders.',
  accepting_orders: true,
  updated_at: new Date().toISOString(),
  updated_by: 'system',
};

const DATE_REGEX = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Today's date in India as YYYY-MM-DD */
export function indiaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
}

/** Keep only valid, upcoming holidays (max 60), sorted by date, one per day. */
export function sanitizeHolidays(raw: unknown): ShopHoliday[] {
  if (!Array.isArray(raw)) return [];
  const today = indiaToday();
  const byDate = new Map<string, ShopHoliday>();
  for (const item of raw) {
    const date = String((item as any)?.date || '').trim();
    if (!DATE_REGEX.test(date) || date < today) continue;
    const note = String((item as any)?.note || '')
      .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
      .trim()
      .slice(0, 80);
    byDate.set(date, note ? { date, note } : { date });
  }
  return Array.from(byDate.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 60);
}

function sanitizeShopStatus(raw: Partial<ShopStatusInfo> | null | undefined, fallback: ShopStatusInfo = DEFAULT_SHOP_STATUS): ShopStatusInfo {
  const mode: ShopMode =
    raw?.mode === 'FORCE_OPEN' || raw?.mode === 'FORCE_CLOSED' || raw?.mode === 'AUTO'
      ? raw.mode
      : fallback.mode;
  const opening_time =
    typeof raw?.opening_time === 'string' && TIME_HHMM_REGEX.test(raw.opening_time.trim())
      ? raw.opening_time.trim()
      : fallback.opening_time;
  const closing_time =
    typeof raw?.closing_time === 'string' && TIME_HHMM_REGEX.test(raw.closing_time.trim())
      ? raw.closing_time.trim()
      : fallback.closing_time;
  const status: 'OPEN' | 'CLOSED' =
    raw?.status === 'CLOSED' || raw?.status === 'OPEN' ? raw.status : fallback.status;

  return {
    status,
    mode,
    opening_time,
    closing_time,
    message: typeof raw?.message === 'string' && raw.message.trim() ? raw.message.trim() : fallback.message,
    accepting_orders: typeof raw?.accepting_orders === 'boolean' ? raw.accepting_orders : status === 'OPEN',
    updated_at: typeof raw?.updated_at === 'string' && raw.updated_at ? raw.updated_at : new Date().toISOString(),
    updated_by: typeof raw?.updated_by === 'string' && raw.updated_by ? raw.updated_by : fallback.updated_by,
    holidays: sanitizeHolidays(raw?.holidays !== undefined ? raw.holidays : fallback.holidays),
  };
}

function readCachedShopStatus(): ShopStatusInfo {
  try {
    if (fs.existsSync(SHOP_STATUS_CACHE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SHOP_STATUS_CACHE_PATH, 'utf8'));
      return sanitizeShopStatus(parsed, DEFAULT_SHOP_STATUS);
    }
  } catch {
    // Ignore cache read error
  }
  return { ...DEFAULT_SHOP_STATUS };
}

function writeCachedShopStatus(status: ShopStatusInfo): void {
  try {
    fs.writeFileSync(SHOP_STATUS_CACHE_PATH, JSON.stringify(status));
  } catch {
    // Ignore cache write error
  }
}

// In-memory store backed by confined temp file fallback
let inMemoryShopStatus: ShopStatusInfo = readCachedShopStatus();

/**
 * Computes shop status dynamically for AUTO mode and enforces explicit manual modes
 */
function evaluateCurrentShopStatus(shop: ShopStatusInfo): ShopStatusInfo {
  const clean = sanitizeShopStatus(shop, DEFAULT_SHOP_STATUS);

  if (clean.mode === 'FORCE_CLOSED') {
    return {
      ...clean,
      status: 'CLOSED',
      accepting_orders: false,
      message: 'Shop is closed right now. New orders are paused.',
    };
  }

  if (clean.mode === 'FORCE_OPEN') {
    return {
      ...clean,
      status: 'OPEN',
      accepting_orders: true,
      message: 'Shop is open and ready for print orders.',
    };
  }

  // AUTO mode: closed all day on a holiday
  const todayHoliday = (clean.holidays || []).find((h) => h.date === indiaToday()) || null;
  if (todayHoliday) {
    return {
      ...clean,
      status: 'CLOSED',
      accepting_orders: false,
      holiday_today: todayHoliday,
      message: `Shop is closed today${todayHoliday.note ? ` (${todayHoliday.note})` : ' for a holiday'}. Orders open on the next working day.`,
    };
  }

  // AUTO mode: always compute live open/closed from IST opening and closing hours
  const now = new Date();
  const istString = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });
  const [currH, currM] = istString.split(':').map(Number);
  const currentMinutes = (currH || 0) * 60 + (currM || 0);

  const [openH, openM] = clean.opening_time.split(':').map(Number);
  const openMinutes = (openH || 0) * 60 + (openM || 0);

  const [closeH, closeM] = clean.closing_time.split(':').map(Number);
  const closeMinutes = (closeH || 0) * 60 + (closeM || 0);

  const isOpenByTime =
    closeMinutes > openMinutes
      ? currentMinutes >= openMinutes && currentMinutes < closeMinutes
      : currentMinutes >= openMinutes || currentMinutes < closeMinutes;

  return {
    ...clean,
    status: isOpenByTime ? 'OPEN' : 'CLOSED',
    accepting_orders: isOpenByTime,
    message: isOpenByTime
      ? 'Shop is open and ready for print orders.'
      : 'Shop is closed right now. Orders open during shop hours.',
  };
}

/**
 * GET /api/shop-status
 * Public endpoint: reads single authoritative status of the print shop
 */
router.get('/', async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  let current: ShopStatusInfo = inMemoryShopStatus;

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data, error } = await supabase
        .from('shop_settings')
        .select('*')
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!error && data) {
        const dbStatus = sanitizeShopStatus(data, inMemoryShopStatus);
        const dbTime = Date.parse(dbStatus.updated_at || '') || 0;
        const memTime = Date.parse(inMemoryShopStatus.updated_at || '') || 0;
        // Prefer DB whenever available, unless in-memory has a strictly newer write from this runtime after a DB write error
        if (dbTime >= memTime || inMemoryShopStatus.updated_by === 'system') {
          current = dbStatus;
          inMemoryShopStatus = dbStatus;
          writeCachedShopStatus(dbStatus);
        }
      }
    } catch (e) {
      console.warn('[SHOP_STATUS_FETCH_WARNING]', e);
    }
  }

  res.json(evaluateCurrentShopStatus(current));
});

/**
 * PUT /api/shop-status
 * Owner endpoint: updates shop hours and open/closed mode for both Owner & Customer views
 */
router.put('/', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  try {
    const update = req.body || {};

    const requestedMode: ShopMode =
      update.mode === 'FORCE_OPEN' || update.mode === 'FORCE_CLOSED' || update.mode === 'AUTO'
        ? update.mode
        : update.status === 'CLOSED'
        ? 'FORCE_CLOSED'
        : update.status === 'OPEN'
        ? 'FORCE_OPEN'
        : inMemoryShopStatus.mode;

    const opening_time =
      typeof update.opening_time === 'string' && TIME_HHMM_REGEX.test(update.opening_time.trim())
        ? update.opening_time.trim()
        : inMemoryShopStatus.opening_time;

    const closing_time =
      typeof update.closing_time === 'string' && TIME_HHMM_REGEX.test(update.closing_time.trim())
        ? update.closing_time.trim()
        : inMemoryShopStatus.closing_time;

    const draftStatus = sanitizeShopStatus(
      {
        ...inMemoryShopStatus,
        mode: requestedMode,
        opening_time,
        closing_time,
        status:
          requestedMode === 'FORCE_CLOSED'
            ? 'CLOSED'
            : requestedMode === 'FORCE_OPEN'
            ? 'OPEN'
            : inMemoryShopStatus.status,
        accepting_orders:
          requestedMode === 'FORCE_CLOSED'
            ? false
            : requestedMode === 'FORCE_OPEN'
            ? true
            : inMemoryShopStatus.accepting_orders,
        updated_at: new Date().toISOString(),
        updated_by: req.user?.email || 'owner',
      },
      inMemoryShopStatus
    );

    const evaluatedNext = evaluateCurrentShopStatus(draftStatus);

    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        const dbPayload = {
          status: evaluatedNext.status,
          mode: evaluatedNext.mode,
          opening_time: evaluatedNext.opening_time,
          closing_time: evaluatedNext.closing_time,
          message: evaluatedNext.message,
          accepting_orders: evaluatedNext.accepting_orders,
          updated_at: evaluatedNext.updated_at,
          updated_by: evaluatedNext.updated_by,
        };

        // Check existing row(s) first so we update the real primary key (whether 'default_shop' or UUID)
        const { data: existingRows } = await supabase
          .from('shop_settings')
          .select('id')
          .order('updated_at', { ascending: false });

        if (Array.isArray(existingRows) && existingRows.length > 0) {
          const primaryId = existingRows[0].id;
          const { error: updateErr } = await supabase
            .from('shop_settings')
            .update(dbPayload)
            .eq('id', primaryId);

          checkDbWrite('shop_settings', 'update', updateErr, 'Could not save the shop status. Please try again.');

          // Keep any legacy duplicate rows in sync so every reader sees the exact same values
          if (existingRows.length > 1) {
            const extraIds = existingRows.slice(1).map((r: any) => r.id).filter(Boolean);
            if (extraIds.length > 0) {
              await supabase.from('shop_settings').update(dbPayload).in('id', extraIds);
            }
          }
        } else {
          const { error: insertErr } = await supabase
            .from('shop_settings')
            .insert({ id: 'default_shop', ...dbPayload });

          if (insertErr) {
            // Retry without hardcoded string id in case id column is UUID
            const { error: uuidInsertErr } = await supabase
              .from('shop_settings')
              .insert(dbPayload);
            checkDbWrite('shop_settings', 'insert', uuidInsertErr, 'Could not save the shop status. Please try again.');
          }
        }
      } catch (dbErr: any) {
        if (dbErr?.status === 503) throw dbErr;
        console.warn('[SUPABASE_SHOP_SETTINGS_ERROR]', dbErr);
      }
    }

    inMemoryShopStatus = evaluatedNext;
    writeCachedShopStatus(evaluatedNext);

    res.json({ success: true, shop_status: evaluatedNext });
  } catch (err: any) {
    res.status(err?.status === 503 ? 503 : 500).json({ error: err.message || 'Could not update shop status. Please try again.' });
  }
});

/**
 * PUT /api/shop-status/holidays
 * Owner: replace the list of holiday dates. Saved separately so changing hours never wipes holidays.
 */
router.put('/holidays', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const raw = req.body?.holidays;
    if (!Array.isArray(raw) || raw.length > 200) {
      res.status(400).json({ error: 'Send a list of holiday dates.' });
      return;
    }
    const holidays = sanitizeHolidays(raw);
    const updated_at = new Date().toISOString();

    if (isSupabaseConfigured()) {
      const supabase = getSupabaseAdmin();
      const { data: rows } = await supabase
        .from('shop_settings')
        .select('*')
        .order('updated_at', { ascending: false });
      if (Array.isArray(rows) && rows.length > 0) {
        const { error } = await supabase
          .from('shop_settings')
          .update({ holidays, updated_at, updated_by: req.user?.email || 'owner' })
          .in('id', rows.map((r: any) => r.id));
        checkDbWrite('shop_settings', 'holidays', error, 'Could not save the holidays. Please try again.');
        inMemoryShopStatus = sanitizeShopStatus({ ...rows[0], holidays, updated_at }, inMemoryShopStatus);
      } else {
        const base = { ...inMemoryShopStatus, holidays, updated_at };
        const { error } = await supabase.from('shop_settings').insert({ id: 'default_shop', ...base, holiday_today: undefined });
        checkDbWrite('shop_settings', 'holidays', error, 'Could not save the holidays. Please try again.');
        inMemoryShopStatus = sanitizeShopStatus(base, inMemoryShopStatus);
      }
    } else {
      inMemoryShopStatus = sanitizeShopStatus({ ...inMemoryShopStatus, holidays, updated_at }, inMemoryShopStatus);
    }
    writeCachedShopStatus(inMemoryShopStatus);
    res.json({ success: true, shop_status: evaluateCurrentShopStatus(inMemoryShopStatus) });
  } catch (err: any) {
    res.status(err?.status === 503 ? 503 : 500).json({ error: err?.status === 503 ? err.message : 'Could not save the holidays.' });
  }
});

export default router;
