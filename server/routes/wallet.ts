import { Router, Response } from 'express';
import { checkDbWrite, logDbWrite } from '../dbWrite';
import { notifyOwnerOrderPaid } from './push';
import crypto from 'crypto';
import { getSupabaseAdmin } from '../supabase';
import { config, isSupabaseConfigured, isRazorpayConfigured } from '../config';
import { rateLimit } from 'express-rate-limit';
import {
  createRazorpayOrder,
  verifyRazorpayPaymentSignature,
  fetchRazorpayPaymentsForOrder,
  RazorpayServiceError,
} from '../razorpay';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth';
import { Wallet } from '../../src/types/printease';
import { recordExternalPaymentTransaction } from './payments';

const router = Router();

function buildEmptyWallet(userId: string): Wallet {
  const now = new Date().toISOString();
  return {
    id: `wlt_${userId}`,
    user_id: userId,
    balance: 0,
    currency: 'INR',
    status: 'active',
    created_at: now,
    updated_at: now,
  };
}

/**
 * GET /api/wallet
 * Returns authenticated user's wallet balance and transaction ledger.
 * Strictly uses verified token identity (req.user.id); ignores query params.
 */
router.get('/', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.id;

  if (isSupabaseConfigured()) {
    try {
      const supabase = getSupabaseAdmin();
      const { data: walletData } = await supabase
        .from('wallets')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      // Credit any top-up this customer paid but whose confirmation never reached us (tab closed, bad network)
      await settlePendingTopups(userId).catch((err) => console.warn('[WALLET_TOPUP_SETTLE_WARNING]', err));

      const { data: walletAfterSettle } = await supabase
        .from('wallets')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      const { data: txData } = await supabase
        .from('wallet_transactions')
        .select('*')
        .eq('user_id', userId)
        .neq('status', 'PENDING')
        .order('created_at', { ascending: false })
        .limit(20);

      if (!walletData && walletAfterSettle) {
        res.json({ wallet: walletAfterSettle, transactions: txData || [] });
        return;
      }

      if (walletData) {
        const txs = txData || [];
        walletData.balance = walletAfterSettle?.balance ?? walletData.balance;
        const normalizedWallet =
          Number(walletData.balance) === 250 && txs.length === 0
            ? { ...walletData, balance: 0 }
            : walletData;
        res.json({
          wallet: normalizedWallet,
          transactions: txs,
        });
        return;
      }
    } catch (e) {
      console.warn('[WALLET_FETCH_WARNING]', e);
    }
  }

  res.json({
    wallet: buildEmptyWallet(userId),
    transactions: [],
  });
});

/**
 * POST /api/wallet/pay
 * Deducts from the authenticated user's wallet balance for their own unpaid order.
 * Strictly uses req.user.id; ignores any user_id sent in req.body.
 */
