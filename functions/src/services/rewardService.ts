import { bpsOfCents, generateId, makeIdempotencyKey } from '../lib/crypto';
import type {
  RewardDoc,
  RewardPolicyDoc,
  SaleDoc,
  UserDoc,
} from '../types/domain';
import type { DbAdapter } from './firestoreAdapter';
import { postLedgerTransactionInTx } from './ledgerService';
import { createNotificationInTx } from './notificationService';

/**
 * Calculates and records a pending revenue-based referral reward strictly from
 * a verified product/service sale (NEVER from deposits, recruitment fees, or matrix placement).
 */
export async function processVerifiedSaleReward(
  db: DbAdapter,
  saleId: string,
  nowIso = new Date().toISOString()
): Promise<{ created: boolean; reason?: string; reward?: RewardDoc }> {
  const sale = await db.getDoc<SaleDoc>('sales', saleId);
  if (!sale) throw new Error('SALE_NOT_FOUND');
  if (sale.status !== 'verified') {
    return { created: false, reason: 'SALE_NOT_VERIFIED' };
  }
  if (!sale.eligibleForRewards) {
    return { created: false, reason: 'SALE_INELIGIBLE' };
  }
  if (sale.rewardsProcessed) {
    return { created: false, reason: 'ALREADY_PROCESSED' };
  }

  const buyer = await db.getDoc<UserDoc>('users', sale.buyerUid);
  if (!buyer || !buyer.sponsorId) {
    await db.updateDoc('sales', saleId, { rewardsProcessed: true, updatedAt: nowIso });
    return { created: false, reason: 'NO_REFERRAL_SPONSOR' };
  }

  const sponsorId = buyer.sponsorId;
  if (sponsorId === buyer.uid) {
    return { created: false, reason: 'SELF_REFERRAL_BLOCKED' };
  }

  const sponsor = await db.getDoc<UserDoc>('users', sponsorId);
  if (!sponsor || sponsor.accountStatus === 'suspended') {
    return { created: false, reason: 'SPONSOR_INELIGIBLE' };
  }

  // Match active policy by product category
  const activePolicies = await db.query<RewardPolicyDoc>('rewardPolicies', {
    filters: [{ field: 'active', op: '==', value: true }],
  });
  const policy =
    activePolicies.find((p) => p.data.productCategory === sale.productCategory)?.data ??
    activePolicies.find((p) => p.data.productCategory === 'all')?.data;

  if (!policy) {
    return { created: false, reason: 'NO_ACTIVE_POLICY' };
  }

  if (sale.netRevenueCents < policy.minSaleAmountCents) {
    return { created: false, reason: 'BELOW_MIN_SALE_AMOUNT' };
  }

  let rewardCents =
    policy.rewardType === 'percentage'
      ? bpsOfCents(sale.netRevenueCents, policy.percentageBps)
      : policy.fixedAmountCents;

  rewardCents = Math.min(rewardCents, policy.maxRewardCentsPerSale);

  // Enforce monthly cap per beneficiary
  const monthPrefix = nowIso.slice(0, 7); // YYYY-MM
  const existingRewards = await db.query<RewardDoc>('rewards', {
    filters: [{ field: 'beneficiaryId', op: '==', value: sponsorId }],
  });
  const monthlyTotal = existingRewards
    .filter((r) => r.data.status !== 'reversed' && r.data.createdAt.startsWith(monthPrefix))
    .reduce((sum, r) => sum + r.data.amountCents, 0);

  const remainingCap = Math.max(0, policy.maxMonthlyRewardCents - monthlyTotal);
  rewardCents = Math.min(rewardCents, remainingCap);

  if (rewardCents <= 0) {
    await db.updateDoc('sales', saleId, { rewardsProcessed: true, updatedAt: nowIso });
    return { created: false, reason: 'MONTHLY_REWARD_CAP_REACHED' };
  }

  const idemKey = makeIdempotencyKey('reward_sale', `${saleId}:${sponsorId}`);
  const rewardId = generateId('rwd');
  const eligibleAt = new Date(
    Date.parse(nowIso) + policy.holdingPeriodHours * 3600_000
  ).toISOString();

  return db.runTransaction(async (tx) => {
    const saleSnap = await tx.get<SaleDoc>({ collection: 'sales', id: saleId });
    if (!saleSnap.exists || !saleSnap.data()) throw new Error('SALE_NOT_FOUND');
    if (saleSnap.data()!.rewardsProcessed) {
      return { created: false, reason: 'ALREADY_PROCESSED' };
    }

    const dup = await tx.query<RewardDoc>('rewards', {
      filters: [{ field: 'idempotencyKey', op: '==', value: idemKey }],
      limit: 1,
    });
    if (dup.length > 0) {
      return { created: false, reason: 'DUPLICATE_REWARD', reward: dup[0].data };
    }

    const ledgerRes = await postLedgerTransactionInTx(tx, {
      uid: sponsorId,
      transactionType: 'reward_pending',
      amountCents: rewardCents,
      currency: 'USD',
      direction: 'credit',
      sourceReference: saleId,
      idempotencyKey: idemKey,
      description: `Pending referral reward from verified sale ${sale.productName}`,
      lines: [
        { accountCode: 'EXPENSE_REWARDS', direction: 'debit', amountCents: rewardCents },
        { accountCode: `USER_PENDING_REWARD:${sponsorId}`, direction: 'credit', amountCents: rewardCents },
      ],
      walletDelta: {
        pendingRewardsDeltaCents: rewardCents,
      },
      nowIso,
    });

    const reward: RewardDoc = {
      rewardId,
      beneficiaryId: sponsorId,
      sourceSaleId: saleId,
      sourceBuyerUid: sale.buyerUid,
      policyId: policy.policyId,
      policyName: policy.name,
      rewardType: policy.rewardType,
      grossSaleCents: sale.netRevenueCents,
      amountCents: rewardCents,
      currency: 'USD',
      status: 'pending',
      idempotencyKey: idemKey,
      pendingLedgerTxId: ledgerRes.transactionId,
      paidLedgerTxId: null,
      reversalLedgerTxId: null,
      eligibleAt,
      approvedAt: null,
      paidAt: null,
      reversedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    tx.set({ collection: 'rewards', id: rewardId }, reward);
    tx.update({ collection: 'sales', id: saleId }, { rewardsProcessed: true, updatedAt: nowIso });
    createNotificationInTx(
      tx,
      {
        uid: sponsorId,
        category: 'reward',
        title: 'Pending referral reward earned',
        message: `A $${(rewardCents / 100).toFixed(2)} reward from a verified product sale has entered its holding period.`,
        severity: 'info',
        metadata: { rewardId, saleId },
      },
      nowIso
    );

    return { created: true, reward };
  });
}

export async function approveReward(
  db: DbAdapter,
  rewardId: string,
  nowIso = new Date().toISOString()
): Promise<RewardDoc> {
  return db.runTransaction(async (tx) => {
    const ref = { collection: 'rewards', id: rewardId };
    const snap = await tx.get<RewardDoc>(ref);
    if (!snap.exists || !snap.data()) throw new Error('REWARD_NOT_FOUND');
    const reward = snap.data()!;
    if (reward.status !== 'pending') {
      throw new Error(`INVALID_REWARD_STATE:${reward.status}`);
    }
    const updated: RewardDoc = {
      ...reward,
      status: 'approved',
      approvedAt: nowIso,
      updatedAt: nowIso,
    };
    tx.set(ref, updated);
    return updated;
  });
}

export async function payReward(
  db: DbAdapter,
  rewardId: string,
  nowIso = new Date().toISOString()
): Promise<RewardDoc> {
  return db.runTransaction(async (tx) => {
    const ref = { collection: 'rewards', id: rewardId };
    const snap = await tx.get<RewardDoc>(ref);
    if (!snap.exists || !snap.data()) throw new Error('REWARD_NOT_FOUND');
    const reward = snap.data()!;
    if (reward.status !== 'approved' && reward.status !== 'pending') {
      throw new Error(`INVALID_REWARD_STATE:${reward.status}`);
    }

    const ledgerRes = await postLedgerTransactionInTx(tx, {
      uid: reward.beneficiaryId,
      transactionType: 'reward_pay',
      amountCents: reward.amountCents,
      currency: 'USD',
      direction: 'credit',
      sourceReference: rewardId,
      idempotencyKey: makeIdempotencyKey('reward_pay', rewardId),
      description: `Approved referral reward credited to available balance (${reward.policyName})`,
      lines: [
        {
          accountCode: `USER_PENDING_REWARD:${reward.beneficiaryId}`,
          direction: 'debit',
          amountCents: reward.amountCents,
        },
        {
          accountCode: `USER_AVAILABLE:${reward.beneficiaryId}`,
          direction: 'credit',
          amountCents: reward.amountCents,
        },
      ],
      walletDelta: {
        pendingRewardsDeltaCents: -reward.amountCents,
        availableDeltaCents: reward.amountCents,
        totalRewardsEarnedDeltaCents: reward.amountCents,
      },
      nowIso,
    });

    const updated: RewardDoc = {
      ...reward,
      status: 'paid',
      approvedAt: reward.approvedAt ?? nowIso,
      paidAt: nowIso,
      paidLedgerTxId: ledgerRes.transactionId,
      updatedAt: nowIso,
    };
    tx.set(ref, updated);

    createNotificationInTx(
      tx,
      {
        uid: reward.beneficiaryId,
        category: 'reward',
        title: 'Referral reward credited',
        message: `$${(reward.amountCents / 100).toFixed(2)} has been credited to your available balance from verified sale revenue.`,
        severity: 'success',
        metadata: { rewardId, saleId: reward.sourceSaleId },
      },
      nowIso
    );

    return updated;
  });
}

/**
 * Reverses a pending, approved, or paid reward with an immutable linked reversal ledger entry.
 */
export async function reverseReward(
  db: DbAdapter,
  rewardId: string,
  reason: string,
  nowIso = new Date().toISOString()
): Promise<RewardDoc> {
  return db.runTransaction(async (tx) => {
    const ref = { collection: 'rewards', id: rewardId };
    const snap = await tx.get<RewardDoc>(ref);
    if (!snap.exists || !snap.data()) throw new Error('REWARD_NOT_FOUND');
    const reward = snap.data()!;
    if (reward.status === 'reversed') return reward;

    const wasPaid = reward.status === 'paid';
    const ledgerRes = await postLedgerTransactionInTx(tx, {
      uid: reward.beneficiaryId,
      transactionType: 'reward_reversal',
      amountCents: reward.amountCents,
      currency: 'USD',
      direction: 'debit',
      sourceReference: rewardId,
      reversesTransactionId: wasPaid ? reward.paidLedgerTxId : reward.pendingLedgerTxId,
      idempotencyKey: makeIdempotencyKey('reward_rev', rewardId),
      description: `Reward reversal: ${reason}`,
      lines: [
        {
          accountCode: wasPaid
            ? `USER_AVAILABLE:${reward.beneficiaryId}`
            : `USER_PENDING_REWARD:${reward.beneficiaryId}`,
          direction: 'debit',
          amountCents: reward.amountCents,
        },
        {
          accountCode: 'EXPENSE_REWARDS',
          direction: 'credit',
          amountCents: reward.amountCents,
        },
      ],
      walletDelta: wasPaid
        ? {
            availableDeltaCents: -reward.amountCents,
            totalRewardsEarnedDeltaCents: -reward.amountCents,
          }
        : {
            pendingRewardsDeltaCents: -reward.amountCents,
          },
      nowIso,
    });

    const updated: RewardDoc = {
      ...reward,
      status: 'reversed',
      reversalLedgerTxId: ledgerRes.transactionId,
      reversedAt: nowIso,
      updatedAt: nowIso,
    };
    tx.set(ref, updated);

    createNotificationInTx(
      tx,
      {
        uid: reward.beneficiaryId,
        category: 'reward',
        title: 'Referral reward reversed',
        message: `Reward ${rewardId} ($${(reward.amountCents / 100).toFixed(2)}) was reversed: ${reason}.`,
        severity: 'warning',
        metadata: { rewardId, reason },
      },
      nowIso
    );

    return updated;
  });
}
