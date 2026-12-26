import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../functions/src/app';
import { buildDefaultSystemConfig } from '../functions/src/config/defaults';
import { createInMemoryDb } from '../functions/src/services/firestoreAdapter';

describe('User-friendly API error messages', () => {
  it('never exposes raw Firestore/technical errors to clients', async () => {
    const db = createInMemoryDb();
    db.setDoc('systemConfig', 'settings', buildDefaultSystemConfig());
    const app = createApp({
      db,
      nowPayments: {
        async getCurrencies() { return ['usdttrc20']; },
        async getEstimate() { return { currency_from: 'usd', amount_from: 20, currency_to: 'usdttrc20', estimated_amount: 19.94 }; },
        async getMinAmount() { return { min_amount: 20 }; },
        async getCurrencyLimits() { return new Map(); },
        async createPayment() { throw new Error('NOT_USED'); },
        async getPaymentStatus() { throw new Error('NOT_USED'); },
        async validateAddress() { return { valid: true }; },
        async createPayout() { throw new Error('NOT_USED'); },
        async getPayoutStatus() { throw new Error('NOT_USED'); },
      },
      ipnSecret: 'test-secret',
      publicApiBaseUrl: 'https://api.example.com/api',
      allowedOrigins: ['*'],
      ipHashSalt: 'test-salt',
      disableRateLimit: true,
      tokenVerifier: {
        async verifyIdToken() {
          throw new Error('Firestore transactions require all reads to be executed before all writes.');
        },
      },
    });
    const res = await request(app)
      .get('/api/me')
      .set('Authorization', 'Bearer any')
      .expect(401); // auth verifier failure is handled as INVALID_TOKEN

    expect(JSON.stringify(res.body)).not.toContain('Firestore');
    expect(res.body.error).toBe('INVALID_TOKEN');
  });

  it('returns a friendly message for unexpected downstream errors', async () => {
    const db = createInMemoryDb();
    const originalGetDoc = db.getDoc.bind(db);
    db.getDoc = (async (collection: string, id: string) => {
      if (collection === 'systemConfig') {
        throw new Error('9 FAILED_PRECONDITION: Firestore index required or internal error');
      }
      return originalGetDoc(collection, id);
    }) as typeof db.getDoc;

    const app = createApp({
      db,
      nowPayments: {
        async getCurrencies() { return ['usdttrc20']; },
        async getEstimate() { return { currency_from: 'usd', amount_from: 20, currency_to: 'usdttrc20', estimated_amount: 19.94 }; },
        async getMinAmount() { return { min_amount: 20 }; },
        async getCurrencyLimits() { return new Map(); },
        async createPayment() { throw new Error('NOT_USED'); },
        async getPaymentStatus() { throw new Error('NOT_USED'); },
        async validateAddress() { return { valid: true }; },
        async createPayout() { throw new Error('NOT_USED'); },
        async getPayoutStatus() { throw new Error('NOT_USED'); },
      },
      ipnSecret: 'test-secret',
      publicApiBaseUrl: 'https://api.example.com/api',
      allowedOrigins: ['*'],
      ipHashSalt: 'test-salt',
      disableRateLimit: true,
      tokenVerifier: {
        async verifyIdToken() {
          return { uid: 'u1', email: 'u1@test.com', emailVerified: true };
        },
      },
    });
    const res = await request(app)
      .get('/api/payments/currencies')
      .set('Authorization', 'Bearer tok')
      .expect(503);
    expect(res.body.error).toBe('SERVICE_UNAVAILABLE');
    expect(res.body.message).toBe('We couldn’t complete that right now. Please try again in a moment.');
    expect(res.body.message).not.toContain('Firestore');
  });
});
