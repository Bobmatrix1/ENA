import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../functions/src/app';
import { buildDefaultSystemConfig } from '../functions/src/config/defaults';
import { activationCommissionCents } from '../functions/src/config/commissions';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';
import type { NotificationDoc, UserDoc, UserRole, WalletDoc } from '../functions/src/types/domain';

function makeHarness() {
  const db = createInMemoryDb();
  const config = buildDefaultSystemConfig();
  config.requireAccountVerificationForFinance = false;
  db.setDoc('systemConfig', 'settings', config);
  const tokens = new Map<string, { uid: string; email: string; emailVerified: boolean; role?: UserRole }>();

  const app = createApp({
    db,
    nowPayments: {
      async getCurrencies() { return ['usdttrc20']; },
      async getCurrencyLimits() {
        return new Map([['usdttrc20', { minUsd: 10, maxUsd: 500 }]]);
      },
      async getEstimate() { return { currency_from: 'usd', amount_from: 20, currency_to: 'usdttrc20', estimated_amount: 19.94 }; },
      async getMinAmount() { return { min_amount: 20 }; },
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

  async function seedUser(uid: string, username: string, sponsorId: string | null, funded = 0) {
    tokens.set(`tok_${username}`, { uid, email: `${username}@test.com`, emailVerified: true });
    await db.setDoc('users', uid, {
      uid,
      email: `${username}@test.com`,
      username,
      displayName: username,
      firstName: username,
      country: 'United States of America',
      referralCode: 'CODE1234',
      sponsorId,
      placementParentId: null,
      placementSide: null,
      matrixLevel: null,
      matrixSequence: null,
      role: 'user',
      accountStatus: 'inactive',
      verificationStatus: 'unverified',
      emailVerified: true,
      notificationPrefs: { deposits: true, withdrawals: true, rewards: true, security: true, emailEnabled: false },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as UserDoc);
    await db.setDoc('wallets', uid, {
      uid,
      baseCurrency: 'USD',
      availableBalanceCents: 0,
      reservedBalanceCents: 0,
      fundedBalanceCents: funded,
      depositFundedCents: funded,
      bonusFundedCents: 0,
      pendingRewardsCents: 0,
      totalDepositsCents: 0,
      totalInvestedCents: 0,
      totalWithdrawalsCents: 0,
      totalRewardsEarnedCents: 0,
      balancesByCurrency: {},
      updatedAt: new Date().toISOString(),
    } as WalletDoc);
  }
  return { app, db, tokens, seedUser };
}

describe('Indirect Referral Commissions (10 generations)', () => {
  afterEach(() => vi.useRealTimers());

  it('pays $4 to direct sponsor, halving from $1 to level 10, nothing at level 11', async () => {
    expect(activationCommissionCents(1)).toBe(400);
    expect(activationCommissionCents(2)).toBe(100);
    expect(activationCommissionCents(3)).toBe(50);
    expect(activationCommissionCents(10)).toBe(1);
    expect(activationCommissionCents(11)).toBe(0);

    const { app, db, seedUser } = makeHarness();
    // Chain u1 -> u2 -> ... -> u12 (u1 is 11 generations above u12)
    for (let i = 1; i <= 12; i++) {
      await seedUser(`u${i}`, `member${i}`, i === 1 ? null : `u${i - 1}`, i === 12 ? 2000 : 0);
    }

    await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_member12')
      .expect(200);

    // Level 1 = u11 ($4), Level 2 = u10 ($1), halving down to u2 (level 10); u1 gets nothing
    const expected = new Map<string, number>();
    for (let level = 1; level <= 10; level++) {
      const cents = activationCommissionCents(level);
      if (cents > 0) expected.set(`u${12 - level}`, cents);
    }
    for (let i = 1; i <= 11; i++) {
      const w = (await db.getDoc<WalletDoc>('wallets', `u${i}`))!;
      expect(w.availableBalanceCents).toBe(expected.get(`u${i}`) ?? 0);
    }
    expect((await db.getDoc<WalletDoc>('wallets', 'u12'))?.totalInvestedCents).toBe(2000);

    // Journal invariant: every journal balanced
    const journals = await db.listAll<{ totalDebitCents: number; totalCreditCents: number }>('ledgerEntries');
    for (const j of journals) expect(j.data.totalDebitCents).toBe(j.data.totalCreditCents);

    // Commission notifications sent
    const notifs = await db.listAll<NotificationDoc>('notifications');
    expect(notifs.filter((n) => n.data.title === 'Referral commission earned').length).toBe([...expected.values()].length);
  });
});

describe('Withdrawal Rules ($10 min, provider max, Sun/Wed/Fri 8-18 UTC)', () => {
  afterEach(() => vi.useRealTimers());

  const wdBody = {
    amountUsd: 10,
    currency: 'usdttrc20',
    network: 'TRC20',
    destinationAddress: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
    confirmedByUser: true,
  };

  it('enforces window days/hours, $10 minimum, and provider maximum', async () => {
    const { app, db, tokens, seedUser } = makeHarness();
    tokens.set('tok_admin', { uid: 'admin', email: 'admin@test.com', emailVerified: true, role: 'super_admin' });
    await seedUser('u1', 'alice', null, 0);
    await db.updateDoc('users', 'u1', { accountStatus: 'active' });
    await db.setDoc('users', 'admin', {
      uid: 'admin', email: 'admin@test.com', username: 'admin', displayName: 'admin',
      firstName: 'Admin', country: 'United States of America', referralCode: 'ADM12345',
      sponsorId: null, placementParentId: null, placementSide: null, matrixLevel: null, matrixSequence: null,
      role: 'super_admin', accountStatus: 'active', verificationStatus: 'unverified', emailVerified: true,
      notificationPrefs: { deposits: true, withdrawals: true, rewards: true, security: true, emailEnabled: false },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as UserDoc);
    await db.updateDoc('wallets', 'u1', { availableBalanceCents: 100000 });

    vi.useFakeTimers({ toFake: ['Date'] });

    // Thursday 14:00 UTC -> closed
    vi.setSystemTime(new Date('2026-12-24T14:00:00.000Z'));
    let res = await request(app).post('/api/withdrawals').set('Authorization', 'Bearer tok_alice').send(wdBody);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('WITHDRAWAL_WINDOW_CLOSED');

    // Wednesday 19:00 UTC -> closed (after 6pm)
    vi.setSystemTime(new Date('2026-12-23T19:00:00.000Z'));
    res = await request(app).post('/api/withdrawals').set('Authorization', 'Bearer tok_alice').send(wdBody);
    expect(res.body.error).toBe('WITHDRAWAL_WINDOW_CLOSED');

    // Saturday 10:00 UTC -> closed
    vi.setSystemTime(new Date('2026-12-26T10:00:00.000Z'));
    res = await request(app).post('/api/withdrawals').set('Authorization', 'Bearer tok_alice').send(wdBody);
    expect(res.body.error).toBe('WITHDRAWAL_WINDOW_CLOSED');

    // Wednesday 14:00 UTC -> open
    vi.setSystemTime(new Date('2026-12-23T14:00:00.000Z'));
    res = await request(app).post('/api/withdrawals').set('Authorization', 'Bearer tok_alice').send({ ...wdBody, amountUsd: 5 });
    expect(res.status).toBe(400); // below $10
    res = await request(app).post('/api/withdrawals').set('Authorization', 'Bearer tok_alice').send({ ...wdBody, amountUsd: 600 });
    expect(res.status).toBe(400); // above NOWPayments max ($500)
    res = await request(app).post('/api/withdrawals').set('Authorization', 'Bearer tok_alice').send(wdBody);
    expect(res.status).toBe(201); // $10 accepted
  });
});
