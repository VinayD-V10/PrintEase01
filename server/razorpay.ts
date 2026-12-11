import crypto from 'crypto';
import Razorpay from 'razorpay';
import { config, isRazorpayConfigured } from './config';

export const MIN_RAZORPAY_AMOUNT_PAISE = 100;

export class RazorpayServiceError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'RazorpayServiceError';
    this.statusCode = statusCode;
  }
}

let razorpayClient: Razorpay | null = null;

if (isRazorpayConfigured()) {
  razorpayClient = new Razorpay({
    key_id: config.razorpay.keyId,
    key_secret: config.razorpay.keySecret,
  });
}

export function getRazorpayClient(): Razorpay | null {
  if (!razorpayClient && isRazorpayConfigured()) {
    razorpayClient = new Razorpay({
      key_id: config.razorpay.keyId,
      key_secret: config.razorpay.keySecret,
    });
  }
  return razorpayClient;
}

export interface StandardRazorpayOrderResult {
  order_id: string;
  amount: number;
  currency: string;
  receipt: string;
  key_id: string;
}

export interface GatewayOrderResult {
  gateway_order_id: string;
  amount: number;
  amount_paise: number;
  currency: string;
  provider: 'razorpay' | 'hmac_secure';
  razorpay_key_id?: string;
  signature_token?: string;
  timestamp: number;
}

function isRazorpayAuthError(err: any): boolean {
  const statusCode = Number(err?.statusCode || err?.status || 0);
  const description = String(err?.error?.description || err?.message || '').toLowerCase();
  return (
    statusCode === 401 ||
    description.includes('authentication failed') ||
    description.includes('invalid key') ||
    description.includes('unauthorized')
  );
}

/**
 * Creates a Razorpay order via the official Razorpay Orders API.
 * Validates amount >= 100 paise and maps auth failures to 401 and API failures to 500.
 */
export async function createRazorpayOrder(params: {
  amountPaise: number;
  currency?: string;
  receipt?: string;
  notes?: Record<string, string>;
}): Promise<StandardRazorpayOrderResult> {
  const { amountPaise, notes } = params;

  if (!Number.isInteger(amountPaise) || amountPaise < MIN_RAZORPAY_AMOUNT_PAISE) {
    throw new RazorpayServiceError(
      400,
      `Invalid amount. Minimum order amount is ${MIN_RAZORPAY_AMOUNT_PAISE} paise (₹1.00).`
    );
  }

  const currency = String(params.currency || 'INR').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new RazorpayServiceError(400, 'Invalid currency code. Expected a 3-letter ISO code such as INR.');
  }

  const client = getRazorpayClient();
  if (!client) {
    throw new RazorpayServiceError(
      401,
      'Razorpay credentials (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET) are not configured on the server.'
    );
  }

  const sanitizedReceipt = String(params.receipt || `rcpt_${Date.now()}`)
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 40) || `rcpt_${Date.now()}`;

  try {
    const rzpOrder = await client.orders.create({
      amount: amountPaise,
      currency,
      receipt: sanitizedReceipt,
      ...(notes ? { notes } : {}),
    });

    return {
      order_id: rzpOrder.id,
      amount: Number(rzpOrder.amount),
      currency: rzpOrder.currency || currency,
      receipt: rzpOrder.receipt || sanitizedReceipt,
      key_id: config.razorpay.keyId,
    };
  } catch (err: any) {
    console.error('[RAZORPAY_CREATE_ORDER_ERROR]', err);
    if (isRazorpayAuthError(err)) {
      throw new RazorpayServiceError(
        401,
        'Razorpay authentication failed. Verify RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.'
      );
    }
    throw new RazorpayServiceError(
      500,
      `Razorpay order creation failed: ${err?.error?.description || err?.message || 'Gateway error'}`
    );
  }
}

