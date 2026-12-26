import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../functions/src/app';
import { buildDefaultSystemConfig } from '../functions/src/config/defaults';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';
import type { UserDoc, WalletDoc } from '../functions/src/types/domain';

function createHarness() {
  const db = createInMemoryDb();
  const tokens = new Map<string, { uid: string; email: string; emailVerified: boolean }>();
  const app = createApp({
    db,
    nowPayments: {
      async getCurrencies() { return ['usdttrc20']; },
      async getEstimate() { return { currency_from: 'usd', amount_from: 20, currency_to: 'usdttrc20', estimated_amount: 19.94 }; },
      async getMinAmount() { return { min_amount: 20 }; },
        async getCurrencyLimits() { return new Map(); },
      async createPayment() { throw new Error('NOT_USED'); },
      async getPaymentStatus() { throw new Error('NOT_USED'); },
      async validateAddress() { return { valid: true }; },
      async createPayout() { throw new Error('NOT_USED'); },
      async getPayoutStatus() { throw new Error('NOT_USED'); },
    },
    ipnSecret: 'test-secret',
    publicApiBaseUrl: 'https://api.example.com/api',
    allowedOrigins: ['*'],
    ipHashSalt: 'test-salt',
    disableRateLimit: true,
    tokenVerifier: {
      async verifyIdToken(token: string) {
        const u = tokens.get(token);
        if (!u) throw new Error('INVALID_TOKEN');
        return u;
      },
    },
  });
  return { app, db, tokens };
}

