import { describe, expect, it } from 'vitest';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';
import { createEmptyWallet } from '../functions/src/services/ledgerService';
import { placeMemberAtomically } from '../functions/src/services/matrixService';
import {
  recordReferralAttribution,
  reserveUniqueReferralCodeInTx,
  validateReferralCode,
} from '../functions/src/services/referralService';
import type { MatrixNodeDoc, UserDoc } from '../functions/src/types/domain';

async function seedUser(db: ReturnType<typeof createInMemoryDb>, uid: string, username: string, sponsorId: string | null = null) {
  const now = new Date().toISOString();
  await db.runTransaction(async (tx) => {
    const code = await reserveUniqueReferralCodeInTx(tx, uid, username, now);
    const user: UserDoc = {
      uid,
      email: `${username}@example.com`,
      username,
      displayName: username,
      referralCode: code,
      sponsorId,
      placementParentId: null,
      placementSide: null,
      matrixLevel: null,
      matrixSequence: null,
      role: 'user',
      accountStatus: 'active',
      verificationStatus: 'verified',
      emailVerified: true,
      notificationPrefs: {
        deposits: true,
        withdrawals: true,
        rewards: true,
        security: true,
        emailEnabled: false,
      },
      createdAt: now,
      updatedAt: now,
    };
    tx.set({ collection: 'users', id: uid }, user);
    tx.set({ collection: 'wallets', id: uid }, createEmptyWallet(uid, now));
  });
}

describe('Global 2×2 Binary Matrix & Referral Attribution', () => {
  it('places Members 1–9 strictly breadth-first left-to-right', async () => {
    const db = createInMemoryDb();
    for (let i = 1; i <= 9; i++) {
      await seedUser(db, `m${i}`, `member${i}`);
      await placeMemberAtomically(db, `m${i}`);
    }

    const n = async (id: string) => (await db.getDoc<MatrixNodeDoc>('matrix', id))!;
    expect((await n('m1')).parentId).toBeNull();
    expect((await n('m1')).level).toBe(0);

    expect(await n('m2')).toMatchObject({ parentId: 'm1', placementSide: 'left', level: 1, placementSequence: 2 });
    expect(await n('m3')).toMatchObject({ parentId: 'm1', placementSide: 'right', level: 1, placementSequence: 3 });
    expect(await n('m4')).toMatchObject({ parentId: 'm2', placementSide: 'left', level: 2, placementSequence: 4 });
    expect(await n('m5')).toMatchObject({ parentId: 'm2', placementSide: 'right', level: 2, placementSequence: 5 });
    expect(await n('m6')).toMatchObject({ parentId: 'm3', placementSide: 'left', level: 2, placementSequence: 6 });
    expect(await n('m7')).toMatchObject({ parentId: 'm3', placementSide: 'right', level: 2, placementSequence: 7 });
    expect(await n('m8')).toMatchObject({ parentId: 'm4', placementSide: 'left', level: 3, placementSequence: 8 });
    expect(await n('m9')).toMatchObject({ parentId: 'm4', placementSide: 'right', level: 3, placementSequence: 9 });

    // Confirm zero financial rewards or balance created by matrix placement alone
    const w1 = await db.getDoc<{ availableBalanceCents: number; pendingRewardsCents: number }>('wallets', 'm1');
    expect(w1?.availableBalanceCents).toBe(0);
    expect(w1?.pendingRewardsCents).toBe(0);
  });

  it('handles 12 simultaneous placements atomically without duplicates or overwrites', async () => {
    const db = createInMemoryDb();
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => seedUser(db, `u${i + 1}`, `user${i + 1}`))
    );

    await Promise.all(
      Array.from({ length: 12 }, (_, i) => placeMemberAtomically(db, `u${i + 1}`))
    );

    const nodes = (await db.listAll<MatrixNodeDoc>('matrix')).map((r) => r.data);
    expect(nodes).toHaveLength(12);

    const seqs = nodes.map((n) => n.placementSequence).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    // Verify no parent has duplicate left/right children
    const childSet = new Set<string>();
    for (const node of nodes) {
      if (node.leftChildId) {
        expect(childSet.has(node.leftChildId)).toBe(false);
        childSet.add(node.leftChildId);
      }
      if (node.rightChildId) {
        expect(childSet.has(node.rightChildId)).toBe(false);
        childSet.add(node.rightChildId);
      }
    }
    expect(childSet.size).toBe(11);
  });

  it('keeps referral sponsor strictly separate from matrix placement and prevents duplicate attribution', async () => {
    const db = createInMemoryDb();
    await seedUser(db, 's1', 'sponsor1');
    const sponsor = (await db.getDoc<UserDoc>('users', 's1'))!;
    expect((await validateReferralCode(db, sponsor.referralCode)).valid).toBe(true);

    // Fill slots 1, 2, 3 so next matrix member lands under m2 (NOT sponsor1!)
    await placeMemberAtomically(db, 's1');
    await seedUser(db, 'u2', 'member2');
    await placeMemberAtomically(db, 'u2');
    await seedUser(db, 'u3', 'member3');
    await placeMemberAtomically(db, 'u3');

    await seedUser(db, 'u4', 'referred4', 's1');
    await placeMemberAtomically(db, 'u4');

    const u4 = (await db.getDoc<UserDoc>('users', 'u4'))!;
    expect(u4.sponsorId).toBe('s1');
    expect(u4.placementParentId).toBe('u2');
    expect(u4.sponsorId).not.toBe(u4.placementParentId);

    const first = await recordReferralAttribution(db, {
      sponsorId: 's1',
      referredUserId: 'u4',
      referredUsername: 'referred4',
      referralCode: sponsor.referralCode,
      registrationSource: 'referral_link',
      ipHash: 'hash_a',
      userAgent: 'vitest',
    });
    const second = await recordReferralAttribution(db, {
      sponsorId: 'u2',
      referredUserId: 'u4',
      referredUsername: 'referred4',
      referralCode: 'OTHER',
      registrationSource: 'referral_link',
      ipHash: 'hash_b',
      userAgent: 'vitest',
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.referral.sponsorId).toBe('s1');

    // Self-referral must throw
    await expect(
      recordReferralAttribution(db, {
        sponsorId: 's1',
        referredUserId: 's1',
        referredUsername: 'sponsor1',
        referralCode: sponsor.referralCode,
        registrationSource: 'direct',
        ipHash: 'x',
        userAgent: 'vitest',
      })
    ).rejects.toThrow(/Self-referral/);
  });
});
