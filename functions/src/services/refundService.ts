import { generateId, makeIdempotencyKey } from '../lib/crypto';
import { postLedgerTransactionInTx } from './ledgerService';
import { createNotificationInTx } from './notificationService';
import type { TxContext } from './firestoreAdapter';
import type { DbAdapter } from './firestoreAdapter';
import type {
  LedgerDoc,
  PaymentDoc,
  PoolFinanceDoc,
  UserDoc,
  WalletDoc,
} from '../types/domain';
import { AUTO_POOL_RESERVE_BPS, TOTAL_BPS } from '../config/autoPool';
import { planReferralPointsReversal, writePointsReversalInTx } from './pointsService';

interface CommissionRefundItem {
  ancestorUid: string;
  amountCents: number;
  clawbackCents: number;
  wallet: WalletDoc;
  ledgerTransactionId: string;
}

export interface RefundClawbackPlan {
  activated: boolean;
  user: UserDoc | null;
  userWallet: WalletDoc;
  finance: PoolFinanceDoc;
  commissions: CommissionRefundItem[];
  totalClawedBack: number;
  totalCommissionPaid: number;
  alreadyProcessed: boolean;
}

/**
 * READS ONLY: prepares post-activation refund clawback.
 * Collects paid referral commissions linked to this member's activation,
 * their wallets, company finance and the member's user doc.
 */
export async function planRefundClawback(
  db: DbAdapter,
  payment: PaymentDoc,
  nowIso: string
): Promise<RefundClawbackPlan> {
  const [user, userWallet, finance, commissionRows, financeIdem, paymentIdem] = await Promise.all([
    db.getDoc<UserDoc>('users', payment.uid),
    db.getDoc<WalletDoc>('wallets', payment.uid),
    db.getDoc<PoolFinanceDoc>('companyFinance', 'autoPool'),
    db.query<LedgerDoc>('ledger', {
      filters: [
        { field: 'transactionType', op: '==', value: 'referral_commission' },
        { field: 'sourceReference', op: '==', value: payment.uid },
      ],
    }),
    db.getDoc<{ transactionId: string }>(
      'idempotencyKeys',
      makeIdempotencyKey('ledger', makeIdempotencyKey('dep_refund_clawback', payment.providerPaymentId))
    ),
    db.getDoc<{ transactionId: string }>(
      'idempotencyKeys',
      makeIdempotencyKey('ledger', makeIdempotencyKey('dep_refund', payment.providerPaymentId))
    ),
  ]);
  if (financeIdem || paymentIdem) {
    return {
      activated: false,
      user,
      userWallet: userWallet ?? { uid: payment.uid, baseCurrency: 'USD', availableBalanceCents: 0, reservedBalanceCents: 0, fundedBalanceCents: 0, depositFundedCents: 0, bonusFundedCents: 0, pendingRewardsCents: 0, totalDepositsCents: 0, totalInvestedCents: 0, totalWithdrawalsCents: 0, totalRewardsEarnedCents: 0, balancesByCurrency: {}, updatedAt: nowIso },
      finance: finance ?? { netRevenueCents: 0, reserveCents: 0, distributedCents: 0, updatedAt: nowIso },
      commissions: [],
      totalClawedBack: 0,
      totalCommissionPaid: 0,
      alreadyProcessed: true,
    };
  }

  const activated = Boolean(user && (userWallet?.totalInvestedCents ?? 0) >= payment.requestedAmountCents);
  const ancestorWallets = activated
    ? await Promise.all(commissionRows.map((r) => db.getDoc<WalletDoc>('wallets', r.data.uid)))
    : [];
  const commissions: CommissionRefundItem[] = activated
    ? commissionRows.map((r, i) => {
        const w = ancestorWallets[i] ?? {
          uid: r.data.uid,
          baseCurrency: 'USD' as const,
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
          updatedAt: nowIso,
        };
        return {
          ancestorUid: r.data.uid,
          amountCents: r.data.amountCents,
          clawbackCents: Math.min(r.data.amountCents, Math.max(0, w.availableBalanceCents)),
          wallet: w,
          ledgerTransactionId: r.data.transactionId,
        };
      })
    : [];
  const totalClawedBack = commissions.reduce((s, c) => s + c.clawbackCents, 0);
  const totalCommissionPaid = commissions.reduce((s, c) => s + c.amountCents, 0);
  return {
    activated,
    user,
    userWallet: userWallet ?? {
      uid: payment.uid,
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
      updatedAt: nowIso,
    },
    finance: finance ?? { netRevenueCents: 0, reserveCents: 0, distributedCents: 0, updatedAt: nowIso },
    commissions,
    totalClawedBack,
    totalCommissionPaid,
    alreadyProcessed: false,
  };
}

