# ENA — Secure Crypto-Enabled Referral & Matrix Platform

Production-ready full-stack web application featuring a **Liquid Glass** React/TypeScript frontend, **Firebase Authentication + Firestore**, a **Firebase Cloud Functions Gen 2 (Express + TypeScript)** server-side API, **NOWPayments** automated deposits & withdrawals, **atomic global 2×2 BFS binary matrix**, **separate referral attribution**, **revenue-based reward engine**, and an **immutable double-entry financial ledger**.

## Critical Security Notice
Never commit or place `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET`, `NOWPAYMENTS_EMAIL`, `NOWPAYMENTS_PASSWORD`, or Firebase Admin service-account credentials in frontend code or git. Use **Firebase Secret Manager** in production (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).

## Project Structure
- `src/` — React 19 + TypeScript + Vite + Tailwind CSS v4 Liquid Glass UI
  - `src/components/ui/Glass.tsx` — Reusable Liquid Glass design system
  - `src/components/layout/AppShell.tsx` — Responsive sidebar, drawer, theme toggle, notifications
  - `src/pages/` — Auth, Dashboard, Matrix, Referrals, Wallet (NOWPayments Deposits), Transactions & Rewards, Withdrawals, Profile (KYC, Login History, Sessions), Support, Settings, and Admin Console
- `functions/src/` — Self-contained Firebase Cloud Functions Gen 2 backend API
  - `services/ledgerService.ts` — Double-entry immutable ledger + idempotency + atomic wallet sync
  - `services/matrixService.ts` — Atomic global 2×2 breadth-first left-to-right placement
  - `services/referralService.ts` — Separate permanent referral attribution + fraud flagging
  - `services/rewardService.ts` — Revenue-based reward engine (verified sales only, caps, reversals)
  - `services/nowpaymentsClient.ts` — Official NOWPayments v1 deposits & payouts HTTP client
  - `services/paymentService.ts` — Constant-time HMAC-SHA512 IPN verification & reconciliation
  - `services/withdrawalService.ts` — Risk checks, atomic reserve, payout dispatch, failure release
  - `services/adminService.ts` — Overview KPIs, immutable `adminLogs`, ledger reconciliation
- `firestore.rules` & `firestore.indexes.json` — Default-deny rules & composite query indexes
- `tests/` — Vitest automated unit, integration, concurrency, and security test suite
- `docs/` — Deployment, Security Audit Checklist, and Financial Reconciliation guides

## Scripts
```bash
npm run dev           # Start Vite dev server
npm run typecheck     # Type-check frontend + Cloud Functions
npm test              # Run automated unit, integration, concurrency & security tests
npm run build:all     # Build production frontend (dist/) + Cloud Functions (functions/lib/)
```

## Documentation
- [Deployment Guide](docs/DEPLOYMENT.md)
- [Security Audit Checklist](docs/SECURITY_AUDIT.md)
- [Financial Reconciliation & Incident Response](docs/FINANCIAL_RECONCILIATION.md)
- [Frontend Env Template](.env.example)
- [Backend Env Template](functions/.env.example)
