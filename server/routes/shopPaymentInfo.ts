import { Router, Request, Response } from 'express';
import { checkDbWrite } from '../dbWrite';
import { getSupabaseAdmin } from '../supabase';
import { isSupabaseConfigured } from '../config';
import { requireOwner, AuthenticatedRequest } from '../middleware/auth';
import { OwnerPaymentSettingsData } from '../../src/types/printease';

const router = Router();

export const DEFAULT_OWNER_PAYMENT_SETTINGS: OwnerPaymentSettingsData = {
  shop_phone: '',
  upi_id: '',
  phonepe_number: '',
  gpay_number: '',
  paytm_number: '',
  bank_name: '',
  account_holder_name: '',
  account_number: '',
  ifsc_code: '',
  branch_name: '',
  qr_code_data: '',
  qr_code_image: '',
  qr_label: '',
  gateway_provider: 'razorpay',
  gateway_mode: 'live',
  gateway_merchant_id: '',
  gateway_key_id: '',
  gateway_webhook_secret: '',
  auto_settlement_enabled: false,
  settlement_frequency: 'daily_eod',
};

let inMemorySettings: OwnerPaymentSettingsData = { ...DEFAULT_OWNER_PAYMENT_SETTINGS };

interface PublicShopPaymentInfo {
  upi_id: string;
  shop_phone: string;
  qr_label: string;
  phonepe_number: string;
  gpay_number: string;
  paytm_number: string;
}

function toPublicShopPaymentInfo(src: Partial<OwnerPaymentSettingsData>): PublicShopPaymentInfo {
  return {
    upi_id: src.upi_id || '',
    shop_phone: src.shop_phone || '',
    qr_label: src.qr_label || '',
    phonepe_number: src.phonepe_number || '',
    gpay_number: src.gpay_number || '',
    paytm_number: src.paytm_number || '',
  };
}

function toAdminShopPaymentInfo(src: Partial<OwnerPaymentSettingsData>): Omit<OwnerPaymentSettingsData, 'gateway_webhook_secret'> {
  const merged = { ...DEFAULT_OWNER_PAYMENT_SETTINGS, ...src };
  const { gateway_webhook_secret: _omitted, ...safeAdminFields } = merged;
  return safeAdminFields;
}

async function loadLatestShopPaymentSettings(): Promise<OwnerPaymentSettingsData> {
  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data } = await supabase
        .from('owner_payment_settings')
        .select('*')
        .limit(1)
        .maybeSingle();

      if (data) {
        inMemorySettings = {
          ...DEFAULT_OWNER_PAYMENT_SETTINGS,
          ...data,
          gateway_webhook_secret: '',
        };
        return inMemorySettings;
      }
    } catch {
      // Fall back to cached settings
    }
  }
  return inMemorySettings;
}

/**
 * GET /api/shop-payment-info
 * Public endpoint: returns ONLY public checkout fields (no bank account, IFSC, merchant IDs, or webhook secrets)
 */
router.get('/', async (_req: Request, res: Response) => {
  const settings = await loadLatestShopPaymentSettings();
  res.json({ shop_payment: toPublicShopPaymentInfo(settings) });
});

/**
 * GET /api/shop-payment-info/admin
 * Owner-only: returns full shop payment settings EXCEPT gateway_webhook_secret (never sent to browser)
 */
router.get('/admin', requireOwner, async (_req: AuthenticatedRequest, res: Response) => {
  const settings = await loadLatestShopPaymentSettings();
  res.json({ shop_payment: toAdminShopPaymentInfo(settings) });
});

/**
 * PUT /api/shop-payment-info
 * Owner-only: updates bank and payment details (never accepts or returns gateway_webhook_secret)
 */
router.put('/', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    // Only accept known settings fields (unknown fields would make the database save fail)
    const EDITABLE_KEYS = [
      'shop_phone', 'upi_id', 'phonepe_number', 'gpay_number', 'paytm_number',
      'bank_name', 'account_holder_name', 'account_number', 'ifsc_code', 'branch_name',
      'qr_code_data', 'qr_code_image', 'qr_label', 'gateway_provider', 'gateway_mode',
      'gateway_merchant_id', 'gateway_key_id', 'auto_settlement_enabled', 'settlement_frequency',
    ];
    const rawUpdate: Record<string, any> = {};
    for (const key of EDITABLE_KEYS) {
      if (body[key] !== undefined) rawUpdate[key] = body[key];
    }

    const current = await loadLatestShopPaymentSettings();
    const next: OwnerPaymentSettingsData = {
      ...current,
      ...rawUpdate,
      gateway_webhook_secret: '',
      updated_at: new Date().toISOString(),
      updated_by: req.user?.email || 'owner',
    };

    if (isSupabaseConfigured()) {
      const supabase = getSupabaseAdmin();
      const { gateway_webhook_secret: _omitted, ...dbPayload } = next;
      const { error: paySettingsErr } = await supabase.from('owner_payment_settings').upsert(
        {
          id: 'default_payment_settings',
          ...dbPayload,
        },
        { onConflict: 'id' }
      );
      checkDbWrite('owner_payment_settings', 'upsert', paySettingsErr, 'Could not save the payment details. Please try again.');
    }

    inMemorySettings = next;
    res.json({ success: true, shop_payment: toAdminShopPaymentInfo(inMemorySettings) });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update payment settings.' });
  }
});

export default router;
