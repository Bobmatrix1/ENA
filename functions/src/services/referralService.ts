import { generateId, generateReferralCode } from '../lib/crypto';
import type { ReferralCodeDoc, ReferralDoc, UserDoc } from '../types/domain';
import type { DbAdapter, TxContext } from './firestoreAdapter';

/**
 * Referrals that count toward a sponsor's referral total and points are those
 * whose referred member has completed account activation ($20).
 */
export async function getActiveReferrals(
  db: DbAdapter,
  sponsorId: string
): Promise<ReferralDoc[]> {
  const rows = await db.query<ReferralDoc>('referrals', {
    filters: [{ field: 'sponsorId', op: '==', value: sponsorId }],
  });
  const users = await Promise.all(
    rows.map((r) => db.getDoc<UserDoc>('users', r.data.referredUserId))
  );
  return rows
    .filter((_, i) => users[i]?.accountStatus === 'active')
    .map((r) => r.data);
}

/**
 * Validates a referral code for public preview (returns only non-PII handle).
 */
export async function validateReferralCode(
  db: DbAdapter,
  rawCode: string
): Promise<{ valid: boolean; code: string; sponsorUsername?: string; sponsorUid?: string }> {
  const code = rawCode.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,16}$/.test(code)) {
    return { valid: false, code };
  }
  const refDoc = await db.getDoc<ReferralCodeDoc>('referralCodes', code);
  if (!refDoc) {
    return { valid: false, code };
  }
  const sponsor = await db.getDoc<UserDoc>('users', refDoc.uid);
  if (!sponsor || sponsor.accountStatus === 'suspended') {
    return { valid: false, code };
  }
  return {
    valid: true,
    code,
    sponsorUsername: sponsor.username,
    sponsorUid: sponsor.uid,
  };
}

/**
 * Validates a sponsor by username for registration (public preview, no PII beyond username).
 */
export async function validateSponsorUsername(
  db: DbAdapter,
  rawUsername: string
): Promise<{ valid: boolean; sponsorUsername?: string; sponsorUid?: string; referralCode?: string }> {
  const username = rawUsername.trim().toLowerCase();
  if (!/^[a-z0-9_]{3,24}$/.test(username)) {
    return { valid: false };
  }
  const rows = await db.query<UserDoc>('users', {
    filters: [{ field: 'username', op: '==', value: username }],
    limit: 2,
  });
  if (rows.length > 1) return { valid: false };
  const sponsor = rows[0]?.data;
  if (!sponsor || sponsor.accountStatus === 'suspended') {
    return { valid: false };
  }
  return {
    valid: true,
    sponsorUsername: sponsor.username,
    sponsorUid: sponsor.uid,
    referralCode: sponsor.referralCode,
  };
}

/**
 * Generates a unique referral code checked atomically inside a transaction.
 */
export async function reserveUniqueReferralCodeInTx(
  tx: TxContext,
  uid: string,
  usernameSeed: string,
  nowIso: string
): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = generateReferralCode(usernameSeed);
    const snap = await tx.get<ReferralCodeDoc>({ collection: 'referralCodes', id: candidate });
    if (!snap.exists) {
      tx.set(
        { collection: 'referralCodes', id: candidate },
        { code: candidate, uid, createdAt: nowIso }
      );
      return candidate;
    }
  }
  throw new Error('Could not generate a unique referral code after multiple attempts.');
}

/**
 * Creates an immutable referral attribution record strictly separated from matrix placement.
 * Registration IP/device metadata is recorded for admin visibility only — multiple accounts
 * from the same IP or sponsor are allowed and never auto-flagged.
 */
export async function recordReferralAttribution(
  db: DbAdapter,
  input: {
    sponsorId: string;
    referredUserId: string;
    referredUsername: string;
    referralCode: string;
    registrationSource: string;
    ipHash: string;
    userAgent: string;
    nowIso?: string;
  }
): Promise<{ created: boolean; referral: ReferralDoc }> {
  const nowIso = input.nowIso ?? new Date().toISOString();

  if (input.sponsorId === input.referredUserId) {
    throw new Error('Self-referral is not permitted.');
  }

  // Detect duplicate attribution for the same referred user
  const existing = await db.query<ReferralDoc>('referrals', {
    filters: [{ field: 'referredUserId', op: '==', value: input.referredUserId }],
    limit: 1,
  });
  if (existing.length > 0) {
    return { created: false, referral: existing[0].data };
  }

  const referralId = generateId('ref');
  const referral: ReferralDoc = {
    referralId,
    sponsorId: input.sponsorId,
    referredUserId: input.referredUserId,
    referredUsername: input.referredUsername,
    referralCode: input.referralCode.toUpperCase(),
    attributionStatus: 'attributed',
    flagReasons: [],
    registrationSource: input.registrationSource || 'direct',
    ipHash: input.ipHash,
    userAgent: input.userAgent.slice(0, 200),
    createdAt: nowIso,
  };

  await db.setDoc('referrals', referralId, referral);
  return { created: true, referral };
}
