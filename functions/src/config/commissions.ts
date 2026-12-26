/**
 * Indirect referral commission schedule paid from a member's $20 activation.
 *
 * Level 1 (direct sponsor): $4.00 (company keeps $16.00)
 * Level 2: $1.00, then halving each generation down to Level 10.
 * No commission is paid beyond the 10th generation.
 */
export const MAX_COMMISSION_GENERATIONS = 10;
export const DIRECT_SPONSOR_COMMISSION_CENTS = 400;
export const LEVEL_2_COMMISSION_CENTS = 100;

export function activationCommissionCents(level: number): number {
  if (level === 1) return DIRECT_SPONSOR_COMMISSION_CENTS;
  if (level < 2 || level > MAX_COMMISSION_GENERATIONS) return 0;
  return Math.max(1, Math.round(LEVEL_2_COMMISSION_CENTS / Math.pow(2, level - 2)));
}
