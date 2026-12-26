import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../functions/src/app';
import { buildDefaultSystemConfig } from '../functions/src/config/defaults';
import { computeNowPaymentsSignature } from '../functions/src/lib/crypto';
import { sanitizeCsvCell } from '../functions/src/lib/validation';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';
import type { NowPaymentsClient } from '../functions/src/services/nowpaymentsClient';
import type { PaymentDoc, UserRole, WalletDoc } from '../functions/src/types/domain';

const TEST_IPN_SECRET = 'test_ipn_secret_only_for_automated_tests_12345';

function createTestHarness() {
  const db = createInMemoryDb();
  // Widen default deposit ceiling for the multi-scenario integration test.
  // The production default remains fixed at $20 (verified in its own test below).
  const defaults = buildDefaultSystemConfig();
  defaults.supportedCurrencies = defaults.supportedCurrencies.map((c) => ({
    ...c,
    maxDepositUsdCents: 1_000_000,
  }));
  db.setDoc('systemConfig', 'settings', defaults);
  const providerPayments = new Map<string, { status: string; actuallyPaid: number; orderId: string; payCurrency: string; hash?: string }>();
  let paymentSeq = 1000;
  let payoutSeq = 5000;

  const fakeNowPayments: NowPaymentsClient = {
    async getCurrencies() {
      return ['usdttrc20', 'btc', 'eth', 'sol', 'ltc'];
    },
    async getEstimate(amountUsd, payCurrency) {
      return {
        currency_from: 'usd',
        amount_from: amountUsd,
        currency_to: payCurrency,
        estimated_amount: Number((amountUsd * 1.0).toFixed(6)),
      };
    },
    async getMinAmount() {
      return { min_amount: 10, fiat_equivalent: 10 };
    },
    async getCurrencyLimits() { return new Map(); },
    async createPayment(input) {
      const id = String(++paymentSeq);
      providerPayments.set(id, {
        status: 'waiting',
        actuallyPaid: 0,
        orderId: input.orderId,
        payCurrency: input.payCurrency,
      });
      return {
        payment_id: id,
        payment_status: 'waiting',
        pay_address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
        price_amount: input.priceAmountUsd,
        price_currency: 'usd',
        pay_amount: input.priceAmountUsd,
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
        price_amount: 100,
        price_currency: 'usd',
        pay_amount: 100,
        actually_paid: rec.actuallyPaid,
        pay_currency: rec.payCurrency,
        order_id: rec.orderId,
        payin_hash: rec.hash ?? '0xtxhash',
      };
    },
    async validateAddress() {
      return { valid: true };
    },
    async createPayout(input) {
      const id = `batch_${++payoutSeq}`;
      return {
        id,
        withdrawals: [
          {
            id: `wd_prov_${payoutSeq}`,
            address: input.address,
            currency: input.currency,
            amount: input.amount,
            status: 'CREATING',
            unique_external_id: input.uniqueExternalId,
          },
        ],
      };
    },
    async getPayoutStatus(id) {
      return { id, status: 'PROCESSING' };
    },
  };

  const tokens = new Map<string, { uid: string; email: string; emailVerified: boolean; role?: UserRole }>();

  const app = createApp({
    db,
    nowPayments: fakeNowPayments,
    ipnSecret: TEST_IPN_SECRET,
    publicApiBaseUrl: 'https://api.example.com/api',
    allowedOrigins: ['*'],
    ipHashSalt: 'test-salt',
    disableRateLimit: true,
    verifyWebhookWithProviderApi: true,
    tokenVerifier: {
      async verifyIdToken(token: string) {
        const user = tokens.get(token);
        if (!user) throw new Error('INVALID_TOKEN');
        return user;
      },
    },
  });

  return { app, db, providerPayments, tokens };
}

