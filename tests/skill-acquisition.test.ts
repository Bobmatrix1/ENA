import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../functions/src/app';
import { buildDefaultSystemConfig } from '../functions/src/config/defaults';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';
import {
  joinCommunity,
  recalcCommunityTotals,
  syncCommunityContributionsForUser,
} from '../functions/src/services/skillService';
import type { CommunityDoc, PointsLedgerDoc, UserDoc, UserRole, WalletDoc } from '../functions/src/types/domain';

function makeHarness() {
  const db = createInMemoryDb();
  const config = buildDefaultSystemConfig();
  config.requireAccountVerificationForFinance = false;
  db.setDoc('systemConfig', 'settings', config);
  const tokens = new Map<string, { uid: string; email: string; emailVerified: boolean; role?: UserRole }>();
  const app = createApp({
    db,
    nowPayments: {
      async getCurrencies() { return ['usdttrc20']; },
      async getCurrencyLimits() { return new Map(); },
      async getEstimate() { return { currency_from: 'usd', amount_from: 20, currency_to: 'usdttrc20', estimated_amount: 19.94 }; },
      async getMinAmount() { return { min_amount: 20 }; },
      async createPayment() { throw new Error('NOT_USED'); },
      async getPaymentStatus() { throw new Error('NOT_USED'); },
      async validateAddress() { return { valid: true }; },
      async createPayout() { throw new Error('NOT_USED'); },
      async getPayoutStatus() { throw new Error('NOT_USED'); },
    },
    ipnSecret: 'test-secret',
    publicApiBaseUrl: 'https://api.example.com/api',
    allowedOrigins: ['*'],
    ipHashSalt: 'test-salt',
    disableRateLimit: true,
    tokenVerifier: {
      async verifyIdToken(token: string) {
        const u = tokens.get(token);
        if (!u) throw new Error('INVALID_TOKEN');
        return u;
      },
    },
  });

  async function seed(uid: string, username: string, role: UserRole = 'user', sponsorId: string | null = null) {
    tokens.set(`tok_${uid}`, { uid, email: `${username}@test.com`, emailVerified: true, role });
    await db.setDoc('users', uid, {
      uid, email: `${username}@test.com`, username, displayName: `${username} full`, firstName: username,
      country: 'United States of America', referralCode: `CODE_${uid}`, sponsorId,
      placementParentId: null, placementSide: null, matrixLevel: null, matrixSequence: null,
      role, accountStatus: 'active', verificationStatus: 'verified', emailVerified: true,
      notificationPrefs: { deposits: true, withdrawals: true, rewards: true, security: true, emailEnabled: false },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as UserDoc);
    await db.setDoc('wallets', uid, {
      uid, baseCurrency: 'USD', availableBalanceCents: 0, reservedBalanceCents: 0,
      fundedBalanceCents: 2000, depositFundedCents: 2000, bonusFundedCents: 0,
      pendingRewardsCents: 0, totalDepositsCents: 2000, totalInvestedCents: 2000,
      totalWithdrawalsCents: 0, totalRewardsEarnedCents: 0,
      balancesByCurrency: {}, updatedAt: new Date().toISOString(),
    } as WalletDoc);
  }

  async function addLedgerPoints(uid: string, entryId: string, deltaPoints: number, createdAt: string, status: 'credited' | 'reversed' = 'credited', sourceUid = `ref_${entryId}`) {
    await db.setDoc('pointsLedger', entryId, {
      entryId, uid, deltaPoints, sourceUid, sourceActivationTxId: `tx_${entryId}`,
      status, reason: 'test', createdAt, reversedAt: null,
    } as PointsLedgerDoc);
  }

  return { app, db, tokens, seed, addLedgerPoints };
}

function t(offsetSeconds: number): string {
  return new Date(Date.parse('2026-01-01T00:00:00.000Z') + offsetSeconds * 1000).toISOString();
}

function nowPlus(offsetSeconds: number): string {
  return new Date(Date.now() + offsetSeconds * 1000).toISOString();
}

describe('Skill Acquisition & Community Learning', () => {
  it('seeds the full skill catalogue and serves invites with a public preview', async () => {
    const { app, db, seed } = makeHarness();
    await seed('leader', 'leader');
    const skills = await request(app).get('/api/skills').set('Authorization', 'Bearer tok_leader').expect(200);
    expect(skills.body.skills.length).toBe(26);
    expect(skills.body.skills.some((s: { name: string }) => s.name === 'Web Development')).toBe(true);

    const created = await request(app)
      .post('/api/communities')
      .set('Authorization', 'Bearer tok_leader')
      .send({ name: 'Shomolu', location: 'Lagos', preferredLearningMethod: 'Physical Classes' })
      .expect(201);
    const code = created.body.community.inviteCode as string;
    expect(created.body.community.inviteUrl).toContain(`/join-community/${code}`);

    const preview = await request(app).get(`/api/communities/preview/${code}`).expect(200);
    expect(preview.body.preview.community.name).toBe('Shomolu');
    expect(preview.body.preview.memberCount).toBe(0);
    expect(preview.body.preview.totalCommunityPoints).toBe(0);
    expect(preview.body.preview.availableSkills.length).toBe(26);
    expect(preview.body.preview.members).toBeUndefined();
    expect((await db.listAll('skills')).length).toBe(26);
  });

  it('Scenario A: only points earned AFTER joining count (baseline subtraction)', async () => {
    const { db, seed, addLedgerPoints } = makeHarness();
    await seed('leader', 'leader');
    await seed('memberA', 'memberA');
    await addLedgerPoints('memberA', 'before', 50, t(0));

    const community: CommunityDoc = {
      communityId: 'c1', name: 'Shomolu', description: '', location: 'Lagos',
      leaderId: 'leader', leaderUsername: 'leader', inviteCode: 'SHOM1',
      inviteUrl: 'https://ena.com/join-community/SHOM1',
      preferredLearningMethod: 'Physical Classes', totalMembers: 0,
      totalQualifyingPoints: 0, qualificationTarget: 300,
      qualificationStatus: 'Awaiting Qualification', qualificationMilestoneLocked: false,
      qualifiedAt: null, createdAt: t(0), updatedAt: t(0),
    };
    await db.setDoc('communities', 'c1', community);
    const joined = await joinCommunity(db, (await db.getDoc<UserDoc>('users', 'memberA'))!, 'SHOM1', 'web-development');
    expect(joined.pointsBaselineAtJoin).toBe(50);
    await addLedgerPoints('memberA', 'after', 60, nowPlus(1)); // 6 referrals x 10 after join
    await syncCommunityContributionsForUser(db, 'memberA');
    const m = (await db.getDoc<{ qualifyingPoints: number; pointsBaselineAtJoin: number }>('communityMembers', joined.membershipId))!;
    expect(m.pointsBaselineAtJoin).toBe(50);
    expect(m.qualifyingPoints).toBe(60);
  });

  it('Scenario B & C: three members contribute 100 each -> 300 qualifies permanently', async () => {
    const { db, seed, addLedgerPoints } = makeHarness();
    await seed('leader', 'leader');
    await db.setDoc('communities', 'c1', {
      communityId: 'c1', name: 'Shomolu', description: '', location: 'Lagos',
      leaderId: 'leader', leaderUsername: 'leader', inviteCode: 'SHOM1',
      inviteUrl: 'https://ena.com/join-community/SHOM1',
      preferredLearningMethod: 'Online Classes', totalMembers: 0, totalQualifyingPoints: 0,
      qualificationTarget: 300, qualificationStatus: 'Awaiting Qualification',
      qualificationMilestoneLocked: false, qualifiedAt: null, createdAt: t(0), updatedAt: t(0),
    } as CommunityDoc);
    for (const u of ['m1', 'm2', 'm3']) {
      await seed(u, u);
      await joinCommunity(db, (await db.getDoc<UserDoc>('users', u))!, 'SHOM1', 'web-development');
      for (let i = 0; i < 10; i++) {
        await addLedgerPoints(u, `${u}_${i}`, 10, nowPlus(10 + i));
      }
      await syncCommunityContributionsForUser(db, u);
    }
    const c = (await db.getDoc<CommunityDoc>('communities', 'c1'))!;
    expect(c.totalQualifyingPoints).toBe(300);
    expect(c.qualificationStatus).toBe('Qualified – Awaiting Tutor Assignment');
    expect(c.qualificationMilestoneLocked).toBe(true);
    expect(c.qualifiedAt).toBeTruthy();
    expect((await db.listAll('communityQualificationEvents')).length).toBe(1);

    // Scenario E: reversal of two 10-point referrals removes 20 points but qualification stays locked
    await db.updateDoc('pointsLedger', 'm1_0', { status: 'reversed', reversedAt: t(900) });
    await db.updateDoc('pointsLedger', 'm1_1', { status: 'reversed', reversedAt: t(900) });
    await syncCommunityContributionsForUser(db, 'm1');
    const afterRev = (await db.getDoc<CommunityDoc>('communities', 'c1'))!;
    expect(afterRev.totalQualifyingPoints).toBe(280);
    expect(afterRev.qualificationMilestoneLocked).toBe(true);
    expect(afterRev.qualificationStatus).toBe('Qualified – Awaiting Tutor Assignment');
    const reversedContribution = (await db.query<{ contributionStatus: string }>('communityPointContributions', {
      filters: [{ field: 'communityId', op: '==', value: 'c1' }, { field: 'userId', op: '==', value: 'm1' }],
    })).find((r) => r.data.contributionStatus === 'reversed');
    expect(reversedContribution).toBeTruthy();
  });

  it('Scenario D: pending/reversed ledger entries never count; duplicate sync is idempotent', async () => {
    const { db, seed, addLedgerPoints } = makeHarness();
    await seed('leader', 'leader');
    await seed('member', 'member');
    await addLedgerPoints('member', 'pending', 50, nowPlus(1), 'reversed');
    await db.setDoc('communities', 'c1', {
      communityId: 'c1', name: 'Shomolu', description: '', location: 'Lagos',
      leaderId: 'leader', leaderUsername: 'leader', inviteCode: 'SHOM1',
      inviteUrl: 'https://ena.com/join-community/SHOM1',
      preferredLearningMethod: 'Both', totalMembers: 0, totalQualifyingPoints: 0,
      qualificationTarget: 300, qualificationStatus: 'Awaiting Qualification',
      qualificationMilestoneLocked: false, qualifiedAt: null, createdAt: t(0), updatedAt: t(0),
    } as CommunityDoc);
    const m = await joinCommunity(db, (await db.getDoc<UserDoc>('users', 'member'))!, 'SHOM1', 'data-analysis');
    await db.updateDoc('communityMembers', m.membershipId, { joinedAt: t(50) });
    await syncCommunityContributionsForUser(db, 'member');
    await syncCommunityContributionsForUser(db, 'member'); // duplicate webhook / rerun
    expect((await db.getDoc<{ qualifyingPoints: number }>('communityMembers', m.membershipId))?.qualifyingPoints).toBe(0);
    expect((await db.listAll('communityPointContributions')).length).toBe(0);
  });

  it('Scenario G & H: one skill per membership; leader cannot alter points or skill', async () => {
    const { app, db, seed } = makeHarness();
    await seed('leader', 'leader');
    await seed('member', 'member');
    const created = await request(app)
      .post('/api/communities')
      .set('Authorization', 'Bearer tok_leader')
      .send({ name: 'Shomolu', location: 'Lagos', preferredLearningMethod: 'Physical Classes' })
      .expect(201);
    const code = created.body.community.inviteCode;
    await request(app)
      .post('/api/communities/join')
      .set('Authorization', 'Bearer tok_member')
      .send({ inviteCode: code, skillId: 'web-development' })
      .expect(201);
    await request(app)
      .post('/api/communities/join')
      .set('Authorization', 'Bearer tok_member')
      .send({ inviteCode: code, skillId: 'ui-ux-design' })
      .expect(409);
    // Leader has no endpoint to modify points; attempting admin route is forbidden
    await request(app)
      .patch('/api/admin/skill-acquisition/members/c1/member/skill')
      .set('Authorization', 'Bearer tok_leader')
      .send({ skillId: 'graphic-design' })
      .expect(403);
    const members = await db.listAll<{ selectedSkillId: string; qualifyingPoints: number }>('communityMembers');
    expect(members[0].data.selectedSkillId).toBe('web-development');
    expect(members[0].data.qualifyingPoints).toBe(0);
  });

  it('Scenario I: certificate requires passed verified assessment; no duplicates', async () => {
    const { app, db, seed } = makeHarness();
    await seed('admin', 'admin', 'super_admin');
    await seed('member', 'member');
    const c = await db.setDoc('communities', 'c1', {
      communityId: 'c1', name: 'Shomolu', description: '', location: 'Lagos',
      leaderId: 'admin', leaderUsername: 'admin', inviteCode: 'SHOM1',
      inviteUrl: 'https://ena.com/join-community/SHOM1',
      preferredLearningMethod: 'Online Classes', totalMembers: 1, totalQualifyingPoints: 300,
      qualificationTarget: 300, qualificationStatus: 'Qualified – Awaiting Tutor Assignment',
      qualificationMilestoneLocked: true, qualifiedAt: t(0), createdAt: t(0), updatedAt: t(0),
    } as CommunityDoc);
    void c;
    await db.setDoc('communityMembers', 'c1_member', {
      membershipId: 'c1_member', communityId: 'c1', userId: 'member', fullName: 'member full',
      email: 'member@test.com', phone: null, selectedSkillId: 'web-development',
      selectedSkillName: 'Web Development', pointsBaselineAtJoin: 0, qualifyingPoints: 100,
      joinedAt: t(0), learningMethod: 'Online Classes', tutorAssignmentStatus: 'Assigned',
      trainingStatus: 'Assessment Pending', certificateStatus: 'Not Issued',
    });
    await request(app)
      .post('/api/admin/skill-acquisition/certificates')
      .set('Authorization', 'Bearer tok_admin')
      .send({ communityId: 'c1', userId: 'member' })
      .expect(409);

    // Failed assessment -> no certificate
    await request(app)
      .post('/api/admin/skill-acquisition/training')
      .set('Authorization', 'Bearer tok_admin')
      .send({ communityId: 'c1', userId: 'member', attendancePercent: 90, assessmentScore: 40, passed: false, tutorVerified: true })
      .expect(201);
    await request(app)
      .post('/api/admin/skill-acquisition/certificates')
      .set('Authorization', 'Bearer tok_admin')
      .send({ communityId: 'c1', userId: 'member' })
      .expect(409);

    // Passed + verified -> certificate issued, public verification succeeds, duplicate blocked
    await request(app)
      .post('/api/admin/skill-acquisition/training')
      .set('Authorization', 'Bearer tok_admin')
      .send({ communityId: 'c1', userId: 'member', attendancePercent: 90, assessmentScore: 85, passed: true, tutorVerified: true })
      .expect(201);
    const issued = await request(app)
      .post('/api/admin/skill-acquisition/certificates')
      .set('Authorization', 'Bearer tok_admin')
      .send({ communityId: 'c1', userId: 'member' })
      .expect(201);
    const certNo = issued.body.certificate.certificateNumber as string;
    const verified = await request(app).get(`/api/certificates/verify/${certNo}`).expect(200);
    expect(verified.body.valid).toBe(true);
    expect(verified.body.certificate.skillName).toBe('Web Development');
    await request(app)
      .post('/api/admin/skill-acquisition/certificates')
      .set('Authorization', 'Bearer tok_admin')
      .send({ communityId: 'c1', userId: 'member' })
      .expect(409);
  });

  it('Scenario J: CSV export includes 100 members with correct escaping, UTF-8 BOM and audit log', async () => {
    const { app, db, seed } = makeHarness();
    await seed('admin', 'admin', 'super_admin');
    await db.setDoc('communities', 'c1', {
      communityId: 'c1', name: 'Shomolu, "Main"', description: '', location: 'Lagos',
      leaderId: 'admin', leaderUsername: 'admin', inviteCode: 'SHOM1',
      inviteUrl: 'https://ena.com/join-community/SHOM1',
      preferredLearningMethod: 'Physical Classes', totalMembers: 100, totalQualifyingPoints: 300,
      qualificationTarget: 300, qualificationStatus: 'Qualified – Awaiting Tutor Assignment',
      qualificationMilestoneLocked: true, qualifiedAt: t(0), createdAt: t(0), updatedAt: t(0),
    } as CommunityDoc);
    const skills = ['web-development', 'ui-ux-design', 'digital-marketing', 'video-editing'];
    const names = ['Web Development', 'UI/UX Design', 'Digital Marketing', 'Video Editing'];
    for (let i = 0; i < 100; i++) {
      const uid = `u${i}`;
      await db.setDoc('communityMembers', `c1_${uid}`, {
        membershipId: `c1_${uid}`, communityId: 'c1', userId: uid,
        fullName: `Member " ${i}, O'Neil`, email: `${uid}@test.com`, phone: '+2348012345678',
        selectedSkillId: skills[i % 4], selectedSkillName: names[i % 4],
        pointsBaselineAtJoin: 10, qualifyingPoints: 3, joinedAt: t(0),
        learningMethod: 'Physical Classes', tutorAssignmentStatus: 'Not Assigned',
        trainingStatus: 'Not Started', certificateStatus: 'Not Issued',
      });
    }
    const res = await request(app)
      .get('/api/admin/skill-acquisition/export.csv?communityId=c1')
      .set('Authorization', 'Bearer tok_admin')
      .expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const text = res.text;
    expect(text.startsWith('\uFEFF')).toBe(true);
    const lines = text.trim().split('\r\n');
    expect(lines.length).toBe(101);
    expect(lines[0]).toContain('"Member Full Name"');
    expect(text).toContain('"Shomolu, ""Main"""');
    expect(text).toContain('"Member "" 0, O\'Neil"');
    expect(text).toContain('"Video Editing"');
    const logs = await db.listAll('adminLogs');
    expect(logs.some((l) => l.data.action === 'SKILL_ACQUISITION_CSV_EXPORT')).toBe(true);
  });
});
