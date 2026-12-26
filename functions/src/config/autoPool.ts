import type { PoolLevelConfig } from '../types/domain';

export const AUTO_POOL_MAX_LEVEL = 20;
export const AUTO_POOL_RESERVE_BPS = 2000; // 20% of company net revenue
export const TOTAL_BPS = 10_000; // 100.00%
export const ACTIVE_REFERRER_MULTIPLIER = 2; // Members with >=1 activated referral earn 2x

// Level 1 => 2 positions, Level 2 => 4, ... Level 20 => 1,048,576
export function requiredPositionsForLevel(level: number): number {
  if (!Number.isInteger(level) || level < 1 || level > AUTO_POOL_MAX_LEVEL) {
    throw new Error(`INVALID_AUTO_POOL_LEVEL:${level}`);
  }
  return 2 ** level;
}

// Cumulative nodes in a full binary tree through Auto Pool level L (levels 0..L)
export function cumulativeNodesThroughLevel(level: number): number {
  return 2 ** (level + 1) - 1;
}

export function defaultPoolLevelConfigs(): PoolLevelConfig[] {
  return Array.from({ length: AUTO_POOL_MAX_LEVEL }, (_, i) => ({
    level: i + 1,
    percentBps: 0,
  }));
}

export function validatePoolLevelConfigs(levels: PoolLevelConfig[]): void {
  if (!Array.isArray(levels) || levels.length !== AUTO_POOL_MAX_LEVEL) {
    throw new Error('INVALID_POOL_CONFIG');
  }
  const seen = new Set<number>();
  let total = 0;
  for (const item of levels) {
    if (!Number.isInteger(item.level) || item.level < 1 || item.level > AUTO_POOL_MAX_LEVEL) {
      throw new Error('INVALID_POOL_CONFIG');
    }
    if (!Number.isInteger(item.percentBps) || item.percentBps < 0 || item.percentBps > TOTAL_BPS) {
      throw new Error('INVALID_POOL_CONFIG');
    }
    if (seen.has(item.level)) throw new Error('INVALID_POOL_CONFIG');
    seen.add(item.level);
    total += item.percentBps;
  }
  if (total !== TOTAL_BPS) throw new Error('POOL_CONFIG_NOT_100_PERCENT');
}

function splitByWeights(
  fundingCents: number,
  members: Array<{ uid: string; username: string; matrixLevel: number }>,
  weights: bigint[]
): { allocations: Array<{ uid: string; username: string; matrixLevel: number; amountCents: number }>; remainderCents: number } {
  if (members.length === 0) return { allocations: [], remainderCents: fundingCents };
  const totalWeight = weights.reduce((a, b) => a + b, 0n);
  const total = BigInt(fundingCents);
  const amounts = weights.map((w) => Number((total * w) / totalWeight));
  let distributed = amounts.reduce((a, b) => a + b, 0);
  const order = weights
    .map((w, i) => ({ w, i }))
    .sort((a, b) => (a.w > b.w ? -1 : a.w < b.w ? 1 : a.i - b.i));
  for (const { i } of order) {
    if (distributed >= fundingCents) break;
    amounts[i] += 1;
    distributed += 1;
  }
  const allocations = members.map((m, i) => ({ ...m, amountCents: amounts[i] }));
  return { allocations, remainderCents: fundingCents - distributed };
}

/**
 * Equal split across eligible members. When `activeReferrers` is provided,
 * members with at least one activated referral receive 2x the share of
 * members who are not referring anyone.
 */
export function calculateEqualSplit(
  fundingCents: number,
  members: Array<{ uid: string; username: string; matrixLevel: number }>,
  activeReferrers?: Set<string>
): { allocations: Array<{ uid: string; username: string; matrixLevel: number; amountCents: number }>; remainderCents: number } {
  const weights = activeReferrers
    ? members.map((m) => BigInt(activeReferrers.has(m.uid) ? ACTIVE_REFERRER_MULTIPLIER : 1))
    : members.map(() => 1n);
  return splitByWeights(fundingCents, members, weights);
}

/**
 * Integer-cent weighted split favouring members higher up the matrix
 * (lower matrixLevel => larger weight: 2^(maxLevel - level)).
 * Uses BigInt for exact scaling, never floating point.
 */
/**
 * Higher matrix levels get more: weight = 2^(maxLevel - matrixLevel).
 * When `activeReferrers` is provided, active referrers get an additional 2x multiplier.
 */
export function calculateWeightedSplit(
  fundingCents: number,
  members: Array<{ uid: string; username: string; matrixLevel: number }>,
  activeReferrers?: Set<string>
): { allocations: Array<{ uid: string; username: string; matrixLevel: number; amountCents: number }>; remainderCents: number } {
  if (members.length === 0) return { allocations: [], remainderCents: fundingCents };
  const maxLevel = Math.max(...members.map((m) => m.matrixLevel));
  const weights = members.map((m) => {
    const levelWeight = 1n << BigInt(Math.min(20, maxLevel - m.matrixLevel));
    return activeReferrers?.has(m.uid)
      ? levelWeight * BigInt(ACTIVE_REFERRER_MULTIPLIER)
      : levelWeight;
  });
  return splitByWeights(fundingCents, members, weights);
}
