import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { buildDefaultRewardPolicies, buildDefaultSystemConfig } from './config/defaults';
import { PROMO_TIERS, POINTS_PER_REFERRAL } from './config/promoTiers';
import { isWithdrawalWindowOpen, WITHDRAWAL_END_HOUR, WITHDRAWAL_START_HOUR } from './lib/timeWindow';
import { centsToDollars, dollarsToCents, generateId, hashIp, makeIdempotencyKey } from './lib/crypto';
import {
  adminReviewWithdrawalSchema,
  adminFundSchema,
  adminRoleSchema,
  adminUserStatusSchema,
  adminVerifyUserSchema,
  autoPoolConfigSchema,
  autoPoolPeriodSchema,
  broadcastSchema,
  createDepositSchema,
  createSaleSchema,
  createTicketSchema,
  createWithdrawalSchema,
  estimateDepositSchema,
  fundedTransferSchema,
  loginEventSchema,
  refundSaleSchema,
  registerSchema,
  replyTicketSchema,
  promoAwardSchema,
  rewardPolicySchema,
  sanitizeCsvCell,
  sanitizeText,
  saveAddressSchema,
  updateConfigSchema,
  updateProfileSchema,
  verificationRequestSchema,
} from './lib/validation';
import {
  createAuthMiddleware,
  type AuthenticatedRequest,
  type TokenVerifier,
} from './middleware/auth';
import { activateAccount, transferFundedBalance } from './services/activationService';
import {
  approvePoolPeriod,
  calculatePoolPeriod,
  createPoolPeriod,
  postPoolPeriod,
  reviewPoolPeriod,
  snapshotPoolPeriod,
} from './services/autoPoolDistribution';
import {
  calculatePoolAllocations,
  getActivePoolConfig,
  getAutoPoolOverview,
  getEligibleMatrixMembers,
  getPoolFinance,
  savePoolConfig,
  syncAutoPoolCompletions,
  validateStageTransition,
} from './services/autoPoolService';
import { getAdminOverview, runFinancialReconciliation, writeAdminLog } from './services/adminService';
import {
  adminAssignTutor,
  adminIssueCertificate,
  adminRecordTraining,
  adminUpdateCommunityStatus,
  adminUpdateMemberSkill,
  createCommunity,
  createSkill,
  deleteSkill,
  exportCommunitiesCsv,
  getCommunityByInviteCode,
  getCommunityDetails,
  getCommunityPreview,
  getSkillAcquisitionDashboard,
  joinCommunity,
  learningMethodFromString,
  recalcCommunityTotals,
  syncCommunityContributionsForUser,
  updateLearningMethod,
  updateSkill,
  communityStatusFromString,
} from './services/skillService';
import { backfillLegacyPoints } from './services/pointsService';
import type { DbAdapter } from './services/firestoreAdapter';
import { createEmptyWallet } from './services/ledgerService';
import {
  getMatrixSubtree,
  listMatrixNodesPaginated,
  placeMemberAtomically,
  type MatrixPlacementResult,
} from './services/matrixService';
import { createNotification, createNotificationInTx } from './services/notificationService';
import { postLedgerTransactionInTx } from './services/ledgerService';
import { resolveUserByTarget } from './services/userLookup';
import type { NowPaymentsClient } from './services/nowpaymentsClient';
import {
  createDepositPayment,
  processNowPaymentsDepositWebhook,
  reconcileSinglePayment,
} from './services/paymentService';
import {
  getActiveReferrals,
  recordReferralAttribution,
  reserveUniqueReferralCodeInTx,
  validateReferralCode,
  validateSponsorUsername,
} from './services/referralService';
import {
  approveReward,
  payReward,
  processVerifiedSaleReward,
  reverseReward,
} from './services/rewardService';
import {
  addSavedAddress,
  completeWithdrawalConfirmed,
  createWithdrawalRequest,
  processNowPaymentsPayoutWebhook,
  releaseWithdrawalFunds,
  submitWithdrawalToNowPayments,
} from './services/withdrawalService';
import type {
  AdminLogDoc,
  LedgerDoc,
  LoginHistoryDoc,
  NotificationDoc,
  PaymentDoc,
  PoolAllocationDoc,
  PoolConfigDoc,
  PoolPeriodDoc,
  ReconciliationReportDoc,
  ReferralDoc,
  RewardDoc,
  RewardPolicyDoc,
  SaleDoc,
  SavedAddressDoc,
  SupportTicketDoc,
  SystemConfigDoc,
  UserDoc,
  UserSessionDoc,
  WalletDoc,
  WebhookEventDoc,
  WithdrawalDoc,
} from './types/domain';

export interface AppDependencies {
  db: DbAdapter;
  tokenVerifier: TokenVerifier;
  nowPayments: NowPaymentsClient;
  ipnSecret: string;
  publicApiBaseUrl: string;
  allowedOrigins: string[];
  ipHashSalt: string;
  disableRateLimit?: boolean;
  verifyWebhookWithProviderApi?: boolean;
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress ?? 'unknown';
}

function detectDeviceLabel(userAgent: string): string {
  const ua = userAgent.toLowerCase();
  const os = ua.includes('windows')
    ? 'Windows'
    : ua.includes('mac os')
      ? 'macOS'
      : ua.includes('android')
        ? 'Android'
        : ua.includes('iphone') || ua.includes('ipad')
          ? 'iOS'
          : ua.includes('linux')
            ? 'Linux'
            : 'Device';
  const browser = ua.includes('edg/')
    ? 'Edge'
    : ua.includes('chrome/')
      ? 'Chrome'
      : ua.includes('firefox/')
        ? 'Firefox'
        : ua.includes('safari/')
          ? 'Safari'
          : 'Browser';
  return `${browser} on ${os}`;
}

async function tryAutoPlaceInMatrix(
  db: DbAdapter,
  getConfig: () => Promise<SystemConfigDoc>,
  user: UserDoc
): Promise<MatrixPlacementResult | null> {
  try {
    const config = await getConfig();
    if (!config.matrixPlacementsEnabled) return null;
    // Matrix placement is only for activated accounts ($20 activation completed).
    if (user.accountStatus !== 'active') return null;
    if (config.requireAccountVerificationForFinance && user.verificationStatus !== 'verified') {
      return null;
    }
    // placeMemberAtomically is idempotent and atomic (returns existing node if already placed).
    return await placeMemberAtomically(db, user.uid);
  } catch (err) {
    // Never block registration/login/admin flows on matrix placement; it can be retried safely.
    console.error('[matrix.autoPlace] failed', { uid: user.uid, err });
    return null;
  }
}

function mapDomainErrorStatus(code: string): { status: number; message: string } | null {
  if (code.startsWith('AMOUNT_BELOW_MINIMUM:')) {
    return { status: 400, message: `Amount is below minimum ($${code.split(':')[1]}).` };
  }
  if (code.startsWith('AMOUNT_ABOVE_MAXIMUM:')) {
    return { status: 400, message: `Amount exceeds maximum ($${code.split(':')[1]}).` };
  }
  const map: Record<string, { status: number; message: string }> = {
    INSUFFICIENT_AVAILABLE_BALANCE: { status: 409, message: 'Insufficient available balance.' },
    INSUFFICIENT_RESERVED_BALANCE: { status: 409, message: 'Insufficient reserved balance.' },
    INSUFFICIENT_FUNDED_BALANCE: { status: 409, message: 'Insufficient funded balance.' },
    INVALID_FUNDED_TRANSFER_AMOUNT: {
      status: 400,
      message: 'Funded transfers must be in multiples of $20 ($20, $40, $60, …).',
    },
    INVALID_DEPOSIT_AMOUNT: {
      status: 400,
      message: 'Deposits must be in multiples of $20 ($20, $40, $60, …).',
    },
    WITHDRAWAL_WINDOW_CLOSED: {
      status: 403,
      message: `Withdrawals are open every Sunday, Wednesday and Friday from ${WITHDRAWAL_START_HOUR}:00 AM to ${WITHDRAWAL_END_HOUR}:00 PM. Please try again on the next withdrawal day.`,
    },
    INVALID_AUTO_POOL_LEVEL: { status: 400, message: 'Invalid Auto Pool level.' },
    MATRIX_LEVEL_20_FULL: {
      status: 409,
      message: 'The 20-level matrix is full. No further placements are available.',
    },
    INVALID_POOL_CONFIG: { status: 400, message: 'Invalid Auto Pool level configuration.' },
    POOL_CONFIG_NOT_100_PERCENT: {
      status: 400,
      message: 'Auto Pool level percentages must total exactly 100%.',
    },
    POOL_CONFIG_NOT_SET: { status: 400, message: 'Auto Pool level percentages have not been configured yet.' },
    POOL_LEVEL_NOT_COMPLETED: { status: 400, message: 'That Auto Pool level is not complete yet.' },
    POOL_LEVEL_ALREADY_RELEASED: { status: 409, message: 'That Auto Pool level has already been released.' },
    POOL_PERIOD_ALREADY_IN_PROGRESS: {
      status: 409,
      message: 'A distribution for this level is already in progress.',
    },
    POOL_DISTRIBUTION_IN_PROGRESS: {
      status: 409,
      message: 'Finish the current Auto Pool distribution before starting another one.',
    },
    POOL_PERCENT_EXCEEDS_CONFIG: {
      status: 400,
      message: 'Release percentage cannot exceed the configured level percentage.',
    },
    INVALID_POOL_PERCENT: { status: 400, message: 'Enter a valid release percentage.' },
    POOL_RESERVE_EMPTY: { status: 400, message: 'The Auto Pool reserve is empty.' },
    POOL_RESERVE_INSUFFICIENT: {
      status: 409,
      message: 'The Auto Pool reserve is not sufficient for this release.',
    },
    POOL_FUNDING_TOO_SMALL: { status: 400, message: 'The calculated pool amount is too small to release.' },
    POOL_NO_ELIGIBLE_MEMBERS: { status: 400, message: 'No eligible members found for this level.' },
    POOL_PERIOD_NOT_FOUND: { status: 404, message: 'Distribution event not found.' },
    POOL_SNAPSHOT_MISSING: { status: 400, message: 'Distribution snapshot is missing.' },
    INVALID_POOL_STAGE: { status: 409, message: 'This distribution event cannot perform that action in its current stage.' },
    SEPARATE_APPROVER_REQUIRED: {
      status: 403,
      message: 'A different authorised administrator must approve this distribution.',
    },
    POOL_BATCH_LIMIT_EXCEEDED: {
      status: 409,
      message: 'Too many recipients for a single release batch. Reduce the level or split the release.',
    },
    RECIPIENT_NOT_FOUND: { status: 404, message: 'Recipient account not found.' },
    RECIPIENT_ALREADY_ACTIVE: {
      status: 400,
      message: 'That member has already activated their account.',
    },
    RECIPIENT_NOT_ELIGIBLE: { status: 400, message: 'That recipient is not eligible.' },
    EMAIL_VERIFICATION_REQUIRED: {
      status: 403,
      message: 'Verify your email address before performing financial operations.',
    },
    ACCOUNT_VERIFICATION_REQUIRED: {
      status: 403,
      message: 'Complete account verification before performing financial operations.',
    },
    ACCOUNT_NOT_ELIGIBLE_FOR_FINANCE: {
      status: 403,
      message: 'Your account is currently restricted from financial operations.',
    },
    ACCOUNT_ACTIVATION_REQUIRED: {
      status: 403,
      message: 'Activate your account with $20 before joining the matrix.',
    },
    UNSUPPORTED_CURRENCY_OR_NETWORK: {
      status: 400,
      message: 'Selected cryptocurrency or network is not enabled by the merchant.',
    },
    INVALID_WALLET_ADDRESS: {
      status: 400,
      message: 'Destination wallet address format does not match the selected network.',
    },
    DAILY_WITHDRAWAL_COUNT_EXCEEDED: {
      status: 429,
      message: 'Maximum daily withdrawal request count reached.',
    },
    DAILY_WITHDRAWAL_LIMIT_EXCEEDED: {
      status: 429,
      message: 'Daily withdrawal volume limit exceeded.',
    },
    ONLY_PENDING_WITHDRAWALS_CAN_BE_CANCELLED: {
      status: 409,
      message: 'Only pending review withdrawals can be cancelled.',
    },
    CANNOT_RELEASE_COMPLETED_WITHDRAWAL: {
      status: 409,
      message: 'Cannot release funds for a completed withdrawal.',
    },
    INVALID_SKILL: { status: 400, message: 'Enter a valid skill name and category.' },
    SKILL_NOT_FOUND: { status: 404, message: 'That skill is not available.' },
    SKILL_IN_USE: { status: 409, message: 'That skill is assigned to members and cannot be removed.' },
    INVALID_COMMUNITY: { status: 400, message: 'Enter a community name and location.' },
    COMMUNITY_ALREADY_CREATED: { status: 409, message: 'You have already created a community.' },
    COMMUNITY_NOT_FOUND: { status: 404, message: 'Community not found.' },
    ALREADY_COMMUNITY_MEMBER: { status: 409, message: 'You have already joined this community.' },
    LEADER_ONLY: { status: 403, message: 'Only the community leader can do that.' },
    COMMUNITY_NOT_QUALIFIED: { status: 409, message: 'This community has not reached 300 verified qualifying points.' },
    COMMUNITY_OR_SKILL_NOT_FOUND: { status: 404, message: 'Community or skill not found.' },
    MEMBER_OR_SKILL_NOT_FOUND: { status: 404, message: 'Member or skill not found.' },
    MEMBER_NOT_FOUND: { status: 404, message: 'Community member not found.' },
    CERTIFICATE_PREREQUISITES_MISSING: { status: 409, message: 'Training record is missing for this member.' },
    CERTIFICATE_NOT_ELIGIBLE: { status: 409, message: 'The member must complete training and pass the verified assessment first.' },
    CERTIFICATE_ALREADY_ISSUED: { status: 409, message: 'A certificate has already been issued for this skill.' },
    INVALID_COMMUNITY_STATUS: { status: 400, message: 'Invalid community status.' },
    INVALID_LEARNING_METHOD: { status: 400, message: 'Invalid learning method.' },
    USER_NOT_FOUND: { status: 404, message: 'User not found.' },
    TARGET_REQUIRED: { status: 400, message: 'Provide a user UID or username.' },
    CONFLICTING_TARGET: {
      status: 400,
      message: 'Provide either a User UID or a username, not both.',
    },
    AMBIGUOUS_USERNAME: {
      status: 409,
      message: 'Multiple accounts share that username. Target the exact User UID instead.',
    },
    PAYMENT_NOT_FOUND: { status: 404, message: 'Payment record not found.' },
    WITHDRAWAL_NOT_FOUND: { status: 404, message: 'Withdrawal record not found.' },
    SALE_NOT_FOUND: { status: 404, message: 'Sale record not found.' },
    REWARD_NOT_FOUND: { status: 404, message: 'Reward record not found.' },
    MAINTENANCE_MODE: { status: 503, message: 'Platform is temporarily in maintenance mode.' },
    USERNAME_TAKEN: { status: 409, message: 'Username is already taken.' },
    INVALID_REFERRAL_CODE: { status: 400, message: 'Provided referral code is invalid.' },
    NET_AMOUNT_TOO_SMALL: { status: 400, message: 'Withdrawal amount must exceed network fees.' },
  };
  return map[code] ?? null;
}

