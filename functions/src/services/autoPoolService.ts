import { generateId, makeIdempotencyKey } from '../lib/crypto';
import {
  AUTO_POOL_MAX_LEVEL,
  AUTO_POOL_RESERVE_BPS,
  TOTAL_BPS,
  calculateEqualSplit,
  calculateWeightedSplit,
  cumulativeNodesThroughLevel,
  requiredPositionsForLevel,
  validatePoolLevelConfigs,
} from '../config/autoPool';
import { createNotification } from './notificationService';
import type { DbAdapter, TxContext } from './firestoreAdapter';
import type {
  MatrixCompletionDoc,
  MatrixMetaDoc,
  MatrixNodeDoc,
  PoolAllocationDoc,
  PoolConfigDoc,
  ReferralDoc,
  PoolFinanceDoc,
  PoolLevelConfig,
  PoolPeriodDoc,
  PoolSplitMode,
  UserDoc,
  WalletDoc,
} from '../types/domain';
import { createEmptyWallet } from './ledgerService';

const FINANCE_DOC_ID = 'companyFinance';
const FINANCE_AUTO_POOL_DOC_ID = 'autoPool';
const POOL_CONFIG_ACTIVE_ID = 'active';

export async function getPoolFinance(db: DbAdapter): Promise<PoolFinanceDoc> {
  const doc = await db.getDoc<PoolFinanceDoc>(FINANCE_DOC_ID, FINANCE_AUTO_POOL_DOC_ID);
  return doc ?? { netRevenueCents: 0, reserveCents: 0, distributedCents: 0, updatedAt: new Date().toISOString() };
}

export async function getActivePoolConfig(db: DbAdapter): Promise<PoolConfigDoc | null> {
  return db.getDoc<PoolConfigDoc>('poolConfigs', POOL_CONFIG_ACTIVE_ID);
}

/**
 * Called inside an activation transaction AFTER all reads: allocates 20% of the
 * net revenue increment (activation $20 minus referral commissions) into the
 * Auto Pool reserve, with an immutable balanced ledger entry.
 */
export function postReserveInTx(
  tx: TxContext,
  current: PoolFinanceDoc,
  netRevenueIncrementCents: number,
  nowIso: string
): PoolFinanceDoc {
  if (netRevenueIncrementCents <= 0) return current;
  const reserveDelta = Math.floor((netRevenueIncrementCents * AUTO_POOL_RESERVE_BPS) / TOTAL_BPS);
  const next: PoolFinanceDoc = {
    netRevenueCents: current.netRevenueCents + netRevenueIncrementCents,
    reserveCents: current.reserveCents + reserveDelta,
    distributedCents: current.distributedCents,
    updatedAt: nowIso,
  };
  tx.set({ collection: FINANCE_DOC_ID, id: FINANCE_AUTO_POOL_DOC_ID }, next);
  if (reserveDelta > 0) {
    const transactionId = generateId('tx');
    const journalId = generateId('jrn');
    const idemKey = makeIdempotencyKey('autopool_reserve', `${nowIso}:${netRevenueIncrementCents}:${transactionId}`);
    tx.set({ collection: 'ledger', id: transactionId }, {
      transactionId,
      journalId,
      uid: 'PLATFORM',
      transactionType: 'autopool_reserve',
      amountCents: reserveDelta,
      currency: 'USD',
      direction: 'credit',
      sourceReference: 'COMPANY_REVENUE',
      reversesTransactionId: null,
      status: 'posted',
      idempotencyKey: idemKey,
      balanceAfterCents: 0,
      reservedAfterCents: 0,
      fundedAfterCents: 0,
      description: 'Auto Pool reserve allocation (20% of company net revenue)',
      createdAt: nowIso,
    });
    tx.set({ collection: 'ledgerEntries', id: journalId }, {
      journalId,
      transactionId,
      uid: 'PLATFORM',
      transactionType: 'autopool_reserve',
      currency: 'USD',
      lines: [
        { accountCode: 'COMPANY_REVENUE', direction: 'debit', amountCents: reserveDelta },
        { accountCode: 'AUTO_POOL_RESERVE', direction: 'credit', amountCents: reserveDelta },
      ],
      totalDebitCents: reserveDelta,
      totalCreditCents: reserveDelta,
      sourceReference: 'COMPANY_REVENUE',
      idempotencyKey: idemKey,
      createdAt: nowIso,
    });
  }
  return next;
}

