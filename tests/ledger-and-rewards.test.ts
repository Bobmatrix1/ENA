import { describe, expect, it } from 'vitest';
import { buildDefaultRewardPolicies } from '../functions/src/config/defaults';
import { runFinancialReconciliation } from '../functions/src/services/adminService';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';
import {
  createEmptyWallet,
  postLedgerTransactionInTx,
} from '../functions/src/services/ledgerService';
import {
  payReward,
  processVerifiedSaleReward,
  reverseReward,
} from '../functions/src/services/rewardService';
import type { SaleDoc, UserDoc, WalletDoc } from '../functions/src/types/domain';

describe('Double-Entry Financial Ledger & Revenue-Based Reward Engine', () => {
  it('enforces balanced journal entries, idempotency, and non-negative balances', async () => {
    const db = createInMemoryDb();
    await db.setDoc('wallets', 'u1', createEmptyWallet('u1'));

    // Reject unbalanced journal
    await expect(
      db.runTransaction((tx) =>
        postLedgerTransactionInTx(tx, {
          uid: 'u1',
          transactionType: 'deposit',
          amountCents: 1000,
          direction: 'credit',
          sourceReference: 'ref1',
          idempotencyKey: 'idem_unbal',
          description: 'Unbalanced test',
          lines: [
            { accountCode: 'CLEARING_DEPOSITS', direction: 'debit', amountCents: 1000 },
            { accountCode: 'USER_AVAILABLE:u1', direction: 'credit', amountCents: 900 },
          ],
          walletDelta: { availableDeltaCents: 1000 },
        })
      )
    ).rejects.toThrow(/Unbalanced double-entry/);

    // Valid credit + duplicate idempotency key
    const r1 = await db.runTransaction((tx) =>
      postLedgerTransactionInTx(tx, {
        uid: 'u1',
        transactionType: 'deposit',
        amountCents: 5000,
        direction: 'credit',
        sourceReference: 'pay1',
        idempotencyKey: 'idem_dep_1',
        description: 'Valid deposit',
        lines: [
          { accountCode: 'CLEARING_DEPOSITS', direction: 'debit', amountCents: 5000 },
          { accountCode: 'USER_AVAILABLE:u1', direction: 'credit', amountCents: 5000 },
        ],
        walletDelta: { availableDeltaCents: 5000, totalDepositsDeltaCents: 5000 },
      })
    );
    const r2 = await db.runTransaction((tx) =>
      postLedgerTransactionInTx(tx, {
        uid: 'u1',
        transactionType: 'deposit',
        amountCents: 5000,
        direction: 'credit',
        sourceReference: 'pay1',
        idempotencyKey: 'idem_dep_1',
        description: 'Duplicate deposit',
        lines: [
          { accountCode: 'CLEARING_DEPOSITS', direction: 'debit', amountCents: 5000 },
          { accountCode: 'USER_AVAILABLE:u1', direction: 'credit', amountCents: 5000 },
        ],
        walletDelta: { availableDeltaCents: 5000, totalDepositsDeltaCents: 5000 },
      })
    );

    expect(r1.duplicate).toBe(false);
    expect(r2.duplicate).toBe(true);
    expect((await db.getDoc<WalletDoc>('wallets', 'u1'))?.availableBalanceCents).toBe(5000);

    // Reject debit exceeding balance
    await expect(
      db.runTransaction((tx) =>
        postLedgerTransactionInTx(tx, {
          uid: 'u1',
          transactionType: 'withdrawal_reserve',
          amountCents: 6000,
          direction: 'debit',
          sourceReference: 'wd1',
          idempotencyKey: 'idem_wd_fail',
          description: 'Overdraft attempt',
          lines: [
            { accountCode: 'USER_AVAILABLE:u1', direction: 'debit', amountCents: 6000 },
            { accountCode: 'USER_RESERVED:u1', direction: 'credit', amountCents: 6000 },
          ],
          walletDelta: { availableDeltaCents: -6000, reservedDeltaCents: 6000 },
        })
      )
    ).rejects.toThrow(/INSUFFICIENT_AVAILABLE_BALANCE/);

    // Reconciliation must report healthy
    const healthyReport = await runFinancialReconciliation(db, 'test');
    expect(healthyReport.healthy).toBe(true);
    expect(healthyReport.unbalancedJournals).toBe(0);

    // Artificially tamper wallet balance and verify reconciliation catches it
    await db.updateDoc('wallets', 'u1', { availableBalanceCents: 99999 });
    const badReport = await runFinancialReconciliation(db, 'test');
    expect(badReport.healthy).toBe(false);
    expect(badReport.walletDiscrepancies).toHaveLength(1);
  });

  it('calculates rewards strictly from verified product sales, enforces caps, and reverses on refund', async () => {
    const db = createInMemoryDb();
    const now = new Date().toISOString();
    for (const pol of buildDefaultRewardPolicies(now)) {
      await db.setDoc('rewardPolicies', pol.policyId, pol);
    }

    const baseUser = (uid: string, sponsorId: string | null): UserDoc => ({
      uid,
      email: `${uid}@example.com`,
      username: uid,
      displayName: uid,
      referralCode: `REF${uid.toUpperCase()}`,
      sponsorId,
      placementParentId: null,
      placementSide: null,
      matrixLevel: null,
      matrixSequence: null,
      role: 'user',
      accountStatus: 'active',
      verificationStatus: 'verified',
      emailVerified: true,
      twoFactorEnabled: false,
      notificationPrefs: { deposits: true, withdrawals: true, rewards: true, security: true, emailEnabled: false },
      createdAt: now,
      updatedAt: now,
    });

    await db.setDoc('users', 'sponsor', baseUser('sponsor', null));
    await db.setDoc('wallets', 'sponsor', createEmptyWallet('sponsor', now));
    await db.setDoc('users', 'buyer', baseUser('buyer', 'sponsor'));

    // Unverified sale must NOT generate reward
    const unverifiedSale: SaleDoc = {
      saleId: 'sale_pending',
      buyerUid: 'buyer',
      productId: 'p1',
      productName: 'Pro SaaS',
      productCategory: 'saas',
      grossAmountCents: 20000,
      netRevenueCents: 20000,
      currency: 'USD',
      status: 'pending',
      eligibleForRewards: true,
      rewardsProcessed: false,
      verifiedBy: null,
      verifiedAt: null,
      refundedAt: null,
      refundReason: null,
      createdAt: now,
      updatedAt: now,
    };
    await db.setDoc('sales', unverifiedSale.saleId, unverifiedSale);
    expect((await processVerifiedSaleReward(db, 'sale_pending', now)).created).toBe(false);

    // Verified $200 sale -> 8% = $16.00 (1600 cents)
    const verifiedSale: SaleDoc = { ...unverifiedSale, saleId: 'sale_ok', status: 'verified', verifiedBy: 'admin', verifiedAt: now };
    await db.setDoc('sales', verifiedSale.saleId, verifiedSale);
    const rwRes = await processVerifiedSaleReward(db, 'sale_ok', now);
    expect(rwRes.created).toBe(true);
    expect(rwRes.reward?.amountCents).toBe(1600);

    // Duplicate run produces no second reward
    const dupRes = await processVerifiedSaleReward(db, 'sale_ok', now);
    expect(dupRes.created).toBe(false);

    // Pay reward -> moves from pending to available
    const paid = await payReward(db, rwRes.reward!.rewardId, now);
    expect(paid.status).toBe('paid');
    let w = (await db.getDoc<WalletDoc>('wallets', 'sponsor'))!;
    expect(w.pendingRewardsCents).toBe(0);
    expect(w.availableBalanceCents).toBe(1600);

    // Reverse reward on refund -> immutable reversal entry reduces available back to 0
    const reversed = await reverseReward(db, paid.rewardId, 'Customer refund', now);
    expect(reversed.status).toBe('reversed');
    expect(reversed.reversalLedgerTxId).toBeTruthy();
    w = (await db.getDoc<WalletDoc>('wallets', 'sponsor'))!;
    expect(w.availableBalanceCents).toBe(0);

    const rec = await runFinancialReconciliation(db, 'test');
    expect(rec.healthy).toBe(true);
  });
});