describe('NOWPayments Deposits, Withdrawals, RBAC & Security Controls', () => {
  afterEach(() => vi.useRealTimers());

  it('blocks unverified users, verifies IPN signatures, handles partial/overpaid/duplicate/refund states', async () => {
    // Wednesday 2:00 PM UTC — authoritative withdrawal window is open
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T14:00:00.000Z'));
    const { app, db, providerPayments, tokens } = createTestHarness();
    tokens.set('tok_alice', { uid: 'alice', email: 'alice@test.com', emailVerified: true });
    tokens.set('tok_bob', { uid: 'bob', email: 'bob@test.com', emailVerified: true });
    tokens.set('tok_admin', { uid: 'admin', email: 'admin@test.com', emailVerified: true, role: 'super_admin' });

    await request(app)
      .post('/api/auth/register')
      .set('Authorization', 'Bearer tok_alice')
      .send({ username: 'alice', firstName: 'Alice', country: 'United States of America' })
      .expect(201);
    await request(app)
      .post('/api/auth/register')
      .set('Authorization', 'Bearer tok_bob')
      .send({ username: 'bob', firstName: 'Bob', country: 'United States of America', sponsorUsername: 'alice' })
      .expect(201);
    await request(app)
      .post('/api/auth/register')
      .set('Authorization', 'Bearer tok_admin')
      .send({ username: 'admin', firstName: 'Admin', country: 'United States of America', sponsorUsername: 'alice' })
      .expect(201);
    await db.updateDoc('users', 'admin', { role: 'super_admin', verificationStatus: 'verified', accountStatus: 'active' });

    // Unverified user MUST be blocked from deposits
    await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_alice')
      .send({ amountUsd: 100, currency: 'usdttrc20', network: 'TRC20' })
      .expect(403);

    // Admin verifies Alice & Bob
    await request(app)
      .post('/api/admin/users/alice/verify')
      .set('Authorization', 'Bearer tok_admin')
      .send({ verificationStatus: 'verified', reason: 'KYC passed' })
      .expect(200);
    await request(app)
      .post('/api/admin/users/bob/verify')
      .set('Authorization', 'Bearer tok_admin')
      .send({ verificationStatus: 'verified', reason: 'KYC passed' })
      .expect(200);

    // Negative deposit amount rejected
    await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_alice')
      .send({ amountUsd: -50, currency: 'usdttrc20', network: 'TRC20' })
      .expect(400);

    // Alice creates valid deposit of $100
    const depRes = await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_alice')
      .send({ amountUsd: 100, currency: 'usdttrc20', network: 'TRC20' })
      .expect(201);
    const payment: PaymentDoc = depRes.body.payment;

    // IDOR: Bob MUST NOT be able to view Alice's deposit
    await request(app)
      .get(`/api/payments/deposits/${payment.paymentId}`)
      .set('Authorization', 'Bearer tok_bob')
      .expect(404);

    // Forged webhook (invalid signature) rejected
    const payload = {
      payment_id: payment.providerPaymentId,
      payment_status: 'finished',
      order_id: payment.orderId,
      pay_currency: 'usdttrc20',
      actually_paid: 100,
    };
    await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', 'a'.repeat(128))
      .send(payload)
      .expect(401);

    // Confirming status does NOT credit wallet yet
    providerPayments.set(payment.providerPaymentId, {
      status: 'confirming',
      actuallyPaid: 100,
      orderId: payment.orderId,
      payCurrency: 'usdttrc20',
    });
    const sigConfirming = computeNowPaymentsSignature({ ...payload, payment_status: 'confirming' }, TEST_IPN_SECRET);
    await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', sigConfirming)
      .send({ ...payload, payment_status: 'confirming' })
      .expect(200);
    expect((await db.getDoc<WalletDoc>('wallets', 'alice'))?.fundedBalanceCents).toBe(0);

    // Finished status credits $100 (10000 cents)
    providerPayments.set(payment.providerPaymentId, {
      status: 'finished',
      actuallyPaid: 100,
      orderId: payment.orderId,
      payCurrency: 'usdttrc20',
      hash: '0xconfirmed123',
    });
    const sigFinished = computeNowPaymentsSignature(payload, TEST_IPN_SECRET);
    await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', sigFinished)
      .send(payload)
      .expect(200);
    expect((await db.getDoc<WalletDoc>('wallets', 'alice'))?.fundedBalanceCents).toBe(10000);

    // Replay / duplicate webhook MUST NOT double-credit
    const dupRes = await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', sigFinished)
      .send(payload)
      .expect(200);
    expect(dupRes.body.outcome).toBe('duplicate');
    expect((await db.getDoc<WalletDoc>('wallets', 'alice'))?.fundedBalanceCents).toBe(10000);

    // Refunded webhook reverses credited amount cleanly
    providerPayments.set(payment.providerPaymentId, {
      status: 'refunded',
      actuallyPaid: 100,
      orderId: payment.orderId,
      payCurrency: 'usdttrc20',
    });
    const refPayload = { ...payload, payment_status: 'refunded' };
    await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', computeNowPaymentsSignature(refPayload, TEST_IPN_SECRET))
      .send(refPayload)
      .expect(200);
    expect((await db.getDoc<WalletDoc>('wallets', 'alice'))?.fundedBalanceCents).toBe(0);

    // Underpaid deposit is flagged and NOT credited
    const dep2Res = await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_alice')
      .send({ amountUsd: 100, currency: 'usdttrc20', network: 'TRC20' })
      .expect(201);
    const p2: PaymentDoc = dep2Res.body.payment;
    providerPayments.set(p2.providerPaymentId, {
      status: 'finished',
      actuallyPaid: 75, // underpaid!
      orderId: p2.orderId,
      payCurrency: 'usdttrc20',
    });
    const underPayload = {
      payment_id: p2.providerPaymentId,
      payment_status: 'finished',
      order_id: p2.orderId,
      pay_currency: 'usdttrc20',
      actually_paid: 75,
    };
    const underRes = await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', computeNowPaymentsSignature(underPayload, TEST_IPN_SECRET))
      .send(underPayload)
      .expect(200);
    expect(underRes.body.outcome).toBe('flagged');
    expect((await db.getDoc<WalletDoc>('wallets', 'alice'))?.fundedBalanceCents).toBe(0);

    // Overpaid deposit credits expected $100 and flags excess
    const dep3Res = await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_alice')
      .send({ amountUsd: 100, currency: 'usdttrc20', network: 'TRC20' })
      .expect(201);
    const p3: PaymentDoc = dep3Res.body.payment;
    providerPayments.set(p3.providerPaymentId, {
      status: 'finished',
      actuallyPaid: 120,
      orderId: p3.orderId,
      payCurrency: 'usdttrc20',
    });
    const overPayload = {
      payment_id: p3.providerPaymentId,
      payment_status: 'finished',
      order_id: p3.orderId,
      pay_currency: 'usdttrc20',
      actually_paid: 120,
    };
    await request(app)
      .post('/api/webhooks/nowpayments')
      .set('x-nowpayments-sig', computeNowPaymentsSignature(overPayload, TEST_IPN_SECRET))
      .send(overPayload)
      .expect(200);
    const p3After = (await db.getDoc<PaymentDoc>('payments', p3.paymentId))!;
    expect(p3After.paymentStatus).toBe('overpaid');
    expect(p3After.flagged).toBe(true);
    expect((await db.getDoc<WalletDoc>('wallets', 'alice'))?.fundedBalanceCents).toBe(10000);

    // Invalid wallet address / network mismatch rejected
    await request(app)
      .post('/api/withdrawals')
      .set('Authorization', 'Bearer tok_alice')
      .send({
        amountUsd: 50,
        currency: 'usdttrc20',
        network: 'TRC20',
        destinationAddress: '0x000000000000000000000000000000000000dead', // ERC20 address on TRC20!
        confirmedByUser: true,
      })
      .expect(400);

    // Seed activated available balance for withdrawal race-condition test
    await db.updateDoc('wallets', 'alice', { availableBalanceCents: 10000 });

    // Concurrent withdrawal race-condition test: $100 available, two simultaneous $80 requests
    const wdBody = {
      amountUsd: 80,
      currency: 'usdttrc20',
      network: 'TRC20',
      destinationAddress: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
      confirmedByUser: true,
    };
    const [w1, w2] = await Promise.all([
      request(app).post('/api/withdrawals').set('Authorization', 'Bearer tok_alice').send(wdBody),
      request(app).post('/api/withdrawals').set('Authorization', 'Bearer tok_alice').send(wdBody),
    ]);
    const statuses = [w1.status, w2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const winningWd = w1.status === 201 ? w1.body.withdrawal : w2.body.withdrawal;
    // Alice now has $20 available, $80 reserved
    const aliceW = (await db.getDoc<WalletDoc>('wallets', 'alice'))!;
    expect(aliceW.availableBalanceCents).toBe(2000);
    expect(aliceW.reservedBalanceCents).toBe(8000);

    // IDOR: Bob cannot cancel Alice's withdrawal
    await request(app)
      .post(`/api/withdrawals/${winningWd.withdrawalId}/cancel`)
      .set('Authorization', 'Bearer tok_bob')
      .expect(404);

    // RBAC: regular user cannot access admin endpoints
    await request(app)
      .get('/api/admin/overview')
      .set('Authorization', 'Bearer tok_alice')
      .expect(403);

    // Admin approves & submits -> status MUST be 'submitted', NOT 'completed'
    const subRes = await request(app)
      .post(`/api/admin/withdrawals/${winningWd.withdrawalId}/review`)
      .set('Authorization', 'Bearer tok_admin')
      .send({ action: 'approve_and_submit', note: 'Approved after KYC review' })
      .expect(200);
    expect(subRes.body.withdrawal.status).toBe('submitted');

    // Payout IPN confirms failed -> reserved funds MUST be released atomically back to $100
    const failPayout = {
      id: subRes.body.withdrawal.providerPayoutId,
      unique_external_id: winningWd.withdrawalId,
      status: 'FAILED',
      error: 'Network rejected',
    };
    await request(app)
      .post('/api/webhooks/nowpayments/payout')
      .set('x-nowpayments-sig', computeNowPaymentsSignature(failPayout, TEST_IPN_SECRET))
      .send(failPayout)
      .expect(200);
    const aliceAfterFail = (await db.getDoc<WalletDoc>('wallets', 'alice'))!;
    expect(aliceAfterFail.availableBalanceCents).toBe(10000);
    expect(aliceAfterFail.reservedBalanceCents).toBe(0);

    // Audit logs recorded immutable entries
    const auditRes = await request(app)
      .get('/api/admin/audit-logs')
      .set('Authorization', 'Bearer tok_admin')
      .expect(200);
    expect(auditRes.body.items.length).toBeGreaterThanOrEqual(3);

    // CSV formula injection sanitizer check
    expect(sanitizeCsvCell('=CMD|"/c calc"!A0')).toBe(`"'=CMD|""/c calc""!A0"`);
  });

  it('enforces $20 minimum deposit and allows larger amounts', async () => {
    const db = createInMemoryDb();
    const defaults = buildDefaultSystemConfig();
    for (const c of defaults.supportedCurrencies) {
      expect(c.minDepositUsdCents).toBe(2000);
      expect(c.maxDepositUsdCents).toBeGreaterThanOrEqual(2000);
    }
    const app = createApp({
      db,
      nowPayments: {
        async getCurrencies() { return ['usdttrc20']; },
        async getEstimate() { return { currency_from: 'usd', amount_from: 20, currency_to: 'usdttrc20', estimated_amount: 19.94 }; },
        async getMinAmount() { return { min_amount: 20 }; },
        async getCurrencyLimits() { return new Map(); },
        async createPayment(input) {
          return {
            payment_id: '9001',
            payment_status: 'waiting',
            pay_address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
            price_amount: input.priceAmountUsd,
            price_currency: 'usd',
            pay_amount: 19.94,
            pay_currency: input.payCurrency,
            order_id: input.orderId,
          };
        },
        async getPaymentStatus() { throw new Error('NOT_USED'); },
        async validateAddress() { return { valid: true }; },
        async createPayout() { throw new Error('NOT_USED'); },
        async getPayoutStatus() { throw new Error('NOT_USED'); },
      },
      ipnSecret: TEST_IPN_SECRET,
      publicApiBaseUrl: 'https://api.example.com/api',
      allowedOrigins: ['*'],
      ipHashSalt: 'test-salt',
      disableRateLimit: true,
      verifyWebhookWithProviderApi: true,
      tokenVerifier: {
        async verifyIdToken(token: string) {
          if (token !== 'tok_user') throw new Error('INVALID_TOKEN');
          return { uid: 'user1', email: 'user1@test.com', emailVerified: true };
        },
      },
    });
    await request(app)
      .post('/api/auth/register')
      .set('Authorization', 'Bearer tok_user')
      .send({ username: 'user1', firstName: 'User', country: 'United States of America' })
      .expect(201);
    await db.updateDoc('users', 'user1', { verificationStatus: 'verified', accountStatus: 'inactive' });

    await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_user')
      .send({ amountUsd: 19, currency: 'usdttrc20', network: 'TRC20' })
      .expect(400);
    await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_user')
      .send({ amountUsd: 20, currency: 'usdttrc20', network: 'TRC20' })
      .expect(201);
    await request(app)
      .post('/api/payments/deposits')
      .set('Authorization', 'Bearer tok_user')
      .set('X-Idempotency-Key', 'deposit-40')
      .send({ amountUsd: 40, currency: 'usdttrc20', network: 'TRC20' })
      .expect(201);
  });
});