export async function ensureSystemSeed(db: DbAdapter): Promise<SystemConfigDoc> {
  const existing = await db.getDoc<SystemConfigDoc>('systemConfig', 'settings');
  if (existing) return existing;
  const def = buildDefaultSystemConfig();
  await db.setDoc('systemConfig', 'settings', def);
  const policies = await db.listAll<RewardPolicyDoc>('rewardPolicies');
  if (policies.length === 0) {
    for (const pol of buildDefaultRewardPolicies()) {
      await db.setDoc('rewardPolicies', pol.policyId, pol);
    }
  }
  return def;
}

export function createApp(deps: AppDependencies) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true); // Allow server-to-server IPN webhooks & curl
        if (deps.allowedOrigins.includes('*') || deps.allowedOrigins.includes(origin)) {
          return cb(null, true);
        }
        return cb(new Error('CORS_ORIGIN_NOT_ALLOWED'));
      },
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Idempotency-Key', 'x-nowpayments-sig'],
    })
  );

  // Capture raw body for audit/verification while parsing JSON strictly (256kb limit)
  app.use(
    express.json({
      limit: '256kb',
      verify: (req: Request & { rawBody?: Buffer }, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  if (!deps.disableRateLimit) {
    app.use(
      '/api',
      rateLimit({
        windowMs: 60_000,
        max: 120,
        standardHeaders: true,
        legacyHeaders: false,
      })
    );
  }

  const financeLimiter = deps.disableRateLimit
    ? (_req: Request, _res: Response, next: NextFunction) => next()
    : rateLimit({ windowMs: 60_000, max: 20, standardHeaders: true, legacyHeaders: false });

  const { requireAuth, requireUserProfile, requireRole } = createAuthMiddleware(
    deps.tokenVerifier,
    deps.db
  );

  const getConfig = () => ensureSystemSeed(deps.db);

  const asyncHandler =
    (fn: (req: AuthenticatedRequest, res: Response) => Promise<void>) =>
    (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      Promise.resolve(fn(req, res)).catch(next);
    };

  // Mount routes under /api so both Cloud Functions (/api/...) and direct calls match cleanly
  const router = express.Router();

  // ---------------------------------------------------------------------------
  // Health & Public Endpoints
  // ---------------------------------------------------------------------------
  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'ena-secure-platform-api',
      timestamp: new Date().toISOString(),
    });
  });

  router.get(
    '/referrals/validate/:code',
    asyncHandler(async (req, res) => {
      const result = await validateReferralCode(deps.db, String(req.params.code ?? ''));
      res.json({
        valid: result.valid,
        code: result.code,
        sponsorUsername: result.sponsorUsername ?? null,
      });
    })
  );

  router.get(
    '/referrals/validate-sponsor/:username',
    asyncHandler(async (req, res) => {
      const result = await validateSponsorUsername(deps.db, String(req.params.username ?? ''));
      res.json({
        valid: result.valid,
        sponsorUsername: result.sponsorUsername ?? null,
        referralCode: result.referralCode ?? null,
      });
    })
  );

  router.get(
    '/auth/bootstrap-status',
    asyncHandler(async (_req, res) => {
      const existing = await deps.db.query<UserDoc>('users', { limit: 1 });
      res.json({ bootstrapAvailable: existing.length === 0 });
    })
  );

  // ---------------------------------------------------------------------------
  // NOWPayments Server-to-Server IPN Webhooks (signature verified!)
  // ---------------------------------------------------------------------------
  router.post(
    '/webhooks/nowpayments',
    asyncHandler(async (req, res) => {
      const sig = req.headers['x-nowpayments-sig'];
      const result = await processNowPaymentsDepositWebhook(
        deps.db,
        deps.nowPayments,
        deps.ipnSecret,
        (req.body ?? {}) as Record<string, unknown>,
        typeof sig === 'string' ? sig : undefined,
        { verifyWithProviderApi: deps.verifyWebhookWithProviderApi ?? true }
      );
      res.status(result.httpStatus).json({
        outcome: result.outcome,
        message: result.message,
      });
    })
  );

  router.post(
    '/webhooks/nowpayments/payout',
    asyncHandler(async (req, res) => {
      const sig = req.headers['x-nowpayments-sig'];
      const result = await processNowPaymentsPayoutWebhook(
        deps.db,
        deps.ipnSecret,
        (req.body ?? {}) as Record<string, unknown>,
        typeof sig === 'string' ? sig : undefined
      );
      res.status(result.httpStatus).json({
        outcome: result.outcome,
        message: result.message,
      });
    })
  );

  // ---------------------------------------------------------------------------
  // Authentication & Registration
  // ---------------------------------------------------------------------------
  router.post(
    '/auth/register',
    requireAuth,
    asyncHandler(async (req, res) => {
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }

      const auth = req.auth!;
      const nowIso = new Date().toISOString();
      const ipHash = hashIp(getClientIp(req), deps.ipHashSalt);
      const userAgent = String(req.headers['user-agent'] ?? 'unknown').slice(0, 200);
      const usernameLower = parsed.data.username.toLowerCase();

      // Return existing profile idempotently if already registered
      const existingProfile = await deps.db.getDoc<UserDoc>('users', auth.uid);
      if (existingProfile) {
        res.json({ user: existingProfile, alreadyRegistered: true });
        return;
      }

      // Check username uniqueness
      const usernameTaken = await deps.db.query<UserDoc>('users', {
        filters: [{ field: 'username', op: '==', value: usernameLower }],
        limit: 1,
      });
      if (usernameTaken.length > 0) {
        res.status(409).json({ error: 'USERNAME_TAKEN', message: 'That username is already taken.' });
        return;
      }

      // Validate sponsor (REQUIRED for non-bootstrap registrations). Sponsor attribution is separate from matrix placement.
      // Bootstrap exception: the very first account in an empty system may register without a sponsor.
      const existingAnyUsers = await deps.db.query<UserDoc>('users', { limit: 1 });
      const isBootstrap = existingAnyUsers.length === 0;

      let sponsorId: string | null = null;
      let usedReferralCode: string | null = null;

      if (parsed.data.referralCode) {
        const refCheck = await validateReferralCode(deps.db, parsed.data.referralCode);
        if (!refCheck.valid || !refCheck.sponsorUid || !refCheck.code) {
          res.status(400).json({
            error: 'INVALID_REFERRAL_CODE',
            message: 'The referral link/code is invalid or unavailable.',
          });
          return;
        }
        if (refCheck.sponsorUid === auth.uid) {
          res.status(400).json({
            error: 'INVALID_SPONSOR',
            message: 'You cannot use your own account as sponsor.',
          });
          return;
        }
        // If sponsor username was also provided, it must match the code owner.
        if (parsed.data.sponsorUsername) {
          const sponsorCheck = await validateSponsorUsername(deps.db, parsed.data.sponsorUsername);
          if (!sponsorCheck.valid || sponsorCheck.sponsorUid !== refCheck.sponsorUid) {
            res.status(400).json({
              error: 'INVALID_SPONSOR',
              message: 'The sponsor username does not match the referral link used.',
            });
            return;
          }
        }
        sponsorId = refCheck.sponsorUid;
        usedReferralCode = refCheck.code;
      } else if (parsed.data.sponsorUsername) {
        const sponsorCheck = await validateSponsorUsername(deps.db, parsed.data.sponsorUsername);
        if (!sponsorCheck.valid || !sponsorCheck.sponsorUid || !sponsorCheck.referralCode) {
          res.status(400).json({
            error: 'INVALID_SPONSOR',
            message: 'A valid registered sponsor username is required to register.',
          });
          return;
        }
        if (sponsorCheck.sponsorUid === auth.uid) {
          res.status(400).json({
            error: 'INVALID_SPONSOR',
            message: 'You cannot use your own account as sponsor.',
          });
          return;
        }
        sponsorId = sponsorCheck.sponsorUid;
        usedReferralCode = sponsorCheck.referralCode;
      } else if (!isBootstrap) {
        res.status(400).json({
          error: 'SPONSOR_REQUIRED',
          message: 'A registered sponsor username is required to register.',
        });
        return;
      }

      const newUser = await deps.db.runTransaction(async (tx) => {
        // Atomic uniqueness check inside the transaction (all reads before writes)
        // prevents two concurrent registrations from claiming the same username.
        const takenInTx = await tx.query<UserDoc>('users', {
          filters: [{ field: 'username', op: '==', value: usernameLower }],
          limit: 1,
        });
        if (takenInTx.length > 0) throw new Error('USERNAME_TAKEN');

        const userRef = { collection: 'users', id: auth.uid };
        const snap = await tx.get<UserDoc>(userRef);
        if (snap.exists && snap.data()) return snap.data()!;

        const referralCode = await reserveUniqueReferralCodeInTx(
          tx,
          auth.uid,
          usernameLower,
          nowIso
        );

        const firstName = sanitizeText(parsed.data.firstName);
        const country = sanitizeText(parsed.data.country);
        const doc: UserDoc = {
          uid: auth.uid,
          email: auth.email.toLowerCase(),
          username: usernameLower,
          displayName: firstName,
          firstName,
          country,
          referralCode,
          sponsorId,
          placementParentId: null,
          placementSide: null,
          matrixLevel: null,
          matrixSequence: null,
          role: 'user',
          accountStatus: 'pending', // Financial privileges NOT activated on account creation!
          verificationStatus: 'unverified',
          emailVerified: auth.emailVerified,
          ipHash,
          lastLoginAt: nowIso,
          notificationPrefs: {
            deposits: true,
            withdrawals: true,
            rewards: true,
            security: true,
            emailEnabled: false,
          },
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        tx.set(userRef, doc);
        tx.set({ collection: 'wallets', id: auth.uid }, createEmptyWallet(auth.uid, nowIso));
        return doc;
      });

      // Record immutable referral attribution (strictly separate from matrix!)
      if (sponsorId && usedReferralCode) {
        await recordReferralAttribution(deps.db, {
          sponsorId,
          referredUserId: newUser.uid,
          referredUsername: newUser.username,
          referralCode: usedReferralCode,
          registrationSource:
            parsed.data.registrationSource ?? (parsed.data.referralCode ? 'referral_link' : 'direct'),
          ipHash,
          userAgent,
          nowIso,
        });
      }

      // Record initial login event & session
      const deviceLabel = parsed.data.deviceLabel || detectDeviceLabel(userAgent);
      const loginEvt: LoginHistoryDoc = {
        eventId: generateId('lgn'),
        uid: newUser.uid,
        email: newUser.email,
        ipHash,
        userAgent,
        deviceLabel,
        status: 'success',
        flags: [],
        createdAt: nowIso,
      };
      await deps.db.setDoc('loginHistory', loginEvt.eventId, loginEvt);

      const session: UserSessionDoc = {
        sessionId: generateId('ses'),
        uid: newUser.uid,
        deviceLabel,
        userAgent,
        ipHash,
        active: true,
        lastSeenAt: nowIso,
        createdAt: nowIso,
      };
      await deps.db.setDoc('userSessions', session.sessionId, session);

      await createNotification(deps.db, {
        uid: newUser.uid,
        category: 'verification',
        title: 'Welcome to ENA',
        message:
          'Your account has been created. Verify your email through the link sent to your email.',
        severity: 'info',
      });

      // Auto-place in global 2x2 matrix when eligible (idempotent; safe no-op when not eligible/already placed).
      await tryAutoPlaceInMatrix(deps.db, getConfig, newUser);

      res.status(201).json({ user: newUser, sessionId: session.sessionId });
    })
  );

  router.post(
    '/auth/login-event',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const parsed = loginEventSchema.safeParse(req.body ?? {});
      const user = req.userDoc!;
      const nowIso = new Date().toISOString();
      const ipHash = hashIp(getClientIp(req), deps.ipHashSalt);
      const userAgent = String(req.headers['user-agent'] ?? 'unknown').slice(0, 200);
      const deviceLabel =
        (parsed.success && parsed.data.deviceLabel) || detectDeviceLabel(userAgent);

      const previous = await deps.db.query<LoginHistoryDoc>('loginHistory', {
        filters: [{ field: 'uid', op: '==', value: user.uid }],
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        limit: 10,
      });

      const flags: string[] = [];
      if (previous.length > 0 && !previous.some((p) => p.data.deviceLabel === deviceLabel)) {
        flags.push('NEW_DEVICE_DETECTED');
      }
      if (previous.length > 0 && !previous.some((p) => p.data.ipHash === ipHash)) {
        flags.push('NEW_IP_NETWORK');
      }

      const evt: LoginHistoryDoc = {
        eventId: generateId('lgn'),
        uid: user.uid,
        email: user.email,
        ipHash,
        userAgent,
        deviceLabel,
        status: flags.length >= 2 ? 'suspicious' : 'success',
        flags,
        createdAt: nowIso,
      };
      await deps.db.setDoc('loginHistory', evt.eventId, evt);

      const sessionId = generateId('ses');
      await deps.db.setDoc('userSessions', sessionId, {
        sessionId,
        uid: user.uid,
        deviceLabel,
        userAgent,
        ipHash,
        active: true,
        lastSeenAt: nowIso,
        createdAt: nowIso,
      } satisfies UserSessionDoc);

      const mergedUser: UserDoc = {
        ...user,
        emailVerified: req.auth!.emailVerified || user.emailVerified,
        lastLoginAt: nowIso,
        updatedAt: nowIso,
      };

      await deps.db.updateDoc('users', user.uid, {
        emailVerified: mergedUser.emailVerified,
        lastLoginAt: nowIso,
        updatedAt: nowIso,
      });

      // Auto-place eligible users (idempotent). Covers first eligible login and backfills existing users.
      await tryAutoPlaceInMatrix(deps.db, getConfig, mergedUser);

      if (flags.length > 0) {
        await createNotification(deps.db, {
          uid: user.uid,
          category: 'security',
          title: flags.length >= 2 ? 'Unusual sign-in detected' : 'New sign-in activity',
          message: `Sign-in from ${deviceLabel}. If this wasn't you, reset your password immediately and review active sessions.`,
          severity: flags.length >= 2 ? 'warning' : 'info',
          metadata: { flags, eventId: evt.eventId },
        });
      }

      res.json({ event: evt, sessionId });
    })
  );

  router.post(
    '/auth/verify-email-sync',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const user = req.userDoc!;
      const verified = req.auth!.emailVerified;
      const nowIso = new Date().toISOString();
      const updates: Record<string, unknown> = {};
      if (verified && !user.emailVerified) {
        updates.emailVerified = true;
      }
      // After email verification the account is inactive until the $20 activation is completed.
      if (verified && user.accountStatus === 'pending') {
        updates.accountStatus = 'inactive';
      }
      if (Object.keys(updates).length > 0) {
        await deps.db.updateDoc('users', user.uid, { ...updates, updatedAt: nowIso });
      }
      res.json({
        emailVerified: verified || user.emailVerified,
        accountStatus: (updates.accountStatus as string | undefined) ?? user.accountStatus,
      });
    })
  );

  router.post(
    '/auth/activate-account',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const result = await activateAccount(deps.db, req.userDoc!);
      const updatedUser = (await deps.db.getDoc<UserDoc>('users', req.userDoc!.uid)) ?? req.userDoc!;
      if (result.activated) {
        await tryAutoPlaceInMatrix(deps.db, getConfig, updatedUser);
        await syncAutoPoolCompletions(deps.db);
        if (updatedUser.sponsorId) {
          await import('./services/skillSyncService').then((m) =>
            m.syncCommunitiesForPointsUid(deps.db, updatedUser.sponsorId!)
          );
        }
      }
      const wallet = (await deps.db.getDoc<WalletDoc>('wallets', req.userDoc!.uid)) ?? createEmptyWallet(req.userDoc!.uid);
      res.json({ ...result, wallet });
    })
  );

  router.post(
    '/transfers',
    requireAuth,
    requireUserProfile,
    financeLimiter,
    asyncHandler(async (req, res) => {
      const parsed = fundedTransferSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const headerKey = req.headers['x-idempotency-key'];
      const targetKey = parsed.data.recipientUid || parsed.data.recipientUsername || '';
      const idempotencyKey =
        typeof headerKey === 'string' && headerKey.trim()
          ? headerKey.trim()
          : makeIdempotencyKey('funded_transfer', `${req.userDoc!.uid}:${targetKey}:${parsed.data.amountUsd}:${Date.now()}`);
      const result = await transferFundedBalance(deps.db, {
        sender: req.userDoc!,
        recipientUid: parsed.data.recipientUid,
        recipientUsername: parsed.data.recipientUsername,
        amountCents: dollarsToCents(parsed.data.amountUsd),
        idempotencyKey,
      });
      res.status(201).json({ transfer: result });
    })
  );

  router.post(
    '/auth/request-verification',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const parsed = verificationRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const user = req.userDoc!;
      if (user.verificationStatus === 'verified') {
        res.json({ verificationStatus: 'verified', message: 'Account is already verified.' });
        return;
      }
      const nowIso = new Date().toISOString();
      await deps.db.updateDoc('users', user.uid, {
        verificationStatus: 'pending',
        kycSubmittedAt: nowIso,
        kycNote: sanitizeText(`${parsed.data.fullName} | ${parsed.data.country} | ${parsed.data.documentType}`),
        updatedAt: nowIso,
      });
      await createNotification(deps.db, {
        uid: user.uid,
        category: 'verification',
        title: 'Verification request submitted',
        message: 'Our compliance team will review your account eligibility shortly.',
        severity: 'info',
      });
      res.json({ verificationStatus: 'pending' });
    })
  );

  router.get(
    '/auth/login-history',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const rows = await deps.db.query<LoginHistoryDoc>('loginHistory', {
        filters: [{ field: 'uid', op: '==', value: req.userDoc!.uid }],
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        limit: 50,
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.get(
    '/auth/sessions',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const rows = await deps.db.query<UserSessionDoc>('userSessions', {
        filters: [{ field: 'uid', op: '==', value: req.userDoc!.uid }],
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        limit: 25,
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.delete(
    '/auth/sessions/:sessionId',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const ses = await deps.db.getDoc<UserSessionDoc>('userSessions', String(req.params.sessionId));
      if (!ses || ses.uid !== req.userDoc!.uid) {
        res.status(404).json({ error: 'SESSION_NOT_FOUND' });
        return;
      }
      await deps.db.updateDoc('userSessions', ses.sessionId, {
        active: false,
        revokedAt: new Date().toISOString(),
      });
      res.json({ revoked: true, sessionId: ses.sessionId });
    })
  );

  // ---------------------------------------------------------------------------
  // User Profile & Dashboard
  // ---------------------------------------------------------------------------
  router.get(
    '/me',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const config = await getConfig();
      const user = req.userDoc!;
      const financeEligible =
        user.accountStatus === 'active' &&
        (!config.requireEmailVerificationForFinance || user.emailVerified) &&
        (!config.requireAccountVerificationForFinance || user.verificationStatus === 'verified');
      res.json({ user, financeEligible });
    })
  );

  router.patch(
    '/me/profile',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const user = req.userDoc!;
      const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() };
      if (parsed.data.displayName) {
        updates.displayName = sanitizeText(parsed.data.displayName);
      }
      if (parsed.data.notificationPrefs) {
        updates.notificationPrefs = { ...user.notificationPrefs, ...parsed.data.notificationPrefs };
      }
      await deps.db.updateDoc('users', user.uid, updates);
      const updated = await deps.db.getDoc<UserDoc>('users', user.uid);
      res.json({ user: updated });
    })
  );

  router.get(
    '/me/dashboard',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const uid = req.userDoc!.uid;
      const [wallet, referrals, txRows, unreadNotifs, config] = await Promise.all([
        deps.db.getDoc<WalletDoc>('wallets', uid),
        getActiveReferrals(deps.db, uid),
        deps.db.query<LedgerDoc>('ledger', {
          filters: [{ field: 'uid', op: '==', value: uid }],
          orderBy: [{ field: 'createdAt', direction: 'desc' }],
          limit: 8,
        }),
        deps.db.query<NotificationDoc>('notifications', {
          filters: [
            { field: 'uid', op: '==', value: uid },
            { field: 'read', op: '==', value: false },
          ],
        }),
        getConfig(),
      ]);

      const safeWallet = wallet ?? createEmptyWallet(uid);
      const financeEligible =
        req.userDoc!.accountStatus === 'active' &&
        (!config.requireEmailVerificationForFinance || req.userDoc!.emailVerified) &&
        (!config.requireAccountVerificationForFinance || req.userDoc!.verificationStatus === 'verified');

      res.json({
        user: req.userDoc,
        financeEligible,
        wallet: safeWallet,
        referralCount: referrals.length,
        promo: {
          points: referrals.length * POINTS_PER_REFERRAL,
          unlockedTiers: req.userDoc!.promoTierUnlocks ?? [],
          awardedTiers: req.userDoc!.promoAwardedTiers ?? [],
          tiers: PROMO_TIERS.map((t) => ({
            ...t,
            status:
              (req.userDoc!.promoTierUnlocks ?? []).includes(t.tier) ? 'unlocked' : 'pending',
          })),
        },
        recentTransactions: txRows.map((t) => t.data),
        unreadNotifications: unreadNotifs.length,
      });
    })
  );

  // ---------------------------------------------------------------------------
  // Referrals (Strictly separate from matrix placement!)
  // ---------------------------------------------------------------------------
  router.get(
    '/referrals/summary',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const user = req.userDoc!;
      const [allRows, sponsor] = await Promise.all([
        deps.db.query<ReferralDoc>('referrals', {
          filters: [{ field: 'sponsorId', op: '==', value: user.uid }],
          orderBy: [{ field: 'createdAt', direction: 'desc' }],
          limit: 200,
        }),
        user.sponsorId ? deps.db.getDoc<UserDoc>('users', user.sponsorId) : Promise.resolve(null),
      ]);
      const users = await Promise.all(
        allRows.map((r) => deps.db.getDoc<UserDoc>('users', r.data.referredUserId))
      );
      const rows = allRows.filter((_, i) => users[i]?.accountStatus === 'active');

      res.json({
        referralCode: user.referralCode,
        sponsor: sponsor ? { uid: sponsor.uid, username: sponsor.username } : null,
        totalReferrals: rows.length,
        items: rows.map((r) => ({
          referralId: r.data.referralId,
          referredUserId: r.data.referredUserId,
          referredUsername: r.data.referredUsername,
          referralCode: r.data.referralCode,
          accountStatus: 'active',
          registrationSource: r.data.registrationSource,
          createdAt: r.data.createdAt,
        })),
      });
    })
  );

  // ---------------------------------------------------------------------------
  // Global 2×2 Binary Matrix (Structural & Visualization Only)
  // ---------------------------------------------------------------------------
  router.post(
    '/matrix/place',
    requireAuth,
    requireUserProfile,
    requireRole(['support', 'finance', 'super_admin']),
    asyncHandler(async (req, res) => {
      const user = req.userDoc!;
      const config = await getConfig();
      if (!config.matrixPlacementsEnabled) {
        res.status(503).json({ error: 'MATRIX_PLACEMENTS_PAUSED' });
        return;
      }
      if (config.requireAccountVerificationForFinance && user.verificationStatus !== 'verified') {
        res.status(403).json({
          error: 'ACCOUNT_VERIFICATION_REQUIRED',
          message: 'Account verification is required before matrix placement.',
        });
        return;
      }
      const result = await placeMemberAtomically(deps.db, user.uid);
      res.json(result);
    })
  );

  router.get(
    '/matrix/position',
    requireAuth,
    requireUserProfile,
    requireRole(['support', 'finance', 'super_admin']),
    asyncHandler(async (req, res) => {
      const node = await deps.db.getDoc<{ parentId: string | null; leftChildId: string | null; rightChildId: string | null }>('matrix', req.userDoc!.uid);
      if (!node) {
        res.json({ placed: false, node: null, parent: null, leftChild: null, rightChild: null });
        return;
      }
      const [parent, leftChild, rightChild] = await Promise.all([
        node.parentId ? deps.db.getDoc('matrix', node.parentId) : Promise.resolve(null),
        node.leftChildId ? deps.db.getDoc('matrix', node.leftChildId) : Promise.resolve(null),
        node.rightChildId ? deps.db.getDoc('matrix', node.rightChildId) : Promise.resolve(null),
      ]);
      res.json({ placed: true, node, parent, leftChild, rightChild });
    })
  );

  router.get(
    '/matrix/tree',
    requireAuth,
    requireUserProfile,
    requireRole(['support', 'finance', 'super_admin']),
    asyncHandler(async (req, res) => {
      const requestedRoot = typeof req.query.rootUid === 'string' && req.query.rootUid
        ? req.query.rootUid
        : req.userDoc!.uid;
      const depth = Math.max(1, Math.min(4, Number(req.query.depth ?? 3)));
      const tree = await getMatrixSubtree(deps.db, requestedRoot, depth);
      const meta = await deps.db.getDoc<{ totalNodes: number; maxLevel: number }>('matrixMeta', 'global');
      res.json({
        tree,
        meta: { totalNodes: meta?.totalNodes ?? 0, maxLevel: meta?.maxLevel ?? 0 },
      });
    })
  );

  router.get(
    '/matrix/list',
    requireAuth,
    requireUserProfile,
    requireRole(['support', 'finance', 'super_admin']),
    asyncHandler(async (req, res) => {
      const page = Number(req.query.page ?? 1);
      const pageSize = Number(req.query.pageSize ?? 25);
      const result = await listMatrixNodesPaginated(deps.db, page, pageSize);
      res.json(result);
    })
  );

  // ---------------------------------------------------------------------------
  // Wallet, Ledger & Rewards
  // ---------------------------------------------------------------------------
  router.get(
    '/wallet',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const wallet = (await deps.db.getDoc<WalletDoc>('wallets', req.userDoc!.uid)) ?? createEmptyWallet(req.userDoc!.uid);
      res.json({ wallet });
    })
  );

  router.get(
    '/transactions',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const typeFilter = typeof req.query.type === 'string' && req.query.type ? req.query.type : null;
      const limit = Math.max(1, Math.min(200, Number(req.query.limit ?? 50)));
      const filters = [{ field: 'uid', op: '==' as const, value: req.userDoc!.uid }];
      if (typeFilter && typeFilter !== 'all') {
        filters.push({ field: 'transactionType', op: '==' as const, value: typeFilter });
      }
      const rows = await deps.db.query<LedgerDoc>('ledger', {
        filters,
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        limit,
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.get(
    '/rewards/policies',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const policies = await deps.db.query<RewardPolicyDoc>('rewardPolicies', {
        filters: [{ field: 'active', op: '==', value: true }],
      });
      res.json({ items: policies.map((p) => p.data) });
    })
  );

  router.get(
    '/rewards',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const [rewards, policies] = await Promise.all([
        deps.db.query<RewardDoc>('rewards', {
          filters: [{ field: 'beneficiaryId', op: '==', value: req.userDoc!.uid }],
          orderBy: [{ field: 'createdAt', direction: 'desc' }],
          limit: 100,
        }),
        deps.db.query<RewardPolicyDoc>('rewardPolicies', {
          filters: [{ field: 'active', op: '==', value: true }],
        }),
      ]);
      res.json({
        items: rewards.map((r) => r.data),
        policies: policies.map((p) => p.data),
      });
    })
  );

  // ---------------------------------------------------------------------------
  // NOWPayments Deposits
  // ---------------------------------------------------------------------------
  router.get(
    '/payments/currencies',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const config = await getConfig();
      res.json({
        currencies: config.supportedCurrencies.filter((c) => c.enabled),
        withdrawalCoolingOffHours: config.withdrawalCoolingOffHours,
        windowOpen: isWithdrawalWindowOpen(),
        providerConfigured: Boolean(process.env.NOWPAYMENTS_API_KEY && process.env.NOWPAYMENTS_API_KEY !== 'replace_with_rotated_nowpayments_api_key'),
      });
    })
  );

  router.post(
    '/payments/estimate',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const parsed = estimateDepositSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const est = await deps.nowPayments.getEstimate(parsed.data.amountUsd, parsed.data.currency);
      res.json({ estimate: est });
    })
  );

  router.post(
    '/payments/deposits',
    financeLimiter,
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const parsed = createDepositSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const config = await getConfig();
      const headerIdem = req.headers['x-idempotency-key'];
      const payment = await createDepositPayment(
        deps.db,
        deps.nowPayments,
        config,
        deps.publicApiBaseUrl,
        {
          user: req.userDoc!,
          amountUsd: parsed.data.amountUsd,
          currency: parsed.data.currency,
          network: parsed.data.network,
          idempotencyKey:
            parsed.data.idempotencyKey ?? (typeof headerIdem === 'string' ? headerIdem : undefined),
        }
      );
      res.status(201).json({ payment });
    })
  );

  router.get(
    '/payments/deposits',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const rows = await deps.db.query<PaymentDoc>('payments', {
        filters: [{ field: 'uid', op: '==', value: req.userDoc!.uid }],
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        limit: 100,
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.get(
    '/payments/deposits/:paymentId',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const payment = await deps.db.getDoc<PaymentDoc>('payments', String(req.params.paymentId));
      const isAdmin = ['support', 'finance', 'super_admin'].includes(req.userDoc!.role);
      if (!payment || (payment.uid !== req.userDoc!.uid && !isAdmin)) {
        res.status(404).json({ error: 'PAYMENT_NOT_FOUND' });
        return;
      }
      res.json({ payment });
    })
  );

  router.post(
    '/payments/deposits/:paymentId/sync',
    financeLimiter,
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const payment = await deps.db.getDoc<PaymentDoc>('payments', String(req.params.paymentId));
      const isAdmin = ['finance', 'super_admin'].includes(req.userDoc!.role);
      if (!payment || (payment.uid !== req.userDoc!.uid && !isAdmin)) {
        res.status(404).json({ error: 'PAYMENT_NOT_FOUND' });
        return;
      }
      const updated = await reconcileSinglePayment(
        deps.db,
        deps.nowPayments,
        deps.ipnSecret,
        payment.paymentId
      );
      res.json({ payment: updated });
    })
  );

  // ---------------------------------------------------------------------------
  // Withdrawals & Saved Addresses
  // ---------------------------------------------------------------------------
  router.get(
    '/withdrawals/addresses',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const rows = await deps.db.query<SavedAddressDoc>('savedAddresses', {
        filters: [{ field: 'uid', op: '==', value: req.userDoc!.uid }],
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.post(
    '/withdrawals/addresses',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const parsed = saveAddressSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const config = await getConfig();
      const doc = await addSavedAddress(deps.db, config, req.userDoc!, parsed.data);
      res.status(201).json({ address: doc });
    })
  );

  router.delete(
    '/withdrawals/addresses/:id',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const addr = await deps.db.getDoc<SavedAddressDoc>('savedAddresses', String(req.params.id));
      if (!addr || addr.uid !== req.userDoc!.uid) {
        res.status(404).json({ error: 'ADDRESS_NOT_FOUND' });
        return;
      }
      await deps.db.deleteDoc('savedAddresses', addr.id);
      res.json({ deleted: true });
    })
  );

  router.post(
    '/withdrawals',
    financeLimiter,
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const parsed = createWithdrawalSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const config = await getConfig();
      const headerIdem = req.headers['x-idempotency-key'];
      let providerMaxCents: number | null = null;
      try {
        const limits = await deps.nowPayments.getCurrencyLimits();
        const maxUsd = limits.get(parsed.data.currency.toLowerCase())?.maxUsd;
        if (typeof maxUsd === 'number' && Number.isFinite(maxUsd) && maxUsd > 0) {
          providerMaxCents = Math.min(dollarsToCents(maxUsd), 500_000); // $5,000 hard cap
        }
      } catch {
        // Provider limit unavailable: fall back to the configured $5,000 cap.
      }
      const withdrawal = await createWithdrawalRequest(deps.db, config, {
        user: req.userDoc!,
        amountUsd: parsed.data.amountUsd,
        currency: parsed.data.currency,
        network: parsed.data.network,
        destinationAddress: parsed.data.destinationAddress,
        destinationExtraId: parsed.data.destinationExtraId,
        providerMaxWithdrawalCents: providerMaxCents,
        idempotencyKey:
          parsed.data.idempotencyKey ?? (typeof headerIdem === 'string' ? headerIdem : undefined),
      });
      res.status(201).json({ withdrawal });
    })
  );

  router.get(
    '/withdrawals',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const rows = await deps.db.query<WithdrawalDoc>('withdrawals', {
        filters: [{ field: 'uid', op: '==', value: req.userDoc!.uid }],
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        limit: 100,
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.get(
    '/withdrawals/:withdrawalId',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const wd = await deps.db.getDoc<WithdrawalDoc>('withdrawals', String(req.params.withdrawalId));
      const isAdmin = ['support', 'finance', 'super_admin'].includes(req.userDoc!.role);
      if (!wd || (wd.uid !== req.userDoc!.uid && !isAdmin)) {
        res.status(404).json({ error: 'WITHDRAWAL_NOT_FOUND' });
        return;
      }
      res.json({ withdrawal: wd });
    })
  );

  router.post(
    '/withdrawals/:withdrawalId/cancel',
    financeLimiter,
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const wd = await deps.db.getDoc<WithdrawalDoc>('withdrawals', String(req.params.withdrawalId));
      if (!wd || wd.uid !== req.userDoc!.uid) {
        res.status(404).json({ error: 'WITHDRAWAL_NOT_FOUND' });
        return;
      }
      const updated = await releaseWithdrawalFunds(
        deps.db,
        wd.withdrawalId,
        'cancelled',
        'Cancelled by account owner before processing.',
        req.userDoc!.uid
      );
      res.json({ withdrawal: updated });
    })
  );

  // ---------------------------------------------------------------------------
  // Notifications & Support
  // ---------------------------------------------------------------------------
  router.get(
    '/notifications',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const rows = await deps.db.query<NotificationDoc>('notifications', {
        filters: [{ field: 'uid', op: '==', value: req.userDoc!.uid }],
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        limit: 60,
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.post(
    '/notifications/:id/read',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const ntf = await deps.db.getDoc<NotificationDoc>('notifications', String(req.params.id));
      if (!ntf || ntf.uid !== req.userDoc!.uid) {
        res.status(404).json({ error: 'NOTIFICATION_NOT_FOUND' });
        return;
      }
      await deps.db.updateDoc('notifications', ntf.notificationId, { read: true });
      res.json({ ok: true });
    })
  );

  router.post(
    '/notifications/read-all',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const unread = await deps.db.query<NotificationDoc>('notifications', {
        filters: [
          { field: 'uid', op: '==', value: req.userDoc!.uid },
          { field: 'read', op: '==', value: false },
        ],
      });
      for (const n of unread) {
        await deps.db.updateDoc('notifications', n.id, { read: true });
      }
      res.json({ marked: unread.length });
    })
  );

  router.get(
    '/support/tickets',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const rows = await deps.db.query<SupportTicketDoc>('supportTickets', {
        filters: [{ field: 'uid', op: '==', value: req.userDoc!.uid }],
        orderBy: [{ field: 'updatedAt', direction: 'desc' }],
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.post(
    '/support/tickets',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const parsed = createTicketSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const nowIso = new Date().toISOString();
      const ticket: SupportTicketDoc = {
        ticketId: generateId('tkt'),
        uid: req.userDoc!.uid,
        userEmail: req.userDoc!.email,
        subject: sanitizeText(parsed.data.subject),
        category: parsed.data.category,
        priority: parsed.data.priority,
        status: 'open',
        message: sanitizeText(parsed.data.message),
        replies: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await deps.db.setDoc('supportTickets', ticket.ticketId, ticket);
      res.status(201).json({ ticket });
    })
  );

  router.post(
    '/support/tickets/:ticketId/reply',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const parsed = replyTicketSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const ticket = await deps.db.getDoc<SupportTicketDoc>('supportTickets', String(req.params.ticketId));
      const isAdmin = ['support', 'finance', 'super_admin'].includes(req.userDoc!.role);
      if (!ticket || (ticket.uid !== req.userDoc!.uid && !isAdmin)) {
        res.status(404).json({ error: 'TICKET_NOT_FOUND' });
        return;
      }
      const nowIso = new Date().toISOString();
      const reply = {
        replyId: generateId('rpl'),
        authorUid: req.userDoc!.uid,
        authorRole: req.userDoc!.role,
        authorName: req.userDoc!.displayName,
        message: sanitizeText(parsed.data.message),
        createdAt: nowIso,
      };
      const updatedReplies = [...ticket.replies, reply];
      const nextStatus = isAdmin ? 'in_progress' : ticket.status === 'resolved' ? 'open' : ticket.status;
      await deps.db.updateDoc('supportTickets', ticket.ticketId, {
        replies: updatedReplies,
        status: nextStatus,
        updatedAt: nowIso,
      });
      res.json({ ticket: { ...ticket, replies: updatedReplies, status: nextStatus, updatedAt: nowIso } });
    })
  );

  // ---------------------------------------------------------------------------
  // Admin Routes — Strict Role-Based Access Control + Audit Logging
  // ---------------------------------------------------------------------------
  const anyAdmin = requireRole(['support', 'finance', 'super_admin']);
  const financeAdmin = requireRole(['finance', 'super_admin']);
  const superAdmin = requireRole(['super_admin']);

  router.get(
    '/admin/overview',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const overview = await getAdminOverview(deps.db);
      res.json(overview);
    })
  );

  router.get(
    '/admin/users',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const search = String(req.query.q ?? '').trim().toLowerCase();
      const all = await deps.db.listAll<UserDoc>('users');
      const filtered = search
        ? all.filter(
            (u) =>
              u.data.email.toLowerCase().includes(search) ||
              u.data.username.toLowerCase().includes(search) ||
              u.data.uid.toLowerCase().includes(search) ||
              u.data.referralCode.toLowerCase().includes(search)
          )
        : all;
      const items = filtered
        .sort((a, b) => (b.data.createdAt > a.data.createdAt ? 1 : -1))
        .slice(0, 100)
        .map((r) => r.data);
      res.json({ items, total: filtered.length });
    })
  );

  router.get(
    '/admin/users/:uid',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const uid = String(req.params.uid);
      const user = await deps.db.getDoc<UserDoc>('users', uid);
      if (!user) {
        res.status(404).json({ error: 'USER_NOT_FOUND' });
        return;
      }
      const [wallet, logins, referrals, matrix] = await Promise.all([
        deps.db.getDoc<WalletDoc>('wallets', uid),
        deps.db.query<LoginHistoryDoc>('loginHistory', {
          filters: [{ field: 'uid', op: '==', value: uid }],
          orderBy: [{ field: 'createdAt', direction: 'desc' }],
          limit: 15,
        }),
        deps.db.query<ReferralDoc>('referrals', {
          filters: [{ field: 'sponsorId', op: '==', value: uid }],
        }),
        deps.db.getDoc('matrix', uid),
      ]);
      res.json({
        user,
        wallet: wallet ?? createEmptyWallet(uid),
        logins: logins.map((l) => l.data),
        referralCount: referrals.length,
        matrixNode: matrix,
      });
    })
  );

  router.post(
    '/admin/users/:uid/status',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const parsed = adminUserStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const targetUid = String(req.params.uid);
      const target = await deps.db.getDoc<UserDoc>('users', targetUid);
      if (!target) {
        res.status(404).json({ error: 'USER_NOT_FOUND' });
        return;
      }
      const prev = { accountStatus: target.accountStatus };
      await deps.db.updateDoc('users', targetUid, {
        accountStatus: parsed.data.accountStatus,
        updatedAt: new Date().toISOString(),
      });
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'USER_STATUS_CHANGED',
        affectedCollection: 'users',
        affectedRecord: targetUid,
        previousValue: prev,
        newValue: { accountStatus: parsed.data.accountStatus },
        reason: parsed.data.reason,
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      await createNotification(deps.db, {
        uid: targetUid,
        category: 'security',
        title: `Account status updated: ${parsed.data.accountStatus}`,
        message: `Your account status has been changed to ${parsed.data.accountStatus}. Note: ${parsed.data.reason}`,
        severity: parsed.data.accountStatus === 'active' ? 'success' : 'warning',
      });
      res.json({ ok: true, accountStatus: parsed.data.accountStatus });
    })
  );

  router.post(
    '/admin/users/:uid/verify',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const parsed = adminVerifyUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const targetUid = String(req.params.uid);
      const target = await deps.db.getDoc<UserDoc>('users', targetUid);
      if (!target) {
        res.status(404).json({ error: 'USER_NOT_FOUND' });
        return;
      }
      const nowIso = new Date().toISOString();
      const updates: Record<string, unknown> = {
        verificationStatus: parsed.data.verificationStatus,
        updatedAt: nowIso,
      };
      if (parsed.data.verificationStatus === 'verified') {
        updates.verifiedAt = nowIso;
        if (target.accountStatus === 'pending') {
          updates.accountStatus = 'active';
        }
      }
      await deps.db.updateDoc('users', targetUid, updates);

      // Automatically assign next global 2×2 BFS position upon verification approval
      let matrixPlacement = null;
      if (parsed.data.verificationStatus === 'verified') {
        const cfg = await getConfig();
        if (cfg.matrixPlacementsEnabled) {
          matrixPlacement = await placeMemberAtomically(deps.db, targetUid, nowIso);
        }
      }

      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'USER_VERIFICATION_UPDATED',
        affectedCollection: 'users',
        affectedRecord: targetUid,
        previousValue: { verificationStatus: target.verificationStatus, accountStatus: target.accountStatus },
        newValue: {
          verificationStatus: parsed.data.verificationStatus,
          accountStatus: updates.accountStatus ?? target.accountStatus,
        },
        reason: parsed.data.reason,
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });

      await createNotification(deps.db, {
        uid: targetUid,
        category: 'verification',
        title: `Verification ${parsed.data.verificationStatus}`,
        message:
          parsed.data.verificationStatus === 'verified'
            ? 'Your account is verified. Financial features and global matrix placement are now active.'
            : `Your verification status is ${parsed.data.verificationStatus}. Reason: ${parsed.data.reason}`,
        severity: parsed.data.verificationStatus === 'verified' ? 'success' : 'warning',
      });

      res.json({ ok: true, verificationStatus: parsed.data.verificationStatus, matrixPlacement });
    })
  );

  router.post(
    '/admin/users/:uid/role',
    requireAuth,
    requireUserProfile,
    superAdmin,
    asyncHandler(async (req, res) => {
      const parsed = adminRoleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const targetUid = String(req.params.uid);
      const target = await deps.db.getDoc<UserDoc>('users', targetUid);
      if (!target) {
        res.status(404).json({ error: 'USER_NOT_FOUND' });
        return;
      }
      await deps.db.updateDoc('users', targetUid, {
        role: parsed.data.role,
        updatedAt: new Date().toISOString(),
      });
      if (deps.tokenVerifier.setCustomUserClaims) {
        await deps.tokenVerifier.setCustomUserClaims(targetUid, { role: parsed.data.role });
      }
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'USER_ROLE_CHANGED',
        affectedCollection: 'users',
        affectedRecord: targetUid,
        previousValue: { role: target.role },
        newValue: { role: parsed.data.role },
        reason: parsed.data.reason,
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ ok: true, role: parsed.data.role });
    })
  );

  router.get(
    '/admin/payments',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
      const all = await deps.db.listAll<PaymentDoc>('payments');
      const items = all
        .filter((p) => !statusFilter || statusFilter === 'all' || p.data.paymentStatus === statusFilter)
        .sort((a, b) => (b.data.createdAt > a.data.createdAt ? 1 : -1))
        .slice(0, 200)
        .map((p) => p.data);
      res.json({ items });
    })
  );

  router.post(
    '/admin/payments/:paymentId/reconcile',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const payment = await reconcileSinglePayment(
        deps.db,
        deps.nowPayments,
        deps.ipnSecret,
        String(req.params.paymentId)
      );
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'PAYMENT_MANUAL_RECONCILE',
        affectedCollection: 'payments',
        affectedRecord: payment.paymentId,
        previousValue: null,
        newValue: { paymentStatus: payment.paymentStatus, credited: payment.credited },
        reason: 'Manual reconciliation against NOWPayments API.',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ payment });
    })
  );

  router.get(
    '/admin/withdrawals',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
      const all = await deps.db.listAll<WithdrawalDoc>('withdrawals');
      const items = all
        .filter((w) => !statusFilter || statusFilter === 'all' || w.data.status === statusFilter)
        .sort((a, b) => (b.data.createdAt > a.data.createdAt ? 1 : -1))
        .slice(0, 200)
        .map((w) => w.data);
      res.json({ items });
    })
  );

  router.post(
    '/admin/withdrawals/:withdrawalId/review',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const parsed = adminReviewWithdrawalSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const withdrawalId = String(req.params.withdrawalId);
      const prev = await deps.db.getDoc<WithdrawalDoc>('withdrawals', withdrawalId);
      if (!prev) {
        res.status(404).json({ error: 'WITHDRAWAL_NOT_FOUND' });
        return;
      }

      let updated: WithdrawalDoc;
      if (parsed.data.action === 'approve_and_submit') {
        updated = await submitWithdrawalToNowPayments(
          deps.db,
          deps.nowPayments,
          deps.publicApiBaseUrl,
          withdrawalId,
          req.userDoc!.uid,
          parsed.data.note
        );
      } else if (parsed.data.action === 'reject') {
        updated = await releaseWithdrawalFunds(
          deps.db,
          withdrawalId,
          'rejected',
          parsed.data.note,
          req.userDoc!.uid
        );
      } else if (parsed.data.action === 'mark_failed') {
        updated = await releaseWithdrawalFunds(
          deps.db,
          withdrawalId,
          'failed',
          parsed.data.note,
          req.userDoc!.uid
        );
      } else {
        updated = await completeWithdrawalConfirmed(
          deps.db,
          withdrawalId,
          parsed.data.providerTxHash ?? null,
          req.userDoc!.uid,
          parsed.data.note
        );
      }

      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: `WITHDRAWAL_${parsed.data.action.toUpperCase()}`,
        affectedCollection: 'withdrawals',
        affectedRecord: withdrawalId,
        previousValue: { status: prev.status },
        newValue: { status: updated.status, providerPayoutId: updated.providerPayoutId },
        reason: parsed.data.note,
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });

      res.json({ withdrawal: updated });
    })
  );

  // Genuine Sales & Revenue-Based Reward Engine
  router.get(
    '/admin/sales',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (_req, res) => {
      const all = await deps.db.listAll<SaleDoc>('sales');
      res.json({
        items: all
          .sort((a, b) => (b.data.createdAt > a.data.createdAt ? 1 : -1))
          .slice(0, 200)
          .map((s) => s.data),
      });
    })
  );

  router.post(
    '/admin/sales',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const parsed = createSaleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const nowIso = new Date().toISOString();
      const buyer = await deps.db.getDoc<UserDoc>('users', parsed.data.buyerUid);
      if (!buyer) {
        res.status(404).json({ error: 'USER_NOT_FOUND' });
        return;
      }
      const sale: SaleDoc = {
        saleId: generateId('sale'),
        buyerUid: buyer.uid,
        productId: parsed.data.productId,
        productName: sanitizeText(parsed.data.productName),
        productCategory: parsed.data.productCategory,
        grossAmountCents: dollarsToCents(parsed.data.grossAmountUsd),
        netRevenueCents: dollarsToCents(parsed.data.netRevenueUsd),
        currency: 'USD',
        status: parsed.data.autoVerify ? 'verified' : 'pending',
        eligibleForRewards: parsed.data.eligibleForRewards,
        rewardsProcessed: false,
        verifiedBy: parsed.data.autoVerify ? req.userDoc!.uid : null,
        verifiedAt: parsed.data.autoVerify ? nowIso : null,
        refundedAt: null,
        refundReason: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await deps.db.setDoc('sales', sale.saleId, sale);

      let rewardOutcome = null;
      if (parsed.data.autoVerify) {
        rewardOutcome = await processVerifiedSaleReward(deps.db, sale.saleId, nowIso);
      }

      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'SALE_RECORDED',
        affectedCollection: 'sales',
        affectedRecord: sale.saleId,
        previousValue: null,
        newValue: { status: sale.status, netRevenueCents: sale.netRevenueCents, productName: sale.productName },
        reason: `Recorded genuine product sale ${sale.productId}`,
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });

      res.status(201).json({ sale, rewardOutcome });
    })
  );

  router.post(
    '/admin/sales/:saleId/verify',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const saleId = String(req.params.saleId);
      const sale = await deps.db.getDoc<SaleDoc>('sales', saleId);
      if (!sale) {
        res.status(404).json({ error: 'SALE_NOT_FOUND' });
        return;
      }
      const nowIso = new Date().toISOString();
      await deps.db.updateDoc('sales', saleId, {
        status: 'verified',
        verifiedBy: req.userDoc!.uid,
        verifiedAt: nowIso,
        updatedAt: nowIso,
      });
      const rewardOutcome = await processVerifiedSaleReward(deps.db, saleId, nowIso);
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'SALE_VERIFIED',
        affectedCollection: 'sales',
        affectedRecord: saleId,
        previousValue: { status: sale.status },
        newValue: { status: 'verified', rewardCreated: rewardOutcome.created },
        reason: 'Verified product/service sale revenue for reward calculation.',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ ok: true, rewardOutcome });
    })
  );

  router.post(
    '/admin/sales/:saleId/refund',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const parsed = refundSaleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const saleId = String(req.params.saleId);
      const sale = await deps.db.getDoc<SaleDoc>('sales', saleId);
      if (!sale) {
        res.status(404).json({ error: 'SALE_NOT_FOUND' });
        return;
      }
      const nowIso = new Date().toISOString();
      await deps.db.updateDoc('sales', saleId, {
        status: 'refunded',
        refundedAt: nowIso,
        refundReason: parsed.data.reason,
        updatedAt: nowIso,
      });
      const linkedRewards = await deps.db.query<RewardDoc>('rewards', {
        filters: [{ field: 'sourceSaleId', op: '==', value: saleId }],
      });
      const reversed: RewardDoc[] = [];
      for (const rw of linkedRewards) {
        if (rw.data.status !== 'reversed') {
          reversed.push(await reverseReward(deps.db, rw.id, `Sale refunded: ${parsed.data.reason}`, nowIso));
        }
      }
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'SALE_REFUNDED_REWARDS_REVERSED',
        affectedCollection: 'sales',
        affectedRecord: saleId,
        previousValue: { status: sale.status },
        newValue: { status: 'refunded', reversedRewardsCount: reversed.length },
        reason: parsed.data.reason,
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ ok: true, reversedRewards: reversed });
    })
  );

  router.get(
    '/admin/rewards',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (_req, res) => {
      const all = await deps.db.listAll<RewardDoc>('rewards');
      res.json({
        items: all
          .sort((a, b) => (b.data.createdAt > a.data.createdAt ? 1 : -1))
          .slice(0, 200)
          .map((r) => r.data),
      });
    })
  );

  router.post(
    '/admin/rewards/:rewardId/approve',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const reward = await approveReward(deps.db, String(req.params.rewardId));
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'REWARD_APPROVED',
        affectedCollection: 'rewards',
        affectedRecord: reward.rewardId,
        previousValue: { status: 'pending' },
        newValue: { status: reward.status },
        reason: 'Approved eligible verified-sale reward.',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ reward });
    })
  );

  router.post(
    '/admin/rewards/:rewardId/pay',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const reward = await payReward(deps.db, String(req.params.rewardId));
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'REWARD_PAID',
        affectedCollection: 'rewards',
        affectedRecord: reward.rewardId,
        previousValue: null,
        newValue: { status: reward.status, paidLedgerTxId: reward.paidLedgerTxId },
        reason: 'Released approved revenue-based reward to available balance.',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ reward });
    })
  );

  router.post(
    '/admin/rewards/:rewardId/reverse',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim().length >= 4
        ? req.body.reason.trim()
        : 'Manual reward reversal by finance administrator';
      const reward = await reverseReward(deps.db, String(req.params.rewardId), reason);
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'REWARD_REVERSED',
        affectedCollection: 'rewards',
        affectedRecord: reward.rewardId,
        previousValue: null,
        newValue: { status: reward.status, reversalLedgerTxId: reward.reversalLedgerTxId },
        reason,
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ reward });
    })
  );

  router.get(
    '/admin/reward-policies',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      await getConfig();
      const rows = await deps.db.listAll<RewardPolicyDoc>('rewardPolicies');
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.post(
    '/admin/reward-policies',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const parsed = rewardPolicySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const nowIso = new Date().toISOString();
      const doc: RewardPolicyDoc = {
        policyId: generateId('pol'),
        ...parsed.data,
        version: 1,
        updatedBy: req.userDoc!.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await deps.db.setDoc('rewardPolicies', doc.policyId, doc);
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'REWARD_POLICY_CREATED',
        affectedCollection: 'rewardPolicies',
        affectedRecord: doc.policyId,
        previousValue: null,
        newValue: { name: doc.name, rewardType: doc.rewardType, active: doc.active },
        reason: 'Created new revenue-based reward policy.',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.status(201).json({ policy: doc });
    })
  );

  router.patch(
    '/admin/reward-policies/:policyId',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const parsed = rewardPolicySchema.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const policyId = String(req.params.policyId);
      const existing = await deps.db.getDoc<RewardPolicyDoc>('rewardPolicies', policyId);
      if (!existing) {
        res.status(404).json({ error: 'POLICY_NOT_FOUND' });
        return;
      }
      const updated: RewardPolicyDoc = {
        ...existing,
        ...parsed.data,
        version: existing.version + 1,
        updatedBy: req.userDoc!.uid,
        updatedAt: new Date().toISOString(),
      };
      await deps.db.setDoc('rewardPolicies', policyId, updated);
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'REWARD_POLICY_UPDATED',
        affectedCollection: 'rewardPolicies',
        affectedRecord: policyId,
        previousValue: { active: existing.active, percentageBps: existing.percentageBps, fixedAmountCents: existing.fixedAmountCents },
        newValue: { active: updated.active, percentageBps: updated.percentageBps, fixedAmountCents: updated.fixedAmountCents },
        reason: 'Updated reward policy rule.',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ policy: updated });
    })
  );

  router.get(
    '/admin/flagged',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const [payments, withdrawals, referrals, webhooks, logins] = await Promise.all([
        deps.db.query<PaymentDoc>('payments', { filters: [{ field: 'flagged', op: '==', value: true }] }),
        deps.db.query<WithdrawalDoc>('withdrawals', { filters: [{ field: 'riskStatus', op: '==', value: 'high' }] }),
        deps.db.query<ReferralDoc>('referrals', { filters: [{ field: 'attributionStatus', op: '==', value: 'flagged' }] }),
        deps.db.query<WebhookEventDoc>('webhookEvents', {
          orderBy: [{ field: 'createdAt', direction: 'desc' }],
          limit: 50,
        }),
        deps.db.query<LoginHistoryDoc>('loginHistory', {
          filters: [{ field: 'status', op: '==', value: 'suspicious' }],
          limit: 50,
        }),
      ]);
      res.json({
        flaggedPayments: payments.map((p) => p.data),
        highRiskWithdrawals: withdrawals.map((w) => w.data),
        flaggedReferrals: referrals.map((r) => r.data),
        recentWebhooks: webhooks.map((w) => w.data),
        suspiciousLogins: logins.map((l) => l.data),
      });
    })
  );

  router.get(
    '/admin/audit-logs',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const rows = await deps.db.query<AdminLogDoc>('adminLogs', {
        orderBy: [{ field: 'timestamp', direction: 'desc' }],
        limit: 150,
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.get(
    '/admin/config',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const config = await getConfig();
      res.json({ config });
    })
  );

  router.patch(
    '/admin/config',
    requireAuth,
    requireUserProfile,
    superAdmin,
    asyncHandler(async (req, res) => {
      const parsed = updateConfigSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const prev = await getConfig();
      const { reason, ...patch } = parsed.data;
      const next: SystemConfigDoc = {
        ...prev,
        ...patch,
        updatedAt: new Date().toISOString(),
        updatedBy: req.userDoc!.uid,
      };
      await deps.db.setDoc('systemConfig', 'settings', next);
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'SYSTEM_CONFIG_UPDATED',
        affectedCollection: 'systemConfig',
        affectedRecord: 'settings',
        previousValue: {
          maintenanceMode: prev.maintenanceMode,
          withdrawalCoolingOffHours: prev.withdrawalCoolingOffHours,
          maxDailyWithdrawalUsdCents: prev.maxDailyWithdrawalUsdCents,
        },
        newValue: {
          maintenanceMode: next.maintenanceMode,
          withdrawalCoolingOffHours: next.withdrawalCoolingOffHours,
          maxDailyWithdrawalUsdCents: next.maxDailyWithdrawalUsdCents,
        },
        reason,
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ config: next });
    })
  );

  router.post(
    '/admin/reconciliation/run',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const checkProvider = Boolean(req.body?.checkProvider);
      const report = await runFinancialReconciliation(
        deps.db,
        req.userDoc!.uid,
        checkProvider ? deps.nowPayments : undefined
      );
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'RECONCILIATION_RUN',
        affectedCollection: 'reconciliationReports',
        affectedRecord: report.reportId,
        previousValue: null,
        newValue: { healthy: report.healthy, discrepancies: report.walletDiscrepancies.length, unbalancedJournals: report.unbalancedJournals },
        reason: 'Executed ledger & wallet reconciliation check.',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ report });
    })
  );

  router.get(
    '/admin/reconciliation/reports',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (_req, res) => {
      const rows = await deps.db.query<ReconciliationReportDoc>('reconciliationReports', {
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        limit: 30,
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  router.get(
    '/admin/reports/export',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const type = String(req.query.type ?? 'ledger');
      let headers: string[] = [];
      let rows: Array<unknown[]> = [];

      if (type === 'payments') {
        headers = ['paymentId', 'uid', 'providerPaymentId', 'requestedUsd', 'currency', 'network', 'status', 'credited', 'txHash', 'createdAt'];
        const data = await deps.db.listAll<PaymentDoc>('payments');
        rows = data.map(({ data: p }) => [
          p.paymentId,
          p.uid,
          p.providerPaymentId,
          centsToDollars(p.requestedAmountCents).toFixed(2),
          p.expectedCurrency,
          p.network,
          p.paymentStatus,
          p.credited,
          p.providerTransactionHash ?? '',
          p.createdAt,
        ]);
      } else if (type === 'withdrawals') {
        headers = ['withdrawalId', 'uid', 'amountUsd', 'feeUsd', 'netUsd', 'currency', 'network', 'address', 'status', 'riskStatus', 'providerPayoutId', 'createdAt'];
        const data = await deps.db.listAll<WithdrawalDoc>('withdrawals');
        rows = data.map(({ data: w }) => [
          w.withdrawalId,
          w.uid,
          centsToDollars(w.amountCents).toFixed(2),
          centsToDollars(w.feeCents).toFixed(2),
          centsToDollars(w.netAmountCents).toFixed(2),
          w.currency,
          w.network,
          w.destinationAddress,
          w.status,
          w.riskStatus,
          w.providerPayoutId ?? '',
          w.createdAt,
        ]);
      } else {
        headers = ['transactionId', 'journalId', 'uid', 'type', 'direction', 'amountUsd', 'balanceAfterUsd', 'sourceReference', 'status', 'createdAt'];
        const data = await deps.db.listAll<LedgerDoc>('ledger');
        rows = data.map(({ data: l }) => [
          l.transactionId,
          l.journalId,
          l.uid,
          l.transactionType,
          l.direction,
          centsToDollars(l.amountCents).toFixed(2),
          centsToDollars(l.balanceAfterCents).toFixed(2),
          l.sourceReference,
          l.status,
          l.createdAt,
        ]);
      }

      const csv = [
        headers.map(sanitizeCsvCell).join(','),
        ...rows.map((r) => r.map(sanitizeCsvCell).join(',')),
      ].join('\n');

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="ena-${type}-report.csv"`);
      res.send(csv);
    })
  );

  router.get(
    '/admin/tickets',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const all = await deps.db.listAll<SupportTicketDoc>('supportTickets');
      res.json({
        items: all
          .sort((a, b) => (b.data.updatedAt > a.data.updatedAt ? 1 : -1))
          .slice(0, 100)
          .map((t) => t.data),
      });
    })
  );

  router.patch(
    '/admin/tickets/:ticketId/status',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const status = String(req.body?.status ?? '');
      if (!['open', 'in_progress', 'resolved', 'closed'].includes(status)) {
        res.status(400).json({ error: 'INVALID_STATUS' });
        return;
      }
      const ticketId = String(req.params.ticketId);
      const tkt = await deps.db.getDoc<SupportTicketDoc>('supportTickets', ticketId);
      if (!tkt) {
        res.status(404).json({ error: 'TICKET_NOT_FOUND' });
        return;
      }
      await deps.db.updateDoc('supportTickets', ticketId, {
        status,
        updatedAt: new Date().toISOString(),
      });
      res.json({ ok: true, status });
    })
  );

  router.post(
    '/admin/fund',
    requireAuth,
    requireUserProfile,
    financeLimiter,
    superAdmin,
    asyncHandler(async (req, res) => {
      const parsed = adminFundSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const amountCents = dollarsToCents(parsed.data.amountUsd);
      if (amountCents < 2000 || amountCents > 1_000_000 || amountCents % 2000 !== 0) {
        res.status(400).json({
          error: 'INVALID_AMOUNT',
          message: 'Funding amount must be a multiple of $20 ($20, $40, $60, …) up to $10,000.',
        });
        return;
      }
      const target = await resolveUserByTarget(deps.db, {
        uid: parsed.data.uid,
        username: parsed.data.username,
      });
      const admin = req.userDoc!;
      const nowIso = new Date().toISOString();
      const headerKey = req.headers['x-idempotency-key'];
      const idempotencyKey = makeIdempotencyKey(
        'admin_fund',
        typeof headerKey === 'string' && headerKey.trim()
          ? `${admin.uid}:${target.uid}:${headerKey.trim()}`
          : `${admin.uid}:${target.uid}:${generateId('af')}`
      );

      const result = await deps.db.runTransaction(async (tx) => {
        const post = await postLedgerTransactionInTx(tx, {
          uid: target.uid,
          transactionType: 'admin_fund',
          amountCents,
          currency: 'USD',
          direction: 'credit',
          sourceReference: admin.uid,
          idempotencyKey,
          description: `Admin funding for @${target.username}`,
          lines: [
            { accountCode: 'ADMIN_FUNDING_RESERVE', direction: 'debit', amountCents },
            { accountCode: `FUNDED_BALANCE:${target.uid}`, direction: 'credit', amountCents },
          ],
          // Deliberately does NOT touch availableBalanceCents or totalDepositsCents:
          // these funds are not verified crypto deposits or company revenue.
          walletDelta: {
            fundedDeltaCents: amountCents,
            depositFundedDeltaCents: 0,
            bonusFundedDeltaCents: amountCents,
          },
          nowIso,
        });
        createNotificationInTx(
          tx,
          {
            uid: target.uid,
            category: 'system',
            title: 'Account funded by admin',
            message: `Admin funded your account with $${(amountCents / 100).toFixed(2)}. These funds are in your Funded Balance and can be used to activate your account.`,
            severity: 'success',
            metadata: { transactionId: post.transactionId, nonCash: true },
          },
          nowIso
        );
        return post;
      });

      await writeAdminLog(deps.db, {
        adminId: admin.uid,
        adminEmail: admin.email,
        adminRole: admin.role,
        action: 'ADMIN_FUND_ACCOUNT',
        affectedCollection: 'wallets',
        affectedRecord: target.uid,
        previousValue: null,
        newValue: {
          username: target.username,
          amountCents,
          transactionId: result.transactionId,
          nonCash: true,
        },
        reason: parsed.data.reason,
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });

      res.status(201).json({
        username: target.username,
        amountCents,
        transactionId: result.transactionId,
        wallet: result.wallet,
        duplicate: result.duplicate,
      });
    })
  );

  router.get(
    '/admin/promo',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const [users, referralRows] = await Promise.all([
        deps.db.listAll<UserDoc>('users'),
        deps.db.listAll<ReferralDoc>('referrals'),
      ]);
      const activeBySponsor = new Map<string, number>();
      for (const { data: r } of referralRows) {
        const referred = users.find((u) => u.id === r.referredUserId);
        if (referred?.data.accountStatus === 'active') {
          activeBySponsor.set(r.sponsorId, (activeBySponsor.get(r.sponsorId) ?? 0) + 1);
        }
      }
      const members = users
        .filter((u) => u.data.role === 'user')
        .map(({ id, data: u }) => {
          const points = (activeBySponsor.get(id) ?? 0) * POINTS_PER_REFERRAL;
          return {
            uid: id,
            username: u.username,
            email: u.email,
            accountStatus: u.accountStatus,
            activeReferrals: activeBySponsor.get(id) ?? 0,
            points,
            unlockedTiers: u.promoTierUnlocks ?? [],
            awardedTiers: u.promoAwardedTiers ?? [],
          };
        })
        .sort((a, b) => b.points - a.points);
      res.json({
        tiers: PROMO_TIERS,
        pointsPerReferral: POINTS_PER_REFERRAL,
        members,
        totalPoints: members.reduce((s, m) => s + m.points, 0),
        totalUnlocks: members.reduce((s, m) => s + m.unlockedTiers.length, 0),
      });
    })
  );

  router.post(
    '/admin/promo/:uid/award',
    requireAuth,
    requireUserProfile,
    superAdmin,
    asyncHandler(async (req, res) => {
      const parsed = promoAwardSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const target = await deps.db.getDoc<UserDoc>('users', String(req.params.uid));
      if (!target) {
        res.status(404).json({ error: 'USER_NOT_FOUND' });
        return;
      }
      const tier = PROMO_TIERS.find((t) => t.tier === parsed.data.tier);
      if (!tier) {
        res.status(400).json({ error: 'INVALID_TIER' });
        return;
      }
      if (!(target.promoTierUnlocks ?? []).includes(tier.tier)) {
        res.status(400).json({ error: 'TIER_NOT_UNLOCKED', message: 'This incentive has not been unlocked yet.' });
        return;
      }
      const admin = req.userDoc!;
      const awarded = new Set(target.promoAwardedTiers ?? []);
      awarded.add(tier.tier);
      await deps.db.updateDoc('users', target.uid, {
        promoAwardedTiers: [...awarded],
        updatedAt: new Date().toISOString(),
      });
      await createNotification(deps.db, {
        uid: target.uid,
        category: 'reward',
        title: `${tier.title} awarded`,
        message: `Your ${tier.reward} incentive has been marked as awarded by ENA.`,
        severity: 'success',
        metadata: { tier: tier.tier },
      });
      await writeAdminLog(deps.db, {
        adminId: admin.uid,
        adminEmail: admin.email,
        adminRole: admin.role,
        action: 'PROMO_TIER_AWARDED',
        affectedCollection: 'users',
        affectedRecord: target.uid,
        previousValue: null,
        newValue: { tier: tier.tier, reward: tier.reward },
        reason: 'Promo incentive awarded',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ ok: true, awardedTiers: [...awarded] });
    })
  );

  router.get(
    '/admin/ip-groups',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const [userRows, referralRows] = await Promise.all([
        deps.db.listAll<UserDoc>('users'),
        deps.db.listAll<ReferralDoc>('referrals'),
      ]);
      const referralsByUser = new Map(
        referralRows.map((r) => [r.data.referredUserId, r.data])
      );
      const groups = new Map<
        string,
        Array<{
          uid: string;
          username: string;
          email: string;
          sponsorId: string | null;
          createdAt: string;
          source: 'user' | 'referral';
        }>
      >();
      for (const { data: u } of userRows) {
        const ip = u.ipHash || referralsByUser.get(u.uid)?.ipHash || '';
        if (!ip) continue;
        const list = groups.get(ip) ?? [];
        list.push({
          uid: u.uid,
          username: u.username,
          email: u.email,
          sponsorId: u.sponsorId,
          createdAt: u.createdAt,
          source: u.ipHash ? 'user' : 'referral',
        });
        groups.set(ip, list);
      }
      const items = [...groups.entries()]
        .map(([ipHash, members]) => ({
          ipHash,
          count: members.length,
          members: members.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        }))
        .sort((a, b) => b.count - a.count);
      res.json({ items, totalUsers: userRows.length, groupedUsers: items.reduce((s, g) => s + g.count, 0) });
    })
  );

  router.post(
    '/admin/broadcast',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const parsed = broadcastSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const admin = req.userDoc!;
      const nowIso = new Date().toISOString();
      const users = await deps.db.listAll<UserDoc>('users');
      const recipients = users
        .map((u) => u.data)
        .filter((u) => u.accountStatus !== 'suspended');

      let sent = 0;
      for (let i = 0; i < recipients.length; i += 25) {
        const chunk = recipients.slice(i, i + 25);
        const results = await Promise.allSettled(
          chunk.map((u) =>
            createNotification(deps.db, {
              uid: u.uid,
              category: 'system',
              title: parsed.data.title,
              message: parsed.data.message,
              severity: parsed.data.severity,
              metadata: { broadcast: true, sentBy: admin.uid },
            })
          )
        );
        sent += results.filter((r) => r.status === 'fulfilled').length;
      }

      await writeAdminLog(deps.db, {
        adminId: admin.uid,
        adminEmail: admin.email,
        adminRole: admin.role,
        action: 'BROADCAST_NOTIFICATION',
        affectedCollection: 'notifications',
        affectedRecord: 'broadcast',
        previousValue: null,
        newValue: {
          title: parsed.data.title,
          message: parsed.data.message,
          severity: parsed.data.severity,
          recipients: sent,
        },
        reason: 'Admin broadcast message',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });

      res.status(201).json({ sent, recipients: recipients.length, createdAt: nowIso });
    })
  );

  // ---------------------------------------------------------------------------
  // Auto Pool — 20-Level Global Forced Matrix Distribution
  // ---------------------------------------------------------------------------
  router.get(
    '/auto-pool/dashboard',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const overview = await getAutoPoolOverview(deps.db);
      const [mine, periods] = await Promise.all([
        deps.db.query<PoolAllocationDoc>('poolAllocations', {
          filters: [{ field: 'uid', op: '==', value: req.userDoc!.uid }],
        }),
        deps.db.listAll<PoolPeriodDoc>('poolPeriods'),
      ]);
      const postedIds = new Set(
        periods.filter((p) => p.data.stage === 'POSTED').map((p) => p.id)
      );
      const memberRows = mine
        .map((r) => r.data)
        .filter((a) => postedIds.has(a.periodId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      res.json({
        totalLevels: overview.totalLevels,
        totalNodes: overview.totalNodes,
        completedLevels: overview.completedLevels,
        inProgressLevels: overview.inProgressLevels,
        // Members only see fill status, not remaining positions or progress percentages.
        levels: overview.levels.map((l) => ({
          level: l.level,
          filled: l.completed,
          released: l.released,
        })),
        myAllocations: memberRows,
      });
    })
  );

  router.get(
    '/admin/auto-pool/overview',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      await syncAutoPoolCompletions(deps.db);
      res.json(await getAutoPoolOverview(deps.db));
    })
  );

  router.get(
    '/admin/auto-pool/config',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const [active, versions] = await Promise.all([
        getActivePoolConfig(deps.db),
        deps.db.listAll<PoolConfigDoc>('poolConfigs'),
      ]);
      res.json({
        active,
        versions: versions
          .filter((v) => v.id !== 'active')
          .map((v) => v.data)
          .sort((a, b) => b.version - a.version),
      });
    })
  );

  router.put(
    '/admin/auto-pool/config',
    requireAuth,
    requireUserProfile,
    superAdmin,
    asyncHandler(async (req, res) => {
      const parsed = autoPoolConfigSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const doc = await savePoolConfig(deps.db, parsed.data.levels, req.userDoc!.uid);
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'AUTO_POOL_CONFIG_UPDATED',
        affectedCollection: 'poolConfigs',
        affectedRecord: `v${doc.version}`,
        previousValue: null,
        newValue: { version: doc.version, levels: doc.levels },
        reason: 'Auto Pool allocation percentages configured',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ config: doc });
    })
  );

  router.post(
    '/admin/auto-pool/sync',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const newlyCompleted = await syncAutoPoolCompletions(deps.db);
      res.json({ newlyCompleted });
    })
  );

  router.get(
    '/admin/auto-pool/periods',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const rows = await deps.db.listAll<PoolPeriodDoc>('poolPeriods');
      res.json({ items: rows.map((r) => r.data).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
    })
  );

  router.post(
    '/admin/auto-pool/periods',
    requireAuth,
    requireUserProfile,
    superAdmin,
    asyncHandler(async (req, res) => {
      const parsed = autoPoolPeriodSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const period = await createPoolPeriod(deps.db, {
        ...parsed.data,
        admin: req.userDoc!,
      });
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'AUTO_POOL_PERIOD_CREATED',
        affectedCollection: 'poolPeriods',
        affectedRecord: period.periodId,
        previousValue: null,
        newValue: { level: period.level, percentBps: period.percentBps, splitMode: period.splitMode },
        reason: 'Auto Pool distribution draft created',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.status(201).json({ period });
    })
  );

  router.post(
    '/admin/auto-pool/periods/:id/snapshot',
    requireAuth,
    requireUserProfile,
    superAdmin,
    asyncHandler(async (req, res) => {
      const period = await snapshotPoolPeriod(deps.db, String(req.params.id), req.userDoc!.uid);
      res.json({ period });
    })
  );

  router.post(
    '/admin/auto-pool/periods/:id/calculate',
    requireAuth,
    requireUserProfile,
    superAdmin,
    asyncHandler(async (req, res) => {
      const period = await calculatePoolPeriod(deps.db, String(req.params.id));
      res.json({ period });
    })
  );

  router.post(
    '/admin/auto-pool/periods/:id/review',
    requireAuth,
    requireUserProfile,
    financeAdmin,
    asyncHandler(async (req, res) => {
      const period = await reviewPoolPeriod(deps.db, String(req.params.id), req.userDoc!.uid);
      res.json({ period });
    })
  );

  router.post(
    '/admin/auto-pool/periods/:id/approve',
    requireAuth,
    requireUserProfile,
    superAdmin,
    asyncHandler(async (req, res) => {
      // A single super admin may run the full workflow by default; set
      // REQUIRE_SEPARATE_POOL_APPROVER=true once a second authorised approver exists.
      const requireSeparate = process.env.REQUIRE_SEPARATE_POOL_APPROVER === 'true';
      const period = await approvePoolPeriod(deps.db, String(req.params.id), req.userDoc!.uid, !requireSeparate);
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'AUTO_POOL_PERIOD_APPROVED',
        affectedCollection: 'poolPeriods',
        affectedRecord: period.periodId,
        previousValue: null,
        newValue: { level: period.level, allocatedCents: period.allocatedCents },
        reason: 'Auto Pool distribution approved',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ period });
    })
  );

  router.post(
    '/admin/auto-pool/periods/:id/post',
    requireAuth,
    requireUserProfile,
    superAdmin,
    asyncHandler(async (req, res) => {
      const period = await postPoolPeriod(deps.db, String(req.params.id), req.userDoc!.uid);
      await writeAdminLog(deps.db, {
        adminId: req.userDoc!.uid,
        adminEmail: req.userDoc!.email,
        adminRole: req.userDoc!.role,
        action: 'AUTO_POOL_PERIOD_POSTED',
        affectedCollection: 'poolPeriods',
        affectedRecord: period.periodId,
        previousValue: null,
        newValue: { level: period.level, allocatedCents: period.allocatedCents },
        reason: 'Auto Pool distribution released',
        ipHash: hashIp(getClientIp(req), deps.ipHashSalt),
      });
      res.json({ period });
    })
  );

  router.get(
    '/admin/auto-pool/allocations/:periodId',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const rows = await deps.db.query<PoolAllocationDoc>('poolAllocations', {
        filters: [{ field: 'periodId', op: '==', value: String(req.params.periodId) }],
        limit: 200,
      });
      res.json({ items: rows.map((r) => r.data) });
    })
  );

  // ---------------------------------------------------------------------------
  // Skill Acquisition & Community Learning
  // ---------------------------------------------------------------------------
  const communityLimiter = deps.disableRateLimit
    ? (_req: Request, _res: Response, next: NextFunction) => next()
    : rateLimit({ windowMs: 60_000, max: 10, standardHeaders: true, legacyHeaders: false });

  router.get(
    '/skills',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const skills = await import('./services/skillService').then((m) =>
        m.listSkills(deps.db, req.query.all === 'true' && anyAdminPublic(req.userDoc!.role))
      );
      res.json({ skills });
    })
  );

  function anyAdminPublic(role: string): boolean {
    return role === 'support' || role === 'finance' || role === 'super_admin';
  }

  router.get(
    '/communities/preview/:inviteCode',
    asyncHandler(async (req, res) => {
      const preview = await getCommunityPreview(deps.db, String(req.params.inviteCode));
      if (!preview) {
        res.status(404).json({ error: 'COMMUNITY_NOT_FOUND', message: 'Community not found.' });
        return;
      }
      // Public preview never exposes private member info or contribution history.
      res.json({ preview });
    })
  );

  router.get(
    '/skill-acquisition/dashboard',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      res.json({ dashboard: await getSkillAcquisitionDashboard(deps.db, req.userDoc!.uid) });
    })
  );

  router.post(
    '/communities',
    requireAuth,
    requireUserProfile,
    communityLimiter,
    asyncHandler(async (req, res) => {
      const name = sanitizeText(typeof req.body?.name === 'string' ? req.body.name : '');
      const description = sanitizeText(typeof req.body?.description === 'string' ? req.body.description : '');
      const location = sanitizeText(typeof req.body?.location === 'string' ? req.body.location : '');
      const method = learningMethodFromString(String(req.body?.preferredLearningMethod ?? ''));
      const coverImageUrl =
        typeof req.body?.coverImageUrl === 'string' && req.body.coverImageUrl.trim()
          ? sanitizeText(req.body.coverImageUrl)
          : null;
      const appUrl = (process.env.PUBLIC_APP_URL ?? '').replace(/\/$/, '');
      const community = await createCommunity(
        deps.db,
        req.userDoc!,
        { name, description, location, preferredLearningMethod: method, coverImageUrl: coverImageUrl ?? undefined },
        appUrl || `${req.protocol}://${req.get('host')}`
      );
      res.status(201).json({ community });
    })
  );

  router.post(
    '/communities/join',
    requireAuth,
    requireUserProfile,
    communityLimiter,
    asyncHandler(async (req, res) => {
      const inviteCode = String(req.body?.inviteCode ?? '').trim();
      const skillId = String(req.body?.skillId ?? '').trim();
      const membership = await joinCommunity(deps.db, req.userDoc!, inviteCode, skillId);
      res.status(201).json({ membership });
    })
  );

  router.get(
    '/communities/:communityId',
    requireAuth,
    requireUserProfile,
    asyncHandler(async (req, res) => {
      const communityId = String(req.params.communityId);
      const details = await getCommunityDetails(deps.db, communityId);
      if (!details) {
        res.status(404).json({ error: 'COMMUNITY_NOT_FOUND' });
        return;
      }
      const isAdmin = anyAdminPublic(req.userDoc!.role);
      const isLeader = details.community.leaderId === req.userDoc!.uid;
      const isMember = details.members.some((m) => m.userId === req.userDoc!.uid);
      if (!isAdmin && !isLeader && !isMember) {
        res.status(403).json({ error: 'FORBIDDEN' });
        return;
      }
      // Members see leaderboard + their own contributions; admins see full breakdown.
      const visibleMembers = isAdmin
        ? details.members
        : details.members.map((m) =>
            m.userId === req.userDoc!.uid
              ? m
              : { ...m, email: '', phone: null, pointsBaselineAtJoin: 0 }
          );
      res.json({
        community: details.community,
        members: visibleMembers,
        contributions: isAdmin ? details.contributions : details.contributions.filter((c) => c.userId === req.userDoc!.uid),
        tutorAssignments: details.tutorAssignments,
        trainingRecords: isAdmin
          ? details.trainingRecords
          : details.trainingRecords.filter((t) => t.userId === req.userDoc!.uid),
        certificates: isAdmin
          ? details.certificates
          : details.certificates.filter((c) => c.userId === req.userDoc!.uid),
        distinctSkills: details.distinctSkills,
      });
    })
  );

  router.patch(
    '/communities/:communityId/learning-method',
    requireAuth,
    requireUserProfile,
    communityLimiter,
    asyncHandler(async (req, res) => {
      const method = learningMethodFromString(String(req.body?.preferredLearningMethod ?? ''));
      const community = await updateLearningMethod(
        deps.db,
        String(req.params.communityId),
        req.userDoc!.uid,
        method
      );
      res.json({ community });
    })
  );

  router.get(
    '/certificates/verify/:certificateNumber',
    asyncHandler(async (req, res) => {
      const result = await import('./services/skillService').then((m) =>
        m.verifyCertificate(deps.db, String(req.params.certificateNumber))
      );
      res.json(result);
    })
  );

  // Admin — Skill Acquisition Management
  router.get(
    '/admin/skill-acquisition/communities',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const all = await deps.db.listAll<import('./types/domain').CommunityDoc>('communities');
      const members = await deps.db.listAll<import('./types/domain').CommunityMemberDoc>('communityMembers');
      const items = all
        .map((c) => ({
          ...c.data,
          distinctSkills: new Set(
            members.filter((m) => m.data.communityId === c.id).map((m) => m.data.selectedSkillId)
          ).size,
        }))
        .sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
      res.json({ items });
    })
  );

  router.get(
    '/admin/skill-acquisition/communities/:communityId',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const details = await getCommunityDetails(deps.db, String(req.params.communityId));
      if (!details) {
        res.status(404).json({ error: 'COMMUNITY_NOT_FOUND' });
        return;
      }
      res.json(details);
    })
  );

  router.get(
    '/admin/skill-acquisition/export.csv',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const csv = await exportCommunitiesCsv(deps.db, req.userDoc!, hashIp(getClientIp(req), deps.ipHashSalt), {
        communityId: typeof req.query.communityId === 'string' ? req.query.communityId : undefined,
        skillId: typeof req.query.skillId === 'string' ? req.query.skillId : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
      });
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="ena-skill-acquisition.csv"');
      res.send(csv);
    })
  );

  router.get(
    '/admin/skill-acquisition/skills',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const skills = await import('./services/skillService').then((m) => m.listSkills(deps.db, false));
      res.json({ skills });
    })
  );

  router.post(
    '/admin/skill-acquisition/skills',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const skill = await createSkill(
        deps.db,
        {
          name: String(req.body?.name ?? ''),
          category: String(req.body?.category ?? '') as import('./types/domain').SkillDoc['category'],
          description: typeof req.body?.description === 'string' ? req.body.description : undefined,
        },
        req.userDoc!,
        hashIp(getClientIp(req), deps.ipHashSalt)
      );
      res.status(201).json({ skill });
    })
  );

  router.patch(
    '/admin/skill-acquisition/skills/:skillId',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const skill = await updateSkill(
        deps.db,
        String(req.params.skillId),
        {
          name: typeof req.body?.name === 'string' ? req.body.name : undefined,
          category: req.body?.category as import('./types/domain').SkillDoc['category'] | undefined,
          description: typeof req.body?.description === 'string' ? req.body.description : undefined,
          isActive: typeof req.body?.isActive === 'boolean' ? req.body.isActive : undefined,
        },
        req.userDoc!,
        hashIp(getClientIp(req), deps.ipHashSalt)
      );
      res.json({ skill });
    })
  );

  router.delete(
    '/admin/skill-acquisition/skills/:skillId',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      await deleteSkill(
        deps.db,
        String(req.params.skillId),
        req.userDoc!,
        hashIp(getClientIp(req), deps.ipHashSalt)
      );
      res.json({ ok: true });
    })
  );

  router.patch(
    '/admin/skill-acquisition/communities/:communityId/status',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const status = communityStatusFromString(String(req.body?.qualificationStatus ?? ''));
      const community = await adminUpdateCommunityStatus(
        deps.db,
        String(req.params.communityId),
        status,
        req.userDoc!,
        hashIp(getClientIp(req), deps.ipHashSalt)
      );
      res.json({ community });
    })
  );

  router.post(
    '/admin/skill-acquisition/tutors',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const assignment = await adminAssignTutor(
        deps.db,
        {
          communityId: String(req.body?.communityId ?? ''),
          skillId: String(req.body?.skillId ?? ''),
          tutorName: String(req.body?.tutorName ?? ''),
          learningMethod: learningMethodFromString(String(req.body?.learningMethod ?? 'Online Classes')),
          schedule: String(req.body?.schedule ?? ''),
          startDate: String(req.body?.startDate ?? ''),
          completionDate: typeof req.body?.completionDate === 'string' ? req.body.completionDate : undefined,
        },
        req.userDoc!,
        hashIp(getClientIp(req), deps.ipHashSalt),
        process.env.PUBLIC_APP_URL ?? ''
      );
      res.status(201).json({ assignment });
    })
  );

  router.patch(
    '/admin/skill-acquisition/members/:communityId/:userId/skill',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const member = await adminUpdateMemberSkill(
        deps.db,
        String(req.params.communityId),
        String(req.params.userId),
        String(req.body?.skillId ?? ''),
        req.userDoc!,
        String(req.body?.reason ?? ''),
        hashIp(getClientIp(req), deps.ipHashSalt)
      );
      res.json({ member });
    })
  );

  router.post(
    '/admin/skill-acquisition/training',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const record = await adminRecordTraining(
        deps.db,
        {
          communityId: String(req.body?.communityId ?? ''),
          userId: String(req.body?.userId ?? ''),
          attendancePercent: Number(req.body?.attendancePercent ?? 0),
          assessmentScore: Number(req.body?.assessmentScore ?? 0),
          passed: Boolean(req.body?.passed),
          tutorVerified: Boolean(req.body?.tutorVerified),
          tutorFeedback: typeof req.body?.tutorFeedback === 'string' ? req.body.tutorFeedback : undefined,
        },
        req.userDoc!,
        hashIp(getClientIp(req), deps.ipHashSalt),
        process.env.PUBLIC_APP_URL ?? ''
      );
      res.status(201).json({ record });
    })
  );

  router.post(
    '/admin/skill-acquisition/certificates',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (req, res) => {
      const certificate = await adminIssueCertificate(
        deps.db,
        String(req.body?.communityId ?? ''),
        String(req.body?.userId ?? ''),
        req.userDoc!,
        hashIp(getClientIp(req), deps.ipHashSalt),
        process.env.PUBLIC_APP_URL ?? ''
      );
      res.status(201).json({ certificate });
    })
  );

  router.post(
    '/admin/skill-acquisition/reconcile',
    requireAuth,
    requireUserProfile,
    anyAdmin,
    asyncHandler(async (_req, res) => {
      const users = await deps.db.listAll<UserDoc>('users');
      for (const u of users) {
        await syncCommunityContributionsForUser(deps.db, u.id);
      }
      const backfilled = await backfillLegacyPoints(deps.db);
      res.json({ ok: true, usersChecked: users.length, legacyPointsBackfilled: backfilled });
    })
  );

  void recalcCommunityTotals;
  void getCommunityByInviteCode;

  // Never cache authenticated/financial API responses in browsers.
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', router);

  // 404 handler
  app.use((_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Endpoint not found.' });
  });

  // Safe centralized error handler (never leaks stack traces or secrets)
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err.message === 'CORS_ORIGIN_NOT_ALLOWED') {
      res.status(403).json({ error: 'CORS_FORBIDDEN' });
      return;
    }
    if (err.message.startsWith('NOWPAYMENTS_NOT_CONFIGURED') || err.message.startsWith('NOWPAYMENTS_PAYOUT_NOT_CONFIGURED')) {
      res.status(503).json({ error: 'SERVICE_UNAVAILABLE', message: 'Deposits are temporarily unavailable. Please check back soon.' });
      return;
    }
    const mapped = mapDomainErrorStatus(err.message);
    if (mapped) {
      res.status(mapped.status).json({ error: err.message.split(':')[0], message: mapped.message });
      return;
    }
    // Never expose raw Firestore/SDK/stack details to the client.
    console.error('[api.unhandled_error]', err.message);
    res.status(503).json({
      error: 'SERVICE_UNAVAILABLE',
      message: 'We couldn’t complete that right now. Please try again in a moment.',
    });
  });

  return app;
}
