import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../functions/src/app';
import { PROMO_TIERS } from '../functions/src/config/promoTiers';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';
import type { NotificationDoc, ReferralDoc, UserDoc, UserRole, WalletDoc } from '../functions/src/types/domain';

describe('Exclusive Promo Package Incentives', () => {
  it('unlocks a tier on reaching the target, notifies the member, and supports admin award', async () => {
    const db = createInMemoryDb();
    const tokens = new Map<string, { uid: string; email: string; emailVerified: boolean; role?: UserRole }>();

    async function seed(uid: string, username: string, status: UserDoc['accountStatus'], role: UserRole = 'user', funded = 0) {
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

    // 9 already-activated referrals (90 points) + 1 pending referral ($20 funded)
    await seed('admin', 'admin', 'active', 'super_admin');
    await seed('sponsor', 'sponsor', 'inactive', 'user', 2000);
    for (let i = 1; i <= 9; i++) {
      await seed(`m${i}`, `member${i}`, 'active');
      await db.setDoc('referrals', `ref${i}`, {
        referralId: `ref${i}`,
        sponsorId: 'sponsor',
        referredUserId: `m${i}`,
        referredUsername: `member${i}`,
        referralCode: 'SPON0001',
        attributionStatus: 'attributed',
        flagReasons: [],
        registrationSource: 'referral_link',
        ipHash: 'hash',
        userAgent: 'test',
        createdAt: new Date().toISOString(),
      } as ReferralDoc);
    }
    await seed('m10', 'member10', 'inactive', 'user', 2000);
    await db.setDoc('referrals', 'ref10', {
      referralId: 'ref10',
      sponsorId: 'sponsor',
      referredUserId: 'm10',
      referredUsername: 'member10',
      referralCode: 'SPON0001',
      attributionStatus: 'attributed',
      flagReasons: [],
      registrationSource: 'referral_link',
      ipHash: 'hash',
      userAgent: 'test',
      createdAt: new Date().toISOString(),
    } as ReferralDoc);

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

    expect(PROMO_TIERS[0].targetPoints).toBe(100);

    // Before 10th activation: 90 points, no tier unlocked
    const before = await request(app)
      .get('/api/me/dashboard')
      .set('Authorization', 'Bearer tok_sponsor')
      .expect(200);
    expect(before.body.promo.points).toBe(90);
    expect(before.body.promo.unlockedTiers).toEqual([]);

    // Activate 10th referral -> 100 points -> Tier 1 unlocked + notification
    await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_member10')
      .expect(200);

    const after = await request(app)
      .get('/api/me/dashboard')
      .set('Authorization', 'Bearer tok_sponsor')
      .expect(200);
    expect(after.body.promo.points).toBe(100);
    expect(after.body.promo.unlockedTiers).toEqual([1]);
    expect(after.body.promo.tiers[0].status).toBe('unlocked');
    expect(after.body.promo.tiers[1].status).toBe('pending');

    const notifs = await db.listAll<NotificationDoc>('notifications');
    expect(notifs.some((n) => n.data.title.includes('Promo package unlocked') && n.data.message.includes('$20 Cash'))).toBe(true);

    // Admin promo view shows the unlock; super admin can mark awarded (idempotently)
    const promo = await request(app)
      .get('/api/admin/promo')
      .set('Authorization', 'Bearer tok_admin')
      .expect(200);
    const row = promo.body.members.find((m: { uid: string }) => m.uid === 'sponsor');
    expect(row.points).toBe(100);
    expect(row.unlockedTiers).toEqual([1]);
    expect(row.awardedTiers).toEqual([]);

    await request(app)
      .post('/api/admin/promo/sponsor/award')
      .set('Authorization', 'Bearer tok_admin')
      .send({ tier: 2 })
      .expect(400); // not unlocked
    await request(app)
      .post('/api/admin/promo/sponsor/award')
      .set('Authorization', 'Bearer tok_admin')
      .send({ tier: 1 })
      .expect(200);

    const afterAward = await request(app)
      .get('/api/me/dashboard')
      .set('Authorization', 'Bearer tok_sponsor')
      .expect(200);
    expect(afterAward.body.promo.awardedTiers).toEqual([1]);

    const notifs2 = await db.listAll<NotificationDoc>('notifications');
    expect(notifs2.some((n) => n.data.title.includes('First Incentive') && n.data.title.includes('awarded'))).toBe(true);
    const audits = await db.listAll<{ action: string }>('adminLogs');
    expect(audits.some((a) => a.data.action === 'PROMO_TIER_AWARDED')).toBe(true);
  });
});
