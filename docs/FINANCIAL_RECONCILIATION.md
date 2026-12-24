# Financial Reconciliation & Incident Response Guide

## Double-Entry Ledger Architecture
Every balance mutation posts an immutable document to both:
- `ledger/{transactionId}` — human-readable summary with `balanceAfterCents`, `reservedAfterCents`, `idempotencyKey`, and `sourceReference`
- `ledgerEntries/{journalId}` — balanced journal lines where `SUM(debits) === SUM(credits)`

### Account Codes
| Account | Purpose |
|---|---|
| `USER_AVAILABLE:{uid}` | User's withdrawable available balance |
| `USER_RESERVED:{uid}` | Funds locked for active withdrawal requests |
| `USER_PENDING_REWARD:{uid}` | Revenue-based rewards in holding period |
| `CLEARING_DEPOSITS` | Counter-account for verified NOWPayments deposits & refunds |
| `CLEARING_WITHDRAWALS` | Counter-account for confirmed outbound payouts |
| `EXPENSE_REWARDS` | Business reward expense tied strictly to verified sales |
| `SYSTEM_FEES` | Platform withdrawal fee revenue |

## Automated & Manual Reconciliation
1. **Scheduled:** `reconcileFinancials` runs every 6 hours via Cloud Scheduler.
2. **Manual:** Finance / Super Admin clicks **Run reconciliation** inside the Admin Console (`POST /api/admin/reconciliation/run`).
3. **Checks Performed:**
   - Every journal balances (`debits === credits`).
   - Recomputed `USER_AVAILABLE:{uid}` from immutable `ledgerEntries` equals `wallets/{uid}.availableBalanceCents`.
   - Active pending payments compared against live NOWPayments `GET /v1/payment/{id}` status.

## Incident Response Playbook
1. **Discrepancy Detected (`healthy: false`)**
   - Immediately toggle `maintenanceMode: true` via Super Admin config.
   - Inspect `reconciliationReports/{reportId}` for affected `uid` or `paymentId`.
   - Export `ledger`, `payments`, and `withdrawals` CSV reports for offline forensic review.
   - Never delete ledger entries; resolve confirmed discrepancies solely through documented linked reversal entries.
2. **Compromised Webhook Secret / API Key**
   - Rotate keys immediately in NOWPayments dashboard.
   - Update Firebase Secret Manager values and redeploy `api` and `reconcileFinancials`.
   - Audit `webhookEvents` for `rejected_signature` spikes or suspicious `payment_id` probes.
3. **Unusual Withdrawal Pattern**
   - Review `Admin Console → Flagged Activity`.
   - Keep suspicious payouts in `pending_review` or reject to release funds safely.
   - Do not auto-ban accounts solely on unverified heuristics; request identity re-verification when warranted.
