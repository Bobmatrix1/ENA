import crypto from 'node:crypto';

export interface NowPaymentsPaymentResponse {
  payment_id: string | number;
  payment_status: string;
  pay_address: string;
  price_amount: number;
  price_currency: string;
  pay_amount: number;
  actually_paid?: number;
  pay_currency: string;
  order_id: string;
  order_description?: string;
  payin_extra_id?: string | null;
  expiration_estimate_date?: string | null;
  network?: string;
  purchase_id?: string;
  created_at?: string;
  updated_at?: string;
  payin_hash?: string | null;
}

export interface NowPaymentsEstimateResponse {
  currency_from: string;
  amount_from: number;
  currency_to: string;
  estimated_amount: number;
}

export interface NowPaymentsPayoutResponse {
  id: string;
  withdrawals: Array<{
    id: string;
    address: string;
    currency: string;
    amount: string | number;
    status: string;
    batch_withdrawal_id?: string;
    hash?: string | null;
    error?: string | null;
    unique_external_id?: string;
  }>;
}

export interface NowPaymentsClient {
  getCurrencies(): Promise<string[]>;
  getEstimate(amountUsd: number, payCurrency: string): Promise<NowPaymentsEstimateResponse>;
  getMinAmount(payCurrency: string): Promise<{ min_amount: number; fiat_equivalent?: number }>;
  getCurrencyLimits(): Promise<Map<string, { minUsd?: number; maxUsd?: number }>>;
  createPayment(input: {
    priceAmountUsd: number;
    payCurrency: string;
    orderId: string;
    orderDescription: string;
    ipnCallbackUrl: string;
  }): Promise<NowPaymentsPaymentResponse>;
  getPaymentStatus(providerPaymentId: string): Promise<NowPaymentsPaymentResponse>;
  validateAddress(address: string, currency: string): Promise<{ valid: boolean; message?: string }>;
  createPayout(input: {
    address: string;
    currency: string;
    amount: number;
    extraId?: string | null;
    ipnCallbackUrl: string;
    uniqueExternalId: string;
  }): Promise<NowPaymentsPayoutResponse>;
  getPayoutStatus(payoutBatchId: string): Promise<{
    id: string;
    status: string;
    hash?: string | null;
    error?: string | null;
  }>;
}

export interface NowPaymentsConfig {
  apiKey: string;
  ipnSecret: string;
  sandbox: boolean;
  email?: string;
  password?: string;
  payoutTotpSecret?: string;
}

/**
 * Generates an RFC 6238 6-digit TOTP code for NOWPayments payout 2FA verification
 * when NOWPAYMENTS_PAYOUT_TOTP_SECRET is configured server-side.
 */
function generateTotpCode(base32Secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = base32Secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) continue;
    bits += idx.toString(2).padStart(5, '0');
  }
  const keyBytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    keyBytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  const counter = Math.floor(Date.now() / 1000 / 30);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter & 0xffffffff, 4);
  const hmac = crypto.createHmac('sha1', Buffer.from(keyBytes)).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return code.toString().padStart(6, '0');
}

