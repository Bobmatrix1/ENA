export interface PromoTier {
  tier: number;
  title: string;
  reward: string;
  targetPoints: number;
}

/**
 * Exclusive Promo Package incentive tiers.
 * Points: 10 per activated referral (each successful referral invests $20).
 */
export const PROMO_TIERS: PromoTier[] = [
  { tier: 1, title: 'First Incentive – Cash Prize', reward: '$20 Cash', targetPoints: 100 },
  { tier: 2, title: 'Second Incentive – Cash Prize', reward: '$50 Cash', targetPoints: 250 },
  { tier: 3, title: 'Third Incentive – Phone', reward: 'Phone worth $150', targetPoints: 500 },
  { tier: 4, title: 'Fourth Incentive – Laptop', reward: 'Laptop worth $450', targetPoints: 1500 },
  {
    tier: 5,
    title: 'Fifth Incentive – International Trip',
    reward: 'Trip worth $2,235',
    targetPoints: 10000,
  },
  { tier: 6, title: 'Sixth Incentive – Car Award', reward: 'Car worth $7,000', targetPoints: 60000 },
  {
    tier: 7,
    title: 'Seventh Incentive – Second Car Award',
    reward: 'Car worth $15,000',
    targetPoints: 120000,
  },
];

export const POINTS_PER_REFERRAL = 10;
