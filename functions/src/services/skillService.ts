import { generateId, makeIdempotencyKey } from '../lib/crypto';
import { sanitizeText } from '../lib/validation';
import { COMMUNITY_QUALIFICATION_POINTS, ensureSkillsSeed, skillIdFor } from '../config/skills';
import { createNotification } from './notificationService';
import { writeAdminLog } from './adminService';
import { getVerifiedLifetimePoints } from './pointsService';
import type { DbAdapter, TxContext } from './firestoreAdapter';
import type {
  CertificateDoc,
  CommunityContributionDoc,
  CommunityDoc,
  CommunityMemberDoc,
  CommunityQualificationStatus,
  LearningMethod,
  PointsLedgerDoc,
  SkillDoc,
  TrainingRecordDoc,
  TutorAssignmentDoc,
  UserDoc,
} from '../types/domain';

const QUALIFIED_STATUS: CommunityQualificationStatus = 'Qualified – Awaiting Tutor Assignment';
const MIN_ATTENDANCE_PERCENT = 75;

function makeInviteCode(name: string): string {
  const seed = name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'ENA';
  return `${seed}${generateId('c').slice(-5).toUpperCase()}`;
}

export async function listSkills(db: DbAdapter, activeOnly = true): Promise<SkillDoc[]> {
  await ensureSkillsSeed(db);
  const rows = await db.listAll<SkillDoc>('skills');
  return rows
    .map((r) => r.data)
    .filter((s) => !activeOnly || s.isActive)
    .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
}

export async function createSkill(
  db: DbAdapter,
  input: { name: string; category: SkillDoc['category']; description?: string },
  admin: UserDoc,
  ipHash: string
): Promise<SkillDoc> {
  await ensureSkillsSeed(db);
  const name = sanitizeText(input.name);
  const skillId = skillIdFor(name);
  if (!name || !skillId) throw new Error('INVALID_SKILL');
  const doc: SkillDoc = {
    skillId,
    name,
    category: input.category,
    description: input.description ? sanitizeText(input.description) : undefined,
    isActive: true,
    createdAt: new Date().toISOString(),
  };
  await db.setDoc('skills', skillId, doc);
  await writeAdminLog(db, {
    adminId: admin.uid, adminEmail: admin.email, adminRole: admin.role,
    action: 'SKILL_CREATED', affectedCollection: 'skills', affectedRecord: skillId,
    previousValue: null, newValue: doc as unknown as Record<string, unknown>,
    reason: 'Skill catalogue updated', ipHash,
  });
  return doc;
}

export async function updateSkill(
  db: DbAdapter,
  skillId: string,
  input: { name?: string; category?: SkillDoc['category']; description?: string; isActive?: boolean },
  admin: UserDoc,
  ipHash: string
): Promise<SkillDoc> {
  const existing = await db.getDoc<SkillDoc>('skills', skillId);
  if (!existing) throw new Error('SKILL_NOT_FOUND');
  const next: SkillDoc = {
    ...existing,
    name: input.name ? sanitizeText(input.name) : existing.name,
    category: input.category ?? existing.category,
    description: input.description !== undefined ? (input.description ? sanitizeText(input.description) : undefined) : existing.description,
    isActive: input.isActive ?? existing.isActive,
  };
  await db.setDoc('skills', skillId, next);
  await writeAdminLog(db, {
    adminId: admin.uid, adminEmail: admin.email, adminRole: admin.role,
    action: 'SKILL_UPDATED', affectedCollection: 'skills', affectedRecord: skillId,
    previousValue: existing as unknown as Record<string, unknown>,
    newValue: next as unknown as Record<string, unknown>,
    reason: 'Skill catalogue updated', ipHash,
  });
  return next;
}

export async function deleteSkill(db: DbAdapter, skillId: string, admin: UserDoc, ipHash: string): Promise<void> {
  const existing = await db.getDoc<SkillDoc>('skills', skillId);
  if (!existing) throw new Error('SKILL_NOT_FOUND');
  const members = await db.listAll<CommunityMemberDoc>('communityMembers');
  if (members.some((m) => m.data.selectedSkillId === skillId)) {
    throw new Error('SKILL_IN_USE');
  }
  await db.deleteDoc('skills', skillId);
  await writeAdminLog(db, {
    adminId: admin.uid, adminEmail: admin.email, adminRole: admin.role,
    action: 'SKILL_DELETED', affectedCollection: 'skills', affectedRecord: skillId,
    previousValue: existing as unknown as Record<string, unknown>, newValue: null,
    reason: 'Skill removed from catalogue', ipHash,
  });
}

