import { generateId } from '../lib/crypto';
import type {
  AdminLogDoc,
  LedgerJournalDoc,
  PaymentDoc,
  ReferralDoc,
  ReconciliationReportDoc,
  RewardDoc,
  SaleDoc,
  UserDoc,
  UserRole,
  WalletDoc,
  WithdrawalDoc,
} from '../types/domain';
import { getPoolFinance } from './autoPoolService';
import type { DbAdapter } from './firestoreAdapter';
import type { NowPaymentsClient } from './nowpaymentsClient';

export async function writeAdminLog(
  db: DbAdapter,
  input: {
    adminId: string;
    adminEmail: string;
    adminRole: UserRole;
    action: string;
    affectedCollection: string;
    affectedRecord: string;
    previousValue: Record<string, unknown> | null;
    newValue: Record<string, unknown> | null;
    reason: string;
    ipHash: string;
  }
): Promise<AdminLogDoc> {
  const doc: AdminLogDoc = {
    logId: generateId('alog'),
    ...input,
    timestamp: new Date().toISOString(),
  };
  await db.setDoc('adminLogs', doc.logId, doc);
  return doc;
}

/**
 * Full financial reconciliation report:
 * - Verifies every double-entry journal balances (sum(debits) === sum(credits)).
 * - Recomputes every user's available balance from immutable ledger entries and compares to wallets/.
 * - Checks pending NOWPayments payments against live provider status when requested.
 */
export async function runFinancialReconciliation(
  db: DbAdapter,
  triggeredBy: string,
  npClient?: NowPaymentsClient
): Promise<ReconciliationReportDoc> {
  const nowIso = new Date().toISOString();
  const [wallets, journals, payments, withdrawals, rewards, sales] = await Promise.all([
    db.listAll<WalletDoc>('wallets'),
    db.listAll<LedgerJournalDoc>('ledgerEntries'),
    db.listAll<PaymentDoc>('payments'),
    db.listAll<WithdrawalDoc>('withdrawals'),
    db.listAll<RewardDoc>('rewards'),
    db.listAll<SaleDoc>('sales'),
  ]);

  let unbalancedJournals = 0;
  const ledgerAvailByUid = new Map<string, number>();

  for (const { data: j } of journals) {
    let deb = 0;
    let cred = 0;
    for (const line of j.lines) {
      if (line.direction === 'debit') deb += line.amountCents;
      else cred += line.amountCents;
      if (line.accountCode.startsWith('USER_AVAILABLE:')) {
        const uid = line.accountCode.slice('USER_AVAILABLE:'.length);
        const prev = ledgerAvailByUid.get(uid) ?? 0;
        ledgerAvailByUid.set(
          uid,
          line.direction === 'credit' ? prev + line.amountCents : prev - line.amountCents
        );
      }
    }
    if (deb !== cred) unbalancedJournals++;
  }

  const walletDiscrepancies: ReconciliationReportDoc['walletDiscrepancies'] = [];
  for (const { data: w } of wallets) {
    const ledgerAvail = ledgerAvailByUid.get(w.uid) ?? 0;
    if (ledgerAvail !== w.availableBalanceCents) {
      walletDiscrepancies.push({
        uid: w.uid,
        walletAvailableCents: w.availableBalanceCents,
        ledgerAvailableCents: ledgerAvail,
        differenceCents: w.availableBalanceCents - ledgerAvail,
      });
    }
  }

  const providerMismatches: ReconciliationReportDoc['providerMismatches'] = [];
  let providerPaymentsChecked = 0;
  if (npClient) {
    const activePayments = payments.filter(
      (p) => !p.data.credited && ['waiting', 'confirming', 'confirmed', 'sending'].includes(p.data.paymentStatus)
    );
    for (const { data: p } of activePayments.slice(0, 25)) {
      try {
        const live = await npClient.getPaymentStatus(p.providerPaymentId);
        providerPaymentsChecked++;
        if (live.payment_status.toLowerCase() !== p.paymentStatus.toLowerCase()) {
          providerMismatches.push({
            paymentId: p.paymentId,
            providerPaymentId: p.providerPaymentId,
            internalStatus: p.paymentStatus,
            providerStatus: live.payment_status,
          });
        }
      } catch {
        // Provider unreachable for this item — do not abort full report
      }
    }
  }

  const totalDepositsCents = payments
    .filter((p) => p.data.credited)
    .reduce((s, p) => s + (p.data.receivedAmountCents ?? p.data.requestedAmountCents), 0);

  const totalWithdrawalsCompletedCents = withdrawals
    .filter((w) => w.data.status === 'completed')
    .reduce((s, w) => s + w.data.amountCents, 0);

  const totalWithdrawalsReservedCents = withdrawals
    .filter((w) => ['pending_review', 'approved', 'submitted', 'processing'].includes(w.data.status))
    .reduce((s, w) => s + w.data.amountCents, 0);

  const totalRewardsPendingCents = rewards
    .filter((r) => r.data.status === 'pending' || r.data.status === 'approved')
    .reduce((s, r) => s + r.data.amountCents, 0);

  const totalRewardsPaidCents = rewards
    .filter((r) => r.data.status === 'paid')
    .reduce((s, r) => s + r.data.amountCents, 0);

  const totalVerifiedSalesCents = sales
    .filter((s) => s.data.status === 'verified')
    .reduce((sum, s) => sum + s.data.netRevenueCents, 0);

  const report: ReconciliationReportDoc = {
    reportId: generateId('rec'),
    triggeredBy,
    totalWalletsChecked: wallets.length,
    walletDiscrepancies,
    unbalancedJournals,
    totalDepositsCents,
    totalWithdrawalsCompletedCents,
    totalWithdrawalsReservedCents,
    totalRewardsPendingCents,
    totalRewardsPaidCents,
    totalVerifiedSalesCents,
    providerPaymentsChecked,
    providerMismatches,
    healthy:
      unbalancedJournals === 0 &&
      walletDiscrepancies.length === 0 &&
      providerMismatches.length === 0,
    createdAt: nowIso,
  };

  await db.setDoc('reconciliationReports', report.reportId, report);
  return report;
}

