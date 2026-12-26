import { generateId, makeIdempotencyKey } from '../lib/crypto';
import { TOTAL_BPS } from '../config/autoPool';
import {
  calculatePoolAllocations,
  getActiveReferrerUids,
  getEligibleMatrixMembers,
  validateStageTransition,
} from './autoPoolService';
import { createNotification, createNotificationInTx } from './notificationService';
import type { DbAdapter } from './firestoreAdapter';
import type {
  MatrixCompletionDoc,
  PoolAllocationDoc,
  PoolConfigDoc,
  PoolFinanceDoc,
  PoolPeriodDoc,
  PoolSplitMode,
  UserDoc,
  WalletDoc,
} from '../types/domain';
import { createEmptyWallet } from './ledgerService';

function requirePeriod(db: DbAdapter, periodId: string): Promise<PoolPeriodDoc | null> {
  return db.getDoc<PoolPeriodDoc>('poolPeriods', periodId);
}

function assertStage(period: PoolPeriodDoc, expected: PoolPeriodDoc['stage']) {
  if (period.stage !== expected) {
    throw new Error(`INVALID_POOL_STAGE:${period.stage}->expected:${expected}`);
  }
}

export async function createPoolPeriod(
  db: DbAdapter,
  input: {
    level: number;
    percentBps: number;
    splitMode: PoolSplitMode;
    boostActiveReferrers: boolean;
    admin: UserDoc;
  }
): Promise<PoolPeriodDoc> {
  const completion = await db.getDoc<MatrixCompletionDoc>('matrixCompletions', `L${input.level}`);
  if (!completion || completion.completionStatus !== 'completed') {
    throw new Error('POOL_LEVEL_NOT_COMPLETED');
  }
  if (completion.released) throw new Error('POOL_LEVEL_ALREADY_RELEASED');
  const existing = await db.query<PoolPeriodDoc>('poolPeriods', {
    filters: [{ field: 'level', op: '==', value: input.level }],
    limit: 20,
  });
  if (existing.some((p) => p.data.stage !== 'POSTED')) {
    throw new Error('POOL_PERIOD_ALREADY_IN_PROGRESS');
  }
  const config = await db.getDoc<PoolConfigDoc>('poolConfigs', 'active');
  if (!config) throw new Error('POOL_CONFIG_NOT_SET');
  const configured = config.levels.find((l) => l.level === input.level);
  if (!configured || configured.percentBps <= 0 || input.percentBps > configured.percentBps) {
    throw new Error('POOL_PERCENT_EXCEEDS_CONFIG');
  }
  if (!Number.isInteger(input.percentBps) || input.percentBps <= 0 || input.percentBps > TOTAL_BPS) {
    throw new Error('INVALID_POOL_PERCENT');
  }
  const finance = await db.getDoc<PoolFinanceDoc>('companyFinance', 'autoPool');
  if (!finance || finance.reserveCents <= 0) throw new Error('POOL_RESERVE_EMPTY');

  const nowIso = new Date().toISOString();
  const period: PoolPeriodDoc = {
    periodId: generateId('pool'),
    level: input.level,
    percentBps: input.percentBps,
    splitMode: input.splitMode,
    boostActiveReferrers: input.boostActiveReferrers,
    configVersion: config.version,
    stage: 'DRAFT',
    fundingCents: 0,
    allocatedCents: 0,
    remainderCents: 0,
    eligibleCount: 0,
    snapshot: null,
    createdBy: input.admin.uid,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await db.setDoc('poolPeriods', period.periodId, period);
  return period;
}

export async function snapshotPoolPeriod(db: DbAdapter, periodId: string, adminUid: string): Promise<PoolPeriodDoc> {
  const period = await requirePeriod(db, periodId);
  if (!period) throw new Error('POOL_PERIOD_NOT_FOUND');
  assertStage(period, 'DRAFT');
  validateStageTransition(period.stage, 'SNAPSHOTTED');

  const [finance, config, members, activeReferrerUids, allPeriods] = await Promise.all([
    db.getDoc<PoolFinanceDoc>('companyFinance', 'autoPool'),
    db.getDoc<PoolConfigDoc>('poolConfigs', `v${period.configVersion}`),
    getEligibleMatrixMembers(db, period.level),
    getActiveReferrerUids(db),
    db.listAll<PoolPeriodDoc>('poolPeriods'),
  ]);
  // Serialise distributions globally so two levels cannot snapshot the same reserve.
  const activeOther = allPeriods.find(
    (p) => p.id !== periodId && p.data.stage !== 'DRAFT' && p.data.stage !== 'POSTED'
  );
  if (activeOther) throw new Error('POOL_DISTRIBUTION_IN_PROGRESS');
  if (!finance || finance.reserveCents <= 0) throw new Error('POOL_RESERVE_EMPTY');
  if (!config) throw new Error('POOL_CONFIG_NOT_SET');
  const fundingCents = Math.floor((finance.reserveCents * period.percentBps) / TOTAL_BPS);
  if (fundingCents <= 0) throw new Error('POOL_FUNDING_TOO_SMALL');
  if (members.length === 0) throw new Error('POOL_NO_ELIGIBLE_MEMBERS');

  const frozen: PoolPeriodDoc = {
    ...period,
    stage: 'SNAPSHOTTED',
    fundingCents,
    eligibleCount: members.length,
    snapshot: {
      eligibleMembers: members,
      activeReferrerUids,
      reserveCents: finance.reserveCents,
      takenAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  };
  await db.setDoc('poolPeriods', periodId, frozen);
  return frozen;
}

export async function calculatePoolPeriod(db: DbAdapter, periodId: string): Promise<PoolPeriodDoc> {
  const period = await requirePeriod(db, periodId);
  if (!period) throw new Error('POOL_PERIOD_NOT_FOUND');
  assertStage(period, 'SNAPSHOTTED');
  validateStageTransition(period.stage, 'CALCULATED');
  if (!period.snapshot) throw new Error('POOL_SNAPSHOT_MISSING');

  const activeReferrers = period.boostActiveReferrers
    ? new Set(period.snapshot.activeReferrerUids)
    : undefined;
  const result = calculatePoolAllocations(
    period.fundingCents,
    period.snapshot.eligibleMembers,
    period.splitMode,
    activeReferrers
  );
  const nowIso = new Date().toISOString();
  const allocatedCents = result.allocations.reduce((s, a) => s + a.amountCents, 0);

  await db.runTransaction(async (tx) => {
    const ref = { collection: 'poolPeriods', id: periodId };
    const snap = await tx.get<PoolPeriodDoc>(ref);
    const current = snap.exists && snap.data() ? snap.data()! : period;
    assertStage(current, 'SNAPSHOTTED');
    for (const a of result.allocations) {
      if (a.amountCents <= 0) continue;
      const doc: PoolAllocationDoc = {
        allocationId: `${periodId}_${a.uid}`,
        periodId,
        level: current.level,
        uid: a.uid,
        username: a.username,
        matrixLevel: a.matrixLevel,
        amountCents: a.amountCents,
        createdAt: nowIso,
      };
      tx.set({ collection: 'poolAllocations', id: doc.allocationId }, doc);
    }
    tx.set(ref, {
      ...current,
      stage: 'CALCULATED',
      allocatedCents,
      remainderCents: current.fundingCents - allocatedCents,
      updatedAt: nowIso,
    });
  });
  const updated = await requirePeriod(db, periodId);
  return updated!;
}

export async function reviewPoolPeriod(db: DbAdapter, periodId: string, reviewerUid: string): Promise<PoolPeriodDoc> {
  const period = await requirePeriod(db, periodId);
  if (!period) throw new Error('POOL_PERIOD_NOT_FOUND');
  assertStage(period, 'CALCULATED');
  validateStageTransition(period.stage, 'REVIEWED');
  const updated: PoolPeriodDoc = {
    ...period,
    stage: 'REVIEWED',
    reviewerUid,
    reviewedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await db.setDoc('poolPeriods', periodId, updated);
  return updated;
}

export async function approvePoolPeriod(
  db: DbAdapter,
  periodId: string,
  approverUid: string,
  allowSingleAdmin = false
): Promise<PoolPeriodDoc> {
  const period = await requirePeriod(db, periodId);
  if (!period) throw new Error('POOL_PERIOD_NOT_FOUND');
  assertStage(period, 'REVIEWED');
  validateStageTransition(period.stage, 'APPROVED');
  if (approverUid === period.createdBy && !allowSingleAdmin) {
    throw new Error('SEPARATE_APPROVER_REQUIRED');
  }
  const updated: PoolPeriodDoc = {
    ...period,
    stage: 'APPROVED',
    approverUid,
    approvedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await db.setDoc('poolPeriods', periodId, updated);
  return updated;
}

/** Posts an APPROVED distribution atomically with immutable balanced ledger entries. */
export async function postPoolPeriod(db: DbAdapter, periodId: string, adminUid: string): Promise<PoolPeriodDoc> {
  const period = await requirePeriod(db, periodId);
  if (!period) throw new Error('POOL_PERIOD_NOT_FOUND');
  if (period.stage === 'POSTED') return period; // idempotent
  assertStage(period, 'APPROVED');
  validateStageTransition(period.stage, 'POSTED');

  const [allocations, finance, completion] = await Promise.all([
    db.query<PoolAllocationDoc>('poolAllocations', {
      filters: [{ field: 'periodId', op: '==', value: periodId }],
    }),
    db.getDoc<PoolFinanceDoc>('companyFinance', 'autoPool'),
    db.getDoc<MatrixCompletionDoc>('matrixCompletions', `L${period.level}`),
  ]);
  if (!finance || finance.reserveCents < period.allocatedCents) {
    throw new Error('POOL_RESERVE_INSUFFICIENT');
  }
  if (!completion || completion.released) throw new Error('POOL_LEVEL_ALREADY_RELEASED');
  const rows = allocations.map((r) => r.data).filter((a) => a.amountCents > 0);
  if (rows.length > 200) throw new Error('POOL_BATCH_LIMIT_EXCEEDED');

  // All reads before writes: wallets + idempotency keys
  const [wallets, idemSnaps] = await Promise.all([
    Promise.all(rows.map((a) => db.getDoc<WalletDoc>('wallets', a.uid))),
    Promise.all(
      rows.map((a) => {
        const idemKey = makeIdempotencyKey('autopool_payout', `${periodId}:${a.uid}`);
        return db.getDoc<{ transactionId: string }>(
          'idempotencyKeys',
          makeIdempotencyKey('ledger', idemKey)
        );
      })
    ),
  ]);

  const nowIso = new Date().toISOString();
  await db.runTransaction(async (tx) => {
    for (let i = 0; i < rows.length; i++) {
      const a = rows[i];
      const idemKey = makeIdempotencyKey('autopool_payout', `${periodId}:${a.uid}`);
      const idemRef = { collection: 'idempotencyKeys', id: makeIdempotencyKey('ledger', idemKey) };
      if (idemSnaps[i]) continue;

      const wallet = wallets[i] ?? createEmptyWallet(a.uid, nowIso);
      const nextAvailable = wallet.availableBalanceCents + a.amountCents;
      const transactionId = generateId('tx');
      const journalId = generateId('jrn');
      tx.set({ collection: 'wallets', id: a.uid }, {
        ...wallet,
        availableBalanceCents: nextAvailable,
        updatedAt: nowIso,
      });
      tx.set({ collection: 'ledger', id: transactionId }, {
        transactionId,
        journalId,
        uid: a.uid,
        transactionType: 'autopool_distribution',
        amountCents: a.amountCents,
        currency: 'USD',
        direction: 'credit',
        sourceReference: periodId,
        reversesTransactionId: null,
        status: 'posted',
        idempotencyKey: idemKey,
        balanceAfterCents: nextAvailable,
        reservedAfterCents: wallet.reservedBalanceCents,
        fundedAfterCents: wallet.fundedBalanceCents,
        description: `Auto Pool Level ${period.level} distribution (${period.periodId})`,
        createdAt: nowIso,
      });
      tx.set({ collection: 'ledgerEntries', id: journalId }, {
        journalId,
        transactionId,
        uid: a.uid,
        transactionType: 'autopool_distribution',
        currency: 'USD',
        lines: [
          { accountCode: 'AUTO_POOL_RESERVE', direction: 'debit', amountCents: a.amountCents },
          { accountCode: `USER_AVAILABLE:${a.uid}`, direction: 'credit', amountCents: a.amountCents },
        ],
        totalDebitCents: a.amountCents,
        totalCreditCents: a.amountCents,
        sourceReference: periodId,
        idempotencyKey: idemKey,
        createdAt: nowIso,
      });
      tx.set(idemRef, { transactionId, key: idemKey, createdAt: nowIso });
      createNotificationInTx(tx, {
        uid: a.uid,
        category: 'reward',
        title: 'Auto Pool distribution received',
        message: `You received $${(a.amountCents / 100).toFixed(2)} from Auto Pool Level ${period.level}.`,
        severity: 'success',
        metadata: { periodId, level: period.level, amountCents: a.amountCents },
      }, nowIso);
    }

    tx.set({ collection: 'companyFinance', id: 'autoPool' }, {
      ...finance,
      reserveCents: finance.reserveCents - period.allocatedCents,
      distributedCents: finance.distributedCents + period.allocatedCents,
      updatedAt: nowIso,
    });
    tx.set({ collection: 'matrixCompletions', id: `L${period.level}` }, {
      ...completion,
      released: true,
      releaseEventId: periodId,
      releasedAt: nowIso,
    });
    tx.set({ collection: 'poolPeriods', id: periodId }, {
      ...period,
      stage: 'POSTED',
      postedBy: adminUid,
      postedAt: nowIso,
      updatedAt: nowIso,
    });
  });

  const posted = (await requirePeriod(db, periodId))!;
  await createNotification(db, {
    uid: adminUid,
    category: 'system',
    title: `Auto Pool Level ${period.level} released`,
    message: `$${(period.allocatedCents / 100).toFixed(2)} was distributed to ${rows.length} members.`,
    severity: 'success',
    metadata: { periodId },
  });
  return posted;
}