async function seedUser(
  db: ReturnType<typeof createInMemoryDb>,
  uid: string,
  username: string,
  status: UserDoc['accountStatus'],
  fundedCents: number
) {
  await db.runTransaction(async (tx) => {
    tx.set({ collection: 'users', id: uid }, {
      uid,
      email: `${username}@test.com`,
      username,
      displayName: username,
      firstName: username,
      country: 'United States of America',
      referralCode: 'CODE1234',
      sponsorId: null,
      placementParentId: null,
      placementSide: null,
      matrixLevel: null,
      matrixSequence: null,
      role: 'user',
      accountStatus: status,
      verificationStatus: 'unverified',
      emailVerified: true,
      notificationPrefs: { deposits: true, withdrawals: true, rewards: true, security: true, emailEnabled: false },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as UserDoc);
    tx.set({ collection: 'wallets', id: uid }, {
      uid,
      baseCurrency: 'USD',
      availableBalanceCents: 0,
      reservedBalanceCents: 0,
      fundedBalanceCents: fundedCents,
      depositFundedCents: fundedCents,
      bonusFundedCents: 0,
      pendingRewardsCents: 0,
      totalDepositsCents: fundedCents,
      totalInvestedCents: 0,
      totalWithdrawalsCents: 0,
      totalRewardsEarnedCents: 0,
      balancesByCurrency: {},
      updatedAt: new Date().toISOString(),
    } as WalletDoc);
  });
}

describe('Account Activation & Funded Balance Transfers', () => {
  it(' activates with exactly $20, leaves extra in funded balance, and supports <=$20 internal transfers', async () => {
    const { app, db, tokens } = createHarness();
    tokens.set('tok_a', { uid: 'a', email: 'a@test.com', emailVerified: true });
    tokens.set('tok_b', { uid: 'b', email: 'b@test.com', emailVerified: true });
    await seedUser(db, 'a', 'alice', 'inactive', 10000); // $100 deposited
    await seedUser(db, 'b', 'bob', 'inactive', 0);

    // Cannot transfer less than $20 or non-multiples of $20
    await request(app)
      .post('/api/transfers')
      .set('Authorization', 'Bearer tok_a')
      .send({ recipientUsername: 'bob', amountUsd: 19 })
      .expect(400);
    await request(app)
      .post('/api/transfers')
      .set('Authorization', 'Bearer tok_a')
      .send({ recipientUsername: 'bob', amountUsd: 22 })
      .expect(400);

    // Activate Alice: consumes $20, leaves $80 in funded balance, $20 invested
    const act = await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_a')
      .expect(200);
    expect(act.body.accountStatus).toBe('active');
    expect(act.body.fundedBalanceCents).toBe(8000);
    expect(act.body.investedCents).toBe(2000);
    expect((await db.getDoc<UserDoc>('users', 'a'))?.accountStatus).toBe('active');

    // Idempotent activation cannot consume another $20
    await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_a')
      .expect(200);
    expect((await db.getDoc<WalletDoc>('wallets', 'a'))?.fundedBalanceCents).toBe(8000);

    // Transfer $40 (from $20 upwards, no upper cap) to inactive Bob
    await request(app)
      .post('/api/transfers')
      .set('Authorization', 'Bearer tok_a')
      .set('X-Idempotency-Key', 'transfer-bob-40')
      .send({ recipientUsername: 'bob', amountUsd: 40 })
      .expect(201);
    expect((await db.getDoc<WalletDoc>('wallets', 'a'))?.fundedBalanceCents).toBe(4000);
    expect((await db.getDoc<WalletDoc>('wallets', 'b'))?.fundedBalanceCents).toBe(4000);

    // Bob activates with $20; remaining $20 stays in his funded balance
    const bobAct = await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_b')
      .expect(200);
    expect(bobAct.body.fundedBalanceCents).toBe(2000);
    expect(bobAct.body.investedCents).toBe(2000);
    expect((await db.getDoc<UserDoc>('users', 'b'))?.accountStatus).toBe('active');

    // Ledger journals balanced
    const entries = await db.listAll<{ totalDebitCents: number; totalCreditCents: number }>('ledgerEntries');
    expect(entries.length).toBeGreaterThanOrEqual(3);
    for (const e of entries) {
      expect(e.data.totalDebitCents).toBe(e.data.totalCreditCents);
    }
  });

  it('awards sponsor referral count and points only after the referred member activates', async () => {
    const { app, db, tokens } = createHarness();
    tokens.set('tok_sponsor', { uid: 'sponsor', email: 'sponsor@test.com', emailVerified: true });
    tokens.set('tok_referee', { uid: 'referee', email: 'referee@test.com', emailVerified: true });
    await seedUser(db, 'sponsor', 'sponsor', 'active', 0);
    await seedUser(db, 'referee', 'referee', 'inactive', 2000);
    db.setDoc('referrals', 'ref1', {
      referralId: 'ref1',
      sponsorId: 'sponsor',
      referredUserId: 'referee',
      referredUsername: 'referee',
      referralCode: 'SPON0001',
      attributionStatus: 'attributed',
      flagReasons: [],
      registrationSource: 'referral_link',
      ipHash: 'hash',
      userAgent: 'test',
      createdAt: new Date().toISOString(),
    });

    const before = await request(app)
      .get('/api/me/dashboard')
      .set('Authorization', 'Bearer tok_sponsor')
      .expect(200);
    expect(before.body.referralCount).toBe(0);
    const summaryBefore = await request(app)
      .get('/api/referrals/summary')
      .set('Authorization', 'Bearer tok_sponsor')
      .expect(200);
    expect(summaryBefore.body.totalReferrals).toBe(0);

    await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_referee')
      .expect(200);

    const after = await request(app)
      .get('/api/me/dashboard')
      .set('Authorization', 'Bearer tok_sponsor')
      .expect(200);
    expect(after.body.referralCount).toBe(1);
    const summaryAfter = await request(app)
      .get('/api/referrals/summary')
      .set('Authorization', 'Bearer tok_sponsor')
      .expect(200);
    expect(summaryAfter.body.totalReferrals).toBe(1);
    expect(summaryAfter.body.items.length).toBe(1);

    const notifs = await db.listAll<{ uid: string; title: string }>('notifications');
    expect(notifs.some((n) => n.data.uid === 'sponsor' && n.data.title.includes('+10 points'))).toBe(true);
  });

  it('does not place an inactive user in the matrix until they activate', async () => {
    const { app, db, tokens } = createHarness();
    const defaults = buildDefaultSystemConfig();
    defaults.requireAccountVerificationForFinance = false;
    db.setDoc('systemConfig', 'settings', defaults);
    tokens.set('tok_u', { uid: 'u1', email: 'u1@test.com', emailVerified: true });
    tokens.set('tok_admin', { uid: 'admin', email: 'admin@test.com', emailVerified: true, role: 'super_admin' });
    await seedUser(db, 'u1', 'alice', 'inactive', 2000);
    await seedUser(db, 'admin', 'adminuser', 'active', 0);
    await db.updateDoc('users', 'admin', { role: 'super_admin' });

    // Matrix endpoints are strictly admin-only; regular users see nothing.
    await request(app)
      .get('/api/matrix/position')
      .set('Authorization', 'Bearer tok_u')
      .expect(403);
    await request(app)
      .get('/api/matrix/tree')
      .set('Authorization', 'Bearer tok_u')
      .expect(403);

    const before = await request(app)
      .get('/api/matrix/position')
      .set('Authorization', 'Bearer tok_admin')
      .expect(200);
    expect(before.body.placed).toBe(false);

    // Inactive member is not in the matrix yet (admin tree cannot find them)
    await request(app)
      .get('/api/matrix/tree?rootUid=u1')
      .set('Authorization', 'Bearer tok_admin')
      .expect(200)
      .expect((r) => expect(r.body.tree).toBeNull());

    await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_u')
      .expect(200);

    // Activation places the member automatically; admin can now see them in the tree
    const after = await request(app)
      .get('/api/matrix/tree?rootUid=u1')
      .set('Authorization', 'Bearer tok_admin')
      .expect(200);
    expect(after.body.tree?.node?.uid ?? after.body.tree?.uid).toBe('u1');
  });
});