/** Reads global matrix progress and level completion docs prior to any writes. */
export async function planAutoPoolCompletions(db: DbAdapter, nowIso: string) {
  const meta = (await db.getDoc<MatrixMetaDoc>('matrixMeta', 'global')) ?? null;
  const totalNodes = meta?.totalNodes ?? 0;
  const completions = await Promise.all(
    Array.from({ length: AUTO_POOL_MAX_LEVEL }, (_, i) =>
      db.getDoc<MatrixCompletionDoc>('matrixCompletions', `L${i + 1}`)
    )
  );
  return { totalNodes, completions, nowIso };
}

/** Creates one deterministic completion record per completed level + admin notifications. */
export async function syncAutoPoolCompletions(db: DbAdapter): Promise<MatrixCompletionDoc[]> {
  const { totalNodes, completions, nowIso } = await planAutoPoolCompletions(db, new Date().toISOString());
  const newlyCompleted: MatrixCompletionDoc[] = [];
  for (let level = 1; level <= AUTO_POOL_MAX_LEVEL; level++) {
    const required = requiredPositionsForLevel(level);
    if (totalNodes < cumulativeNodesThroughLevel(level)) break;
    if (completions[level - 1]) continue;
    const doc: MatrixCompletionDoc = {
      level,
      requiredPositions: required,
      completedPositions: required,
      completedAt: nowIso,
      completionEventId: generateId('cmp'),
      completionStatus: 'completed',
      released: false,
      releaseEventId: null,
    };
    newlyCompleted.push(doc);
  }
  if (newlyCompleted.length === 0) return [];

  await db.runTransaction(async (tx) => {
    for (const doc of newlyCompleted) {
      const ref = { collection: 'matrixCompletions', id: `L${doc.level}` };
      const snap = await tx.get<MatrixCompletionDoc>(ref);
      if (snap.exists && snap.data()) continue;
      tx.set(ref, doc);
    }
  });
  // Notify admins outside the transaction (best-effort, non-financial).
  const admins = (await db.listAll<UserDoc>('users')).filter((u) =>
    ['support', 'finance', 'super_admin'].includes(u.data.role)
  );
  for (const doc of newlyCompleted) {
    for (const admin of admins) {
      await createNotification(db, {
        uid: admin.id,
        category: 'system',
        title: `Auto Pool Level ${doc.level} completed`,
        message: `Level ${doc.level} (${doc.requiredPositions.toLocaleString()} positions) just filled. Set your level percentage and release when ready.`,
        severity: 'success',
        metadata: { autoPoolLevel: doc.level, completionEventId: doc.completionEventId },
      });
    }
  }
  return newlyCompleted;
}

export interface AutoPoolLevelProgress {
  level: number;
  requiredPositions: number;
  filledPositions: number;
  completionPercent: number;
  completed: boolean;
  completedAt: string | null;
  released: boolean;
  releaseEventId: string | null;
}

export function calculateLevelProgress(
  totalNodes: number,
  completions: Array<MatrixCompletionDoc | null>
): AutoPoolLevelProgress[] {
  return Array.from({ length: AUTO_POOL_MAX_LEVEL }, (_, i) => {
    const level = i + 1;
    const requiredPositions = requiredPositionsForLevel(level);
    const startIndex = 2 ** level - 1; // nodes in levels 0..(level-1)
    const filledPositions = Math.max(0, Math.min(requiredPositions, totalNodes - startIndex));
    const completion = completions[i];
    return {
      level,
      requiredPositions,
      filledPositions,
      completionPercent: Math.round((filledPositions / requiredPositions) * 10000) / 100,
      completed: filledPositions === requiredPositions,
      completedAt: completion?.completedAt ?? null,
      released: Boolean(completion?.released),
      releaseEventId: completion?.releaseEventId ?? null,
    };
  });
}

