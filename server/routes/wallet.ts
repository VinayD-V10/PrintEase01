import { Router, Response } from 'express';
import { checkDbWrite, logDbWrite } from '../dbWrite';
import crypto from 'crypto';
import { getSupabaseAdmin } from '../supabase';
import { config, isSupabaseConfigured } from '../config';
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

      const { data: txData } = await supabase
        .from('wallet_transactions')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(20);

      if (walletData) {
        const txs = txData || [];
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

export default router;