export function createNowPaymentsClient(cfg: NowPaymentsConfig): NowPaymentsClient {
  const baseUrl = cfg.sandbox
    ? 'https://api-sandbox.nowpayments.io/v1'
    : 'https://api.nowpayments.io/v1';

  let cachedJwt: { token: string; expiresAt: number } | null = null;

  const ensureApiKey = () => {
    if (!cfg.apiKey) {
      throw new Error('NOWPAYMENTS_NOT_CONFIGURED: Missing server-side NOWPAYMENTS_API_KEY.');
    }
  };

  async function request<T>(
    path: string,
    opts: { method?: string; body?: unknown; bearerToken?: string } = {}
  ): Promise<T> {
    ensureApiKey();
    const headers: Record<string, string> = {
      'x-api-key': cfg.apiKey,
      'Content-Type': 'application/json',
    };
    if (opts.bearerToken) {
      headers.Authorization = `Bearer ${opts.bearerToken}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed: unknown = {};
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { raw: text };
        }
      }
      if (!res.ok) {
        const msg =
          typeof parsed === 'object' && parsed && 'message' in parsed
            ? String((parsed as { message: unknown }).message)
            : `HTTP ${res.status}`;
        throw new Error(`NOWPAYMENTS_API_ERROR:${res.status}:${msg}`);
      }
      return parsed as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async function getPayoutJwt(): Promise<string> {
    if (cachedJwt && Date.now() < cachedJwt.expiresAt) {
      return cachedJwt.token;
    }
    if (!cfg.email || !cfg.password) {
      throw new Error(
        'NOWPAYMENTS_PAYOUT_NOT_CONFIGURED: Missing NOWPAYMENTS_EMAIL or NOWPAYMENTS_PASSWORD.'
      );
    }
    const authRes = await request<{ token: string }>('/auth', {
      method: 'POST',
      body: { email: cfg.email, password: cfg.password },
    });
    if (!authRes.token) {
      throw new Error('NOWPAYMENTS_AUTH_FAILED: No JWT returned.');
    }
    // NOWPayments JWT tokens expire in ~5 minutes; cache conservatively for 4 minutes.
    cachedJwt = { token: authRes.token, expiresAt: Date.now() + 240_000 };
    return authRes.token;
  }

  return {
    async getCurrencies() {
      const res = await request<{ currencies: string[] }>('/currencies');
      return (res.currencies ?? []).map((c) => c.toLowerCase());
    },

    async getEstimate(amountUsd: number, payCurrency: string) {
      const q = new URLSearchParams({
        amount: String(amountUsd),
        currency_from: 'usd',
        currency_to: payCurrency.toLowerCase(),
      });
      return request<NowPaymentsEstimateResponse>(`/estimate?${q.toString()}`);
    },

    async getMinAmount(payCurrency: string) {
      const q = new URLSearchParams({
        currency_from: payCurrency.toLowerCase(),
        currency_to: 'usd',
        fiat_equivalent: 'usd',
      });
      return request<{ min_amount: number; fiat_equivalent?: number }>(
        `/min-amount?${q.toString()}`
      );
    },

    async getCurrencyLimits() {
      const res = await request<{
        currencies: Array<{ currency: string; min_amount?: number | null; max_amount?: number | null }>;
      }>('/currencies?fixed_rate=true');
      const limits = new Map<string, { minUsd?: number; maxUsd?: number }>();
      for (const c of res.currencies ?? []) {
        limits.set(c.currency.toLowerCase(), {
          minUsd: typeof c.min_amount === 'number' ? c.min_amount : undefined,
          maxUsd: typeof c.max_amount === 'number' ? c.max_amount : undefined,
        });
      }
      return limits;
    },

    async createPayment(input) {
      return request<NowPaymentsPaymentResponse>('/payment', {
        method: 'POST',
        body: {
          price_amount: input.priceAmountUsd,
          price_currency: 'usd',
          pay_currency: input.payCurrency.toLowerCase(),
          order_id: input.orderId,
          order_description: input.orderDescription,
          ipn_callback_url: input.ipnCallbackUrl,
        },
      });
    },

    async getPaymentStatus(providerPaymentId: string) {
      return request<NowPaymentsPaymentResponse>(
        `/payment/${encodeURIComponent(providerPaymentId)}`
      );
    },

    async validateAddress(address: string, currency: string) {
      try {
        await request('/payout/validate-address', {
          method: 'POST',
          body: { address, currency: currency.toLowerCase() },
        });
        return { valid: true };
      } catch (err) {
        return {
          valid: false,
          message: err instanceof Error ? err.message : 'Address validation failed',
        };
      }
    },

    async createPayout(input) {
      const token = await getPayoutJwt();
      const payoutRes = await request<NowPaymentsPayoutResponse>('/payout', {
        method: 'POST',
        bearerToken: token,
        body: {
          ipn_callback_url: input.ipnCallbackUrl,
          withdrawals: [
            {
              address: input.address,
              currency: input.currency.toLowerCase(),
              amount: input.amount,
              extra_id: input.extraId ?? undefined,
              ipn_callback_url: input.ipnCallbackUrl,
              unique_external_id: input.uniqueExternalId,
            },
          ],
        },
      });

      if (cfg.payoutTotpSecret && payoutRes.id) {
        const verificationCode = generateTotpCode(cfg.payoutTotpSecret);
        await request(`/payout/${encodeURIComponent(payoutRes.id)}/verify`, {
          method: 'POST',
          bearerToken: token,
          body: { verification_code: verificationCode },
        });
      }

      return payoutRes;
    },

    async getPayoutStatus(payoutBatchId: string) {
      const token = await getPayoutJwt();
      return request<{ id: string; status: string; hash?: string | null; error?: string | null }>(
        `/payout/${encodeURIComponent(payoutBatchId)}`,
        { bearerToken: token }
      );
    },
  };
}
