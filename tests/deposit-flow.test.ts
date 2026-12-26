import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../functions/src/app';
import { computeNowPaymentsSignature } from '../functions/src/lib/crypto';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';
import type { NowPaymentsClient } from '../functions/src/services/nowpaymentsClient';
import type { NotificationDoc, PaymentDoc, UserDoc, WalletDoc } from '../functions/src/types/domain';

const IPN_SECRET = 'deposit_flow_test_ipn_secret_987654';

interface ProviderPayment {
  status: string;
  actuallyPaid: number;
  orderId: string;
  payCurrency: string;
  priceAmount: number;
  payAmount: number;
  hash?: string;
}

function createHarness() {
  const db = createInMemoryDb();
  const providerPayments = new Map<string, ProviderPayment>();
  let seq = 7000;
  const tokens = new Map<string, { uid: string; email: string; emailVerified: boolean }>();

  const nowPayments: NowPaymentsClient = {
    async getCurrencies() { return ['usdttrc20']; },
    async getEstimate(amountUsd, payCurrency) {
      return {
        currency_from: 'usd',
        amount_from: amountUsd,
        currency_to: payCurrency,
        estimated_amount: Number((amountUsd * 0.9983).toFixed(6)),
      };
    },
    async getMinAmount() { return { min_amount: 20 }; },
        async getCurrencyLimits() { return new Map(); },
    async createPayment(input) {
      const id = String(++seq);
      const payAmount = Number((input.priceAmountUsd * 0.9983).toFixed(6));
      providerPayments.set(id, {
        status: 'waiting',
        actuallyPaid: 0,
        orderId: input.orderId,
        payCurrency: input.payCurrency,
        priceAmount: input.priceAmountUsd,
        payAmount,
      });
      return {
        payment_id: id,
        payment_status: 'waiting',
        pay_address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
        price_amount: input.priceAmountUsd,
        price_currency: 'usd',
        pay_amount: payAmount,
        pay_currency: input.payCurrency,
        order_id: input.orderId,
      };
    },
    async getPaymentStatus(providerPaymentId) {
      const rec = providerPayments.get(providerPaymentId);
      if (!rec) throw new Error('NOT_FOUND');
      return {
        payment_id: providerPaymentId,
        payment_status: rec.status,
        pay_address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
        price_amount: rec.priceAmount,
        price_currency: 'usd',
        pay_amount: rec.payAmount,
        actually_paid: rec.actuallyPaid,
        pay_currency: rec.payCurrency,
        order_id: rec.orderId,
        payin_hash: rec.hash ?? null,
      };
    },
    async validateAddress() { return { valid: true }; },
    async createPayout() { throw new Error('NOT_USED'); },
    async getPayoutStatus() { throw new Error('NOT_USED'); },
  };

  const app = createApp({
    db,
    nowPayments,
    ipnSecret: IPN_SECRET,
    publicApiBaseUrl: 'https://api.example.com/api',
    allowedOrigins: ['*'],
    ipHashSalt: 'test-salt',
    disableRateLimit: true,
    verifyWebhookWithProviderApi: true, // authoritative provider cross-check on every IPN
    tokenVerifier: {
      async verifyIdToken(token: string) {
        const u = tokens.get(token);
        if (!u) throw new Error('INVALID_TOKEN');
        return u;
      },
    },
  });

  async function registerMember(token: string, uid: string, username: string, status: UserDoc['accountStatus'] = 'inactive', sponsorUsername?: string) {
    tokens.set(token, { uid, email: `${username}@test.com`, emailVerified: true });
    await request(app)
      .post('/api/auth/register')
      .set('Authorization', `Bearer ${token}`)
      .send({ username, firstName: username, country: 'United States of America', sponsorUsername })
      .expect(201);
    await db.updateDoc('users', uid, { accountStatus: status, verificationStatus: 'verified', emailVerified: true });
  }

  function ipn(payment: PaymentDoc, status: string, actuallyPaid: number, hash?: string) {
    const rec = providerPayments.get(payment.providerPaymentId)!;
    rec.status = status;
    rec.actuallyPaid = actuallyPaid;
    if (hash) rec.hash = hash;
    const payload = {
      payment_id: payment.providerPaymentId,
      payment_status: status,
      order_id: payment.orderId,
      pay_currency: payment.expectedCurrency,
      actually_paid: actuallyPaid,
      payin_hash: hash ?? null,
    };
    return { payload, sig: computeNowPaymentsSignature(payload, IPN_SECRET) };
  }

  return { app, db, providerPayments, registerMember, ipn };
}

