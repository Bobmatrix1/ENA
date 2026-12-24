import admin from 'firebase-admin';
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import { createApp } from './app';
import { runFinancialReconciliation } from './services/adminService';
import { createFirestoreAdapter } from './services/firestoreAdapter';
import { createNowPaymentsClient } from './services/nowpaymentsClient';
import type { UserRole } from './types/domain';

if (!admin.apps.length) {
  admin.initializeApp();
}

const nowPaymentsApiKey = defineSecret('NOWPAYMENTS_API_KEY');
const nowPaymentsIpnSecret = defineSecret('NOWPAYMENTS_IPN_SECRET');
const nowPaymentsEmail = defineSecret('NOWPAYMENTS_EMAIL');
const nowPaymentsPassword = defineSecret('NOWPAYMENTS_PASSWORD');
const nowPaymentsTotpSecret = defineSecret('NOWPAYMENTS_PAYOUT_TOTP_SECRET');

const db = createFirestoreAdapter(admin.firestore());

function buildProductionApp() {
  const apiKey = nowPaymentsApiKey.value() || process.env.NOWPAYMENTS_API_KEY || '';
  const ipnSecret = nowPaymentsIpnSecret.value() || process.env.NOWPAYMENTS_IPN_SECRET || '';
  const email = nowPaymentsEmail.value() || process.env.NOWPAYMENTS_EMAIL || '';
  const password = nowPaymentsPassword.value() || process.env.NOWPAYMENTS_PASSWORD || '';
  const payoutTotpSecret =
    nowPaymentsTotpSecret.value() || process.env.NOWPAYMENTS_PAYOUT_TOTP_SECRET || '';

  const nowPayments = createNowPaymentsClient({
    apiKey,
    ipnSecret,
    sandbox: process.env.NOWPAYMENTS_SANDBOX !== 'false',
    email,
    password,
    payoutTotpSecret,
  });

  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return createApp({
    db,
    nowPayments,
    ipnSecret,
    publicApiBaseUrl:
      process.env.PUBLIC_API_BASE_URL ??
      'https://us-central1-ena1-d3e37.cloudfunctions.net/api/api',
    allowedOrigins,
    ipHashSalt: process.env.IP_HASH_SALT ?? 'change-me-in-production',
    verifyWebhookWithProviderApi: true,
    tokenVerifier: {
      async verifyIdToken(token: string) {
        const decoded = await admin.auth().verifyIdToken(token, true);
        return {
          uid: decoded.uid,
          email: decoded.email ?? '',
          emailVerified: Boolean(decoded.email_verified),
          role: decoded.role as UserRole | undefined,
          authTime: decoded.auth_time,
        };
      },
      async setCustomUserClaims(uid: string, claims: Record<string, unknown>) {
        await admin.auth().setCustomUserClaims(uid, claims);
      },
    },
  });
}

let cachedApp: ReturnType<typeof createApp> | null = null;

export const api = onRequest(
  {
    region: 'us-central1',
    cors: false, // Handled strictly by Express CORS middleware
    maxInstances: 20,
    secrets: [
      nowPaymentsApiKey,
      nowPaymentsIpnSecret,
      nowPaymentsEmail,
      nowPaymentsPassword,
      nowPaymentsTotpSecret,
    ],
  },
  (req, res) => {
    if (!cachedApp) {
      cachedApp = buildProductionApp();
    }
    cachedApp(req, res);
  }
);

/**
 * Scheduled reconciliation job — runs every 6 hours to verify double-entry
 * ledger integrity, wallet balance parity, and pending NOWPayments statuses.
 */
export const reconcileFinancials = onSchedule(
  {
    schedule: 'every 6 hours',
    region: 'us-central1',
    secrets: [nowPaymentsApiKey, nowPaymentsIpnSecret],
  },
  async () => {
    const npClient = createNowPaymentsClient({
      apiKey: nowPaymentsApiKey.value() || process.env.NOWPAYMENTS_API_KEY || '',
      ipnSecret: nowPaymentsIpnSecret.value() || process.env.NOWPAYMENTS_IPN_SECRET || '',
      sandbox: process.env.NOWPAYMENTS_SANDBOX !== 'false',
    });
    const report = await runFinancialReconciliation(db, 'scheduled_job', npClient);
    console.log(
      JSON.stringify({
        event: 'RECONCILIATION_COMPLETED',
        reportId: report.reportId,
        healthy: report.healthy,
        walletDiscrepancies: report.walletDiscrepancies.length,
        unbalancedJournals: report.unbalancedJournals,
        providerMismatches: report.providerMismatches.length,
      })
    );
  }
);
