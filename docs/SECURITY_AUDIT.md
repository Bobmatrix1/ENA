# Security Audit Checklist

## Secrets & Configuration
- [x] Zero NOWPayments API keys, IPN secrets, or Firebase Admin keys in frontend source or bundle
- [x] `.gitignore` excludes `.env`, `.env.local`, `functions/.env`, and service account JSON files
- [x] Backend secrets declared via `firebase-functions/params` (`defineSecret`)
- [ ] **Action required:** Rotate the NOWPayments API key and IPN secret that were shared in chat

## Authentication & Access Control
- [x] Firebase ID tokens verified server-side with revocation checking (`verifyIdToken(token, true)`)
- [x] Default-deny Firestore rules (`match /{document=**} { allow read, write: if false; }`)
- [x] Zero client-side writes permitted to `wallets`, `ledger`, `ledgerEntries`, `payments`, `withdrawals`, `rewards`, `matrix`, `referrals`, `adminLogs`
- [x] RBAC separates `user`, `support`, `finance`, and `super_admin` permissions
- [x] Sensitive admin actions require confirmation modal + mandatory audit reason logged to immutable `adminLogs`
- [x] Financial privileges remain disabled on registration until email + account verification complete

## API & Input Security
- [x] Strict Zod schema validation on every endpoint
- [x] Helmet security headers & Vercel CSP / HSTS / `X-Frame-Options: DENY`
- [x] Express rate limiting on `/api` and stricter limits on financial endpoints
- [x] IDOR protections on deposits, withdrawals, notifications, sessions, matrix subtrees, and support tickets
- [x] CSV exports sanitized against formula injection (CWE-1236)
- [x] IP addresses hashed with salt before storage in `loginHistory` and `referrals`

## Payment & Financial Security
- [x] Constant-time HMAC-SHA512 signature verification (`crypto.timingSafeEqual`) over recursively key-sorted JSON body
- [x] Server-to-server cross-check against NOWPayments `GET /v1/payment/{id}` before crediting
- [x] Strict idempotency keys prevent double-crediting on repeated/replayed IPN callbacks
- [x] Underpaid and partially paid deposits flagged for manual review (never auto-overcredited)
- [x] Overpaid deposits credit expected amount only and flag excess for finance reconciliation
- [x] Refunded deposits append linked immutable reversal entries
- [x] Withdrawals validate currency, network, address regex, limits, daily velocity, cooling-off window, and risk flags
- [x] Concurrent withdrawal double-spend prevented via atomic Firestore transactions
- [x] Payout API acceptance marks `submitted`, never `completed`; completion requires provider confirmation
- [x] Failed/rejected/cancelled withdrawals atomically release reserved funds via reversal ledger entry
