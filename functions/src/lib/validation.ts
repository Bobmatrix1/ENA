import { z } from 'zod';

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(24, 'Username must be at most 24 characters')
  .regex(/^[a-zA-Z0-9_]+$/, 'Username may only contain letters, numbers, and underscores');

export const referralCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(4)
  .max(16)
  .regex(/^[A-Z0-9]+$/);

export const registerSchema = z.object({
  username: usernameSchema,
  sponsorUsername: z
    .string()
    .trim()
    .max(24)
    .regex(/^[a-zA-Z0-9_]*$/, 'Sponsor username may only contain letters, numbers, and underscores')
    .transform((v) => v.toLowerCase())
    .optional(),
  firstName: z.string().trim().min(2, 'First name is required').max(60),
  country: z.string().trim().min(2, 'Country is required').max(80),
  referralCode: z.string().trim().optional().transform((v) => (v ? v.toUpperCase() : undefined)),
  registrationSource: z.string().trim().max(64).optional(),
  deviceLabel: z.string().trim().max(80).optional(),
});

export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(60).optional(),
  notificationPrefs: z
    .object({
      deposits: z.boolean().optional(),
      withdrawals: z.boolean().optional(),
      rewards: z.boolean().optional(),
      security: z.boolean().optional(),
      emailEnabled: z.boolean().optional(),
    })
    .optional(),
});

export const loginEventSchema = z.object({
  deviceLabel: z.string().trim().max(80).optional(),
  sessionId: z.string().trim().max(80).optional(),
});

export const verificationRequestSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  country: z.string().trim().min(2).max(64),
  documentType: z.enum(['passport', 'national_id', 'drivers_license']),
  attestationAccepted: z.literal(true, {
    errorMap: () => ({ message: 'You must confirm all submitted information is accurate.' }),
  }),
});

