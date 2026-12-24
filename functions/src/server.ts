import fs from 'node:fs';
import path from 'node:path';
import admin from 'firebase-admin';
import { createApp, ensureSystemSeed } from './app';
import { runFinancialReconciliation } from './services/adminService';
import { createFirestoreAdapter } from './services/firestoreAdapter';
import { createNowPaymentsClient } from './services/nowpaymentsClient';
import type { UserRole } from './types/domain';

// Load local server secrets (functions/.env) for local development.
// Cloud Functions provides these via environment configuration / Secret Manager.
const localEnvPath = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(localEnvPath)) {
  for (const line of fs.readFileSync(localEnvPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}

if (!admin.apps.length) {
  // Render / container deployments provide the service account as a JSON string
  // (FIREBASE_SERVICE_ACCOUNT_JSON). Local dev uses GOOGLE_APPLICATION_CREDENTIALS.
  const saJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (saJson) {
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(saJson)) });
  } else {
    admin.initializeApp();
  }
}

const port = Number(process.env.PORT ?? 5001);
const ipnSecret = process.env.NOWPAYMENTS_IPN_SECRET ?? '';

const app = createApp({
  db: createFirestoreAdapter(admin.firestore()),
  nowPayments: createNowPaymentsClient({
    apiKey: process.env.NOWPAYMENTS_API_KEY ?? '',
    ipnSecret,
    sandbox: process.env.NOWPAYMENTS_SANDBOX !== 'false',
    email: process.env.NOWPAYMENTS_EMAIL,
    password: process.env.NOWPAYMENTS_PASSWORD,
    payoutTotpSecret: process.env.NOWPAYMENTS_PAYOUT_TOTP_SECRET,
  }),
  ipnSecret,
  publicApiBaseUrl: process.env.PUBLIC_API_BASE_URL ?? `http://localhost:${port}/api`,
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  ipHashSalt: process.env.IP_HASH_SALT ?? 'local-dev-salt-change-in-production',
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

// Scheduled reconciliation endpoint for Render Cron (replaces the Cloud Functions scheduler).
// Guarded by CRON_SECRET; never exposed without it.
const cronSecret = process.env.CRON_SECRET ?? '';
const db = createFirestoreAdapter(admin.firestore());
const nowPayments = createNowPaymentsClient({
  apiKey: process.env.NOWPAYMENTS_API_KEY ?? '',
  ipnSecret: process.env.NOWPAYMENTS_IPN_SECRET ?? '',
  sandbox: process.env.NOWPAYMENTS_SANDBOX !== 'false',
  email: process.env.NOWPAYMENTS_EMAIL,
  password: process.env.NOWPAYMENTS_PASSWORD,
  payoutTotpSecret: process.env.NOWPAYMENTS_PAYOUT_TOTP_SECRET,
});
app.post('/internal/reconcile', async (req, res) => {
  if (!cronSecret || req.headers.authorization !== `Bearer ${cronSecret}`) {
    res.status(401).json({ error: 'UNAUTHORIZED' });
    return;
  }
  try {
    await ensureSystemSeed(db);
    const report = await runFinancialReconciliation(db, 'scheduled_job', nowPayments);
    res.json({ reportId: report.reportId, healthy: report.healthy });
  } catch (err) {
    console.error('[reconcile] failed', err);
    res.status(500).json({ error: 'RECONCILIATION_FAILED' });
  }
});

app.listen(port, () => {
  console.log(`ENA Secure Platform API listening on port ${port}`);
});