/**
 * Verifies a Razorpay Standard Checkout signature using HMAC-SHA256(order_id + "|" + payment_id, KEY_SECRET).
 * Uses explicit buffer length check + timingSafeEqual to prevent timing leaks and length exceptions.
 */
export function verifyRazorpayPaymentSignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}): { valid: boolean; reason?: string } {
  const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = params;

  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    return {
      valid: false,
      reason: 'Missing required payment fields: razorpay_order_id, razorpay_payment_id, and razorpay_signature.',
    };
  }

  if (!config.razorpay.keySecret) {
    return {
      valid: false,
      reason: 'Razorpay key secret is not configured on the server.',
    };
  }

  const expectedSignature = crypto
    .createHmac('sha256', config.razorpay.keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');

  const expectedBuffer = Buffer.from(expectedSignature, 'utf-8');
  const providedBuffer = Buffer.from(razorpaySignature.trim(), 'utf-8');

  if (expectedBuffer.length !== providedBuffer.length) {
    return { valid: false, reason: 'Invalid Razorpay cryptographic payment signature.' };
  }

  const isValid = crypto.timingSafeEqual(expectedBuffer, providedBuffer);
  if (!isValid) {
    return { valid: false, reason: 'Invalid Razorpay cryptographic payment signature.' };
  }

  return { valid: true };
}

/**
 * Creates an authoritative server-side payment order (reuses createRazorpayOrder when configured).
 */
export async function createServerPaymentOrder(
  orderId: string,
  amount: number
): Promise<GatewayOrderResult> {
  const amountInPaise = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amountInPaise < MIN_RAZORPAY_AMOUNT_PAISE) {
    throw new RazorpayServiceError(
      400,
      `Invalid payment amount. Minimum amount is ₹1.00 (${MIN_RAZORPAY_AMOUNT_PAISE} paise).`
    );
  }

  const timestamp = Date.now();

  if (isRazorpayConfigured()) {
    const rzpOrder = await createRazorpayOrder({
      amountPaise: amountInPaise,
      currency: 'INR',
      receipt: `rcpt_${orderId.slice(-16)}`,
      notes: {
        printease_order_id: orderId,
      },
    });

    return {
      gateway_order_id: rzpOrder.order_id,
      amount,
      amount_paise: rzpOrder.amount,
      currency: rzpOrder.currency,
      provider: 'razorpay',
      razorpay_key_id: rzpOrder.key_id,
      timestamp,
    };
  }

  // Fallback to server HMAC token order only when Razorpay credentials are not configured
  const fallbackGatewayOrderId = `order_${crypto.randomBytes(8).toString('hex')}`;
  const payload = `${orderId}|${amount.toFixed(2)}|${fallbackGatewayOrderId}|${timestamp}`;
  const signatureToken = crypto.createHmac('sha256', config.jwtSecret).update(payload).digest('hex');

  return {
    gateway_order_id: fallbackGatewayOrderId,
    amount,
    amount_paise: amountInPaise,
    currency: 'INR',
    provider: 'hmac_secure',
    signature_token: signatureToken,
    timestamp,
  };
}

/**
 * Server-side payment signature verification.
 * Never trusts client-reported payment success without verifying the cryptographic HMAC signature.
 */