/**
 * WRITES ONLY: executes refund reversal + commission clawback + finance adjustment.
 * `postLedgerTransactionInTx` performs its own reads, so it must be called first
 * before any other writes in the transaction.
 */
export async function executeRefundClawbackInTx(
  tx: TxContext,
  plan: RefundClawbackPlan,
  payment: PaymentDoc,
  nowIso: string
): Promise<{ transactionId: string; clawedBackCents: number }> {
  const mainIdemKey = makeIdempotencyKey('dep_refund', payment.providerPaymentId);
  const activated = plan.activated;

  // All transaction reads up front (points reversal + ledger idempotency/wallet).
  const pointsReversal = activated
    ? await planReferralPointsReversal(tx, payment.uid, nowIso)
    : null;

  // 1) Main reversal ledger entry (reads its own idempotency + wallet first).
  const revRes = await postLedgerTransactionInTx(tx, {
    uid: payment.uid,
    transactionType: 'deposit_refund',
    amountCents: payment.requestedAmountCents,
    currency: 'USD',
    direction: 'debit',
    sourceReference: payment.paymentId,
    reversesTransactionId: payment.creditedLedgerTxId,
    idempotencyKey: mainIdemKey,
    description: `Refund reversal for deposit ${payment.paymentId}`,
    lines: activated
      ? [
          { accountCode: `USER_INVESTED:${payment.uid}`, direction: 'debit', amountCents: payment.requestedAmountCents },
          { accountCode: 'CLEARING_DEPOSITS', direction: 'credit', amountCents: payment.requestedAmountCents },
        ]
      : [
          { accountCode: `FUNDED_BALANCE:${payment.uid}`, direction: 'debit', amountCents: payment.requestedAmountCents },
          { accountCode: 'CLEARING_DEPOSITS', direction: 'credit', amountCents: payment.requestedAmountCents },
        ],
    walletDelta: activated
      ? {
          fundedDeltaCents: 0,
          depositFundedDeltaCents: 0,
          bonusFundedDeltaCents: 0,
          totalInvestedDeltaCents: -Math.min(payment.requestedAmountCents, plan.userWallet.totalInvestedCents ?? 0),
          totalDepositsDeltaCents: -payment.requestedAmountCents,
        }
      : {
          fundedDeltaCents: -payment.requestedAmountCents,
          depositFundedDeltaCents: -payment.requestedAmountCents,
          bonusFundedDeltaCents: 0,
          totalDepositsDeltaCents: -payment.requestedAmountCents,
        },
    nowIso,
  });
  if (pointsReversal) writePointsReversalInTx(tx, pointsReversal);

  // 2) Clawback paid referral commissions from upline available balances.
  let clawedBackCents = 0;
  for (const c of plan.commissions) {
    if (c.clawbackCents <= 0) continue;
    const transactionId = generateId('tx');
    const journalId = generateId('jrn');
    const idemKey = makeIdempotencyKey('dep_refund_clawback', `${payment.providerPaymentId}:${c.ancestorUid}`);
    const nextAvailable = c.wallet.availableBalanceCents - c.clawbackCents;
    tx.set({ collection: 'wallets', id: c.ancestorUid }, {
      ...c.wallet,
      availableBalanceCents: nextAvailable,
      updatedAt: nowIso,
    });
    tx.set({ collection: 'ledger', id: transactionId }, {
      transactionId,
      journalId,
      uid: c.ancestorUid,
      transactionType: 'adjustment_reversal',
      amountCents: c.clawbackCents,
      currency: 'USD',
      direction: 'debit',
      sourceReference: payment.paymentId,
      reversesTransactionId: c.ledgerTransactionId,
      status: 'posted',
      idempotencyKey: idemKey,
      balanceAfterCents: nextAvailable,
      reservedAfterCents: c.wallet.reservedBalanceCents,
      fundedAfterCents: c.wallet.fundedBalanceCents,
      description: `Commission clawback for refunded deposit ${payment.paymentId}`,
      createdAt: nowIso,
    } as LedgerDoc);
    tx.set({ collection: 'ledgerEntries', id: journalId }, {
      journalId,
      transactionId,
      uid: c.ancestorUid,
      transactionType: 'adjustment_reversal',
      currency: 'USD',
      lines: [
        { accountCode: `USER_AVAILABLE:${c.ancestorUid}`, direction: 'debit', amountCents: c.clawbackCents },
        { accountCode: 'COMPANY_REVENUE', direction: 'credit', amountCents: c.clawbackCents },
      ],
      totalDebitCents: c.clawbackCents,
      totalCreditCents: c.clawbackCents,
      sourceReference: payment.paymentId,
      idempotencyKey: idemKey,
      createdAt: nowIso,
    });
    tx.set({ collection: 'idempotencyKeys', id: makeIdempotencyKey('ledger', idemKey) }, {
      transactionId,
      key: idemKey,
      createdAt: nowIso,
    });
    createNotificationInTx(tx, {
      uid: c.ancestorUid,
      category: 'security',
      title: 'Commission reversed after deposit refund',
      message: `$${(c.clawbackCents / 100).toFixed(2)} was reversed from your balance because a referred deposit was refunded.`,
      severity: 'warning',
      metadata: { paymentId: payment.paymentId, amountCents: c.clawbackCents },
    }, nowIso);
    clawedBackCents += c.clawbackCents;
  }

  // 3) Adjust Auto Pool net revenue & reserve for the reversed deposit.
  const netReversed = Math.max(0, payment.requestedAmountCents - clawedBackCents);
  const reserveReversed = Math.min(
    plan.finance.reserveCents,
    Math.floor((netReversed * AUTO_POOL_RESERVE_BPS) / TOTAL_BPS)
  );
  tx.set({ collection: 'companyFinance', id: 'autoPool' }, {
    ...plan.finance,
    netRevenueCents: Math.max(0, plan.finance.netRevenueCents - netReversed),
    reserveCents: plan.finance.reserveCents - reserveReversed,
    updatedAt: nowIso,
  });

  // 4) If the member's investment is fully reversed, deactivate their account.
  if (activated && plan.user && (plan.userWallet.totalInvestedCents ?? 0) <= payment.requestedAmountCents) {
    tx.set({ collection: 'users', id: payment.uid }, {
      ...plan.user,
      accountStatus: 'inactive',
      kycNote: `Membership refunded (${payment.paymentId})`,
      updatedAt: nowIso,
    });
  }

  tx.set({ collection: 'payments', id: payment.paymentId }, {
    ...payment,
    paymentStatus: 'refunded',
    refundLedgerTxId: revRes.transactionId,
    flagged: true,
    flagReason: `REFUNDED_AFTER_ACTIVATION: clawed back $${(clawedBackCents / 100).toFixed(2)} of commissions`,
    updatedAt: nowIso,
  });
  createNotificationInTx(tx, {
    uid: payment.uid,
    category: 'deposit',
    title: 'Deposit refunded',
    message: `Deposit ${payment.paymentId} ($${(payment.requestedAmountCents / 100).toFixed(2)}) was refunded and your membership investment was reversed.`,
    severity: 'warning',
    metadata: { paymentId: payment.paymentId },
  }, nowIso);

  return { transactionId: revRes.transactionId, clawedBackCents };
}
