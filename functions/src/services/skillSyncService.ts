import { pointsEntryIdForReferredUser } from './pointsService';
import { syncCommunityContributionsForUser } from './skillService';
import type { DbAdapter } from './firestoreAdapter';
import type { PointsLedgerDoc } from '../types/domain';

/** Bridge: keeps community contribution records aligned with the points ledger. */
export async function syncCommunitiesForPointsUid(db: DbAdapter, uid: string): Promise<void> {
  try {
    await syncCommunityContributionsForUser(db, uid);
  } catch (err) {
    console.error('[skill.sync] failed', { uid, err });
  }
}

export async function syncCommunitiesForReferredUser(db: DbAdapter, referredUid: string): Promise<void> {
  const entry = await db.getDoc<PointsLedgerDoc>('pointsLedger', pointsEntryIdForReferredUser(referredUid));
  if (entry?.uid) await syncCommunitiesForPointsUid(db, entry.uid);
}