export function verifyServerPaymentSignature(params: {
  orderId: string;
  amount: number;
  gatewayOrderId: string;
  razorpayPaymentId?: string;
  razorpaySignature?: string;
  signatureToken?: string;
  timestamp?: number;
}): { valid: boolean; reason?: string } {
  const { orderId, amount, gatewayOrderId, razorpayPaymentId, razorpaySignature, signatureToken, timestamp } =
    params;

  // 1. When Razorpay is configured, always require a valid Razorpay HMAC-SHA256 signature
  if (isRazorpayConfigured() || razorpayPaymentId || razorpaySignature) {
    return verifyRazorpayPaymentSignature({
      razorpayOrderId: gatewayOrderId,
      razorpayPaymentId: razorpayPaymentId || '',
      razorpaySignature: razorpaySignature || '',
    });
  }

  // 2. Fallback: Validate HMAC token issued by PrintEase server when Razorpay is not configured
  if (signatureToken && timestamp) {
    const ageMs = Date.now() - timestamp;
    if (ageMs < 0 || ageMs > 30 * 60 * 1000) {
      return { valid: false, reason: 'Payment token has expired. Please initiate payment again.' };
    }

    const expectedPayload = `${orderId}|${amount.toFixed(2)}|${gatewayOrderId}|${timestamp}`;
    const expectedSignature = crypto.createHmac('sha256', config.jwtSecret).update(expectedPayload).digest('hex');

    const signatureBuffer = Buffer.from(signatureToken, 'utf-8');
    const expectedBuffer = Buffer.from(expectedSignature, 'utf-8');

    if (signatureBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(signatureBuffer, expectedBuffer)) {
      return { valid: true };
    }
    return { valid: false, reason: 'Payment signature token mismatch. Untrusted amount or tampered order.' };
  }

  return { valid: false, reason: 'Missing signature verification tokens.' };
}

/**
 * Verifies Razorpay Webhook Signature
 */
export function verifyRazorpayWebhook(rawBody: string | Buffer, signature: string): boolean {
  if (!config.razorpay.webhookSecret) {
    return false;
  }
  const expectedSignature = crypto
    .createHmac('sha256', config.razorpay.webhookSecret)
    .update(rawBody)
    .digest('hex');

  const expectedBuffer = Buffer.from(expectedSignature, 'utf-8');
  const signatureBuffer = Buffer.from(signature, 'utf-8');

  if (expectedBuffer.length !== signatureBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuffer, signatureBuffer);
}

export const UPI_APP_NOT_IDENTIFIED = 'UPI – App not identified';

export interface RazorpayEnrichedPaymentDetails {
  payment_id: string;
  order_id?: string;
  method?: string;
  payment_method_label: string;
  upi_id?: string;
  upi_app?: string;
  utr_number?: string;
  utr_source?: 'razorpay_rrn' | 'upi_txn_id' | 'gateway_ref';
  payment_app?: string;
  bank_name?: string;
  payer_email?: string;
  payer_phone?: string;
  gateway_status?: string;
  transaction_status: 'SUCCESS' | 'PENDING' | 'FAILED' | 'REFUNDED';
  failure_reason?: string;
  amount_paise?: number;
  amount_rupees?: number;
  created_at_iso?: string;
  notes?: Record<string, string>;
}

export interface RazorpayOrderDetails {
  id: string;
  amount_paise: number;
  amount_paid_paise: number;
  currency: string;
  status: string;
  receipt?: string;
  notes?: Record<string, string>;
}

/**
 * Maps an official Razorpay payment status to our normalized transaction status.
 */
export function mapRazorpayStatusToTransactionStatus(
  gatewayStatus?: string
): 'SUCCESS' | 'PENDING' | 'FAILED' | 'REFUNDED' {
  const s = String(gatewayStatus || '').trim().toLowerCase();
  if (s === 'captured') return 'SUCCESS';
  if (s === 'refunded' || s === 'partially_refunded') return 'REFUNDED';
  if (s === 'failed') return 'FAILED';
  return 'PENDING';
}

/**
 * Strictly identifies UPI app from verified gateway VPA handle or explicit gateway app metadata.
 * NEVER guesses the payment app — returns "UPI – App not identified" when gateway data does not identify it.
 */