router.post('/pay', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { order_id } = req.body || {};
    const user = req.user!;
    const targetUserId = user.id;
    const verifiedEmail = (user.email || '').trim().toLowerCase();

    if (!order_id) {
      res.status(400).json({ error: 'Order ID is required.' });
      return;
    }

    if (!isSupabaseConfigured()) {
      res
        .status(config.isProduction ? 503 : 400)
        .json({ error: 'Wallet payments are currently unavailable. Please use UPI or card.' });
      return;
    }

    const supabase = getSupabaseAdmin();

    // 1. Get order using safe parameterized .eq() queries (no .or() string building)
    const cleanOrderId = String(order_id).replace(/^#/, '').trim();
    let order: any = null;
    const { data: byOrderId } = await supabase
      .from('orders')
      .select('*')
      .eq('order_id', cleanOrderId)
      .maybeSingle();
    order = byOrderId;

    if (!order) {
      const { data: byId } = await supabase
        .from('orders')
        .select('*')
        .eq('id', String(order_id).trim())
        .maybeSingle();
      order = byId;
    }

    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    // 2. Verify order belongs to the logged-in user
    const matchesUserId = Boolean(order.user_id && order.user_id === targetUserId);
    const matchesVerifiedEmail = Boolean(
      verifiedEmail && String(order.customer_email || '').trim().toLowerCase() === verifiedEmail
    );
    if (!matchesUserId && !matchesVerifiedEmail) {
      res.status(403).json({ error: 'You are not authorized to pay for this order.' });
      return;
    }

    if (String(order.order_status || '').toUpperCase() === 'CANCELLED') {
      res.status(409).json({ error: 'This order was cancelled because it was not paid in time. Please place a new order.' });
      return;
    }

    // 3. Reject if the order is already PAID
    if (String(order.payment_status || '').toUpperCase() === 'PAID') {
      res.status(409).json({ error: 'This order is already paid.' });
      return;
    }

    const amount = Number(order.price_breakdown?.final_total || 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({ error: 'Invalid order amount.' });
      return;
    }

    // 4. Get authenticated user's wallet
    const { data: wallet } = await supabase
      .from('wallets')
      .select('*')
      .eq('user_id', targetUserId)
      .maybeSingle();

    if (!wallet || Number(wallet.balance) < amount) {
      res.status(400).json({ error: 'Insufficient wallet balance.' });
      return;
    }

    const newBalance = Number(wallet.balance) - amount;
    const now = new Date().toISOString();
    const txRef = `WDBT_${Date.now()}`;

    // 5. Update wallet balance — only if the balance hasn't changed since we read it
    //    (stops two quick taps from spending the same money twice)
    const { data: debitedRows, error: debitErr } = await supabase
      .from('wallets')
      .update({ balance: newBalance, updated_at: now })
      .eq('id', wallet.id)
      .eq('balance', wallet.balance)
      .select('id');
    checkDbWrite('wallets', 'debit', debitErr, 'Could not complete the wallet payment. No money was taken. Please try again.');
    if (!debitedRows || debitedRows.length === 0) {
      res.status(409).json({ error: 'Your wallet balance just changed. Please try the payment again.' });
      return;
    }

    // 6. Record transaction
    const { error: wtxErr } = await supabase.from('wallet_transactions').insert({
      id: `wtx_${Date.now()}`,
      wallet_id: wallet.id,
      user_id: targetUserId,
      order_id: order.order_id,
      type: 'DEBIT',
      amount,
      balance_before: wallet.balance,
      balance_after: newBalance,
      reference_id: txRef,
      status: 'SUCCESS',
      description: `Payment for Print Order #${order.order_id}`,
      created_at: now,
    });
    logDbWrite('wallet_transactions', 'insert', wtxErr);

    // 7. Update order to PAID
    const { data: updatedOrder, error: orderPaidErr } = await supabase
      .from('orders')
      .update({
        payment_status: 'PAID',
        order_status: 'PAID',
        payment_method: 'PrintEase Wallet',
        transaction_reference: txRef,
        updated_at: now,
      })
      .eq('id', order.id)
      .select()
      .single();

    if (orderPaidErr) {
      // Put the money back so the customer is never charged for an order we couldn't mark paid
      const { error: refundErr } = await supabase
        .from('wallets')
        .update({ balance: wallet.balance, updated_at: new Date().toISOString() })
        .eq('id', wallet.id);
      logDbWrite('wallets', 'auto-refund-after-failed-order-update', refundErr);
      checkDbWrite('orders', 'mark-paid-wallet', orderPaidErr, 'Could not complete the wallet payment. Your balance was not charged. Please try again.');
    }

    // 8. Store permanent record in unified payments table & owner transaction ledger
    const permanentTx = await recordExternalPaymentTransaction(
      {
        id: `tx_wlt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        order_id: order.order_id,
        system_order_id: order.id,
        customer_id: order.user_id || targetUserId,
        amount,
        currency: 'INR',
        gateway_order_id: 'WALLET_LEDGER',
        gateway_payment_id: txRef,
        transaction_reference: txRef,
        payment_method: 'PrintEase Wallet',
        payment_app: 'PrintEase Wallet',
        payment_status: 'SUCCESS',
        signature_verified: true,
        created_at: now,
        updated_at: now,
        utr_number: txRef,
        utr_source: 'wallet_ref',
        payer_name: order.customer_name || user.name || 'Customer',
        payer_email: order.customer_email || user.email,
        payer_phone: order.customer_phone || user.phone,
        gateway_status: 'settled',
        owner_verification_status: 'VERIFIED',
        owner_verified_at: now,
        owner_verified_by: 'System Wallet Ledger',
      },
      order.user_id || targetUserId
    );

    await notifyOwnerOrderPaid({
      orderId: order.order_id,
      amount,
      method: 'PrintEase Wallet',
      payer: order.customer_name || user.name,
    });

    res.json({
      success: true,
      order: updatedOrder || order,
      transaction: permanentTx,
      balance: newBalance,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Wallet payment failed.' });
  }
});

// ============================================================================
// WALLET TOP-UP (Razorpay)
// 1. POST /api/wallet/topup/create  -> Razorpay order + PENDING wallet_transactions row (reference_id = order id)
// 2. Customer pays in Razorpay Checkout
// 3. POST /api/wallet/topup/confirm -> checks with Razorpay that the payment was captured for that order and
//    amount, then credits once via the wallet_complete_topup database function.
// The webhook, opening the wallet and the hourly check also settle a paid top-up if step 3 never arrives.
// ============================================================================
export const WALLET_TOPUP_MIN = 10;
export const WALLET_TOPUP_MAX = 5000;
const TOPUP_PURPOSE = 'wallet_topup';

const topupRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req: any) => `wallet:${String(req.user?.id || 'anon')}`,
  message: { error: 'Too many top-up attempts. Please wait a few minutes and try again.' },
});

function topupsAvailable(res: Response): boolean {
  if (!isSupabaseConfigured() || !isRazorpayConfigured()) {
    res.status(503).json({ error: 'Wallet top-ups are not available right now. Please pay for your order directly.' });
    return false;
  }
  return true;
}

/** Credits one top-up if Razorpay shows a captured payment of the exact amount for its order. */
async function settleTopupByReference(reference: string, pendingAmount: number): Promise<{ status: 'credited' | 'already' | 'pending' | 'failed'; balance?: number }> {
  const attempts = await fetchRazorpayPaymentsForOrder(reference);
  const expectedPaise = Math.round(pendingAmount * 100);
  const captured = attempts.find(
    (p) =>
      String(p.gateway_status || '').toLowerCase() === 'captured' &&
      p.order_id === reference &&
      Math.round(Number(p.amount_paise ?? Number(p.amount_rupees || 0) * 100)) === expectedPaise
  );
  if (!captured) {
    const anyFailed = attempts.length > 0 && attempts.every((p) => p.transaction_status === 'FAILED');
    return { status: anyFailed ? 'failed' : 'pending' };
  }
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.rpc('wallet_complete_topup', {
    p_reference: reference,
    p_payment_id: captured.payment_id,
    p_amount: pendingAmount,
  });
  if (error) {
    console.error('[WALLET_TOPUP_CREDIT_ERROR]', error.message);
    throw new Error('Could not add the money to your wallet yet. It will be added automatically shortly.');
  }
  const result: any = data || {};
  if (!result.ok) {
    console.warn('[WALLET_TOPUP_CREDIT_REFUSED]', reference, result.reason);
    return { status: 'pending' };
  }
  return { status: result.already ? 'already' : 'credited', balance: Number(result.balance) };
}

const lastSettleRun = new Map<string, number>();

/** Settles a user's (or everyone's) pending top-ups from the last 3 days. */
export async function settlePendingTopups(userId?: string): Promise<number> {
  if (!isSupabaseConfigured() || !isRazorpayConfigured()) return 0;
  const key = userId || '*';
  const now = Date.now();
  if (now - (lastSettleRun.get(key) || 0) < 30 * 1000) return 0;
  lastSettleRun.set(key, now);

  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('wallet_transactions')
    .select('reference_id, amount, created_at')
    .eq('type', 'CREDIT')
    .eq('status', 'PENDING')
    .like('reference_id', 'order_%')
    .gte('created_at', new Date(now - 3 * 24 * 60 * 60 * 1000).toISOString())
    .limit(20);
  if (userId) query = query.eq('user_id', userId);
  const { data: pending } = await query;
  let credited = 0;
  for (const row of pending || []) {
    try {
      const r = await settleTopupByReference(String(row.reference_id), Number(row.amount));
      if (r.status === 'credited') credited += 1;
      else if ((r.status === 'failed' || r.status === 'pending') && new Date(row.created_at).getTime() < now - 24 * 60 * 60 * 1000) {
        // Not paid within a day: close the attempt so it stops being checked (a late payment is still
        // credited by the webhook or /topup/confirm, because the credit only refuses SUCCESS rows)
        await supabase
          .from('wallet_transactions')
          .update({ status: 'FAILED', description: 'Wallet top-up not completed' })
          .eq('reference_id', row.reference_id)
          .eq('status', 'PENDING');
      }
    } catch (err) {
      console.warn('[WALLET_TOPUP_SETTLE_ROW_WARNING]', row.reference_id, err);
    }
  }
  return credited;
}

/** True when this Razorpay order id belongs to a wallet top-up (not a print order). */
export async function isWalletTopupReference(gatewayOrderId: string): Promise<boolean> {
  if (!gatewayOrderId || !isSupabaseConfigured()) return false;
  const { data } = await getSupabaseAdmin()
    .from('wallet_transactions')
    .select('id')
    .eq('reference_id', gatewayOrderId)
    .eq('type', 'CREDIT')
    .maybeSingle();
  return Boolean(data);
}

/** Webhook path: settle a top-up when Razorpay reports its payment. */
export async function handleWalletTopupWebhook(gatewayOrderId: string): Promise<void> {
  const { data } = await getSupabaseAdmin()
    .from('wallet_transactions')
    .select('reference_id, amount, status')
    .eq('reference_id', gatewayOrderId)
    .eq('type', 'CREDIT')
    .maybeSingle();
  if (!data || data.status === 'SUCCESS') return;
  await settleTopupByReference(String(data.reference_id), Number(data.amount));
}

/**
 * POST /api/wallet/topup/create  { amount }  (whole rupees)
 */
router.post('/topup/create', requireAuth, topupRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
  if (!topupsAvailable(res)) return;
  try {
    const user = req.user!;
    const amount = Number(req.body?.amount);
    if (!Number.isInteger(amount) || amount < WALLET_TOPUP_MIN || amount > WALLET_TOPUP_MAX) {
      res.status(400).json({ error: `Enter a whole amount between ₹${WALLET_TOPUP_MIN} and ₹${WALLET_TOPUP_MAX}.` });
      return;
    }

    const supabase = getSupabaseAdmin();
    const { data: wallet } = await supabase.from('wallets').select('status').eq('user_id', user.id).maybeSingle();
    if (wallet && wallet.status !== 'active') {
      res.status(403).json({ error: 'Your wallet is frozen. Please contact the shop.' });
      return;
    }

    const rzpOrder = await createRazorpayOrder({
      amountPaise: amount * 100,
      currency: 'INR',
      receipt: `wtop_${Date.now()}`,
      notes: { purpose: TOPUP_PURPOSE, printease_user_id: user.id },
    });

    const { error: insertErr } = await supabase.from('wallet_transactions').insert({
      id: `wtx_top_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      wallet_id: `wlt_${user.id}`,
      user_id: user.id,
      order_id: null,
      type: 'CREDIT',
      amount,
      balance_before: 0,
      balance_after: 0,
      reference_id: rzpOrder.order_id,
      status: 'PENDING',
      description: 'Wallet top-up (waiting for payment)',
    });
    checkDbWrite('wallet_transactions', 'topup-pending', insertErr, 'Could not start the top-up. Please try again.');

    res.json({
      success: true,
      order_id: rzpOrder.order_id,
      amount: rzpOrder.amount,
      currency: rzpOrder.currency,
      key_id: rzpOrder.key_id,
    });
  } catch (err: any) {
    const status = err instanceof RazorpayServiceError ? (err.statusCode === 400 ? 400 : 502) : err?.status === 503 ? 503 : 500;
    console.error('[WALLET_TOPUP_CREATE_ERROR]', err?.message || err);
    res.status(status).json({ error: status === 400 ? err.message : 'Could not start the top-up. Please try again.' });
  }
});