export async function getAdminOverview(db: DbAdapter) {
  const [users, payments, withdrawals, rewards, sales, referrals, matrixMeta, reports] =
    await Promise.all([
      db.listAll<UserDoc>('users'),
      db.listAll<PaymentDoc>('payments'),
      db.listAll<WithdrawalDoc>('withdrawals'),
      db.listAll<RewardDoc>('rewards'),
      db.listAll<SaleDoc>('sales'),
      db.listAll<ReferralDoc>('referrals'),
      db.getDoc<{ totalNodes: number; maxLevel: number; rootUid: string | null }>(
        'matrixMeta',
        'global'
      ),
      db.query<ReconciliationReportDoc>('reconciliationReports', {
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        limit: 1,
      }),
    ]);

  const verifiedSalesCents = sales
    .filter((s) => s.data.status === 'verified')
    .reduce((sum, s) => sum + s.data.netRevenueCents, 0);
  const verifiedDepositsCents = payments
    .filter((p) => p.data.credited && !p.data.refundLedgerTxId)
    .reduce((sum, p) => sum + (p.data.receivedAmountCents ?? p.data.requestedAmountCents), 0);
  const completedWithdrawalsCents = withdrawals
    .filter((w) => w.data.status === 'completed')
    .reduce((sum, w) => sum + w.data.amountCents, 0);
  const outstandingRewardsCents = rewards
    .filter((r) => r.data.status === 'pending' || r.data.status === 'approved')
    .reduce((sum, r) => sum + r.data.amountCents, 0);
  const paidRewardsCents = rewards
    .filter((r) => r.data.status === 'paid')
    .reduce((sum, r) => sum + r.data.amountCents, 0);
  const withdrawalFeesCents = withdrawals
    .filter((w) => w.data.status === 'completed')
    .reduce((sum, w) => sum + w.data.feeCents, 0);

  return {
    totalUsers: users.length,
    activeUsers: users.filter((u) => u.data.accountStatus === 'active').length,
    verifiedUsers: users.filter((u) => u.data.verificationStatus === 'verified').length,
    pendingVerifications: users.filter((u) => u.data.verificationStatus === 'pending').length,
    suspendedUsers: users.filter((u) => u.data.accountStatus === 'suspended').length,
    totalVerifiedSalesCents: verifiedSalesCents,
    totalVerifiedDepositsCents: verifiedDepositsCents,
    totalCompletedWithdrawalsCents: completedWithdrawalsCents,
    pendingDepositsCount: payments.filter((p) =>
      ['waiting', 'confirming', 'confirmed', 'sending'].includes(p.data.paymentStatus)
    ).length,
    pendingWithdrawalsCount: withdrawals.filter((w) =>
      ['pending_review', 'approved', 'submitted', 'processing'].includes(w.data.status)
    ).length,
    failedPaymentsCount: payments.filter((p) =>
      ['failed', 'expired', 'partially_paid', 'underpaid'].includes(p.data.paymentStatus)
    ).length,
    flaggedPaymentsCount: payments.filter((p) => p.data.flagged).length,
    flaggedWithdrawalsCount: withdrawals.filter((w) => w.data.riskStatus === 'high').length,
    flaggedReferralsCount: referrals.filter((r) => r.data.attributionStatus === 'flagged').length,
    totalReferrals: referrals.filter((r) =>
      users.some((u) => u.id === r.data.referredUserId && u.data.accountStatus === 'active')
    ).length,
    outstandingRewardsCents,
    paidRewardsCents,
    availableCompanyRevenueCents: Math.max(
      0,
      verifiedSalesCents + withdrawalFeesCents - outstandingRewardsCents - paidRewardsCents
    ),
    poolReserveCents: (await getPoolFinance(db)).reserveCents,
    matrix: {
      totalNodes: matrixMeta?.totalNodes ?? 0,
      maxLevel: matrixMeta?.maxLevel ?? 0,
      rootUid: matrixMeta?.rootUid ?? null,
    },
    latestReconciliation: reports[0]?.data ?? null,
  };
}
