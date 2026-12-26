import { generateId, makeIdempotencyKey } from '../lib/crypto';
import type {
  LedgerDoc,
  LedgerEntryLine,
  LedgerJournalDoc,
  TransactionType,
  WalletDoc,
} from '../types/domain';
import type { TxContext } from './firestoreAdapter';

export function createEmptyWallet(uid: string, nowIso = new Date().toISOString()): WalletDoc {
  return {
    uid,
    baseCurrency: 'USD',
    availableBalanceCents: 0,
    reservedBalanceCents: 0,
    fundedBalanceCents: 0,
    depositFundedCents: 0,
    bonusFundedCents: 0,
    pendingRewardsCents: 0,
    totalDepositsCents: 0,
    totalInvestedCents: 0,
    totalWithdrawalsCents: 0,
    totalRewardsEarnedCents: 0,
    balancesByCurrency: {},
    updatedAt: nowIso,
  };
}

export interface WalletDelta {
  availableDeltaCents?: number;
  reservedDeltaCents?: number;
  fundedDeltaCents?: number;
  depositFundedDeltaCents?: number;
  bonusFundedDeltaCents?: number;
  pendingRewardsDeltaCents?: number;
  totalDepositsDeltaCents?: number;
  totalInvestedDeltaCents?: number;
  totalWithdrawalsDeltaCents?: number;
  totalRewardsEarnedDeltaCents?: number;
  currencyBucket?: {
    code: string;
    availableDeltaCents?: number;
    reservedDeltaCents?: number;
  };
}

export interface PostLedgerInput {
  uid: string;
  transactionType: TransactionType;
  amountCents: number;
  currency?: string;
  direction: 'credit' | 'debit';
  sourceReference: string;
  idempotencyKey: string;
  description: string;
  lines: LedgerEntryLine[];
  walletDelta: WalletDelta;
  reversesTransactionId?: string | null;
  cryptoAmount?: string | null;
  cryptoCurrency?: string | null;
  network?: string | null;
  providerTxHash?: string | null;
  nowIso?: string;
}

export interface PostLedgerResult {
  duplicate: boolean;
  transactionId: string;
  ledger?: LedgerDoc;
  wallet: WalletDoc;
}

/**
 * Authoritative double-entry financial ledger writer.
 *
 * Guarantees:
 * 1. Every journal entry balances strictly (sum(debits) === sum(credits)).
 * 2. Idempotency key prevents duplicate posting inside the same transaction.
 * 3. Available and reserved balances can NEVER go negative.
 * 4. Ledger and journal records are append-only (immutable).
 */
