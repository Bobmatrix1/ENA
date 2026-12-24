import crypto from 'node:crypto';

/**
 * Recursively sorts all object keys alphabetically so JSON.stringify matches
 * the official NOWPayments IPN signature verification specification.
 */
export function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortObjectKeys);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortObjectKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function computeNowPaymentsSignature(payload: unknown, ipnSecret: string): string {
  const canonicalJson = JSON.stringify(sortObjectKeys(payload));
  return crypto.createHmac('sha512', ipnSecret).update(canonicalJson, 'utf8').digest('hex');
}

/**
 * Constant-time HMAC-SHA512 verification to prevent timing side-channel attacks.
 */
export function verifyNowPaymentsSignature(
  payload: unknown,
  receivedSignature: string | undefined,
  ipnSecret: string
): boolean {
  if (!receivedSignature || !ipnSecret || typeof receivedSignature !== 'string') {
    return false;
  }
  const normalizedReceived = receivedSignature.trim().toLowerCase();
  if (!/^[a-f0-9]{128}$/.test(normalizedReceived)) {
    return false;
  }
  const expected = computeNowPaymentsSignature(payload, ipnSecret);
  const a = Buffer.from(normalizedReceived, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function hashIp(ip: string | undefined, salt: string): string {
  if (!ip) return 'unknown';
  return sha256Hex(`${salt}:${ip}`).slice(0, 24);
}

export function generateId(prefix: string): string {
  const random = crypto.randomBytes(9).toString('base64url').replace(/[^a-zA-Z0-9]/g, '');
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}${random}`;
}

export function generateReferralCode(usernameSeed?: string): string {
  const cleanSeed = (usernameSeed ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `${cleanSeed || 'ENA'}${suffix}`;
}

export function makeIdempotencyKey(namespace: string, raw: string): string {
  return `${namespace}_${sha256Hex(`${namespace}:${raw}`).slice(0, 32)}`;
}

/**
 * Exact integer minor-unit (cent) arithmetic — avoids IEEE-754 floating point drift.
 */
export function dollarsToCents(amount: number | string): number {
  const str = typeof amount === 'number' ? amount.toFixed(6) : amount.trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    throw new Error(`Invalid monetary amount: ${str}`);
  }
  const num = Number(str);
  if (!Number.isFinite(num)) {
    throw new Error('Amount must be finite');
  }
  return Math.round(num * 100);
}

export function centsToDollars(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return Number((Math.trunc(cents) / 100).toFixed(2));
}

export function bpsOfCents(amountCents: number, bps: number): number {
  return Math.floor((Math.trunc(amountCents) * Math.trunc(bps)) / 10_000);
}

export function compareCryptoAmounts(receivedStr: string | number, expectedStr: string | number): {
  ratio: number;
  received: number;
  expected: number;
} {
  const received = Number(receivedStr);
  const expected = Number(expectedStr);
  if (!Number.isFinite(received) || !Number.isFinite(expected) || expected <= 0) {
    return { ratio: 0, received: 0, expected: 0 };
  }
  return {
    ratio: received / expected,
    received,
    expected,
  };
}