export function detectUpiAppFromVpa(vpa?: string, gatewayAppHint?: string, upiFlow?: string): string {
  const flow = String(upiFlow || '').trim().toLowerCase();
  const rawApp = String(gatewayAppHint || '').trim().toLowerCase();

  // 1. Check explicit gateway-provided UPI application identifier if present
  if (rawApp) {
    if (rawApp.includes('gpay') || rawApp.includes('google')) return 'Google Pay';
    if (rawApp.includes('phonepe') || rawApp.includes('phone_pe')) return 'PhonePe';
    if (rawApp.includes('paytm')) return 'Paytm';
    if (rawApp.includes('bhim')) return 'BHIM UPI';
    if (rawApp.includes('amazon')) return 'Amazon Pay';
    if (rawApp.includes('cred')) return 'Other UPI (CRED)';
    if (rawApp.includes('whatsapp')) return 'Other UPI (WhatsApp Pay)';
  }

  // 2. Check verified NPCI VPA handle
  const handle = String(vpa || '').trim().toLowerCase().split('@')[1] || '';
  if (handle) {
    if (['okicici', 'okhdfcbank', 'oksbi', 'okaxis'].includes(handle)) return 'Google Pay';
    if (['ybl', 'ibl', 'axl'].includes(handle)) return 'PhonePe';
    if (['paytm', 'pthdfc', 'ptaxis', 'ptsbi', 'ptyes'].includes(handle)) return 'Paytm';
    if (['upi', 'bhim'].includes(handle)) return 'BHIM UPI';
    if (['apl', 'yapl', 'rapl'].includes(handle)) return 'Amazon Pay';
    if (['cred', 'slice', 'jupiteraxis', 'fampay', 'ikwik', 'naviaxis', 'superyes', 'airtel', 'jio'].includes(handle)) {
      return 'Other UPI';
    }
    // Known bank handles (e.g. @sbi, @hdfcbank, @icici) can be used across multiple apps,
    // so if flow is QR we note UPI QR Code; otherwise we do NOT guess which app initiated it.
    if (flow === 'qr' || flow === 'qrcode') return 'UPI QR Code';
    return UPI_APP_NOT_IDENTIFIED;
  }

  // 3. Check if Razorpay explicitly reported QR code flow
  if (flow === 'qr' || flow === 'qrcode') {
    return 'UPI QR Code';
  }

  // 4. Do NOT guess when gateway metadata does not identify the app
  return UPI_APP_NOT_IDENTIFIED;
}

/**
 * Extracts official 12-digit Bank UTR (RRN), Payer UPI ID (VPA), exact payment method,
 * and non-guessed UPI app name from a Razorpay payment entity (payments.fetch, orders.fetchPayments, or webhook).
 */