describe('Deposit Payment Flows (failed / success / normal settlement)', () => {
  it('handles a failed deposit: no credit, status failed, error notification', async () => {
    const { app, db, registerMember, ipn } = createHarness();
    await registerMember('tok_u', 'u1', 'alice');

    const created = await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_u')
      .set('X-Idempotency-Key', 'failed-deposit')
      .send({ amountUsd: 20, currency: 'usdttrc20', network: 'TRC20' })
      .expect(201);
    const payment: PaymentDoc = created.body.payment;
    expect(payment.requestedAmountCents).toBe(2000);
    expect(payment.paymentStatus).toBe('waiting');

    const { payload, sig } = ipn(payment, 'failed', 0);
    const res = await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', sig)
      .send(payload)
      .expect(200);
    expect(res.body.outcome).toBe('processed');

    const after = (await db.getDoc<PaymentDoc>('payments', payment.paymentId))!;
    expect(after.paymentStatus).toBe('failed');
    expect(after.credited).toBe(false);
    expect(after.creditedLedgerTxId).toBeNull();

    const wallet = (await db.getDoc<WalletDoc>('wallets', 'u1'))!;
    expect(wallet.fundedBalanceCents).toBe(0);
    expect(wallet.totalDepositsCents).toBe(0);
    const ledger = await db.listAll('ledger');
    expect(ledger.length).toBe(0);

    const notifications = await db.listAll<NotificationDoc>('notifications');
    expect(notifications.some((n) => n.data.title === 'Deposit failed')).toBe(true);
  });

  it('follows the normal deposit flow: waiting -> confirming -> finished, crediting Funded Balance once', async () => {
    const { app, db, registerMember, ipn } = createHarness();
    await registerMember('tok_u', 'u1', 'alice');

    const created = await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_u')
      .set('X-Idempotency-Key', 'normal-deposit')
      .send({ amountUsd: 40, currency: 'usdttrc20', network: 'TRC20' })
      .expect(201);
    const payment: PaymentDoc = created.body.payment;
    expect(payment.requestedAmountCents).toBe(4000);
    expect(payment.providerPaymentId).toBeTruthy();
    expect(payment.payAddress).toBe('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb');

    // Non-multiple of $20 is rejected (prevents unusable remainders)
    await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_u')
      .set('X-Idempotency-Key', 'bad-22')
      .send({ amountUsd: 22, currency: 'usdttrc20', network: 'TRC20' })
      .expect(400);

    // Idempotent create: same key returns the same payment, no duplicate
    const replay = await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_u')
      .set('X-Idempotency-Key', 'normal-deposit')
      .send({ amountUsd: 40, currency: 'usdttrc20', network: 'TRC20' })
      .expect(201);
    expect(replay.body.payment.paymentId).toBe(payment.paymentId);

    // Confirming does NOT credit
    const confirming = ipn(payment, 'confirming', Number(payment.expectedAmountCrypto));
    await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', confirming.sig)
      .send(confirming.payload)
      .expect(200);
    expect((await db.getDoc<WalletDoc>('wallets', 'u1'))?.fundedBalanceCents).toBe(0);

    // Finished credits Funded Balance ($40)
    const finished = ipn(payment, 'finished', Number(payment.expectedAmountCrypto), '0xsettlement123');
    const done = await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', finished.sig)
      .send(finished.payload)
      .expect(200);
    expect(done.body.outcome).toBe('processed');

    const creditedWallet = (await db.getDoc<WalletDoc>('wallets', 'u1'))!;
    expect(creditedWallet.fundedBalanceCents).toBe(4000);
    expect(creditedWallet.totalDepositsCents).toBe(4000);
    expect(creditedWallet.availableBalanceCents).toBe(0); // Not withdrawable until activation/earnings
    expect(creditedWallet.totalInvestedCents).toBe(0);

    // Duplicate finished IPN must NOT double-credit
    const dup = await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', finished.sig)
      .send(finished.payload)
      .expect(200);
    expect(dup.body.outcome).toBe('duplicate');
    expect((await db.getDoc<WalletDoc>('wallets', 'u1'))?.fundedBalanceCents).toBe(4000);
    const ledger = await db.listAll('ledger');
    expect(ledger.length).toBe(1);

    const notifications = await db.listAll<NotificationDoc>('notifications');
    expect(notifications.some((n) => n.data.title === 'Deposit confirmed & credited')).toBe(true);
  });

  it('completes the normal flow through activation: $20 invested, $20 left in Funded Balance', async () => {
    const { app, db, registerMember, ipn } = createHarness();
    await registerMember('tok_u', 'u1', 'alice');

    const created = await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_u')
      .send({ amountUsd: 40, currency: 'usdttrc20', network: 'TRC20' })
      .expect(201);
    const payment: PaymentDoc = created.body.payment;
    const settled = ipn(payment, 'finished', Number(payment.expectedAmountCrypto), '0xactivate123');
    await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', settled.sig)
      .send(settled.payload)
      .expect(200);

    // Before activation, withdrawal is blocked
    await request(app)
      .post('/api/withdrawals')
      .set('Authorization', 'Bearer tok_u')
      .send({
        amountUsd: 20,
        currency: 'usdttrc20',
        network: 'TRC20',
        destinationAddress: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
        confirmedByUser: true,
      })
      .expect(403);

    // Activate consumes exactly $20 from funded balance
    const activated = await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_u')
      .expect(200);
    expect(activated.body.accountStatus).toBe('active');
    expect(activated.body.investedCents).toBe(2000);
    expect(activated.body.fundedBalanceCents).toBe(2000);

    const wallet = (await db.getDoc<WalletDoc>('wallets', 'u1'))!;
    expect(wallet.totalInvestedCents).toBe(2000);
    expect(wallet.fundedBalanceCents).toBe(2000);
    expect(wallet.totalDepositsCents).toBe(4000);
    expect((await db.getDoc<UserDoc>('users', 'u1'))?.accountStatus).toBe('active');
  });

  it('claws back commissions and investment if a deposit is refunded after activation', async () => {
    const { app, db, registerMember, ipn } = createHarness();
    await registerMember('tok_sponsor', 's1', 'sponsor');
    await registerMember('tok_ref', 'r1', 'referred', 'inactive', 'sponsor');
    await db.updateDoc('users', 's1', { accountStatus: 'active' });
    await db.updateDoc('users', 'r1', { sponsorId: 's1' });

    const created = await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_ref')
      .send({ amountUsd: 20, currency: 'usdttrc20', network: 'TRC20' })
      .expect(201);
    const payment: PaymentDoc = created.body.payment;
    const finished = ipn(payment, 'finished', Number(payment.expectedAmountCrypto), '0xtx123');
    await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', finished.sig)
      .send(finished.payload)
      .expect(200);

    await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_ref')
      .expect(200);
    expect((await db.getDoc<WalletDoc>('wallets', 's1'))?.availableBalanceCents).toBe(400);

    // Provider refunds the deposit after activation
    const refunded = ipn(payment, 'refunded', 0);
    const res = await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', refunded.sig)
      .send(refunded.payload)
      .expect(200);
    expect(res.body.outcome).toBe('processed');

    expect((await db.getDoc<WalletDoc>('wallets', 's1'))?.availableBalanceCents).toBe(0);
    const member = (await db.getDoc<WalletDoc>('wallets', 'r1'))!;
    expect(member.totalInvestedCents).toBe(0);
    expect((await db.getDoc<UserDoc>('users', 'r1'))?.accountStatus).toBe('inactive');
    const fin = (await db.getDoc<{ netRevenueCents: number; reserveCents: number }>('companyFinance', 'autoPool')) ?? {
      netRevenueCents: 0, reserveCents: 0,
    };
    expect(fin.netRevenueCents).toBe(0);
    expect(fin.reserveCents).toBe(0);

    // Duplicate refund IPN is ignored (no double reversal)
    const dup = await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', refunded.sig)
      .send(refunded.payload)
      .expect(200);
    expect(dup.body.outcome).toBe('duplicate');
  });
});
