export type UserRole = 'user' | 'support' | 'finance' | 'super_admin';
export type AccountStatus = 'pending' | 'inactive' | 'active' | 'restricted' | 'suspended';
export type VerificationStatus = 'unverified' | 'pending' | 'verified' | 'rejected';

export interface UserProfile {
  uid: string;
  email: string;
  username: string;
  displayName: string;
  firstName?: string;
  country?: string;
  referralCode: string;
  sponsorId: string | null;
  placementParentId: string | null;
  placementSide: 'left' | 'right' | null;
  matrixLevel: number | null;
  matrixSequence: number | null;
  role: UserRole;
  accountStatus: AccountStatus;
  verificationStatus: VerificationStatus;
  emailVerified: boolean;
  promoTierUnlocks?: number[];
  promoAwardedTiers?: number[];
  lastLoginAt?: string | null;
  createdAt: string;
  notificationPrefs: {
    deposits: boolean;
    withdrawals: boolean;
    rewards: boolean;
    security: boolean;
    emailEnabled: boolean;
  };
}

export interface WalletData {
  uid: string;
  baseCurrency: 'USD';
  availableBalanceCents: number;
  reservedBalanceCents: number;
  fundedBalanceCents: number;
  pendingRewardsCents: number;
  totalDepositsCents: number;
  totalInvestedCents: number;
  totalWithdrawalsCents: number;
  totalRewardsEarnedCents: number;
  balancesByCurrency: Record<string, { availableCents: number; reservedCents: number }>;
  updatedAt: string;
}

export interface LedgerTransaction {
  transactionId: string;
  journalId: string;
  uid: string;
  transactionType: string;
  amountCents: number;
  currency: string;
  direction: 'credit' | 'debit';
  sourceReference: string;
  reversesTransactionId: string | null;
  status: 'posted' | 'reversed';
  balanceAfterCents: number;
  reservedAfterCents: number;
  description: string;
  cryptoAmount?: string | null;
  cryptoCurrency?: string | null;
  network?: string | null;
  providerTxHash?: string | null;
  createdAt: string;
}

export interface MatrixNode {
  uid: string;
  username: string;
  parentId: string | null;
  placementSide: 'left' | 'right' | null;
  leftChildId: string | null;
  rightChildId: string | null;
  level: number;
  placementSequence: number;
  createdAt: string;
}

export interface MatrixTreeNode {
  uid: string;
  username: string;
  parentId: string | null;
  placementSide: 'left' | 'right' | null;
  level: number;
  placementSequence: number;
  createdAt: string;
  leftChild: MatrixTreeNode | null;
  rightChild: MatrixTreeNode | null;
  hasMoreLeft: boolean;
  hasMoreRight: boolean;
}

export interface CurrencyConfig {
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

export interface PaymentRecord {
  paymentId: string;
  uid: string;
  provider: string;
  providerPaymentId: string;
  requestedAmountCents: number;
  expectedAmountCrypto: string;
  expectedCurrency: string;
  network: string;
  payAddress: string;
  payinExtraId: string | null;
  receivedAmountCrypto: string | null;
  overpaidAmountCrypto: string | null;
  paymentStatus: string;
  providerTransactionHash: string | null;
  credited: boolean;
  flagged: boolean;
  flagReason: string | null;
  expiresAt: string | null;
  createdAt: string;
  confirmedAt: string | null;
}

export interface WithdrawalRecord {
  withdrawalId: string;
  uid: string;
  amountCents: number;
  feeCents: number;
  netAmountCents: number;
  currency: string;
  network: string;
  destinationAddress: string;
  providerPayoutId: string | null;
  providerTxHash: string | null;
  status: string;
  riskStatus: 'low' | 'medium' | 'high';
  riskFlags: string[];
  reviewNote: string | null;
  createdAt: string;
  submittedAt: string | null;
  completedAt: string | null;
}

export interface SavedAddress {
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

export interface RewardPolicy {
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
}

export interface RewardRecord {
  rewardId: string;
  beneficiaryId: string;
  sourceSaleId: string;
  policyName: string;
  rewardType: 'percentage' | 'fixed';
  grossSaleCents: number;
  amountCents: number;
  status: 'pending' | 'approved' | 'paid' | 'reversed';
  eligibleAt: string;
  createdAt: string;
}

export interface NotificationItem {
  notificationId: string;
  category: string;
  title: string;
  message: string;
  severity: 'info' | 'success' | 'warning' | 'error';
  read: boolean;
  createdAt: string;
}

export interface SupportTicket {
  ticketId: string;
  uid: string;
  userEmail: string;
  subject: string;
  category: string;
  priority: string;
  status: string;
  message: string;
  replies: Array<{
    replyId: string;
    authorRole: UserRole;
    authorName: string;
    message: string;
    createdAt: string;
  }>;
  createdAt: string;
  updatedAt: string;
}
