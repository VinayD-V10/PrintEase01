import { Router, Response } from 'express';
import { getSupabaseAdmin } from '../supabase';
import { isSupabaseConfigured } from '../config';
import { checkDbWrite, isStrictPersistence, PersistenceError } from '../dbWrite';
import { requireOwner, AuthenticatedRequest } from '../middleware/auth';
import type { PaperStockItem } from '../../src/types/printease';

/**
 * Paper stock tracker: the owner enters how many sheets are on the shelf,
 * and sheets are taken off automatically when an order is marked Ready.
 */
const router = Router();
const SIZES: PaperStockItem['paper_size'][] = ['A4', 'A3'];
const MAX_SHEETS = 1_000_000;

const memoryStock = new Map<string, PaperStockItem>(
  SIZES.map((paper_size) => [
    paper_size,
    { paper_size, sheets: 0, low_alert: paper_size === 'A4' ? 500 : 50, updated_at: new Date(0).toISOString() },
  ])
);

function clampInt(v: unknown, min: number, max: number): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  return Math.min(max, Math.max(min, n));
}

export async function getPaperStock(): Promise<PaperStockItem[]> {
  if (isSupabaseConfigured()) {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.from('paper_stock').select('paper_size, sheets, low_alert, updated_at');
    if (error) {
      if (isStrictPersistence()) throw new PersistenceError('Could not load paper stock right now.');
      console.warn('[PAPER_STOCK_READ_WARNING]', error.message);
    } else if (Array.isArray(data)) {
      for (const row of data) {
        if (SIZES.includes(row.paper_size)) memoryStock.set(row.paper_size, row as PaperStockItem);
      }
    }
  }
  return SIZES.map((s) => memoryStock.get(s)!);
}

async function saveRow(item: PaperStockItem, expectedSheets?: number): Promise<boolean> {
  if (isSupabaseConfigured()) {
    const supabase = getSupabaseAdmin();
    if (expectedSheets !== undefined) {
      // Only update if nobody changed the count in the meantime (avoids lost updates)
      const { data, error } = await supabase
        .from('paper_stock')
        .update({ sheets: item.sheets, updated_at: item.updated_at })
        .eq('paper_size', item.paper_size)
        .eq('sheets', expectedSheets)
        .select('paper_size');
      checkDbWrite('paper_stock', 'update', error, 'Could not save paper stock. Please try again.');
      if (!Array.isArray(data) || data.length === 0) return false;
    } else {
      const { error } = await supabase.from('paper_stock').upsert(item, { onConflict: 'paper_size' });
      checkDbWrite('paper_stock', 'upsert', error, 'Could not save paper stock. Please try again.');
    }
  }
  memoryStock.set(item.paper_size, item);
  return true;
}

/** Take sheets off the shelf for a printed order. Never throws: printing must not fail because of stock. */
export async function deductPaperForOrder(order: any): Promise<void> {
  try {
    const size: PaperStockItem['paper_size'] = order?.options?.paper_size === 'A3' ? 'A3' : 'A4';
    const used = Math.max(
      0,
      Math.round(
        Number(order?.price_breakdown?.total_sheets) ||
          Number(order?.page_count || 0) * Number(order?.options?.copies || 1)
      )
    );
    if (!used) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = (await getPaperStock()).find((s) => s.paper_size === size)!;
      if (current.updated_at === new Date(0).toISOString() && current.sheets === 0) return; // stock never set up
      const next = { ...current, sheets: Math.max(0, current.sheets - used), updated_at: new Date().toISOString() };
      if (await saveRow(next, current.sheets)) return;
    }
    console.warn('[PAPER_STOCK_DEDUCT_WARNING] gave up after retries for order', order?.order_id);
  } catch (err) {
    console.warn('[PAPER_STOCK_DEDUCT_WARNING]', err);
  }
}

router.get('/', requireOwner, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    res.json({ stock: await getPaperStock() });
  } catch (err: any) {
    res.status(err?.status === 503 ? 503 : 500).json({ error: 'Could not load paper stock right now.' });
  }
});

/**
 * PUT /api/paper-stock  { paper_size, sheets?, add?, low_alert? }
 * - sheets: set the exact count (after counting the shelf)
 * - add: add (or with a minus number, remove) sheets, e.g. a new 500-sheet ream
 */
router.put('/', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const size = String(req.body?.paper_size || '').toUpperCase();
    if (!SIZES.includes(size as any)) {
      res.status(400).json({ error: 'Paper size must be A4 or A3.' });
      return;
    }
    const current = (await getPaperStock()).find((s) => s.paper_size === size)!;
    let sheets = current.sheets;
    if (req.body?.sheets !== undefined) {
      const v = clampInt(req.body.sheets, 0, MAX_SHEETS);
      if (v === null) {
        res.status(400).json({ error: 'Sheets must be a whole number.' });
        return;
      }
      sheets = v;
    }
    if (req.body?.add !== undefined) {
      const v = clampInt(req.body.add, -MAX_SHEETS, MAX_SHEETS);
      if (v === null) {
        res.status(400).json({ error: 'Sheets to add must be a whole number.' });
        return;
      }
      sheets = Math.min(MAX_SHEETS, Math.max(0, sheets + v));
    }
    let low_alert = current.low_alert;
    if (req.body?.low_alert !== undefined) {
      const v = clampInt(req.body.low_alert, 0, MAX_SHEETS);
      if (v === null) {
        res.status(400).json({ error: 'Alert level must be a whole number.' });
        return;
      }
      low_alert = v;
    }
    const item: PaperStockItem = {
      paper_size: size as PaperStockItem['paper_size'],
      sheets,
      low_alert,
      updated_at: new Date().toISOString(),
    };
    await saveRow(item);
    res.json({ success: true, stock: await getPaperStock() });
  } catch (err: any) {
    res.status(err?.status === 503 ? 503 : 500).json({ error: err?.status === 503 ? err.message : 'Could not save paper stock.' });
  }
});

export default router;