export function extractRazorpayPaymentMetadata(entity: any): RazorpayEnrichedPaymentDetails | null {
  if (!entity || typeof entity !== 'object') return null;

  const acquirer = entity.acquirer_data || {};
  const rawRrn = String(acquirer.rrn || '').trim();
  const rawUpiTxnId = String(acquirer.upi_transaction_id || '').trim();
  const rawBankTxnId = String(acquirer.bank_transaction_id || '').trim();
  const rawAuthCode = String(acquirer.auth_code || '').trim();

  let utrNumber = '';
  let utrSource: 'razorpay_rrn' | 'upi_txn_id' | 'gateway_ref' | undefined;

  if (rawRrn) {
    utrNumber = rawRrn;
    utrSource = 'razorpay_rrn';
  } else if (rawUpiTxnId) {
    utrNumber = rawUpiTxnId;
    utrSource = 'upi_txn_id';
  } else if (rawBankTxnId) {
    utrNumber = rawBankTxnId;
    utrSource = 'gateway_ref';
  } else if (rawAuthCode) {
    utrNumber = rawAuthCode;
    utrSource = 'gateway_ref';
  }

  const vpa = String(entity.vpa || entity.upi?.vpa || '').trim().toLowerCase() || undefined;
  const method = String(entity.method || '').trim().toLowerCase() || undefined;
  const upiFlow = String(entity.upi?.flow || '').trim().toLowerCase() || undefined;
  const gatewayAppHint = String(entity.upi?.app || entity.app || '').trim() || undefined;

  let paymentMethodLabel = 'Online Payment';
  let upiApp: string | undefined;
  let paymentApp = 'Online Payment';

  if (method === 'upi' || vpa || upiFlow) {
    const detectedUpiApp = detectUpiAppFromVpa(vpa, gatewayAppHint, upiFlow);
    paymentMethodLabel = upiFlow === 'qr' ? 'UPI QR Code' : 'UPI';
    upiApp = detectedUpiApp;
    paymentApp = detectedUpiApp;
  } else if (method === 'card') {
    const net = entity.card?.network ? `${entity.card.network} ` : '';
    const last4 = entity.card?.last4 ? `•••• ${entity.card.last4}` : '';
    paymentMethodLabel = 'Card';
    paymentApp = `${net}Card ${last4}`.trim() || 'Card';
  } else if (method === 'netbanking') {
    paymentMethodLabel = 'NetBanking';
    paymentApp = entity.bank ? `NetBanking (${entity.bank})` : 'NetBanking';
  } else if (method === 'wallet') {
    paymentMethodLabel = 'Wallet';
    paymentApp = entity.wallet ? `${String(entity.wallet).toUpperCase()} Wallet` : 'Wallet';
  } else if (method === 'emi') {
    paymentMethodLabel = 'EMI';
    paymentApp = 'EMI';
  } else if (method === 'paylater') {
    paymentMethodLabel = 'Pay Later';
    paymentApp = 'Pay Later';
  }

  const gatewayStatus = entity.status ? String(entity.status) : undefined;
  const transactionStatus = mapRazorpayStatusToTransactionStatus(gatewayStatus);
  const failureReason =
    transactionStatus === 'FAILED'
      ? String(entity.error_description || entity.error_reason || entity.error_code || 'Payment failed at gateway').trim()
      : undefined;

  const createdAtUnix = Number(entity.created_at || 0);
  const createdAtIso =
    Number.isFinite(createdAtUnix) && createdAtUnix > 0
      ? new Date(createdAtUnix * 1000).toISOString()
      : undefined;

  const rawNotes = entity.notes && typeof entity.notes === 'object' ? entity.notes : undefined;
  const safeNotes: Record<string, string> | undefined = rawNotes
    ? Object.fromEntries(
        Object.entries(rawNotes).map(([k, v]) => [String(k), String(v ?? '')])
      )
    : undefined;

  return {
    payment_id: String(entity.id || ''),
    order_id: entity.order_id ? String(entity.order_id) : undefined,
    method,
    payment_method_label: paymentMethodLabel,
    upi_id: vpa,
    upi_app: upiApp,
    utr_number: utrNumber || undefined,
    utr_source: utrSource,
    payment_app: paymentApp,
    bank_name: entity.bank ? String(entity.bank) : undefined,
    payer_email: entity.email ? String(entity.email) : undefined,
    payer_phone: entity.contact ? String(entity.contact) : undefined,
    gateway_status: gatewayStatus,
    transaction_status: transactionStatus,
    failure_reason: failureReason,
    amount_paise:
      Number.isFinite(Number(entity.amount)) && Number(entity.amount) > 0
        ? Math.round(Number(entity.amount))
        : undefined,
    amount_rupees:
      Number.isFinite(Number(entity.amount)) && Number(entity.amount) > 0
        ? Math.round(Number(entity.amount)) / 100
        : undefined,
    created_at_iso: createdAtIso,
    notes: safeNotes,
  };
}

/**
 * Fetches an official Razorpay order from Razorpay Orders API to confirm notes.printease_order_id and amount.
 */
