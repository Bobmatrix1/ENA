import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../functions/src/app';
import {
  AUTO_POOL_MAX_LEVEL,
  AUTO_POOL_RESERVE_BPS,
  calculateEqualSplit,
  calculateWeightedSplit,
  cumulativeNodesThroughLevel,
  requiredPositionsForLevel,
} from '../functions/src/config/autoPool';
import { buildDefaultSystemConfig } from '../functions/src/config/defaults';
import { activationCommissionCents } from '../functions/src/config/commissions';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';
import type { UserDoc, UserRole, WalletDoc } from '../functions/src/types/domain';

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
      async getCurrencyLimits() { return new Map(); },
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

  async function seed(uid: string, username: string, sponsorId: string | null, role: UserRole = 'user') {
    tokens.set(`tok_${username}`, { uid, email: `${username}@test.com`, emailVerified: true, role });
    await db.setDoc('users', uid, {
      uid, email: `${username}@test.com`, username, displayName: username, firstName: username,
      country: 'United States of America', referralCode: 'CODE1234', sponsorId,
      placementParentId: null, placementSide: null, matrixLevel: null, matrixSequence: null,
      role, accountStatus: 'inactive', verificationStatus: 'unverified', emailVerified: true,
      notificationPrefs: { deposits: true, withdrawals: true, rewards: true, security: true, emailEnabled: false },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as UserDoc);
    await db.setDoc('wallets', uid, {
      uid, baseCurrency: 'USD', availableBalanceCents: 0, reservedBalanceCents: 0,
      fundedBalanceCents: 2000,
      depositFundedCents: 2000,
      bonusFundedCents: 0, pendingRewardsCents: 0, totalDepositsCents: 0,
      totalInvestedCents: 0, totalWithdrawalsCents: 0, totalRewardsEarnedCents: 0,
      balancesByCurrency: {}, updatedAt: new Date().toISOString(),
    } as WalletDoc);
  }
  return { app, db, tokens, seed };
}

describe('Auto Pool Levels & Math', () => {
  it('has exactly 20 levels with 2^L positions and no Level 21', () => {
    expect(AUTO_POOL_MAX_LEVEL).toBe(20);
    expect(requiredPositionsForLevel(1)).toBe(2);
    expect(requiredPositionsForLevel(2)).toBe(4);
    expect(requiredPositionsForLevel(20)).toBe(1_048_576);
    expect(cumulativeNodesThroughLevel(1)).toBe(3);
    expect(cumulativeNodesThroughLevel(20)).toBe(2_097_151);
    expect(() => requiredPositionsForLevel(21)).toThrow();
  });

  it('splits funds using integer cents without exceeding the funding amount', () => {
    const members = [
      { uid: 'a', username: 'a', matrixLevel: 0 },
      { uid: 'b', username: 'b', matrixLevel: 1 },
      { uid: 'c', username: 'c', matrixLevel: 2 },
    ];
    const equal = calculateEqualSplit(100, members);
    expect(equal.allocations.reduce((s, a) => s + a.amountCents, 0) + equal.remainderCents).toBe(100);
    const weighted = calculateWeightedSplit(100, members);
    expect(weighted.allocations[0].amountCents).toBeGreaterThan(weighted.allocations[2].amountCents);
    expect(weighted.allocations.reduce((s, a) => s + a.amountCents, 0) + weighted.remainderCents).toBe(100);

    // Active referrers earn 2x even in equal mode
    const boosted = calculateEqualSplit(300, members, new Set(['c']));
    expect(boosted.allocations.find((a) => a.uid === 'c')?.amountCents).toBe(150);
    expect(boosted.allocations.find((a) => a.uid === 'a')?.amountCents).toBe(75);
    expect(boosted.remainderCents).toBe(0);
  });
});

