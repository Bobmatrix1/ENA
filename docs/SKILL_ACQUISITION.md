# ENA Skill Acquisition & Community Learning

## What it is
Activated members create or join learning communities, choose exactly one skill, and collectively accumulate **300 verified qualifying points** from genuine referral activity performed **after joining**. Qualification unlocks tutor allocation; certificates are issued only after verified training and assessment.

Community points are **not** a withdrawable balance and are separate from referral cash earnings. The existing $20 membership covers participation — no extra charge.

## Point accounting
- `pointsLedger` is the authoritative, immutable-by-status ledger of +10 / −10 referral points per referred member (`entryId = pl_<referredUid>`). Credited on activation, reversed on post-activation refund.
- On joining, `pointsBaselineAtJoin` = sum of credited `pointsLedger` entries for that user at that moment.
- `communityPointContributions` records one row per `(communityId, userId, pointsLedger.entryId)` with `credited`/`reversed` status; each row traces to `originalPointsTransactionId`.
- Qualifying contribution = sum of credited rows whose ledger entry was created after `joinedAt` (baseline subtraction, never negative).
- Sync is triggered on activation (sponsor), on refund (points sponsor), and via admin `/api/admin/skill-acquisition/reconcile`.
- Reversals mark matching contributions `reversed` and recompute totals.
- Once 300 points are reached, `qualificationMilestoneLocked = true`, a `communityQualificationEvents` record is written, and the milestone stays permanently even if points later reverse.

## Key endpoints
| Method | Path | Access |
|---|---|---|
| GET | `/api/skills` | Auth |
| GET | `/api/communities/preview/:inviteCode` | Public |
| GET | `/api/skill-acquisition/dashboard` | Auth |
| POST | `/api/communities` | Auth, activated, rate-limited |
| POST | `/api/communities/join` | Auth, activated, rate-limited |
| GET | `/api/communities/:communityId` | Member, leader, or admin |
| PATCH | `/api/communities/:communityId/learning-method` | Leader only |
| GET | `/api/certificates/verify/:certificateNumber` | Public |
| GET/POST/PATCH/DELETE | `/api/admin/skill-acquisition/skills` | Admin |
| GET | `/api/admin/skill-acquisition/communities` | Admin |
| GET | `/api/admin/skill-acquisition/communities/:id` | Admin |
| GET | `/api/admin/skill-acquisition/export.csv` | Admin (logged) |
| PATCH | `/api/admin/skill-acquisition/communities/:id/status` | Admin |
| POST | `/api/admin/skill-acquisition/tutors` | Admin |
| POST | `/api/admin/skill-acquisition/training` | Admin |
| POST | `/api/admin/skill-acquisition/certificates` | Admin |

## Frontend routes
- `/skill-acquisition` — member dashboard (Overview, Create, Join, My Learning, Progress, Certificates)
- `/join-community/:inviteCode` — invitation preview before joining
- `/verify-certificate/:certificateNumber` — public employer verification
- `/admin/skills` — Skill Acquisition Management (communities, CSV export, tutor allocation, training, certificates, skill catalogue)

## Deployment
Deploy `firestore.rules` and `firestore.indexes.json` with `firebase deploy --only firestore` using an account with Firebase Admin permissions (the service account used for local dev can create indexes and rulesets but cannot release rules).

Set `PUBLIC_APP_URL` on the API server to the deployed frontend origin so invite URLs and certificate verification URLs are absolute.

## Tests
`npm test` — 36 tests across 11 files, including `tests/skill-acquisition.test.ts` covering scenarios A–J (baseline subtraction, new members, 300-point qualification, pending/reversed points, duplicate sync, single skill, leader restrictions, certificate prerequisites, 100-member CSV export).