export async function postLedgerTransactionInTx(
  tx: TxContext,
  input: PostLedgerInput
): Promise<PostLedgerResult> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const amountCents = Math.trunc(input.amountCents);
  if (amountCents <= 0) {
    throw new Error('Ledger amount must be a positive integer number of cents.');
  }

  // Enforce double-entry balance invariant
  let totalDebit = 0;
  let totalCredit = 0;
  for (const line of input.lines) {
    if (!Number.isInteger(line.amountCents) || line.amountCents <= 0) {
      throw new Error(`Invalid journal line amount for account ${line.accountCode}`);
    }
    if (line.direction === 'debit') totalDebit += line.amountCents;
    else totalCredit += line.amountCents;
  }
  if (totalDebit !== totalCredit || totalDebit === 0) {
    throw new Error(
      `Unbalanced double-entry journal: debits=${totalDebit}, credits=${totalCredit}`
    );
  }

  const idemDocId = makeIdempotencyKey('ledger', input.idempotencyKey);
  const idemRef = { collection: 'idempotencyKeys', id: idemDocId };
  const idemSnap = await tx.get<{ transactionId: string }>(idemRef);
  const walletRef = { collection: 'wallets', id: input.uid };
  const walletSnap = await tx.get<WalletDoc>(walletRef);
  const currentWallet = walletSnap.exists && walletSnap.data()
    ? walletSnap.data()!
    : createEmptyWallet(input.uid, nowIso);

  if (idemSnap.exists && idemSnap.data()) {
    return {
      duplicate: true,
      transactionId: idemSnap.data()!.transactionId,
      wallet: currentWallet,
    };
  }

  const d = input.walletDelta;
  const nextAvailable = currentWallet.availableBalanceCents + Math.trunc(d.availableDeltaCents ?? 0);
  const nextReserved = currentWallet.reservedBalanceCents + Math.trunc(d.reservedDeltaCents ?? 0);
  const nextDepositFunded = (currentWallet.depositFundedCents ?? 0) + Math.trunc(d.depositFundedDeltaCents ?? 0);
  const nextBonusFunded = (currentWallet.bonusFundedCents ?? 0) + Math.trunc(d.bonusFundedDeltaCents ?? 0);
  const nextFunded = (currentWallet.fundedBalanceCents ?? 0) + Math.trunc(d.fundedDeltaCents ?? 0);
  const nextInvested = (currentWallet.totalInvestedCents ?? 0) + Math.trunc(d.totalInvestedDeltaCents ?? 0);
  const nextPendingRewards =
    currentWallet.pendingRewardsCents + Math.trunc(d.pendingRewardsDeltaCents ?? 0);

  if (nextAvailable < 0) {
    throw new Error('INSUFFICIENT_AVAILABLE_BALANCE');
  }
  if (nextReserved < 0) {
    throw new Error('INSUFFICIENT_RESERVED_BALANCE');
  }
  if (nextFunded < 0 || nextDepositFunded < 0 || nextBonusFunded < 0) {
    throw new Error('INSUFFICIENT_FUNDED_BALANCE');
  }
  if (nextDepositFunded + nextBonusFunded !== nextFunded) {
    throw new Error('FUNDED_BALANCE_SPLIT_INVALID');
  }
  if (nextInvested < 0) {
    throw new Error('INSUFFICIENT_INVESTED_BALANCE');
  }
  if (nextPendingRewards < 0) {
    throw new Error('INSUFFICIENT_PENDING_REWARDS');
  }

  const nextBuckets = { ...(currentWallet.balancesByCurrency ?? {}) };
  if (d.currencyBucket) {
    const code = d.currencyBucket.code.toLowerCase();
    const prevBucket = nextBuckets[code] ?? { availableCents: 0, reservedCents: 0 };
    const nextBAvail = prevBucket.availableCents + Math.trunc(d.currencyBucket.availableDeltaCents ?? 0);
    const nextBRes = prevBucket.reservedCents + Math.trunc(d.currencyBucket.reservedDeltaCents ?? 0);
    if (nextBAvail < 0 || nextBRes < 0) {
      throw new Error(`INSUFFICIENT_CURRENCY_BALANCE:${code}`);
    }
    nextBuckets[code] = { availableCents: nextBAvail, reservedCents: nextBRes };
  }

  const updatedWallet: WalletDoc = {
    ...currentWallet,
    availableBalanceCents: nextAvailable,
    reservedBalanceCents: nextReserved,
    fundedBalanceCents: nextFunded,
    depositFundedCents: nextDepositFunded,
    bonusFundedCents: nextBonusFunded,
    pendingRewardsCents: nextPendingRewards,
    totalDepositsCents:
      currentWallet.totalDepositsCents + Math.trunc(d.totalDepositsDeltaCents ?? 0),
    totalInvestedCents: nextInvested,
    totalWithdrawalsCents:
      currentWallet.totalWithdrawalsCents + Math.trunc(d.totalWithdrawalsDeltaCents ?? 0),
    totalRewardsEarnedCents:
      currentWallet.totalRewardsEarnedCents + Math.trunc(d.totalRewardsEarnedDeltaCents ?? 0),
    balancesByCurrency: nextBuckets,
    updatedAt: nowIso,
  };

  const transactionId = generateId('tx');
  const journalId = generateId('jrn');

  const ledgerDoc: LedgerDoc = {
    transactionId,
    journalId,
    uid: input.uid,
    transactionType: input.transactionType,
    amountCents,
    currency: (input.currency ?? 'USD').toUpperCase(),
    direction: input.direction,
    sourceReference: input.sourceReference,
    reversesTransactionId: input.reversesTransactionId ?? null,
    status: 'posted',
    idempotencyKey: input.idempotencyKey,
    balanceAfterCents: updatedWallet.availableBalanceCents,
    reservedAfterCents: updatedWallet.reservedBalanceCents,
    fundedAfterCents: updatedWallet.fundedBalanceCents,
    description: input.description,
    cryptoAmount: input.cryptoAmount ?? null,
    cryptoCurrency: input.cryptoCurrency ?? null,
    network: input.network ?? null,
    providerTxHash: input.providerTxHash ?? null,
    createdAt: nowIso,
  };

  const journalDoc: LedgerJournalDoc = {
    journalId,
    transactionId,
    uid: input.uid,
    transactionType: input.transactionType,
    currency: ledgerDoc.currency,
    lines: input.lines,
    totalDebitCents: totalDebit,
    totalCreditCents: totalCredit,
    sourceReference: input.sourceReference,
    idempotencyKey: input.idempotencyKey,
    createdAt: nowIso,
  };

  tx.set({ collection: 'wallets', id: input.uid }, updatedWallet);
  tx.set({ collection: 'ledger', id: transactionId }, ledgerDoc);
  tx.set({ collection: 'ledgerEntries', id: journalId }, journalDoc);
  tx.set(idemRef, {
    transactionId,
    key: input.idempotencyKey,
    createdAt: nowIso,
  });

  return {
    duplicate: false,
    transactionId,
    ledger: ledgerDoc,
    wallet: updatedWallet,
  };
}
