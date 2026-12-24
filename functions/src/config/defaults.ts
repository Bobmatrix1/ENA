import type { RewardPolicyDoc, SystemConfigDoc } from '../types/domain';

export function buildDefaultSystemConfig(nowIso = new Date().toISOString()): SystemConfigDoc {
  return {
    supportedCurrencies: [
      {
        code: 'usdttrc20',
        name: 'Tether (USDT)',
        network: 'TRC20',
        networkLabel: 'TRON (TRC-20)',
        enabled: true,
        depositEnabled: true,
        withdrawalEnabled: true,
        minDepositUsdCents: 2000, // $20
        maxDepositUsdCents: 5000000, // $50,000
        minWithdrawalUsdCents: 2500, // $25
        maxWithdrawalUsdCents: 2500000, // $25,000
        withdrawalFeeBps: 100, // 1%
        withdrawalFixedFeeCents: 150, // $1.50
        addressPattern: '^T[1-9A-HJ-NP-Za-km-z]{33}$',
      },
      {
        code: 'usdterc20',
        name: 'Tether (USDT)',
        network: 'ERC20',
        networkLabel: 'Ethereum (ERC-20)',
        enabled: true,
        depositEnabled: true,
        withdrawalEnabled: true,
        minDepositUsdCents: 2000,
        maxDepositUsdCents: 10000000,
        minWithdrawalUsdCents: 5000,
        maxWithdrawalUsdCents: 5000000,
        withdrawalFeeBps: 100,
        withdrawalFixedFeeCents: 500,
        addressPattern: '^0x[a-fA-F0-9]{40}$',
      },
      {
        code: 'usdcerc20',
        name: 'USD Coin (USDC)',
        network: 'ERC20',
        networkLabel: 'Ethereum (ERC-20)',
        enabled: true,
        depositEnabled: true,
        withdrawalEnabled: true,
        minDepositUsdCents: 2000,
        maxDepositUsdCents: 10000000,
        minWithdrawalUsdCents: 5000,
        maxWithdrawalUsdCents: 5000000,
        withdrawalFeeBps: 100,
        withdrawalFixedFeeCents: 500,
        addressPattern: '^0x[a-fA-F0-9]{40}$',
      },
      {
        code: 'btc',
        name: 'Bitcoin (BTC)',
        network: 'BTC',
        networkLabel: 'Bitcoin Mainnet',
        enabled: true,
        depositEnabled: true,
        withdrawalEnabled: true,
        minDepositUsdCents: 2000,
        maxDepositUsdCents: 10000000,
        minWithdrawalUsdCents: 5000,
        maxWithdrawalUsdCents: 5000000,
        withdrawalFeeBps: 100,
        withdrawalFixedFeeCents: 400,
        addressPattern: '^(bc1[a-zA-HJ-NP-Z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$',
      },
      {
        code: 'eth',
        name: 'Ethereum (ETH)',
        network: 'ERC20',
        networkLabel: 'Ethereum Mainnet',
        enabled: true,
        depositEnabled: true,
        withdrawalEnabled: true,
        minDepositUsdCents: 2000,
        maxDepositUsdCents: 10000000,
        minWithdrawalUsdCents: 4000,
        maxWithdrawalUsdCents: 5000000,
        withdrawalFeeBps: 100,
        withdrawalFixedFeeCents: 400,
        addressPattern: '^0x[a-fA-F0-9]{40}$',
      },
      {
        code: 'sol',
        name: 'Solana (SOL)',
        network: 'SOL',
        networkLabel: 'Solana Mainnet',
        enabled: true,
        depositEnabled: true,
        withdrawalEnabled: true,
        minDepositUsdCents: 2000,
        maxDepositUsdCents: 5000000,
        minWithdrawalUsdCents: 2000,
        maxWithdrawalUsdCents: 2500000,
        withdrawalFeeBps: 100,
        withdrawalFixedFeeCents: 100,
        addressPattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$',
      },
      {
        code: 'ltc',
        name: 'Litecoin (LTC)',
        network: 'LTC',
        networkLabel: 'Litecoin Mainnet',
        enabled: true,
        depositEnabled: true,
        withdrawalEnabled: true,
        minDepositUsdCents: 2000,
        maxDepositUsdCents: 5000000,
        minWithdrawalUsdCents: 2000,
        maxWithdrawalUsdCents: 2500000,
        withdrawalFeeBps: 100,
        withdrawalFixedFeeCents: 100,
        addressPattern: '^(ltc1[a-zA-HJ-NP-Z0-9]{25,62}|[LM3][a-km-zA-HJ-NP-Z1-9]{25,34})$',
      },
    ],
    withdrawalCoolingOffHours: Number(process.env.WITHDRAWAL_COOLING_OFF_HOURS ?? 24),
    autoApproveWithdrawalMaxCents: Number(process.env.AUTO_APPROVE_WITHDRAWAL_MAX_CENTS ?? 0), // Manual review by default for maximum safety
    highRiskWithdrawalThresholdCents: 500000, // $5,000
    maxDailyWithdrawalsPerUser: 5,
    maxDailyWithdrawalUsdCents: 2500000, // $25,000
    requireEmailVerificationForFinance: true,
    requireAccountVerificationForFinance: true,
    matrixPlacementsEnabled: true,
    maintenanceMode: false,
    updatedAt: nowIso,
    updatedBy: 'system',
  };
}

export function buildDefaultRewardPolicies(nowIso = new Date().toISOString()): RewardPolicyDoc[] {
  return [
    {
      policyId: 'pol_saas_default',
      name: 'Verified Product Sales — Standard Referral Share',
      description:
        'Pays 8% of verified net revenue earned from eligible digital product or service sales to the buyer’s original referral sponsor. Never triggered by deposits, recruitment fees, or matrix placement.',
      productCategory: 'saas',
      rewardType: 'percentage',
      percentageBps: 800, // 8%
      fixedAmountCents: 0,
      maxRewardCentsPerSale: 50000, // $500 cap per sale
      maxMonthlyRewardCents: 500000, // $5,000 monthly cap
      minSaleAmountCents: 1000, // $10 min sale
      holdingPeriodHours: 24,
      active: true,
      version: 1,
      updatedBy: 'system',
      updatedAt: nowIso,
      createdAt: nowIso,
    },
    {
      policyId: 'pol_education_fixed',
      name: 'Verified Training Package — Fixed Referral Bonus',
      description:
        'Awards a fixed $15.00 reward for each verified, non-refunded training package purchase attributed to a direct sponsor.',
      productCategory: 'education',
      rewardType: 'fixed',
      percentageBps: 0,
      fixedAmountCents: 1500, // $15.00
      maxRewardCentsPerSale: 1500,
      maxMonthlyRewardCents: 300000,
      minSaleAmountCents: 5000,
      holdingPeriodHours: 48,
      active: true,
      version: 1,
      updatedBy: 'system',
      updatedAt: nowIso,
      createdAt: nowIso,
    },
  ];
}
