import { POINTS_PER_REFERRAL } from '../config/promoTiers';
import type { TxContext } from './firestoreAdapter';
import type { DbAdapter } from './firestoreAdapter';
import type { PointsLedgerDoc, ReferralDoc, UserDoc } from '../types/domain';

export function pointsEntryIdForReferredUser(referredUid: string): string {
  return `pl_${referredUid}`;
}

/** Authoritative verified lifetime points = sum of credited points-ledger entries. */
export async function getVerifiedLifetimePoints(db: DbAdapter, uid: string): Promise<number> {
  const rows = await db.query<PointsLedgerDoc>('pointsLedger', {
    filters: [{ field: 'uid', op: '==', value: uid }],
  });
  if (rows.length === 0) {
    // Legacy fallback before pointsLedger existed: active activated referrals × 10.
    const [refs, users] = await Promise.all([
      db.query<ReferralDoc>('referrals', {
        filters: [{ field: 'sponsorId', op: '==', value: uid }],
      }),
      db.listAll<UserDoc>('users'),
    ]);
    const active = new Set(users.filter((u) => u.data.accountStatus === 'active').map((u) => u.id));
    return refs.filter((r) => active.has(r.data.referredUserId)).length * POINTS_PER_REFERRAL;
  }
  return rows
    .map((r) => r.data)
    .filter((e) => e.status === 'credited')
    .reduce((sum, e) => sum + e.deltaPoints, 0);
}

/** READS ONLY — used inside a transaction before writes. */
export async function planReferralPointsAward(
  tx: TxContext,
  sponsorUid: string,
  referredUid: string,
  activationTxId: string,
  nowIso: string
): Promise<PointsLedgerDoc | null> {
  const entryId = pointsEntryIdForReferredUser(referredUid);
  const snap = await tx.get<PointsLedgerDoc>({ collection: 'pointsLedger', id: entryId });
  if (snap.exists && snap.data()) return null;
  return {
    entryId,
    uid: sponsorUid,
    deltaPoints: POINTS_PER_REFERRAL,
    sourceUid: referredUid,
    sourceActivationTxId: activationTxId,
    status: 'credited',
    reason: `Activated referral @${referredUid}`,
    createdAt: nowIso,
    reversedAt: null,
  };
}

export function writePointsAwardInTx(tx: TxContext, entry: PointsLedgerDoc): void {
  tx.set({ collection: 'pointsLedger', id: entry.entryId }, entry);
}

/** READS ONLY — reversal plan for a refunded referral activation. */
export async function planReferralPointsReversal(
  tx: TxContext,
  referredUid: string,
  nowIso: string
): Promise<{ original: PointsLedgerDoc; reversal: PointsLedgerDoc } | null> {
  const entryId = pointsEntryIdForReferredUser(referredUid);
  const snap = await tx.get<PointsLedgerDoc>({ collection: 'pointsLedger', id: entryId });
  const original = snap.exists && snap.data() ? snap.data()! : null;
  if (!original || original.status === 'reversed') return null;
  return {
    original,
    reversal: {
      entryId: `pl_rev_${referredUid}`,
      uid: original.uid,
      deltaPoints: -POINTS_PER_REFERRAL,
      sourceUid: referredUid,
      sourceActivationTxId: original.sourceActivationTxId,
      status: 'reversed',
      reason: `Reversal of referral points for refunded deposit`,
      createdAt: nowIso,
      reversedAt: nowIso,
    },
  };
}

export function writePointsReversalInTx(
  tx: TxContext,
  plan: { original: PointsLedgerDoc; reversal: PointsLedgerDoc }
): void {
  tx.set({ collection: 'pointsLedger', id: plan.original.entryId }, {
    ...plan.original,
    status: 'reversed',
    reversedAt: plan.reversal.createdAt,
  });
  tx.set({ collection: 'pointsLedger', id: plan.reversal.entryId }, plan.reversal);
}

/** Backfills +10 ledger entries for legacy active referrals activated before pointsLedger existed. */
export async function backfillLegacyPoints(db: DbAdapter): Promise<number> {
  const [users, referrals, existing] = await Promise.all([
    db.listAll<UserDoc>('users'),
    db.listAll<ReferralDoc>('referrals'),
    db.listAll<PointsLedgerDoc>('pointsLedger'),
  ]);
  const activeUids = new Set(users.filter((u) => u.data.accountStatus === 'active').map((u) => u.id));
  const existingIds = new Set(existing.map((e) => e.id));
  let created = 0;
  for (const { data: r } of referrals) {
    if (!activeUids.has(r.referredUserId)) continue;
    const entryId = pointsEntryIdForReferredUser(r.referredUserId);
    if (existingIds.has(entryId)) continue;
    await db.setDoc('pointsLedger', entryId, {
      entryId,
      uid: r.sponsorId,
      deltaPoints: POINTS_PER_REFERRAL,
      sourceUid: r.referredUserId,
      sourceActivationTxId: `legacy_${r.referredUserId}`,
      status: 'credited',
      reason: `Activated referral @${r.referredUsername} (backfilled)`,
      createdAt: r.createdAt,
      reversedAt: null,
    } as PointsLedgerDoc);
    created++;
  }
  return created;
}