export async function getAutoPoolOverview(db: DbAdapter) {
  const { totalNodes, completions } = await planAutoPoolCompletions(db, new Date().toISOString());
  const levels = calculateLevelProgress(totalNodes, completions);
  const [finance, config, periods] = await Promise.all([
    getPoolFinance(db),
    getActivePoolConfig(db),
    db.listAll<PoolPeriodDoc>('poolPeriods'),
  ]);
  const posted = periods
    .map((p) => p.data)
    .filter((p) => p.stage === 'POSTED')
    .sort((a, b) => b.postedAt?.localeCompare(a.postedAt ?? '') ?? 0);
  return {
    totalLevels: AUTO_POOL_MAX_LEVEL,
    totalNodes,
    completedLevels: levels.filter((l) => l.completed).length,
    inProgressLevels: levels.filter((l) => !l.completed && l.filledPositions > 0).length,
    levels,
    finance,
    config,
    lastDistribution: posted[0] ?? null,
    distributionCount: posted.length,
  };
}

export async function savePoolConfig(db: DbAdapter, levels: PoolLevelConfig[], adminUid: string): Promise<PoolConfigDoc> {
  validatePoolLevelConfigs(levels);
  const existing = await db.listAll<PoolConfigDoc>('poolConfigs');
  const version = existing.length + 1;
  const doc: PoolConfigDoc = {
    version,
    levels: levels.map((l) => ({ level: l.level, percentBps: l.percentBps })),
    reserveBps: AUTO_POOL_RESERVE_BPS,
    createdBy: adminUid,
    createdAt: new Date().toISOString(),
  };
  await db.setDoc('poolConfigs', `v${version}`, doc);
  await db.setDoc('poolConfigs', POOL_CONFIG_ACTIVE_ID, doc);
  return doc;
}

export async function getEligibleMatrixMembers(db: DbAdapter, level: number) {
  const all = await db.listAll<MatrixNodeDoc>('matrix');
  return all
    .map((n) => n.data)
    .filter((n) => n.level <= level)
    .map((n) => ({ uid: n.uid, username: n.username, matrixLevel: n.level }))
    .sort((a, b) => a.matrixLevel - b.matrixLevel || a.username.localeCompare(b.username));
}

/** Members with at least one activated referral (registered through their link). */
export async function getActiveReferrerUids(db: DbAdapter): Promise<string[]> {
  const [users, referrals] = await Promise.all([
    db.listAll<UserDoc>('users'),
    db.listAll<ReferralDoc>('referrals'),
  ]);
  const activeUids = new Set(users.filter((u) => u.data.accountStatus === 'active').map((u) => u.id));
  const referrers = new Set<string>();
  for (const { data: r } of referrals) {
    if (activeUids.has(r.referredUserId)) referrers.add(r.sponsorId);
  }
  return [...referrers];
}

export function validateStageTransition(from: PoolPeriodDoc['stage'], to: PoolPeriodDoc['stage']): void {
  const allowed: Record<PoolPeriodDoc['stage'], PoolPeriodDoc['stage'][]> = {
    DRAFT: ['SNAPSHOTTED'],
    SNAPSHOTTED: ['CALCULATED'],
    CALCULATED: ['REVIEWED'],
    REVIEWED: ['APPROVED'],
    APPROVED: ['POSTED'],
    POSTED: [],
  };
  if (!allowed[from].includes(to)) throw new Error(`INVALID_POOL_STAGE:${from}->${to}`);
}

export function calculatePoolAllocations(
  fundingCents: number,
  members: Array<{ uid: string; username: string; matrixLevel: number }>,
  mode: PoolSplitMode,
  activeReferrers?: Set<string>
) {
  return mode === 'weighted'
    ? calculateWeightedSplit(fundingCents, members, activeReferrers)
    : calculateEqualSplit(fundingCents, members, activeReferrers);
}