export async function createCommunity(
  db: DbAdapter,
  user: UserDoc,
  input: {
    name: string;
    description?: string;
    location: string;
    preferredLearningMethod: LearningMethod;
    coverImageUrl?: string;
  },
  publicAppUrl: string
): Promise<CommunityDoc> {
  if (user.accountStatus !== 'active') throw new Error('ACCOUNT_ACTIVATION_REQUIRED');
  const name = sanitizeText(input.name);
  const location = sanitizeText(input.location);
  if (name.length < 2 || location.length < 2) throw new Error('INVALID_COMMUNITY');
  const existing = await db.listAll<CommunityDoc>('communities');
  if (existing.some((c) => c.data.leaderId === user.uid)) {
    throw new Error('COMMUNITY_ALREADY_CREATED');
  }
  const inviteCode = makeInviteCode(name);
  const communityId = generateId('com');
  const nowIso = new Date().toISOString();
  const doc: CommunityDoc = {
    communityId,
    name,
    description: input.description ? sanitizeText(input.description) : '',
    location,
    leaderId: user.uid,
    leaderUsername: user.username,
    inviteCode,
    inviteUrl: `${publicAppUrl.replace(/\/$/, '')}/join-community/${inviteCode}`,
    coverImageUrl: input.coverImageUrl ? sanitizeText(input.coverImageUrl) : null,
    preferredLearningMethod: input.preferredLearningMethod,
    totalMembers: 0,
    totalQualifyingPoints: 0,
    qualificationTarget: COMMUNITY_QUALIFICATION_POINTS,
    qualificationStatus: 'Awaiting Qualification',
    qualificationMilestoneLocked: false,
    qualifiedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await db.setDoc('communities', communityId, doc);
  await createNotification(db, {
    uid: user.uid,
    category: 'system',
    title: 'Community created',
    message: `${name} is ready. Share your invitation link to start building qualifying points.`,
    severity: 'success',
    metadata: { communityId, inviteCode },
  });
  return doc;
}

export async function getCommunityByInviteCode(db: DbAdapter, inviteCode: string): Promise<CommunityDoc | null> {
  const rows = await db.listAll<CommunityDoc>('communities');
  return rows.find((r) => r.data.inviteCode === inviteCode.trim().toUpperCase())?.data ?? null;
}

export async function getCommunityPreview(db: DbAdapter, inviteCode: string) {
  const community = await getCommunityByInviteCode(db, inviteCode);
  if (!community) return null;
  const skills = await listSkills(db);
  return {
    community,
    leader: { uid: community.leaderId, username: community.leaderUsername },
    memberCount: community.totalMembers,
    availableSkills: skills,
    totalCommunityPoints: community.totalQualifyingPoints,
    qualificationTarget: community.qualificationTarget,
    progressPercent: Math.min(100, (community.totalQualifyingPoints / community.qualificationTarget) * 100),
    learningMethod: community.preferredLearningMethod,
  };
}

export async function joinCommunity(
  db: DbAdapter,
  user: UserDoc,
  inviteCode: string,
  skillId: string
): Promise<CommunityMemberDoc> {
  if (user.accountStatus !== 'active') throw new Error('ACCOUNT_ACTIVATION_REQUIRED');
  await ensureSkillsSeed(db);
  const community = await getCommunityByInviteCode(db, inviteCode);
  if (!community) throw new Error('COMMUNITY_NOT_FOUND');
  const skill = await db.getDoc<SkillDoc>('skills', skillId);
  if (!skill || !skill.isActive) throw new Error('SKILL_NOT_FOUND');
  const membershipId = `${community.communityId}_${user.uid}`;
  const existing = await db.getDoc<CommunityMemberDoc>('communityMembers', membershipId);
  if (existing) throw new Error('ALREADY_COMMUNITY_MEMBER');

  const baseline = await getVerifiedLifetimePoints(db, user.uid);
  const nowIso = new Date().toISOString();
  const member: CommunityMemberDoc = {
    membershipId,
    communityId: community.communityId,
    userId: user.uid,
    fullName: user.displayName || user.firstName || user.username,
    email: user.email,
    phone: null,
    selectedSkillId: skill.skillId,
    selectedSkillName: skill.name,
    pointsBaselineAtJoin: baseline,
    qualifyingPoints: 0,
    joinedAt: nowIso,
    learningMethod: community.preferredLearningMethod,
    tutorAssignmentStatus: 'Not Assigned',
    trainingStatus: 'Not Started',
    certificateStatus: 'Not Issued',
  };
  await db.runTransaction(async (tx) => {
    const cRef = { collection: 'communities', id: community.communityId };
    const cSnap = await tx.get<CommunityDoc>(cRef);
    const current = cSnap.exists && cSnap.data() ? cSnap.data()! : community;
    tx.set({ collection: 'communityMembers', id: membershipId }, member);
    tx.set(cRef, {
      ...current,
      totalMembers: current.totalMembers + 1,
      updatedAt: nowIso,
    });
  });
  await createNotification(db, {
    uid: user.uid,
    category: 'system',
    title: `Joined ${community.name}`,
    message: `Your selected skill is ${skill.name}. Earn verified referral points to help your community reach 300 points.`,
    severity: 'success',
    metadata: { communityId: community.communityId, skillId: skill.skillId },
  });
  await createNotification(db, {
    uid: community.leaderId,
    category: 'system',
    title: 'New community member',
    message: `@${user.username} joined ${community.name} to learn ${skill.name}.`,
    severity: 'info',
    metadata: { communityId: community.communityId, userId: user.uid },
  });
  return member;
}

/**
 * Reconciles a user's community contributions against the authoritative points
 * ledger after every credited or reversed referral point.
 */
export async function syncCommunityContributionsForUser(db: DbAdapter, uid: string): Promise<void> {
  const [memberships, ledgerRows] = await Promise.all([
    db.query<CommunityMemberDoc>('communityMembers', {
      filters: [{ field: 'userId', op: '==', value: uid }],
    }),
    db.query<PointsLedgerDoc>('pointsLedger', {
      filters: [{ field: 'uid', op: '==', value: uid }],
    }),
  ]);
  if (memberships.length === 0) return;
  const entries = ledgerRows.map((r) => r.data);
  const nowIso = new Date().toISOString();

  for (const { id: membershipId, data: membership } of memberships) {
    const existing = await db.query<CommunityContributionDoc>('communityPointContributions', {
      filters: [
        { field: 'communityId', op: '==', value: membership.communityId },
        { field: 'userId', op: '==', value: uid },
      ],
    });
    const byEntry = new Map(existing.map((r) => [r.data.originalPointsTransactionId, r.data]));
    let qualifyingPoints = 0;
    const writes: Array<{ id: string; doc: CommunityContributionDoc }> = [];

    for (const entry of entries) {
      // Only points earned AFTER joining this community count (baseline subtraction).
      if (entry.createdAt <= membership.joinedAt) continue;
      const contributionId = makeIdempotencyKey(
        'cc',
        `${membership.communityId}_${uid}_${entry.entryId}`
      );
      const recorded = byEntry.get(entry.entryId);
      if (entry.status === 'credited' && entry.deltaPoints > 0) {
        const doc: CommunityContributionDoc = recorded ?? {
          contributionId,
          communityId: membership.communityId,
          userId: uid,
          originalPointsTransactionId: entry.entryId,
          pointsAmount: entry.deltaPoints,
          contributionStatus: 'credited',
          createdAt: nowIso,
          reversedAt: null,
        };
        if (recorded && recorded.contributionStatus !== 'credited') {
          doc.contributionStatus = 'credited';
          doc.reversedAt = null;
        }
        writes.push({ id: contributionId, doc });
        qualifyingPoints += doc.pointsAmount;
      } else {
        // Ledger entry reversed => reverse matching community contribution.
        if (recorded && recorded.contributionStatus === 'credited') {
          writes.push({
            id: contributionId,
            doc: { ...recorded, contributionStatus: 'reversed', reversedAt: nowIso },
          });
        }
      }
    }
    await db.runTransaction(async (tx) => {
      const mRef = { collection: 'communityMembers', id: membershipId };
      const mSnap = await tx.get<CommunityMemberDoc>(mRef);
      const currentMember = mSnap.exists && mSnap.data() ? mSnap.data()! : membership;
      tx.set(mRef, { ...currentMember, qualifyingPoints });
      for (const w of writes) {
        tx.set({ collection: 'communityPointContributions', id: w.id }, w.doc);
      }
    });
    await recalcCommunityTotals(db, membership.communityId);
  }
}

export async function recalcCommunityTotals(db: DbAdapter, communityId: string): Promise<CommunityDoc | null> {
  const [community, members] = await Promise.all([
    db.getDoc<CommunityDoc>('communities', communityId),
    db.query<CommunityMemberDoc>('communityMembers', {
      filters: [{ field: 'communityId', op: '==', value: communityId }],
    }),
  ]);
  if (!community) return null;
  const nowIso = new Date().toISOString();
  const total = members.reduce((s, m) => s + Math.max(0, m.data.qualifyingPoints), 0);
  const qualifies =
    !community.qualificationMilestoneLocked &&
    total >= COMMUNITY_QUALIFICATION_POINTS &&
    members.length > 0 &&
    members.every((m) => Boolean(m.data.selectedSkillId)) &&
    Boolean(community.preferredLearningMethod);

  const next: CommunityDoc = {
    ...community,
    totalMembers: members.length,
    totalQualifyingPoints: total,
    qualificationStatus: qualifies ? QUALIFIED_STATUS : community.qualificationStatus,
    qualificationMilestoneLocked: community.qualificationMilestoneLocked || qualifies,
    qualifiedAt: qualifies ? nowIso : community.qualifiedAt,
    updatedAt: nowIso,
  };
  await db.setDoc('communities', communityId, next);

  if (qualifies) {
    const milestoneId = `qual_${communityId}`;
    const exists = await db.getDoc('communityQualificationEvents', milestoneId);
    if (!exists) {
      await db.setDoc('communityQualificationEvents', milestoneId, {
        communityId,
        qualifiedAt: nowIso,
        totalQualifyingPoints: total,
        memberCount: members.length,
      });
    }
    await createNotification(db, {
      uid: community.leaderId,
      category: 'system',
      title: `${community.name} qualified for tutor allocation`,
      message: `Your community reached ${total} verified qualifying points and is now in the tutor allocation queue.`,
      severity: 'success',
      metadata: { communityId },
    });
    for (const m of members) {
      await createNotification(db, {
        uid: m.data.userId,
        category: 'system',
        title: `${community.name} qualified!`,
        message: 'Your community reached 300 verified points and awaits tutor assignment.',
        severity: 'success',
        metadata: { communityId },
      });
    }
    const admins = (await db.listAll<UserDoc>('users')).filter((u) =>
      ['support', 'finance', 'super_admin'].includes(u.data.role)
    );
    for (const a of admins) {
      await createNotification(db, {
        uid: a.id,
        category: 'system',
        title: 'Community ready for tutor allocation',
        message: `${community.name} (${community.location}) reached 300 qualifying points.`,
        severity: 'info',
        metadata: { communityId },
      });
    }
  }
  return next;
}

export async function getSkillAcquisitionDashboard(db: DbAdapter, uid: string) {
  await ensureSkillsSeed(db);
  const [communities, memberships, contributions, certificates, training, skills] = await Promise.all([
    db.listAll<CommunityDoc>('communities'),
    db.query<CommunityMemberDoc>('communityMembers', {
      filters: [{ field: 'userId', op: '==', value: uid }],
    }),
    db.query<CommunityContributionDoc>('communityPointContributions', {
      filters: [{ field: 'userId', op: '==', value: uid }],
    }),
    db.query<CertificateDoc>('certificates', {
      filters: [{ field: 'userId', op: '==', value: uid }],
    }),
    db.query<TrainingRecordDoc>('trainingRecords', {
      filters: [{ field: 'userId', op: '==', value: uid }],
    }),
    listSkills(db),
  ]);
  const myCommunities = memberships.map((m) => ({
    membership: m.data,
    community: communities.find((c) => c.id === m.data.communityId)?.data ?? null,
  }));
  const ledCommunities = communities.filter((c) => c.data.leaderId === uid).map((c) => c.data);
  return {
    lifetimePoints: await getVerifiedLifetimePoints(db, uid),
    skills,
    myCommunities,
    ledCommunities,
    contributions: contributions.map((c) => c.data).filter((c) => c.contributionStatus === 'credited'),
    certificates: certificates.map((c) => c.data),
    training: training.map((t) => t.data),
    qualificationTarget: COMMUNITY_QUALIFICATION_POINTS,
  };
}

export async function getCommunityDetails(db: DbAdapter, communityId: string) {
  const [community, members, contributions, assignments, training, certificates] = await Promise.all([
    db.getDoc<CommunityDoc>('communities', communityId),
    db.query<CommunityMemberDoc>('communityMembers', {
      filters: [{ field: 'communityId', op: '==', value: communityId }],
    }),
    db.query<CommunityContributionDoc>('communityPointContributions', {
      filters: [{ field: 'communityId', op: '==', value: communityId }],
    }),
    db.query<TutorAssignmentDoc>('tutorAssignments', {
      filters: [{ field: 'communityId', op: '==', value: communityId }],
    }),
    db.query<TrainingRecordDoc>('trainingRecords', {
      filters: [{ field: 'communityId', op: '==', value: communityId }],
    }),
    db.query<CertificateDoc>('certificates', {
      filters: [{ field: 'communityId', op: '==', value: communityId }],
    }),
  ]);
  if (!community) return null;
  const memberRows = members.map((m) => m.data).sort((a, b) => b.qualifyingPoints - a.qualifyingPoints);
  return {
    community,
    members: memberRows,
    contributions: contributions.map((c) => c.data),
    tutorAssignments: assignments.map((a) => a.data),
    trainingRecords: training.map((t) => t.data),
    certificates: certificates.map((c) => c.data),
    distinctSkills: [...new Set(memberRows.map((m) => m.selectedSkillId))].length,
  };
}

export async function updateLearningMethod(
  db: DbAdapter,
  communityId: string,
  leaderUid: string,
  method: LearningMethod
): Promise<CommunityDoc> {
  const community = await db.getDoc<CommunityDoc>('communities', communityId);
  if (!community) throw new Error('COMMUNITY_NOT_FOUND');
  if (community.leaderId !== leaderUid) throw new Error('LEADER_ONLY');
  const next: CommunityDoc = {
    ...community,
    preferredLearningMethod: method,
    updatedAt: new Date().toISOString(),
  };
  await db.setDoc('communities', communityId, next);
  return next;
}

export async function adminUpdateCommunityStatus(
  db: DbAdapter,
  communityId: string,
  status: CommunityQualificationStatus,
  admin: UserDoc,
  ipHash: string
): Promise<CommunityDoc> {
  const community = await db.getDoc<CommunityDoc>('communities', communityId);
  if (!community) throw new Error('COMMUNITY_NOT_FOUND');
  if (!community.qualificationMilestoneLocked && status !== 'Awaiting Qualification') {
    throw new Error('COMMUNITY_NOT_QUALIFIED');
  }
  const next: CommunityDoc = { ...community, qualificationStatus: status, updatedAt: new Date().toISOString() };
  await db.setDoc('communities', communityId, next);
  await writeAdminLog(db, {
    adminId: admin.uid, adminEmail: admin.email, adminRole: admin.role,
    action: 'COMMUNITY_STATUS_UPDATED', affectedCollection: 'communities', affectedRecord: communityId,
    previousValue: { status: community.qualificationStatus }, newValue: { status },
    reason: 'Training stage updated', ipHash,
  });
  return next;
}

export async function adminAssignTutor(
  db: DbAdapter,
  input: {
    communityId: string;
    skillId: string;
    tutorName: string;
    learningMethod: LearningMethod;
    schedule: string;
    startDate: string;
    completionDate?: string;
  },
  admin: UserDoc,
  ipHash: string,
  publicAppUrl: string
): Promise<TutorAssignmentDoc> {
  const [community, skill] = await Promise.all([
    db.getDoc<CommunityDoc>('communities', input.communityId),
    db.getDoc<SkillDoc>('skills', input.skillId),
  ]);
  if (!community || !skill) throw new Error('COMMUNITY_OR_SKILL_NOT_FOUND');
  if (!community.qualificationMilestoneLocked) throw new Error('COMMUNITY_NOT_QUALIFIED');
  const assignmentId = generateId('tut');
  const nowIso = new Date().toISOString();
  const doc: TutorAssignmentDoc = {
    assignmentId,
    communityId: input.communityId,
    skillId: input.skillId,
    skillName: skill.name,
    tutorName: sanitizeText(input.tutorName),
    learningMethod: input.learningMethod,
    schedule: sanitizeText(input.schedule),
    startDate: input.startDate,
    completionDate: input.completionDate ?? null,
    status: 'Assigned',
    createdAt: nowIso,
  };
  await db.setDoc('tutorAssignments', assignmentId, doc);
  await db.setDoc('communities', input.communityId, {
    ...community,
    qualificationStatus: 'Tutor Assigned',
    updatedAt: nowIso,
  });
  const members = await db.query<CommunityMemberDoc>('communityMembers', {
    filters: [
      { field: 'communityId', op: '==', value: input.communityId },
      { field: 'selectedSkillId', op: '==', value: input.skillId },
    ],
  });
  for (const m of members) {
    await createNotification(db, {
      uid: m.data.userId,
      category: 'system',
      title: `Tutor assigned for ${skill.name}`,
      message: `${doc.tutorName} has been assigned. Schedule: ${doc.schedule}.`,
      severity: 'info',
      metadata: { communityId: input.communityId, assignmentId },
    });
  }
  await createNotification(db, {
    uid: community.leaderId,
    category: 'system',
    title: `Tutor assigned for ${skill.name}`,
    message: `${doc.tutorName} will teach ${skill.name} in ${community.name}.`,
    severity: 'success',
    metadata: { communityId: input.communityId, assignmentId },
  });
  await writeAdminLog(db, {
    adminId: admin.uid, adminEmail: admin.email, adminRole: admin.role,
    action: 'TUTOR_ASSIGNED', affectedCollection: 'tutorAssignments', affectedRecord: assignmentId,
    previousValue: null, newValue: doc as unknown as Record<string, unknown>,
    reason: 'Tutor allocation', ipHash,
  });
  void publicAppUrl;
  return doc;
}

export async function adminUpdateMemberSkill(
  db: DbAdapter,
  communityId: string,
  userId: string,
  newSkillId: string,
  admin: UserDoc,
  reason: string,
  ipHash: string
): Promise<CommunityMemberDoc> {
  const [member, skill] = await Promise.all([
    db.getDoc<CommunityMemberDoc>('communityMembers', `${communityId}_${userId}`),
    db.getDoc<SkillDoc>('skills', newSkillId),
  ]);
  if (!member || !skill || !skill.isActive) throw new Error('MEMBER_OR_SKILL_NOT_FOUND');
  const next: CommunityMemberDoc = {
    ...member,
    selectedSkillId: skill.skillId,
    selectedSkillName: skill.name,
  };
  await db.setDoc('communityMembers', member.membershipId, next);
  await createNotification(db, {
    uid: userId,
    category: 'system',
    title: 'Selected skill updated by administrator',
    message: `Your skill in ${communityId} is now ${skill.name}.`,
    severity: 'info',
    metadata: { communityId, skillId: skill.skillId },
  });
  await writeAdminLog(db, {
    adminId: admin.uid, adminEmail: admin.email, adminRole: admin.role,
    action: 'MEMBER_SKILL_CHANGED', affectedCollection: 'communityMembers',
    affectedRecord: member.membershipId,
    previousValue: { skillId: member.selectedSkillId }, newValue: { skillId: skill.skillId },
    reason: sanitizeText(reason) || 'Admin skill change', ipHash,
  });
  return next;
}

export async function adminRecordTraining(
  db: DbAdapter,
  input: {
    communityId: string;
    userId: string;
    attendancePercent: number;
    assessmentScore: number;
    passed: boolean;
    tutorVerified: boolean;
    tutorFeedback?: string;
  },
  admin: UserDoc,
  ipHash: string,
  publicAppUrl: string
): Promise<TrainingRecordDoc> {
  const member = await db.getDoc<CommunityMemberDoc>('communityMembers', `${input.communityId}_${input.userId}`);
  if (!member) throw new Error('MEMBER_NOT_FOUND');
  const recordId = `${input.communityId}_${input.userId}`;
  const nowIso = new Date().toISOString();
  const record: TrainingRecordDoc = {
    recordId,
    communityId: input.communityId,
    userId: input.userId,
    skillId: member.selectedSkillId,
    attendancePercent: input.attendancePercent,
    assessmentScore: input.assessmentScore,
    passed: input.passed && input.attendancePercent >= MIN_ATTENDANCE_PERCENT,
    tutorVerified: Boolean(input.tutorVerified),
    completionStatus: input.passed && input.attendancePercent >= MIN_ATTENDANCE_PERCENT ? 'Passed' : 'Failed',
    tutorFeedback: input.tutorFeedback ? sanitizeText(input.tutorFeedback) : null,
    completedAt: nowIso,
    updatedAt: nowIso,
  };
  await db.setDoc('trainingRecords', recordId, record);
  await db.setDoc('communityMembers', member.membershipId, {
    ...member,
    trainingStatus: record.completionStatus === 'Passed' ? 'Completed' : 'Assessment Pending',
  });
  await createNotification(db, {
    uid: input.userId,
    category: 'system',
    title: record.completionStatus === 'Passed' ? 'Assessment passed' : 'Assessment result',
    message:
      record.completionStatus === 'Passed'
        ? `You passed the ${member.selectedSkillName} assessment. Your certificate can now be issued.`
        : `You did not meet the assessment requirements for ${member.selectedSkillName}.`,
    severity: record.completionStatus === 'Passed' ? 'success' : 'warning',
    metadata: { communityId: input.communityId, score: input.assessmentScore },
  });
  await writeAdminLog(db, {
    adminId: admin.uid, adminEmail: admin.email, adminRole: admin.role,
    action: 'TRAINING_RESULT_RECORDED', affectedCollection: 'trainingRecords',
    affectedRecord: recordId, previousValue: null,
    newValue: record as unknown as Record<string, unknown>,
    reason: 'Assessment result', ipHash,
  });
  void publicAppUrl;
  return record;
}

export async function adminIssueCertificate(
  db: DbAdapter,
  communityId: string,
  userId: string,
  admin: UserDoc,
  ipHash: string,
  publicAppUrl: string
): Promise<CertificateDoc> {
  const [community, member, training, existing] = await Promise.all([
    db.getDoc<CommunityDoc>('communities', communityId),
    db.getDoc<CommunityMemberDoc>('communityMembers', `${communityId}_${userId}`),
    db.getDoc<TrainingRecordDoc>('trainingRecords', `${communityId}_${userId}`),
    db.query<CertificateDoc>('certificates', {
      filters: [{ field: 'userId', op: '==', value: userId }],
    }),
  ]);
  if (!community || !member || !training) throw new Error('CERTIFICATE_PREREQUISITES_MISSING');
  if (training.completionStatus !== 'Passed' || !training.passed || !training.tutorVerified) {
    throw new Error('CERTIFICATE_NOT_ELIGIBLE');
  }
  if (existing.some((c) => c.data.communityId === communityId && c.data.skillId === member.selectedSkillId)) {
    throw new Error('CERTIFICATE_ALREADY_ISSUED');
  }
  const certificateId = generateId('cert');
  const certificateNumber = `ENA-CERT-${new Date().getFullYear()}-${certificateId.slice(-8).toUpperCase()}`;
  const verificationCode = makeIdempotencyKey('verify', certificateNumber).slice(-12).toUpperCase();
  const nowIso = new Date().toISOString();
  const doc: CertificateDoc = {
    certificateId,
    certificateNumber,
    verificationCode,
    userId,
    memberName: member.fullName,
    communityId,
    communityName: community.name,
    skillId: member.selectedSkillId,
    skillName: member.selectedSkillName,
    issuedAt: nowIso,
    verificationStatus: 'valid',
    verificationUrl: `${publicAppUrl.replace(/\/$/, '')}/verify-certificate/${certificateNumber}`,
    authorizedSignature: 'ENA Administration',
  };
  await db.setDoc('certificates', certificateId, doc);
  await db.setDoc('communityMembers', member.membershipId, {
    ...member,
    certificateStatus: 'Issued',
  });
  await createNotification(db, {
    uid: userId,
    category: 'system',
    title: `Certificate in ${member.selectedSkillName}`,
    message: `Your certificate ${certificateNumber} is ready to download.`,
    severity: 'success',
    metadata: { certificateId, certificateNumber },
  });
  await writeAdminLog(db, {
    adminId: admin.uid, adminEmail: admin.email, adminRole: admin.role,
    action: 'CERTIFICATE_ISSUED', affectedCollection: 'certificates',
    affectedRecord: certificateId, previousValue: null,
    newValue: doc as unknown as Record<string, unknown>,
    reason: 'Certificate issued after verified assessment', ipHash,
  });
  return doc;
}

export async function verifyCertificate(db: DbAdapter, certificateNumber: string) {
  const rows = await db.query<CertificateDoc>('certificates', {
    filters: [{ field: 'certificateNumber', op: '==', value: certificateNumber.trim().toUpperCase() }],
    limit: 1,
  });
  const cert = rows[0]?.data;
  if (!cert) return { valid: false, certificate: null };
  return { valid: cert.verificationStatus === 'valid', certificate: cert };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

export async function exportCommunitiesCsv(
  db: DbAdapter,
  admin: UserDoc,
  ipHash: string,
  opts: { communityId?: string; skillId?: string; status?: string } = {}
): Promise<string> {
  const [communities, members, training, certificates] = await Promise.all([
    db.listAll<CommunityDoc>('communities'),
    db.listAll<CommunityMemberDoc>('communityMembers'),
    db.listAll<TrainingRecordDoc>('trainingRecords'),
    db.listAll<CertificateDoc>('certificates'),
  ]);
  const communityMap = new Map(communities.map((c) => [c.id, c.data]));
  const rows = members
    .map((m) => m.data)
    .filter((m) => {
      const c = communityMap.get(m.communityId);
      if (!c) return false;
      if (opts.communityId && m.communityId !== opts.communityId) return false;
      if (opts.skillId && m.selectedSkillId !== opts.skillId) return false;
      if (opts.status && c.qualificationStatus !== opts.status) return false;
      return true;
    })
    .sort((a, b) => a.communityId.localeCompare(b.communityId) || a.fullName.localeCompare(b.fullName));

  const headers = [
    'Community ID', 'Community Name', 'Community Location', 'Community Leader',
    'Member ID', 'Member Full Name', 'Member Email', 'Member Phone Number',
    'Selected Skill', 'Points Before Joining', 'Current Verified Lifetime Points',
    'Qualifying Points Earned After Joining', 'Total Community Points',
    'Community Qualification Status', 'Preferred Learning Method', 'Joining Date',
    'Tutor Assignment Status', 'Training Status', 'Certificate Status',
  ];
  const lines = [headers.map(csvCell).join(',')];
  const lifetimeCache = new Map<string, number>();
  for (const m of rows) {
    const c = communityMap.get(m.communityId)!;
    if (!lifetimeCache.has(m.userId)) {
      lifetimeCache.set(m.userId, await getVerifiedLifetimePoints(db, m.userId));
    }
    const tr = training.find((t) => t.data.userId === m.userId && t.data.communityId === m.communityId)?.data;
    const cert = certificates.find((x) => x.data.userId === m.userId && x.data.communityId === m.communityId)?.data;
    lines.push([
      c.communityId, c.name, c.location, c.leaderUsername,
      m.userId, m.fullName, m.email, m.phone ?? '',
      m.selectedSkillName, m.pointsBaselineAtJoin, lifetimeCache.get(m.userId) ?? 0,
      m.qualifyingPoints, c.totalQualifyingPoints, c.qualificationStatus,
      c.preferredLearningMethod, m.joinedAt,
      m.tutorAssignmentStatus, tr?.completionStatus ?? m.trainingStatus,
      cert ? 'Issued' : m.certificateStatus,
    ].map(csvCell).join(','));
  }
  await writeAdminLog(db, {
    adminId: admin.uid, adminEmail: admin.email, adminRole: admin.role,
    action: 'SKILL_ACQUISITION_CSV_EXPORT', affectedCollection: 'communityMembers',
    affectedRecord: opts.communityId ?? 'all',
    previousValue: null,
    newValue: { rows: rows.length, skillId: opts.skillId ?? null, status: opts.status ?? null },
    reason: 'Community data export', ipHash,
  });
  return '\uFEFF' + lines.join('\r\n') + '\r\n'; // UTF-8 BOM for Excel
}

export function communityStatusFromString(value: string): CommunityQualificationStatus {
  const allowed: CommunityQualificationStatus[] = [
    'Awaiting Qualification', 'Qualified – Awaiting Tutor Assignment', 'Tutor Assigned',
    'Training Scheduled', 'Training in Progress', 'Assessment Pending', 'Training Completed', 'Archived',
  ];
  const found = allowed.find((s) => s === value);
  if (!found) throw new Error('INVALID_COMMUNITY_STATUS');
  return found;
}

export function learningMethodFromString(value: string): LearningMethod {
  const allowed: LearningMethod[] = ['Physical Classes', 'Online Classes', 'Both'];
  const found = allowed.find((s) => s === value);
  if (!found) throw new Error('INVALID_LEARNING_METHOD');
  return found;
}

export function getTxContextPlaceholder(_tx: TxContext): void { void _tx; }
