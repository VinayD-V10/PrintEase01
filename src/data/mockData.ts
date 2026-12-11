import {
  ShopStatusInfo,
  Wallet,
  WalletTransaction,
  PricingSettings,
  OwnerPaymentSettingsData,
  User,
} from '../types/printease';
import { SHOP_INFO } from '../config/shop';

export const DEFAULT_PRICING: PricingSettings = {
  a4_bw: 1.0,
  a4_color: 5.0,
  a3_bw: 3.0,
  a3_color: 10.0,
  spiral_binding: 30.0,
  stapling: 5.0,
  lamination: 10.0,
  urgent_fee: 20.0,
  delivery_fee: 40.0,
};

export const DEFAULT_SHOP_STATUS: ShopStatusInfo = {
  status: 'OPEN',
  mode: 'AUTO',
  opening_time: SHOP_INFO.openingTime,
  closing_time: SHOP_INFO.closingTime,
  message: 'Shop is currently OPEN. Ready for print orders!',
  accepting_orders: true,
  updated_at: new Date().toISOString(),
  updated_by: 'system',
};

export const DEFAULT_WALLET: Wallet = {
  id: '',
  user_id: '',
  balance: 0,
  currency: 'INR',
  status: 'active',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

export const DEFAULT_WALLET_TRANSACTIONS: WalletTransaction[] = [];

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

const STORAGE_SHOP_STATUS_KEY = 'printease_client_shop_status_v2';
const STORAGE_WALLET_PREFIX = 'printease_client_wallet_v3_';
const STORAGE_WALLET_TXS_PREFIX = 'printease_client_wallet_txs_v3_';
const STORAGE_CURRENT_USER_KEY = 'printease_current_user';

export function getClientStoredShopStatus(): ShopStatusInfo {
  try {
    const raw = localStorage.getItem(STORAGE_SHOP_STATUS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.status) return parsed;
    }
  } catch {}
  return DEFAULT_SHOP_STATUS;
}

export function saveClientStoredShopStatus(status: ShopStatusInfo): void {
  try {
    localStorage.setItem(STORAGE_SHOP_STATUS_KEY, JSON.stringify(status));
  } catch {}
}

export function getClientStoredWallet(userId?: string): Wallet {
  const safeUserId = userId || 'guest';
  try {
    const raw = localStorage.getItem(`${STORAGE_WALLET_PREFIX}${safeUserId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.balance === 'number') {
        const txs = getClientStoredWalletTxs(safeUserId);
        if (parsed.balance === 250 && txs.length === 0) {
          return { ...DEFAULT_WALLET, user_id: safeUserId, balance: 0 };
        }
        return parsed;
      }
    }
  } catch {}
  return { ...DEFAULT_WALLET, user_id: safeUserId, balance: 0 };
}

export function saveClientStoredWallet(wallet: Wallet, userId?: string): void {
  const safeUserId = userId || wallet?.user_id || 'guest';
  try {
    localStorage.setItem(`${STORAGE_WALLET_PREFIX}${safeUserId}`, JSON.stringify(wallet));
  } catch {}
}

export function getClientStoredWalletTxs(userId?: string): WalletTransaction[] {
  const safeUserId = userId || 'guest';
  try {
    const raw = localStorage.getItem(`${STORAGE_WALLET_TXS_PREFIX}${safeUserId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

export function saveClientStoredWalletTxs(txs: WalletTransaction[], userId?: string): void {
  const safeUserId = userId || 'guest';
  try {
    localStorage.setItem(`${STORAGE_WALLET_TXS_PREFIX}${safeUserId}`, JSON.stringify(txs));
  } catch {}
}

export function getClientCurrentUser(): User | null {
  try {
    const raw = localStorage.getItem(STORAGE_CURRENT_USER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.id && parsed.name) {
        return parsed;
      }
    }
  } catch {}
  return null;
}

export function saveClientCurrentUser(user: User | null): void {
  try {
    if (user) {
      localStorage.setItem(STORAGE_CURRENT_USER_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(STORAGE_CURRENT_USER_KEY);
    }
  } catch {}
}

export function maskDestination(identifier: string): string {
  const trimmed = identifier.trim();
  if (trimmed.includes('@')) {
    const [name, domain] = trimmed.split('@');
    if (name.length <= 2) return `${name}***@${domain}`;
    return `${name.slice(0, 2)}***${name.slice(-1)}@${domain}`;
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length >= 10) {
    return `+91 ${digits.slice(0, 2)}••••••${digits.slice(-2)}`;
  }
  return `••••••${trimmed.slice(-3)}`;
}
