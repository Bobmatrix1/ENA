export type UserRole = 'user' | 'support' | 'finance' | 'super_admin';

export type AccountStatus = 'pending' | 'inactive' | 'active' | 'restricted' | 'suspended';

export type VerificationStatus = 'unverified' | 'pending' | 'verified' | 'rejected';

export type PlacementSide = 'left' | 'right' | null;

export type AttributionStatus = 'attributed' | 'flagged' | 'invalid';

export type PaymentStatus =
  | 'waiting'
  | 'confirming'
  | 'confirmed'
  | 'sending'
  | 'partially_paid'
  | 'underpaid'
  | 'overpaid'
  | 'finished'
  | 'failed'
  | 'refunded'
  | 'expired';

export type WithdrawalStatus =
  | 'pending_review'
  | 'approved'
  | 'submitted'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'cancelled';

export type RiskStatus = 'low' | 'medium' | 'high';

export type RewardStatus = 'pending' | 'approved' | 'paid' | 'reversed';

export type SaleStatus = 'pending' | 'verified' | 'refunded' | 'disputed';

export type TransactionType =
  | 'deposit'
  | 'deposit_refund'
  | 'withdrawal_reserve'
  | 'withdrawal_complete'
  | 'withdrawal_release'
  | 'withdrawal_fee'
  | 'sale_revenue'
  | 'sale_refund'
  | 'reward_pending'
  | 'reward_approve'
  | 'reward_pay'
  | 'reward_reversal'
  | 'adjustment_reversal'
  | 'account_activation'
  | 'funded_transfer'
  | 'admin_fund'
  | 'referral_commission'
  | 'autopool_reserve'
  | 'autopool_distribution';

export interface UserDoc {
  uid: string;
  email: string;
  username: string;
  displayName: string;
  firstName?: string;
  country?: string;
  referralCode: string;
  sponsorId: string | null;
  placementParentId: string | null;
  placementSide: PlacementSide;
  matrixLevel: number | null;
  matrixSequence: number | null;
  role: UserRole;
  accountStatus: AccountStatus;
  verificationStatus: VerificationStatus;
  emailVerified: boolean;
  promoTierUnlocks?: number[];
  promoAwardedTiers?: number[];
  ipHash?: string;
  kycNote?: string | null;
  kycSubmittedAt?: string | null;
  verifiedAt?: string | null;
  coolingOffUntil?: string | null;
  lastLoginAt?: string | null;
  lastAddressChangeAt?: string | null;
  notificationPrefs: {
    deposits: boolean;
    withdrawals: boolean;
    rewards: boolean;
    security: boolean;
    emailEnabled: boolean;
  };
  createdAt: string;
  updatedAt: string;
}

export interface ReferralCodeDoc {
  code: string;
  uid: string;
  createdAt: string;
}

export interface ReferralDoc {
  referralId: string;
  sponsorId: string;
  referredUserId: string;
  referredUsername: string;
  referralCode: string;
  attributionStatus: AttributionStatus;
  flagReasons: string[];
  registrationSource: string;
  ipHash: string;
  userAgent: string;
  createdAt: string;
}

export interface MatrixNodeDoc {
  uid: string;
  username: string;
  parentId: string | null;
  placementSide: PlacementSide;
  leftChildId: string | null;
  rightChildId: string | null;
  isFull: boolean;
  level: number;
  placementSequence: number;
  createdAt: string;
}