/**
 * POST /api/wallet/topup/confirm  { razorpay_order_id, razorpay_payment_id?, razorpay_signature? }
 * Signature is checked when sent; the credit itself is decided only by what Razorpay reports.
 */
router.post('/topup/confirm', requireAuth, topupRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
  if (!topupsAvailable(res)) return;
  try {
    const user = req.user!;
    const reference = String(req.body?.razorpay_order_id || '').trim();
    if (!/^order_[A-Za-z0-9]{6,40}$/.test(reference)) {
      res.status(400).json({ error: 'Missing payment reference.' });
      return;
    }
    const paymentId = String(req.body?.razorpay_payment_id || '').trim();
    const signature = String(req.body?.razorpay_signature || '').trim();
    if (paymentId || signature) {
      const check = verifyRazorpayPaymentSignature({
        razorpayOrderId: reference,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
      });
      if (!check.valid) {
        res.status(400).json({ error: 'Payment could not be verified.' });
        return;
      }
    }

    const supabase = getSupabaseAdmin();
    const { data: row } = await supabase
      .from('wallet_transactions')
      .select('reference_id, amount, status, user_id, balance_after')
      .eq('reference_id', reference)
      .eq('type', 'CREDIT')
      .maybeSingle();
    if (!row || row.user_id !== user.id) {
      res.status(404).json({ error: 'Top-up not found.' });
      return;
    }
    if (row.status === 'SUCCESS') {
      res.json({ success: true, status: 'credited', amount: Number(row.amount), balance: Number(row.balance_after) });
      return;
    }

    const result = await settleTopupByReference(reference, Number(row.amount));
    if (result.status === 'credited' || result.status === 'already') {
      res.json({ success: true, status: 'credited', amount: Number(row.amount), balance: result.balance });
      return;
    }
    res.json({ success: false, status: result.status });
  } catch (err: any) {
    console.error('[WALLET_TOPUP_CONFIRM_ERROR]', err?.message || err);
    res.status(500).json({ error: err?.message || 'Could not confirm the top-up. If money was taken, it will be added automatically.' });
  }
});

export default router;