describe('Auto Pool Reserve, Completion & Global Distribution', () => {
  it('reserves 20% of net revenue, detects Level 1 completion once, and releases with admin-set percentage', async () => {
    const { app, db, tokens, seed } = makeHarness();
    await seed('admin1', 'admin1', null, 'super_admin');
    await seed('admin2', 'admin2', null, 'super_admin');
    await seed('root', 'rootuser', null);
    await seed('l1', 'leftuser', 'root');
    // Root + 2 children fill Auto Pool Level 1 (3 cumulative nodes)
    await db.runTransaction(async (tx) => {
      // Simulate matrix placement of root + 2 children with deterministic BFS
      tx.set({ collection: 'matrix', id: 'root' }, {
        uid: 'root', username: 'rootuser', parentId: null, placementSide: null,
        leftChildId: 'l1', rightChildId: 'l2', isFull: true, level: 0, placementSequence: 1,
        createdAt: new Date().toISOString(),
      });
      tx.set({ collection: 'matrix', id: 'l1' }, {
        uid: 'l1', username: 'leftuser', parentId: 'root', placementSide: 'left',
        leftChildId: null, rightChildId: null, isFull: false, level: 1, placementSequence: 2,
        createdAt: new Date().toISOString(),
      });
      tx.set({ collection: 'matrix', id: 'l2' }, {
        uid: 'l2', username: 'rightuser', parentId: 'root', placementSide: 'right',
        leftChildId: null, rightChildId: null, isFull: false, level: 1, placementSequence: 3,
        createdAt: new Date().toISOString(),
      });
      tx.set({ collection: 'matrixMeta', id: 'global' }, {
        nextSequence: 4, totalNodes: 3, rootUid: 'root', maxLevel: 1,
        updatedAt: new Date().toISOString(),
      });
    });

    // Trigger deterministic one-time completion detection
    const synced = await request(app)
      .post('/api/admin/auto-pool/sync')
      .set('Authorization', 'Bearer tok_admin1')
      .expect(200);
    expect(synced.body.newlyCompleted.length).toBe(1);
    // Re-running sync never creates duplicate completions
    await request(app)
      .post('/api/admin/auto-pool/sync')
      .set('Authorization', 'Bearer tok_admin1')
      .expect(200)
      .expect((r) => expect(r.body.newlyCompleted.length).toBe(0));

    const compRes = await request(app)
      .get('/api/admin/auto-pool/overview')
      .set('Authorization', 'Bearer tok_admin1')
      .expect(200);
    expect(compRes.body.levels[0].level).toBe(1);
    expect(compRes.body.levels[0].requiredPositions).toBe(2);
    expect(compRes.body.levels[0].filledPositions).toBe(2);

    // Seed a realistic pool reserve ($100) from company net revenue (20% of $500)
    await db.setDoc('companyFinance', 'autoPool', {
      netRevenueCents: 50_000,
      reserveCents: 10_000,
      distributedCents: 0,
      updatedAt: new Date().toISOString(),
    });

    // Ordinary member cannot access admin config
    await request(app)
      .put('/api/admin/auto-pool/config')
      .set('Authorization', 'Bearer tok_rootuser')
      .send({ levels: Array.from({ length: 20 }, (_, i) => ({ level: i + 1, percentBps: i === 0 ? 10000 : 0 })) })
      .expect(403);

    // Config must total 100%
    await request(app)
      .put('/api/admin/auto-pool/config')
      .set('Authorization', 'Bearer tok_admin1')
      .send({ levels: Array.from({ length: 20 }, (_, i) => ({ level: i + 1, percentBps: 0 })) })
      .expect(400);

    const cfg = await request(app)
      .put('/api/admin/auto-pool/config')
      .set('Authorization', 'Bearer tok_admin1')
      .send({
        levels: Array.from({ length: 20 }, (_, i) => ({
          level: i + 1,
          percentBps: i === 0 ? 4000 : i === 1 ? 6000 : 0,
        })),
      })
      .expect(200);
    expect(cfg.body.config.version).toBe(1);

    // Create draft for Level 1 with admin-chosen 40% and weighted split
    const created = await request(app)
      .post('/api/admin/auto-pool/periods')
      .set('Authorization', 'Bearer tok_admin1')
      .send({ level: 1, percentBps: 4000, splitMode: 'weighted' })
      .expect(201);
    const periodId = created.body.period.periodId;
    expect(created.body.period.stage).toBe('DRAFT');

    await request(app)
      .post(`/api/admin/auto-pool/periods/${periodId}/snapshot`)
      .set('Authorization', 'Bearer tok_admin1')
      .expect(200)
      .expect((r) => {
        expect(r.body.period.fundingCents).toBe(4000); // 40% of $100
        expect(r.body.period.snapshot.eligibleMembers.length).toBe(3); // root + level 1
      });

    await request(app)
      .post(`/api/admin/auto-pool/periods/${periodId}/calculate`)
      .set('Authorization', 'Bearer tok_admin1')
      .expect(200)
      .expect((r) => expect(r.body.period.allocatedCents + r.body.period.remainderCents).toBe(4000));

    await request(app)
      .post(`/api/admin/auto-pool/periods/${periodId}/review`)
      .set('Authorization', 'Bearer tok_admin1')
      .expect(200);

    // Single super admin can approve their own distribution by default
    await request(app)
      .post(`/api/admin/auto-pool/periods/${periodId}/approve`)
      .set('Authorization', 'Bearer tok_admin1')
      .expect(200);

    // Cannot post twice
    await request(app)
      .post(`/api/admin/auto-pool/periods/${periodId}/post`)
      .set('Authorization', 'Bearer tok_admin1')
      .expect(200);
    const dup = await request(app)
      .post(`/api/admin/auto-pool/periods/${periodId}/post`)
      .set('Authorization', 'Bearer tok_admin1')
      .expect(200);
    expect(dup.body.period.stage).toBe('POSTED');

    // Reserve decremented, completion marked released, member wallets credited
    const finance = (await db.getDoc<{ reserveCents: number; distributedCents: number }>('companyFinance', 'autoPool'))!;
    expect(finance.reserveCents).toBe(6000);
    expect(finance.distributedCents).toBe(4000);
    const rootWallet = (await db.getDoc<WalletDoc>('wallets', 'root'))!;
    expect(rootWallet.availableBalanceCents).toBeGreaterThan(0);
    const completions = await db.listAll<{ released: boolean; releaseEventId?: string }>('matrixCompletions');
    expect(completions.length).toBe(1);
    expect(completions[0].data.released).toBe(true);
    expect(completions[0].data.releaseEventId).toBe(periodId);

    // Ledger journals balanced
    const journals = await db.listAll<{ totalDebitCents: number; totalCreditCents: number }>('ledgerEntries');
    for (const j of journals) expect(j.data.totalDebitCents).toBe(j.data.totalCreditCents);
  });

  it('does NOT add admin-provided bonus funds to Auto Pool net revenue or reserve', async () => {
    const { app, db, tokens, seed } = makeHarness();
    await seed('admin', 'admin', null, 'super_admin');
    await seed('sponsor', 'sponsor', null);
    await seed('member', 'member', 'sponsor');
    // Start with no funded balance (no real deposit)
    await db.updateDoc('wallets', 'member', {
      fundedBalanceCents: 0,
      depositFundedCents: 0,
      bonusFundedCents: 0,
    });

    // Admin funds member with non-cash $20 (bonus), no real deposit
    await request(app)
      .post('/api/admin/fund')
      .set('Authorization', 'Bearer tok_admin')
      .send({ uid: 'member', amountUsd: 20, reason: 'Test bonus grant' })
      .expect(201);

    await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_member')
      .expect(200);

    const finance = (await db.getDoc<{ netRevenueCents: number; reserveCents: number }>('companyFinance', 'autoPool')) ?? {
      netRevenueCents: 0,
      reserveCents: 0,
    };
    expect(finance.netRevenueCents).toBe(0);
    expect(finance.reserveCents).toBe(0);
    const wallet = (await db.getDoc<WalletDoc>('wallets', 'member'))!;
    expect(wallet.totalInvestedCents).toBe(2000);
    expect(wallet.bonusFundedCents).toBe(0);
  });

  it('pays only the $4 direct bonus on admin-funded activation even with a 10-generation upline', async () => {
    const { app, db, seed } = makeHarness();
    const chain = ['admin', 'u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9', 'u10', 'u11'];
    for (let i = 0; i < chain.length; i++) {
      await seed(chain[i], chain[i], i === 0 ? null : chain[i - 1], i === 0 ? 'super_admin' : 'user');
    }
    await db.updateDoc('wallets', 'u11', {
      fundedBalanceCents: 0, depositFundedCents: 0, bonusFundedCents: 0,
    });
    await request(app)
      .post('/api/admin/fund')
      .set('Authorization', 'Bearer tok_admin')
      .send({ uid: 'u11', amountUsd: 20, reason: 'Bonus grant' })
      .expect(201);
    await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_u11')
      .expect(200);

    const direct = (await db.getDoc<WalletDoc>('wallets', 'u10'))!;
    expect(direct.availableBalanceCents).toBe(400); // $4 direct only
    for (const uid of ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9']) {
      expect((await db.getDoc<WalletDoc>('wallets', uid))?.availableBalanceCents ?? 0).toBe(0);
    }
    const fin = (await db.getDoc<{ netRevenueCents: number; reserveCents: number }>('companyFinance', 'autoPool')) ?? {
      netRevenueCents: 0, reserveCents: 0,
    };
    expect(fin.netRevenueCents).toBe(0);
    expect(fin.reserveCents).toBe(0);
  });

  it('prevents two levels from snapshotting the same reserve concurrently', async () => {
    const { app, db, seed } = makeHarness();
    await seed('admin', 'admin', null, 'super_admin');
    await db.setDoc('matrix', 'admin', {
      uid: 'admin', username: 'admin', parentId: null, placementSide: null,
      leftChildId: null, rightChildId: null, isFull: false, level: 0, placementSequence: 1,
      createdAt: new Date().toISOString(),
    });
    await db.setDoc('companyFinance', 'autoPool', {
      netRevenueCents: 50_000, reserveCents: 10_000, distributedCents: 0,
      updatedAt: new Date().toISOString(),
    });
    await db.setDoc('matrixCompletions', 'L1', {
      level: 1, requiredPositions: 2, completedPositions: 2, completedAt: new Date().toISOString(),
      completionEventId: 'c1', completionStatus: 'completed', released: false,
    });
    await db.setDoc('matrixCompletions', 'L2', {
      level: 2, requiredPositions: 4, completedPositions: 4, completedAt: new Date().toISOString(),
      completionEventId: 'c2', completionStatus: 'completed', released: false,
    });
    await db.setDoc('poolConfigs', 'active', {
      version: 1, reserveBps: 2000, createdBy: 'admin', createdAt: new Date().toISOString(),
      levels: Array.from({ length: 20 }, (_, i) => ({ level: i + 1, percentBps: i === 0 ? 5000 : i === 1 ? 5000 : 0 })),
    });
    await db.setDoc('poolConfigs', 'v1', {
      version: 1, reserveBps: 2000, createdBy: 'admin', createdAt: new Date().toISOString(),
      levels: Array.from({ length: 20 }, (_, i) => ({ level: i + 1, percentBps: i === 0 ? 5000 : i === 1 ? 5000 : 0 })),
    });
    const p1 = await request(app)
      .post('/api/admin/auto-pool/periods')
      .set('Authorization', 'Bearer tok_admin')
      .send({ level: 1, percentBps: 5000, splitMode: 'equal' })
      .expect(201);
    const p2 = await request(app)
      .post('/api/admin/auto-pool/periods')
      .set('Authorization', 'Bearer tok_admin')
      .send({ level: 2, percentBps: 5000, splitMode: 'equal' })
      .expect(201);
    await request(app)
      .post(`/api/admin/auto-pool/periods/${p1.body.period.periodId}/snapshot`)
      .set('Authorization', 'Bearer tok_admin')
      .expect(200);
    const blocked = await request(app)
      .post(`/api/admin/auto-pool/periods/${p2.body.period.periodId}/snapshot`)
      .set('Authorization', 'Bearer tok_admin')
      .expect(409);
    expect(blocked.body.error).toBe('POOL_DISTRIBUTION_IN_PROGRESS');
  });

  it('reserves 20% of net membership revenue on activation', async () => {
    const { app, db, seed } = makeHarness();
    await seed('admin', 'admin', null, 'super_admin');
    await seed('sponsor', 'sponsor', null);
    await seed('member', 'member', 'sponsor');

    await request(app)
      .post('/api/auth/activate-account')
      .set('Authorization', 'Bearer tok_member')
      .expect(200);

    const commission = activationCommissionCents(1); // $4
    const net = 2000 - commission;
    const expectedReserve = Math.floor((net * AUTO_POOL_RESERVE_BPS) / 10_000);
    const finance = (await db.getDoc<{ netRevenueCents: number; reserveCents: number }>('companyFinance', 'autoPool'))!;
    expect(finance.netRevenueCents).toBe(net);
    expect(finance.reserveCents).toBe(expectedReserve);
  });
});