export const createDepositSchema = z.object({
  amountUsd: z
    .number()
    .finite()
    .positive('Deposit amount must be greater than zero')
    .max(1_000_000, 'Deposit exceeds maximum allowed limit'),
  currency: z.string().trim().toLowerCase().min(2).max(16),
  network: z.string().trim().toUpperCase().min(2).max(20),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

export const estimateDepositSchema = z.object({
  amountUsd: z.number().finite().positive().max(1_000_000),
  currency: z.string().trim().toLowerCase().min(2).max(16),
});

export const createWithdrawalSchema = z.object({
  amountUsd: z
    .number()
    .finite()
    .positive('Withdrawal amount must be greater than zero')
    .max(500_000, 'Withdrawal exceeds platform limit'),
  currency: z.string().trim().toLowerCase().min(2).max(16),
  network: z.string().trim().toUpperCase().min(2).max(20),
  destinationAddress: z.string().trim().min(10).max(160),
  destinationExtraId: z.string().trim().max(64).optional(),
  confirmedByUser: z.literal(true, {
    errorMap: () => ({ message: 'Please confirm the destination address and network.' }),
  }),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

export const saveAddressSchema = z.object({
  label: z.string().trim().min(2).max(48),
  currency: z.string().trim().toLowerCase().min(2).max(16),
  network: z.string().trim().toUpperCase().min(2).max(20),
  address: z.string().trim().min(10).max(160),
  extraId: z.string().trim().max(64).optional(),
});

export const createTicketSchema = z.object({
  subject: z.string().trim().min(4).max(120),
  category: z.enum(['payment', 'withdrawal', 'account', 'matrix', 'rewards', 'security', 'other']),
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
  message: z.string().trim().min(10).max(3000),
});

export const fundedTransferSchema = z.object({
  recipientUid: z.string().trim().min(1).max(128).optional(),
  recipientUsername: usernameSchema.transform((v) => v.toLowerCase()).optional(),
  amountUsd: z.number().min(20, 'Minimum internal transfer is $20'),
});

export const adminFundSchema = z.object({
  uid: z.string().trim().min(1).max(128).optional(),
  username: usernameSchema.transform((v) => v.toLowerCase()).optional(),
  amountUsd: z.number().positive().max(10000, 'Maximum single funding amount is $10,000'),
  reason: z.string().trim().min(4).max(200).default('Admin funded account'),
});

export const autoPoolConfigSchema = z.object({
  levels: z
    .array(
      z.object({
        level: z.number().int().min(1).max(20),
        percentBps: z.number().int().min(0).max(10000),
      })
    )
    .length(20),
});

export const autoPoolPeriodSchema = z.object({
  level: z.number().int().min(1).max(20),
  percentBps: z.number().int().min(1).max(10000),
  splitMode: z.enum(['equal', 'weighted']).default('equal'),
  boostActiveReferrers: z.boolean().default(true),
});

export const promoAwardSchema = z.object({
  tier: z.number().int().min(1).max(7),
});

export const broadcastSchema = z.object({
  title: z.string().trim().min(3).max(80),
  message: z.string().trim().min(3).max(500),
  severity: z.enum(['info', 'success', 'warning', 'error']).default('info'),
});

export const replyTicketSchema = z.object({
  message: z.string().trim().min(2).max(3000),
});

export const adminUserStatusSchema = z.object({
  accountStatus: z.enum(['pending', 'active', 'restricted', 'suspended']),
  reason: z.string().trim().min(4).max(400),
});

export const adminVerifyUserSchema = z.object({
  verificationStatus: z.enum(['verified', 'rejected', 'pending']),
  reason: z.string().trim().min(4).max(400),
});

export const adminRoleSchema = z.object({
  role: z.enum(['user', 'support', 'finance', 'super_admin']),
  reason: z.string().trim().min(4).max(400),
});

export const adminReviewWithdrawalSchema = z.object({
  action: z.enum(['approve_and_submit', 'reject', 'mark_completed', 'mark_failed']),
  note: z.string().trim().min(4).max(400),
  providerTxHash: z.string().trim().max(128).optional(),
});

export const createSaleSchema = z.object({
  buyerUid: z.string().trim().min(4).max(128),
  productId: z.string().trim().min(2).max(64),
  productName: z.string().trim().min(2).max(120),
  productCategory: z.string().trim().min(2).max(64),
  grossAmountUsd: z.number().finite().positive().max(1_000_000),
  netRevenueUsd: z.number().finite().positive().max(1_000_000),
  eligibleForRewards: z.boolean().default(true),
  autoVerify: z.boolean().default(false),
});

export const refundSaleSchema = z.object({
  reason: z.string().trim().min(4).max(400),
});

export const rewardPolicySchema = z.object({
  name: z.string().trim().min(3).max(80),
  description: z.string().trim().min(6).max(500),
  productCategory: z.string().trim().min(2).max(64),
  rewardType: z.enum(['percentage', 'fixed']),
  percentageBps: z.number().int().min(0).max(5000).default(0),
  fixedAmountCents: z.number().int().min(0).max(100_000_000).default(0),
  maxRewardCentsPerSale: z.number().int().positive().max(100_000_000),
  maxMonthlyRewardCents: z.number().int().positive().max(500_000_000),
  minSaleAmountCents: z.number().int().min(0).max(100_000_000).default(100),
  holdingPeriodHours: z.number().int().min(0).max(720).default(24),
  active: z.boolean().default(true),
});

export const updateConfigSchema = z.object({
  withdrawalCoolingOffHours: z.number().int().min(0).max(168).optional(),
  autoApproveWithdrawalMaxCents: z.number().int().min(0).max(100_000_000).optional(),
  highRiskWithdrawalThresholdCents: z.number().int().min(0).max(100_000_000).optional(),
  maxDailyWithdrawalsPerUser: z.number().int().min(1).max(100).optional(),
  maxDailyWithdrawalUsdCents: z.number().int().min(100).max(100_000_000).optional(),
  requireEmailVerificationForFinance: z.boolean().optional(),
  requireAccountVerificationForFinance: z.boolean().optional(),
  matrixPlacementsEnabled: z.boolean().optional(),
  maintenanceMode: z.boolean().optional(),
  supportedCurrencies: z
    .array(
      z.object({
        code: z.string().trim().toLowerCase().min(2).max(16),
        name: z.string().trim().min(2).max(64),
        network: z.string().trim().toUpperCase().min(2).max(20),
        networkLabel: z.string().trim().min(2).max(64),
        enabled: z.boolean(),
        depositEnabled: z.boolean(),
        withdrawalEnabled: z.boolean(),
        minDepositUsdCents: z.number().int().min(100),
        maxDepositUsdCents: z.number().int().min(100),
        minWithdrawalUsdCents: z.number().int().min(100),
        maxWithdrawalUsdCents: z.number().int().min(100),
        withdrawalFeeBps: z.number().int().min(0).max(2000),
        withdrawalFixedFeeCents: z.number().int().min(0).max(100_000),
        addressPattern: z.string().min(4).max(200),
        requiresExtraId: z.boolean().optional(),
      })
    )
    .optional(),
  reason: z.string().trim().min(4).max(400),
});

const NETWORK_PATTERNS: Record<string, RegExp> = {
  TRC20: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
  ERC20: /^0x[a-fA-F0-9]{40}$/,
  BEP20: /^0x[a-fA-F0-9]{40}$/,
  POLYGON: /^0x[a-fA-F0-9]{40}$/,
  BTC: /^(bc1[a-zA-HJ-NP-Z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/,
  LTC: /^(ltc1[a-zA-HJ-NP-Z0-9]{25,62}|[LM3][a-km-zA-HJ-NP-Z1-9]{25,34})$/,
  SOL: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  XRP: /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/,
  TON: /^(EQ|UQ)[A-Za-z0-9_-]{46}$/,
};

export function validateCryptoAddress(
  address: string,
  network: string,
  customPattern?: string
): boolean {
  const trimmed = address.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (customPattern) {
    try {
      return new RegExp(customPattern).test(trimmed);
    } catch {
      // Fall through to built-in network validation
    }
  }
  const rx = NETWORK_PATTERNS[network.toUpperCase()];
  if (!rx) return trimmed.length >= 20 && trimmed.length <= 120;
  return rx.test(trimmed);
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) when exporting CSV reports.
 */
export function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function sanitizeText(input: string): string {
  return input.replace(/[<>]/g, '').trim();
}
