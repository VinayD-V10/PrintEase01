import { Router, Request, Response } from 'express';
import { checkDbWrite } from '../dbWrite';
import { getSupabaseAdmin } from '../supabase';
import { isSupabaseConfigured } from '../config';
import { requireOwner, AuthenticatedRequest } from '../middleware/auth';
import { PricingSettings } from '../../src/types/printease';
import { DEFAULT_PRICING_SETTINGS } from '../pricing';

const router = Router();
let inMemoryPricing: PricingSettings = { ...DEFAULT_PRICING_SETTINGS };

export async function getActivePricing(): Promise<PricingSettings> {
  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data, error } = await supabase
        .from('pricing_settings')
        .select('*')
        .limit(1)
        .maybeSingle();

      if (!error && data) {
        return {
          a4_bw: Number(data.a4_bw),
          a4_color: Number(data.a4_color),
          a3_bw: Number(data.a3_bw),
          a3_color: Number(data.a3_color),
          spiral_binding: Number(data.spiral_binding),
          stapling: Number(data.stapling),
          lamination: Number(data.lamination),
          urgent_fee: Number(data.urgent_fee),
          delivery_fee: Number(data.delivery_fee),
        };
      }
    } catch (e) {
      console.warn('[PRICING_FETCH_WARNING]', e);
    }
  }

  return { ...inMemoryPricing };
}

/**
 * GET /api/pricing
 * Public: retrieves active document printing price rates
 */
router.get('/', async (_req: Request, res: Response) => {
  const pricing = await getActivePricing();
  res.json({ pricing });
});

/**
 * PUT /api/pricing
 * Owner-only: updates rate card
 */
router.put('/', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const update = req.body && typeof req.body === 'object' ? req.body : {};
    // Only accept the known price fields, as non-negative numbers
    const PRICE_KEYS: (keyof PricingSettings)[] = [
      'a4_bw', 'a4_color', 'a3_bw', 'a3_color', 'spiral_binding',
      'stapling', 'lamination', 'urgent_fee', 'delivery_fee',
    ];
    const nextPricing: PricingSettings = { ...inMemoryPricing };
    for (const key of PRICE_KEYS) {
      if (update[key] === undefined) continue;
      const value = Number(update[key]);
      if (!Number.isFinite(value) || value < 0 || value > 100000) {
        res.status(400).json({ error: `Invalid price for ${String(key)}.` });
        return;
      }
      (nextPricing as any)[key] = Math.round(value * 100) / 100;
    }

    if (isSupabaseConfigured()) {
      const supabase = getSupabaseAdmin();
      const { error: pricingErr } = await supabase.from('pricing_settings').upsert(
        {
          id: 'default_pricing',
          ...nextPricing,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      );
      checkDbWrite('pricing_settings', 'upsert', pricingErr, 'Could not save the new prices. Please try again.');
    }

    inMemoryPricing = nextPricing;
    res.json({ success: true, pricing: inMemoryPricing });
  } catch (err: any) {
    res.status(err?.status === 503 ? 503 : 500).json({ error: err.message || 'Failed to update pricing.' });
  }
});

export default router;