export interface MatrixMetaDoc {
  nextSequence: number;
  totalNodes: number;
  rootUid: string | null;
  maxLevel: number;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Auto Pool (20-Level Global Forced Matrix Distribution)
// ---------------------------------------------------------------------------
export interface PoolLevelConfig {
  level: number; // 1..20
  percentBps: number; // 0..10000, sum across 20 levels === 10000 (100%)
}

export interface PoolConfigDoc {
  version: number;
  levels: PoolLevelConfig[];
  reserveBps: number; // 2000 = 20% of company net revenue
  createdBy: string;
  createdAt: string;
}

export interface PoolFinanceDoc {
  netRevenueCents: number;
  reserveCents: number;
  distributedCents: number;
  updatedAt: string;
}

export interface MatrixCompletionDoc {
  level: number; // 1..20
  requiredPositions: number; // 2^level
  completedPositions: number;
  completedAt: string;
  completionEventId: string;
  completionStatus: 'completed';
  released: boolean;
  releaseEventId?: string | null;
  releasedAt?: string | null;
}

export type PoolDistributionStage =
  | 'DRAFT'
  | 'SNAPSHOTTED'
  | 'CALCULATED'
  | 'REVIEWED'
  | 'APPROVED'
  | 'POSTED';

export type PoolSplitMode = 'equal' | 'weighted';

export interface PoolAllocationDoc {
  allocationId: string;
  periodId: string;
  level: number;
  uid: string;
  username: string;
  matrixLevel: number;
  amountCents: number;
  createdAt: string;
}

export interface PoolPeriodDoc {
  periodId: string;
  level: number;
  percentBps: number;
  splitMode: PoolSplitMode;
  boostActiveReferrers: boolean;
  configVersion: number;
  stage: PoolDistributionStage;
  fundingCents: number;
  allocatedCents: number;
  remainderCents: number;
  eligibleCount: number;
  snapshot: {
    eligibleMembers: Array<{ uid: string; username: string; matrixLevel: number }>;
    activeReferrerUids: string[];
    reserveCents: number;
    takenAt: string;
  } | null;
  createdBy: string;
  createdAt: string;
  reviewerUid?: string | null;
  reviewedAt?: string | null;
  approverUid?: string | null;
  approvedAt?: string | null;
  postedBy?: string | null;
  postedAt?: string | null;
  failureReason?: string | null;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Skill Acquisition & Community Learning
// ---------------------------------------------------------------------------
export interface SkillDoc {
  skillId: string;
  name: string;
  category: 'Technology' | 'Business & Entrepreneurship' | 'Creative Skills' | 'Practical Skills';
  description?: string;
  isActive: boolean;
  createdAt: string;
}

export interface PointsLedgerDoc {
  entryId: string;
  uid: string; // earning member (sponsor)
  deltaPoints: number; // +10 or -10
  sourceUid: string; // referred member whose activation earned the points
  sourceActivationTxId: string;
  status: 'credited' | 'reversed';
  reason: string;
  createdAt: string;
  reversedAt?: string | null;
}

export type LearningMethod = 'Physical Classes' | 'Online Classes' | 'Both';
export type CommunityQualificationStatus =
  | 'Awaiting Qualification'
  | 'Qualified – Awaiting Tutor Assignment'
  | 'Tutor Assigned'
  | 'Training Scheduled'
  | 'Training in Progress'
  | 'Assessment Pending'
  | 'Training Completed'
  | 'Archived';

export interface CommunityDoc {
  communityId: string;
  name: string;
  description: string;
  location: string;
  leaderId: string;
  leaderUsername: string;
  inviteCode: string;
  inviteUrl: string;
  coverImageUrl?: string | null;
  preferredLearningMethod: LearningMethod;
  totalMembers: number;
  totalQualifyingPoints: number;
  qualificationTarget: number; // 300
  qualificationStatus: CommunityQualificationStatus;
  qualificationMilestoneLocked: boolean;
  qualifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CommunityMemberDoc {
  membershipId: string; // `${communityId}_${userId}`
  communityId: string;
  userId: string;
  fullName: string;
  email: string;
  phone?: string | null;
  selectedSkillId: string;
  selectedSkillName: string;
  pointsBaselineAtJoin: number;
  qualifyingPoints: number;
  joinedAt: string;
  learningMethod: LearningMethod;
  tutorAssignmentStatus: 'Not Assigned' | 'Assigned' | 'Completed';
  trainingStatus: 'Not Started' | 'Scheduled' | 'In Progress' | 'Assessment Pending' | 'Completed';
  certificateStatus: 'Not Issued' | 'Issued';
}

export interface CommunityContributionDoc {
  contributionId: string; // `${communityId}_${userId}_${entryId}`
  communityId: string;
  userId: string;
  originalPointsTransactionId: string; // pointsLedger.entryId
  pointsAmount: number;
  contributionStatus: 'credited' | 'reversed';
  createdAt: string;
  reversedAt?: string | null;
}

export interface TutorAssignmentDoc {
  assignmentId: string;
  communityId: string;
  skillId: string;
  skillName: string;
  tutorName: string;
  learningMethod: LearningMethod;
  schedule: string;
  startDate: string;
  completionDate?: string | null;
  status: 'Assigned' | 'Scheduled' | 'In Progress' | 'Completed' | 'Cancelled';
  createdAt: string;
}

export interface TrainingRecordDoc {
  recordId: string; // `${communityId}_${userId}`
  communityId: string;
  userId: string;
  skillId: string;
  attendancePercent: number;
  assessmentScore: number | null;
  passed: boolean;
  tutorVerified: boolean;
  completionStatus: 'In Progress' | 'Passed' | 'Failed';
  tutorFeedback?: string | null;
  completedAt?: string | null;
  updatedAt: string;
}

export interface CertificateDoc {
  certificateId: string;
  certificateNumber: string;
  verificationCode: string;
  userId: string;
  memberName: string;
  communityId: string;
  communityName: string;
  skillId: string;
  skillName: string;
  issuedAt: string;
  verificationStatus: 'valid' | 'revoked';
  verificationUrl: string;
  authorizedSignature: string;
}

export interface CurrencyBalance {
  availableCents: number;
  reservedCents: number;
}

export interface WalletDoc {
  uid: string;
  baseCurrency: 'USD';
  availableBalanceCents: number;
  reservedBalanceCents: number;
  fundedBalanceCents: number;
  depositFundedCents: number;
  bonusFundedCents: number;
  pendingRewardsCents: number;
  totalDepositsCents: number;
  totalInvestedCents: number;
  totalWithdrawalsCents: number;
  totalRewardsEarnedCents: number;
  balancesByCurrency: Record<string, CurrencyBalance>;
  updatedAt: string;
}

export interface LedgerEntryLine {
  accountCode: string;
  direction: 'debit' | 'credit';
  amountCents: number;
}

export interface LedgerDoc {
  transactionId: string;
  journalId: string;
  uid: string;
  transactionType: TransactionType;
  amountCents: number;
  currency: string;
  direction: 'credit' | 'debit';
  sourceReference: string;
  reversesTransactionId: string | null;
  status: 'posted' | 'reversed';
  idempotencyKey: string;
  balanceAfterCents: number;
  reservedAfterCents: number;
  fundedAfterCents?: number;
  description: string;
  cryptoAmount?: string | null;
  cryptoCurrency?: string | null;
  network?: string | null;
  providerTxHash?: string | null;
  createdAt: string;
}

export interface LedgerJournalDoc {
  journalId: string;
  transactionId: string;
  uid: string;
  transactionType: TransactionType;
  currency: string;
  lines: LedgerEntryLine[];
  totalDebitCents: number;
  totalCreditCents: number;
  sourceReference: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface PaymentDoc {
  paymentId: string;
  uid: string;
  provider: 'nowpayments';
  providerPaymentId: string;
  orderId: string;
  requestedAmountCents: number;
  requestedCurrency: string;
  expectedAmountCrypto: string;
  expectedCurrency: string;
  network: string;
  payAddress: string;
  payinExtraId: string | null;
  receivedAmountCrypto: string | null;
  receivedAmountCents: number | null;
  overpaidAmountCrypto: string | null;
  paymentStatus: PaymentStatus;
  providerTransactionHash: string | null;
  credited: boolean;
  creditedLedgerTxId: string | null;
  refundLedgerTxId: string | null;
  flagged: boolean;
  flagReason: string | null;
  ipnEventsCount: number;
  lastWebhookAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  confirmedAt: string | null;
  updatedAt: string;
}

export interface WithdrawalDoc {
  withdrawalId: string;
  uid: string;
  amountCents: number;
  feeCents: number;
  netAmountCents: number;
  currency: string;
  network: string;
  destinationAddress: string;
  destinationExtraId: string | null;
  providerPayoutId: string | null;
  providerBatchId: string | null;
  providerTxHash: string | null;
  status: WithdrawalStatus;
  riskStatus: RiskStatus;
  riskFlags: string[];
  reviewNote: string | null;
  reviewedBy: string | null;
  reserveLedgerTxId: string | null;
  finalLedgerTxId: string | null;
  releaseLedgerTxId: string | null;
  idempotencyKey: string;
  userConfirmedAt: string;
  createdAt: string;
  submittedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface SavedAddressDoc {
  id: string;
  uid: string;
  label: string;
  currency: string;
  network: string;
  address: string;
  extraId: string | null;
  coolingOffUntil: string;
  createdAt: string;
}

export interface SaleDoc {
  saleId: string;
  buyerUid: string;
  productId: string;
  productName: string;
  productCategory: string;
  grossAmountCents: number;
  netRevenueCents: number;
  currency: string;
  status: SaleStatus;
  eligibleForRewards: boolean;
  rewardsProcessed: boolean;
  verifiedBy: string | null;
  verifiedAt: string | null;
  refundedAt: string | null;
  refundReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RewardPolicyDoc {
  policyId: string;
  name: string;
  description: string;
  productCategory: string;
  rewardType: 'percentage' | 'fixed';
  percentageBps: number;
  fixedAmountCents: number;
  maxRewardCentsPerSale: number;
  maxMonthlyRewardCents: number;
  minSaleAmountCents: number;
  holdingPeriodHours: number;
  active: boolean;
  version: number;
  updatedBy: string;
  updatedAt: string;
  createdAt: string;
}

export interface RewardDoc {
  rewardId: string;
  beneficiaryId: string;
  sourceSaleId: string;
  sourceBuyerUid: string;
  policyId: string;
  policyName: string;
  rewardType: 'percentage' | 'fixed';
  grossSaleCents: number;
  amountCents: number;
  currency: string;
  status: RewardStatus;
  idempotencyKey: string;
  pendingLedgerTxId: string | null;
  paidLedgerTxId: string | null;
  reversalLedgerTxId: string | null;
  eligibleAt: string;
  approvedAt: string | null;
  paidAt: string | null;
  reversedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationDoc {
  notificationId: string;
  uid: string;
  category: 'deposit' | 'withdrawal' | 'reward' | 'verification' | 'security' | 'system';
  title: string;
  message: string;
  severity: 'info' | 'success' | 'warning' | 'error';
  read: boolean;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface LoginHistoryDoc {
  eventId: string;
  uid: string;
  email: string;
  ipHash: string;
  userAgent: string;
  deviceLabel: string;
  status: 'success' | 'suspicious' | 'failed';
  flags: string[];
  createdAt: string;
}

export interface UserSessionDoc {
  sessionId: string;
  uid: string;
  deviceLabel: string;
  userAgent: string;
  ipHash: string;
  active: boolean;
  lastSeenAt: string;
  createdAt: string;
  revokedAt?: string | null;
}

export interface SupportReply {
  replyId: string;
  authorUid: string;
  authorRole: UserRole;
  authorName: string;
  message: string;
  createdAt: string;
}

export interface SupportTicketDoc {
  ticketId: string;
  uid: string;
  userEmail: string;
  subject: string;
  category: 'payment' | 'withdrawal' | 'account' | 'matrix' | 'rewards' | 'security' | 'other';
  priority: 'low' | 'normal' | 'high';
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  message: string;
  replies: SupportReply[];
  createdAt: string;
  updatedAt: string;
}

export interface AdminLogDoc {
  logId: string;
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
  timestamp: string;
}

export interface SupportedCurrencyConfig {
  code: string;
  name: string;
  network: string;
  networkLabel: string;
  enabled: boolean;
  depositEnabled: boolean;
  withdrawalEnabled: boolean;
  minDepositUsdCents: number;
  maxDepositUsdCents: number;
  minWithdrawalUsdCents: number;
  maxWithdrawalUsdCents: number;
  withdrawalFeeBps: number;
  withdrawalFixedFeeCents: number;
  addressPattern: string;
  requiresExtraId?: boolean;
}

export interface SystemConfigDoc {
  supportedCurrencies: SupportedCurrencyConfig[];
  withdrawalCoolingOffHours: number;
  autoApproveWithdrawalMaxCents: number;
  highRiskWithdrawalThresholdCents: number;
  maxDailyWithdrawalsPerUser: number;
  maxDailyWithdrawalUsdCents: number;
  requireEmailVerificationForFinance: boolean;
  requireAccountVerificationForFinance: boolean;
  matrixPlacementsEnabled: boolean;
  maintenanceMode: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface WebhookEventDoc {
  eventId: string;
  provider: 'nowpayments';
  channel: 'payment' | 'payout';
  providerPaymentId: string | null;
  signatureValid: boolean;
  payloadHash: string;
  status: string;
  outcome: 'processed' | 'duplicate' | 'rejected_signature' | 'ignored' | 'flagged' | 'error';
  detail: string;
  createdAt: string;
}

export interface ReconciliationReportDoc {
  reportId: string;
  triggeredBy: string;
  totalWalletsChecked: number;
  walletDiscrepancies: Array<{
    uid: string;
    walletAvailableCents: number;
    ledgerAvailableCents: number;
    differenceCents: number;
  }>;
  unbalancedJournals: number;
  totalDepositsCents: number;
  totalWithdrawalsCompletedCents: number;
  totalWithdrawalsReservedCents: number;
  totalRewardsPendingCents: number;
  totalRewardsPaidCents: number;
  totalVerifiedSalesCents: number;
  providerPaymentsChecked: number;
  providerMismatches: Array<{
    paymentId: string;
    providerPaymentId: string;
    internalStatus: string;
    providerStatus: string;
  }>;
  healthy: boolean;
  createdAt: string;
}