export async function fetchRazorpayOrderDetails(
  gatewayOrderId: string
): Promise<RazorpayOrderDetails | null> {
  const cleanOrderId = String(gatewayOrderId || '').trim();
  if (!cleanOrderId || !cleanOrderId.startsWith('order_') || !isRazorpayConfigured()) {
    return null;
  }

  const client = getRazorpayClient();
  if (!client) return null;

  try {
    const entity: any = await client.orders.fetch(cleanOrderId);
    if (!entity || !entity.id) return null;

    const rawNotes = entity.notes && typeof entity.notes === 'object' ? entity.notes : undefined;
    const safeNotes: Record<string, string> | undefined = rawNotes
      ? Object.fromEntries(Object.entries(rawNotes).map(([k, v]) => [String(k), String(v ?? '')]))
      : undefined;

    return {
      id: String(entity.id),
      amount_paise: Math.round(Number(entity.amount || 0)),
      amount_paid_paise: Math.round(Number(entity.amount_paid || 0)),
      currency: String(entity.currency || 'INR'),
      status: String(entity.status || ''),
      receipt: entity.receipt ? String(entity.receipt) : undefined,
      notes: safeNotes,
    };
  } catch (err: any) {
    console.warn('[RAZORPAY_FETCH_ORDER_WARNING]', cleanOrderId, err?.error?.description || err?.message);
    return null;
  }
}

/**
 * Fetches live payment details from Razorpay API so the shop owner receives
 * the official bank UTR/RRN number, payer UPI ID (VPA), and exact UPI app metadata.
 */
export async function fetchRazorpayPaymentDetails(
  razorpayPaymentId: string
): Promise<RazorpayEnrichedPaymentDetails | null> {
  const cleanId = String(razorpayPaymentId || '').trim();
  if (!cleanId || !cleanId.startsWith('pay_') || !isRazorpayConfigured()) {
    return null;
  }

  const client = getRazorpayClient();
  if (!client) return null;

  try {
    const entity = await client.payments.fetch(cleanId);
    return extractRazorpayPaymentMetadata(entity);
  } catch (err: any) {
    console.warn('[RAZORPAY_FETCH_PAYMENT_WARNING]', cleanId, err?.error?.description || err?.message);
    return null;
  }
}

/**
 * Crash-recovery helper: fetches all payment attempts for a Razorpay Order ID
 * so pending/interrupted checkouts can be accurately reconciled server-side.
 */
export async function fetchRazorpayPaymentsForOrder(
  gatewayOrderId: string
): Promise<RazorpayEnrichedPaymentDetails[]> {
  const cleanOrderId = String(gatewayOrderId || '').trim();
  if (!cleanOrderId || !cleanOrderId.startsWith('order_') || !isRazorpayConfigured()) {
    return [];
  }

  const client = getRazorpayClient();
  if (!client) return [];

  try {
    const response: any = await client.orders.fetchPayments(cleanOrderId);
    const items: any[] = Array.isArray(response?.items) ? response.items : [];
    return items
      .map((item) => extractRazorpayPaymentMetadata(item))
      .filter((item): item is RazorpayEnrichedPaymentDetails => Boolean(item && item.payment_id));
  } catch (err: any) {
    console.warn('[RAZORPAY_FETCH_ORDER_PAYMENTS_WARNING]', cleanOrderId, err?.error?.description || err?.message);
    return [];
  }
}

/**
 * Crash-recovery helper: fetches recent verified Razorpay payments to recover any updates
 * missed while the server was restarting or unavailable.
 */
export async function fetchRecentRazorpayPayments(
  count = 50
): Promise<RazorpayEnrichedPaymentDetails[]> {
  if (!isRazorpayConfigured()) return [];

  const client = getRazorpayClient();
  if (!client) return [];

  try {
    const safeCount = Math.min(Math.max(1, Math.floor(count)), 100);
    const response: any = await client.payments.all({ count: safeCount });
    const items: any[] = Array.isArray(response?.items) ? response.items : [];
    return items
      .map((item) => extractRazorpayPaymentMetadata(item))
      .filter((item): item is RazorpayEnrichedPaymentDetails => Boolean(item && item.payment_id));
  } catch (err: any) {
    console.warn('[RAZORPAY_FETCH_RECENT_PAYMENTS_WARNING]', err?.error?.description || err?.message);
    return [];
  }
}

