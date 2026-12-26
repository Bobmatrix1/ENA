import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../functions/src/app';
import { buildDefaultSystemConfig } from '../functions/src/config/defaults';
import { runFinancialReconciliation } from '../functions/src/services/adminService';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';
import type { NotificationDoc, UserDoc, UserRole, WalletDoc } from '../functions/src/types/domain';

function createHarness() {
  const db = createInMemoryDb();
  const config = buildDefaultSystemConfig();
  config.requireAccountVerificationForFinance = false;
  db.setDoc('systemConfig', 'settings', config);
  const tokens = new Map<string, { uid: string; email: string; emailVerified: boolean; role?: UserRole }>();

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
    verifyWebhookWithProviderApi: true,
    tokenVerifier: {
      async verifyIdToken(token: string) {
        const u = tokens.get(token);
        if (!u) throw new Error('INVALID_TOKEN');
        return u;
      },
    },
  });

  async function seedUser(uid: string, username: string, role: UserRole = 'user', status: UserDoc['accountStatus'] = 'inactive') {
    tokens.set(`tok_${username}`, { uid, email: `${username}@test.com`, emailVerified: true, role });
    await db.setDoc('users', uid, {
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
      role,
      accountStatus: status,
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
      fundedBalanceCents: 0,
      depositFundedCents: 0,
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

describe('Super-Admin Non-Cash Account Funding', () => {
  it('is restricted to super_admin only', async () => {
    const { app, seedUser } = createHarness();
    await seedUser('owner', 'owner', 'super_admin');
    await seedUser('fin', 'financeuser', 'finance');
    await seedUser('sup', 'supportuser', 'support');
    await seedUser('mem', 'member', 'user');

    const body = { username: 'member', amountUsd: 40, reason: 'Test grant' };
    for (const token of ['tok_financeuser', 'tok_supportuser', 'tok_member']) {
      await request(app)
        .post('/api/admin/fund')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(403);
    }
    await request(app)
      .post('/api/admin/fund')
      .set('Authorization', 'Bearer tok_owner')
      .send({ ...body, amountUsd: 0 })
      .expect(400);
    await request(app)
      .post('/api/admin/fund')
      .set('Authorization', 'Bearer tok_owner')
      .send({ ...body, amountUsd: 22 })
      .expect(400);
    await request(app)
      .post('/api/admin/fund')
      .set('Authorization', 'Bearer tok_owner')
      .send(body)
      .expect(201);
  });

  it('credits Funded Balance without affecting verified deposits, revenue, or reconciliation', async () => {
    const { app, db, seedUser } = createHarness();
    await seedUser('owner', 'owner', 'super_admin');
    await seedUser('mem', 'member', 'user');

    const res = await request(app)
      .post('/api/admin/fund')
      .set('Authorization', 'Bearer tok_owner')
      .set('X-Idempotency-Key', 'grant-40')
      .send({ username: 'member', amountUsd: 40, reason: 'Test grant of $40' })
      .expect(201);
    expect(res.body.amountCents).toBe(4000);
    expect(res.body.wallet.fundedBalanceCents).toBe(4000);
    expect(res.body.wallet.totalDepositsCents).toBe(0);
    expect(res.body.wallet.availableBalanceCents).toBe(0);

    // Idempotent replay with same key does NOT double-credit
    const dup = await request(app)
      .post('/api/admin/fund')
      .set('Authorization', 'Bearer tok_owner')
      .set('X-Idempotency-Key', 'grant-40')
      .send({ username: 'member', amountUsd: 40, reason: 'Test grant of $40' })
      .expect(201);
    expect(dup.body.duplicate).toBe(true);
    expect(dup.body.wallet.fundedBalanceCents).toBe(4000);

    const wallet = (await db.getDoc<WalletDoc>('wallets', 'mem'))!;
    expect(wallet.fundedBalanceCents).toBe(4000);
    expect(wallet.totalDepositsCents).toBe(0);
    expect((await db.listAll('payments')).length).toBe(0);
    expect((await db.listAll('sales')).length).toBe(0);

    const notifications = await db.listAll<NotificationDoc>('notifications');
    expect(notifications.some((n) => n.data.title === 'Account funded by admin' && n.data.message.includes('$40.00'))).toBe(true);

    const audits = await db.listAll<{ action: string }>('adminLogs');
    expect(audits.some((a) => a.data.action === 'ADMIN_FUND_ACCOUNT')).toBe(true);

    const report = await runFinancialReconciliation(db, 'test');
    expect(report.healthy).toBe(true);
    expect(report.totalDepositsCents).toBe(0);
    expect(report.totalVerifiedSalesCents).toBe(0);
    expect(report.walletDiscrepancies.length).toBe(0);
    expect(report.unbalancedJournals).toBe(0);

    // Funded money can activate the account and trigger matrix placement
    await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_member')
      .expect(200);
    const afterActivation = (await db.getDoc<WalletDoc>('wallets', 'mem'))!;
    expect(afterActivation.totalInvestedCents).toBe(2000);
    expect(afterActivation.fundedBalanceCents).toBe(2000);
    expect((await db.getDoc<UserDoc>('users', 'mem'))?.accountStatus).toBe('active');
    expect((await db.getDoc('matrix', 'mem'))).not.toBeNull();
  });

  it('rejects ambiguous usernames and allows exact UID targeting for funding and transfers', async () => {
    const { app, db, tokens, seedUser } = createHarness();
    await seedUser('owner', 'owner', 'super_admin', 'active');
    await seedUser('dup1', 'sameuser', 'inactive', 2000);
    await seedUser('dup2', 'sameuser', 'inactive', 0);
    await seedUser('sender', 'sender', 'active', 0);
    await db.updateDoc('wallets', 'sender', { fundedBalanceCents: 2000 });

    // Funding by ambiguous username is refused (never picks one arbitrarily)
    await request(app)
      .post('/api/admin/fund')
      .set('Authorization', 'Bearer tok_owner')
      .send({ username: 'sameuser', amountUsd: 40, reason: 'Ambiguous test' })
      .expect(409);

    // Funding by exact UID credits only that account
    const funded = await request(app)
      .post('/api/admin/fund')
      .set('Authorization', 'Bearer tok_owner')
      .send({ uid: 'dup1', amountUsd: 40, reason: 'Exact UID grant' })
      .expect(201);
    expect(funded.body.wallet.fundedBalanceCents).toBe(4000);
    expect((await db.getDoc<WalletDoc>('wallets', 'dup2'))?.fundedBalanceCents).toBe(0);

    // Internal transfer by ambiguous username is refused
    await request(app)
      .post('/api/transfers')
      .set('Authorization', 'Bearer tok_sender')
      .send({ recipientUsername: 'sameuser', amountUsd: 20 })
      .expect(409);

    // Internal transfer by exact UID succeeds
    await request(app)
      .post('/api/transfers')
      .set('Authorization', 'Bearer tok_sender')
      .set('X-Idempotency-Key', 'exact-uid-transfer')
      .send({ recipientUid: 'dup2', amountUsd: 20 })
      .expect(201);
    expect((await db.getDoc<WalletDoc>('wallets', 'dup2'))?.fundedBalanceCents).toBe(2000);

    // Providing both UID and username is rejected (no silent wrong-recipient risk)
    const both = await request(app)
      .post('/api/transfers')
      .set('Authorization', 'Bearer tok_sender')
      .send({ recipientUid: 'dup2', recipientUsername: 'sameuser', amountUsd: 20 })
      .expect(400);
    expect(both.body.error).toBe('CONFLICTING_TARGET');
  });
});
