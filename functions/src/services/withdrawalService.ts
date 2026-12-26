import {
  bpsOfCents,
  centsToDollars,
  dollarsToCents,
  generateId,
  makeIdempotencyKey,
  verifyNowPaymentsSignature,
} from '../lib/crypto';
import { validateCryptoAddress } from '../lib/validation';
import type {
  RiskStatus,
  SavedAddressDoc,
  SystemConfigDoc,
  UserDoc,
  WalletDoc,
  WebhookEventDoc,
  WithdrawalDoc,
} from '../types/domain';
import type { DbAdapter } from './firestoreAdapter';
import { postLedgerTransactionInTx } from './ledgerService';
import { createNotification, createNotificationInTx } from './notificationService';
import {
  isWithdrawalWindowOpen,
  WITHDRAWAL_END_HOUR,
  WITHDRAWAL_START_HOUR,
  withdrawalWindowTimeZone,
} from '../lib/timeWindow';
import type { NowPaymentsClient } from './nowpaymentsClient';

export async function addSavedAddress(
  db: DbAdapter,
  config: SystemConfigDoc,
  user: UserDoc,
  input: {
    label: string;
    currency: string;
    network: string;
    address: string;
    extraId?: string;
    nowIso?: string;
  }
): Promise<SavedAddressDoc> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const curr = config.supportedCurrencies.find(
    (c) =>
      c.enabled &&
      c.code.toLowerCase() === input.currency.toLowerCase() &&
      c.network.toUpperCase() === input.network.toUpperCase()
  );
  if (!curr) {
    throw new Error('UNSUPPORTED_CURRENCY_OR_NETWORK');
  }
  if (!validateCryptoAddress(input.address, curr.network, curr.addressPattern)) {
    throw new Error('INVALID_WALLET_ADDRESS');
  }

  const coolingOffUntil = new Date(
    Date.parse(nowIso) + config.withdrawalCoolingOffHours * 3600_000
  ).toISOString();

  const doc: SavedAddressDoc = {
    id: generateId('addr'),
    uid: user.uid,
    label: input.label,
    currency: curr.code,
    network: curr.network,
    address: input.address.trim(),
    extraId: input.extraId?.trim() || null,
    coolingOffUntil,
    createdAt: nowIso,
  };

  await db.setDoc('savedAddresses', doc.id, doc);
  await db.updateDoc('users', user.uid, { lastAddressChangeAt: nowIso, updatedAt: nowIso });
  await createNotification(db, {
    uid: user.uid,
    category: 'security',
    title: 'New withdrawal address added',
    message: `${doc.label} (${doc.network}) was added. A ${config.withdrawalCoolingOffHours}-hour security cooling-off notice applies to withdrawals to new addresses.`,
    severity: 'warning',
    metadata: { addressId: doc.id, network: doc.network },
  });

  return doc;
}

/**
 * Creates a withdrawal request with:
 * - strict eligibility, limit, currency/network, and address validation
 * - fraud risk scoring (cooling-off, new address, velocity, high value)
 * - atomic balance reservation & double-entry ledger write (prevents concurrent double-spend!)
 */
export async function createWithdrawalRequest(
  db: DbAdapter,
  config: SystemConfigDoc,
  input: {
    user: UserDoc;
    amountUsd: number;
    currency: string;
    network: string;
    destinationAddress: string;
    destinationExtraId?: string;
    idempotencyKey?: string;
    providerMaxWithdrawalCents?: number | null;
    nowIso?: string;
  }
): Promise<WithdrawalDoc> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const { user } = input;

  if (!isWithdrawalWindowOpen(new Date(nowIso))) {
    throw new Error('WITHDRAWAL_WINDOW_CLOSED');
  }
  if (config.maintenanceMode) throw new Error('MAINTENANCE_MODE');
  if (user.accountStatus !== 'active') {
    throw new Error('ACCOUNT_NOT_ELIGIBLE_FOR_FINANCE');
  }
  if (config.requireEmailVerificationForFinance && !user.emailVerified) {
    throw new Error('EMAIL_VERIFICATION_REQUIRED');
  }
  if (config.requireAccountVerificationForFinance && user.verificationStatus !== 'verified') {
    throw new Error('ACCOUNT_VERIFICATION_REQUIRED');
  }

  const currencyCfg = config.supportedCurrencies.find(
    (c) =>
      c.enabled &&
      c.withdrawalEnabled &&
      c.code.toLowerCase() === input.currency.toLowerCase() &&
      c.network.toUpperCase() === input.network.toUpperCase()
  );
  if (!currencyCfg) {
    throw new Error('UNSUPPORTED_CURRENCY_OR_NETWORK');
  }

  const amountCents = dollarsToCents(input.amountUsd);
  const minWithdrawalCents = Math.max(1000, currencyCfg.minWithdrawalUsdCents); // $10 minimum
  const maxWithdrawalCents =
    input.providerMaxWithdrawalCents != null
      ? input.providerMaxWithdrawalCents
      : currencyCfg.maxWithdrawalUsdCents; // NOWPayments max (or high safety ceiling when provider has no cap)
  if (amountCents < minWithdrawalCents) {
    throw new Error(`AMOUNT_BELOW_MINIMUM:${centsToDollars(minWithdrawalCents)}`);
  }
  if (amountCents > maxWithdrawalCents) {
    throw new Error(`AMOUNT_ABOVE_MAXIMUM:${centsToDollars(maxWithdrawalCents)}`);
  }

  if (!validateCryptoAddress(input.destinationAddress, currencyCfg.network, currencyCfg.addressPattern)) {
    throw new Error('INVALID_WALLET_ADDRESS');
  }

  const feeCents = Math.min(
    amountCents - 100,
    bpsOfCents(amountCents, currencyCfg.withdrawalFeeBps) + currencyCfg.withdrawalFixedFeeCents
  );
  const netAmountCents = amountCents - Math.max(0, feeCents);
  if (netAmountCents <= 0) {
    throw new Error('NET_AMOUNT_TOO_SMALL');
  }

  const idemKey = input.idempotencyKey
    ? makeIdempotencyKey('wd_req', `${user.uid}:${input.idempotencyKey}`)
    : makeIdempotencyKey('wd_req', `${user.uid}:${generateId('once')}`);

  // Risk assessment signals (never auto-ban; route to manual review)
  const dayAgoIso = new Date(Date.parse(nowIso) - 24 * 3600_000).toISOString();
  const userWithdrawals = await db.query<WithdrawalDoc>('withdrawals', {
    filters: [{ field: 'uid', op: '==', value: user.uid }],
  });
  const recentWithdrawals = userWithdrawals.filter(
    (w) => w.data.createdAt >= dayAgoIso && w.data.status !== 'cancelled' && w.data.status !== 'rejected'
  );
  const dailyTotalCents = recentWithdrawals.reduce((s, w) => s + w.data.amountCents, 0);

  if (recentWithdrawals.length >= config.maxDailyWithdrawalsPerUser) {
    throw new Error('DAILY_WITHDRAWAL_COUNT_EXCEEDED');
  }
  if (dailyTotalCents + amountCents > config.maxDailyWithdrawalUsdCents) {
    throw new Error('DAILY_WITHDRAWAL_LIMIT_EXCEEDED');
  }

  const riskFlags: string[] = [];
  if (amountCents >= config.highRiskWithdrawalThresholdCents) {
    riskFlags.push('HIGH_VALUE_WITHDRAWAL');
  }
  if (recentWithdrawals.length >= 2) {
    riskFlags.push('ELEVATED_VELOCITY_24H');
  }
  if (user.coolingOffUntil && user.coolingOffUntil > nowIso) {
    riskFlags.push('ACCOUNT_COOLING_OFF_ACTIVE');
  }

  const saved = await db.query<SavedAddressDoc>('savedAddresses', {
    filters: [
      { field: 'uid', op: '==', value: user.uid },
      { field: 'address', op: '==', value: input.destinationAddress.trim() },
      { field: 'network', op: '==', value: currencyCfg.network },
    ],
    limit: 1,
  });
  if (saved.length === 0) {
    riskFlags.push('UNWHITELISTED_DESTINATION_ADDRESS');
  } else if (saved[0].data.coolingOffUntil > nowIso) {
    riskFlags.push('NEW_ADDRESS_COOLING_OFF');
  }

  const riskStatus: RiskStatus =
    riskFlags.includes('HIGH_VALUE_WITHDRAWAL') ||
    riskFlags.includes('ACCOUNT_COOLING_OFF_ACTIVE') ||
    riskFlags.length >= 2
      ? 'high'
      : riskFlags.length === 1
        ? 'medium'
        : 'low';

  return db.runTransaction(async (tx) => {
    // Check idempotency key for duplicate withdrawal request
    const dup = await tx.query<WithdrawalDoc>('withdrawals', {
      filters: [{ field: 'idempotencyKey', op: '==', value: idemKey }],
      limit: 1,
    });
    if (dup.length > 0) {
      return dup[0].data;
    }

    const walletSnap = await tx.get<WalletDoc>({ collection: 'wallets', id: user.uid });
    const avail = walletSnap.exists && walletSnap.data() ? walletSnap.data()!.availableBalanceCents : 0;
    if (avail < amountCents) {
      throw new Error('INSUFFICIENT_AVAILABLE_BALANCE');
    }

    const withdrawalId = generateId('wd');
    const reserveRes = await postLedgerTransactionInTx(tx, {
      uid: user.uid,
      transactionType: 'withdrawal_reserve',
      amountCents,
      currency: 'USD',
      direction: 'debit',
      sourceReference: withdrawalId,
      idempotencyKey: makeIdempotencyKey('wd_reserve', idemKey),
      description: `Funds reserved for withdrawal ${withdrawalId} (${currencyCfg.code.toUpperCase()} on ${currencyCfg.network})`,
      lines: [
        { accountCode: `USER_AVAILABLE:${user.uid}`, direction: 'debit', amountCents },
        { accountCode: `USER_RESERVED:${user.uid}`, direction: 'credit', amountCents },
      ],
      walletDelta: {
        availableDeltaCents: -amountCents,
        reservedDeltaCents: amountCents,
      },
      cryptoCurrency: currencyCfg.code,
      network: currencyCfg.network,
      nowIso,
    });

    const wd: WithdrawalDoc = {
      withdrawalId,
      uid: user.uid,
      amountCents,
      feeCents: Math.max(0, feeCents),
      netAmountCents,
      currency: currencyCfg.code,
      network: currencyCfg.network,
      destinationAddress: input.destinationAddress.trim(),
      destinationExtraId: input.destinationExtraId?.trim() || null,
      providerPayoutId: null,
      providerBatchId: null,
      providerTxHash: null,
      status: 'pending_review',
      riskStatus,
      riskFlags,
      reviewNote: null,
      reviewedBy: null,
      reserveLedgerTxId: reserveRes.transactionId,
      finalLedgerTxId: null,
      releaseLedgerTxId: null,
      idempotencyKey: idemKey,
      userConfirmedAt: nowIso,
      createdAt: nowIso,
      submittedAt: null,
      completedAt: null,
      updatedAt: nowIso,
    };

    tx.set({ collection: 'withdrawals', id: withdrawalId }, wd);
    createNotificationInTx(
      tx,
      {
        uid: user.uid,
        category: 'withdrawal',
        title: 'Withdrawal submitted for review',
        message: `Your withdrawal of $${centsToDollars(amountCents).toFixed(2)} (${currencyCfg.code.toUpperCase()} / ${currencyCfg.network}) has been reserved and queued for security review.`,
        severity: 'info',
        metadata: { withdrawalId, riskStatus },
      },
      nowIso
    );

    return wd;
  });
}

/**
 * Releases reserved funds back to available balance when a withdrawal is cancelled,
 * rejected, or definitively fails at the provider.
 */
export async function releaseWithdrawalFunds(
  db: DbAdapter,
  withdrawalId: string,
  newStatus: 'cancelled' | 'rejected' | 'failed',
  note: string,
  reviewedBy: string | null,
  nowIso = new Date().toISOString()
): Promise<WithdrawalDoc> {
  return db.runTransaction(async (tx) => {
    const ref = { collection: 'withdrawals', id: withdrawalId };
    const snap = await tx.get<WithdrawalDoc>(ref);
    if (!snap.exists || !snap.data()) throw new Error('WITHDRAWAL_NOT_FOUND');
    const wd = snap.data()!;

    if (wd.status === 'completed') {
      throw new Error('CANNOT_RELEASE_COMPLETED_WITHDRAWAL');
    }
    if (wd.releaseLedgerTxId) {
      return wd;
    }
    if (newStatus === 'cancelled' && wd.status !== 'pending_review') {
      throw new Error('ONLY_PENDING_WITHDRAWALS_CAN_BE_CANCELLED');
    }

    const relRes = await postLedgerTransactionInTx(tx, {
      uid: wd.uid,
      transactionType: 'withdrawal_release',
      amountCents: wd.amountCents,
      currency: 'USD',
      direction: 'credit',
      sourceReference: withdrawalId,
      reversesTransactionId: wd.reserveLedgerTxId,
      idempotencyKey: makeIdempotencyKey('wd_release', withdrawalId),
      description: `Reserved funds released (${newStatus}): ${note}`,
      lines: [
        { accountCode: `USER_RESERVED:${wd.uid}`, direction: 'debit', amountCents: wd.amountCents },
        { accountCode: `USER_AVAILABLE:${wd.uid}`, direction: 'credit', amountCents: wd.amountCents },
      ],
      walletDelta: {
        reservedDeltaCents: -wd.amountCents,
        availableDeltaCents: wd.amountCents,
      },
      nowIso,
    });

    const updated: WithdrawalDoc = {
      ...wd,
      status: newStatus,
      reviewNote: note,
      reviewedBy: reviewedBy ?? wd.reviewedBy,
      releaseLedgerTxId: relRes.transactionId,
      updatedAt: nowIso,
    };
    tx.set(ref, updated);

    createNotificationInTx(
      tx,
      {
        uid: wd.uid,
        category: 'withdrawal',
        title: `Withdrawal ${newStatus}`,
        message: `Withdrawal ${withdrawalId} ($${centsToDollars(wd.amountCents).toFixed(2)}) was ${newStatus}. Reserved funds have been returned to your available balance.`,
        severity: newStatus === 'cancelled' ? 'info' : 'error',
        metadata: { withdrawalId, reason: note },
      },
      nowIso
    );

    return updated;
  });
}

/**
 * Submits an approved withdrawal to NOWPayments Payout API.
 * CRITICAL: API acceptance marks status as 'submitted' (NOT 'completed').
 * Completion only occurs once provider IPN / status check confirms FINISHED.
 */
export async function submitWithdrawalToNowPayments(
  db: DbAdapter,
  npClient: NowPaymentsClient,
  publicApiBaseUrl: string,
  withdrawalId: string,
  adminUid: string,
  note: string,
  nowIso = new Date().toISOString()
): Promise<WithdrawalDoc> {
  const wd = await db.getDoc<WithdrawalDoc>('withdrawals', withdrawalId);
  if (!wd) throw new Error('WITHDRAWAL_NOT_FOUND');
  if (wd.status !== 'pending_review' && wd.status !== 'approved') {
    throw new Error(`INVALID_WITHDRAWAL_STATE:${wd.status}`);
  }

  // Estimate crypto payout amount matching net USD amount (after fees)
  const est = await npClient.getEstimate(centsToDollars(wd.netAmountCents), wd.currency);
  const ipnCallbackUrl = `${publicApiBaseUrl.replace(/\/$/, '')}/webhooks/nowpayments/payout`;

  const payoutRes = await npClient.createPayout({
    address: wd.destinationAddress,
    currency: wd.currency,
    amount: est.estimated_amount,
    extraId: wd.destinationExtraId,
    ipnCallbackUrl,
    uniqueExternalId: wd.withdrawalId,
  });

  const item = payoutRes.withdrawals?.[0];
  const updated = await db.runTransaction(async (tx) => {
    const ref = { collection: 'withdrawals', id: withdrawalId };
    const snap = await tx.get<WithdrawalDoc>(ref);
    if (!snap.exists || !snap.data()) throw new Error('WITHDRAWAL_NOT_FOUND');
    const next: WithdrawalDoc = {
      ...snap.data()!,
      status: 'submitted',
      providerBatchId: payoutRes.id,
      providerPayoutId: item?.id ?? payoutRes.id,
      reviewNote: note,
      reviewedBy: adminUid,
      submittedAt: nowIso,
      updatedAt: nowIso,
    };
    tx.set(ref, next);
    createNotificationInTx(
      tx,
      {
        uid: next.uid,
        category: 'withdrawal',
        title: 'Withdrawal processing',
        message: `Your withdrawal ${withdrawalId} has been submitted to the payout provider. You will be notified once the blockchain transaction is confirmed complete.`,
        severity: 'info',
        metadata: { withdrawalId, providerPayoutId: next.providerPayoutId },
      },
      nowIso
    );
    return next;
  });

  return updated;
}

/**
 * Marks a withdrawal completed ONLY after provider confirmation.
 */
export async function completeWithdrawalConfirmed(
  db: DbAdapter,
  withdrawalId: string,
  providerTxHash: string | null,
  reviewedBy: string | null,
  note: string,
  nowIso = new Date().toISOString()
): Promise<WithdrawalDoc> {
  return db.runTransaction(async (tx) => {
    const ref = { collection: 'withdrawals', id: withdrawalId };
    const snap = await tx.get<WithdrawalDoc>(ref);
    if (!snap.exists || !snap.data()) throw new Error('WITHDRAWAL_NOT_FOUND');
    const wd = snap.data()!;
    if (wd.status === 'completed' || wd.finalLedgerTxId) return wd;
    if (wd.releaseLedgerTxId) {
      throw new Error('WITHDRAWAL_ALREADY_RELEASED');
    }

    const lines = [
      { accountCode: `USER_RESERVED:${wd.uid}`, direction: 'debit' as const, amountCents: wd.amountCents },
      { accountCode: 'CLEARING_WITHDRAWALS', direction: 'credit' as const, amountCents: wd.netAmountCents },
    ];
    if (wd.feeCents > 0) {
      lines.push({ accountCode: 'SYSTEM_FEES', direction: 'credit' as const, amountCents: wd.feeCents });
    }

    const finalRes = await postLedgerTransactionInTx(tx, {
      uid: wd.uid,
      transactionType: 'withdrawal_complete',
      amountCents: wd.amountCents,
      currency: 'USD',
      direction: 'debit',
      sourceReference: withdrawalId,
      idempotencyKey: makeIdempotencyKey('wd_complete', withdrawalId),
      description: `Confirmed withdrawal payout ${withdrawalId} (${wd.currency.toUpperCase()} on ${wd.network})`,
      lines,
      walletDelta: {
        reservedDeltaCents: -wd.amountCents,
        totalWithdrawalsDeltaCents: wd.amountCents,
      },
      cryptoCurrency: wd.currency,
      network: wd.network,
      providerTxHash,
      nowIso,
    });

    const updated: WithdrawalDoc = {
      ...wd,
      status: 'completed',
      providerTxHash: providerTxHash ?? wd.providerTxHash,
      reviewedBy: reviewedBy ?? wd.reviewedBy,
      reviewNote: note,
      finalLedgerTxId: finalRes.transactionId,
      completedAt: nowIso,
      updatedAt: nowIso,
    };
    tx.set(ref, updated);

    createNotificationInTx(
      tx,
      {
        uid: wd.uid,
        category: 'withdrawal',
        title: 'Withdrawal completed',
        message: `Your withdrawal of $${centsToDollars(wd.amountCents).toFixed(2)} (${wd.currency.toUpperCase()} / ${wd.network}) has been confirmed complete.`,
        severity: 'success',
        metadata: { withdrawalId, txHash: providerTxHash },
      },
      nowIso
    );

    return updated;
  });
}

export async function processNowPaymentsPayoutWebhook(
  db: DbAdapter,
  ipnSecret: string,
  payload: Record<string, unknown>,
  signatureHeader: string | undefined,
  nowIso = new Date().toISOString()
): Promise<{ httpStatus: number; outcome: WebhookEventDoc['outcome']; message: string }> {
  const status = String(payload?.status ?? '').toLowerCase();
  const externalId =
    typeof payload?.unique_external_id === 'string' ? payload.unique_external_id : null;
  const providerPayoutId = payload?.id !== undefined ? String(payload.id) : null;

  const logEvent = async (
    signatureValid: boolean,
    outcome: WebhookEventDoc['outcome'],
    detail: string
  ) => {
    const evt: WebhookEventDoc = {
      eventId: generateId('whk'),
      provider: 'nowpayments',
      channel: 'payout',
      providerPaymentId: providerPayoutId,
      signatureValid,
      payloadHash: makeIdempotencyKey('payout_whk', JSON.stringify(payload ?? {})),
      status,
      outcome,
      detail,
      createdAt: nowIso,
    };
    await db.setDoc('webhookEvents', evt.eventId, evt);
  };

  if (!verifyNowPaymentsSignature(payload, signatureHeader, ipnSecret)) {
    await logEvent(false, 'rejected_signature', 'Invalid payout IPN signature.');
    return { httpStatus: 401, outcome: 'rejected_signature', message: 'Invalid signature' };
  }

  let wd: WithdrawalDoc | null = null;
  if (externalId) {
    wd = await db.getDoc<WithdrawalDoc>('withdrawals', externalId);
  }
  if (!wd && providerPayoutId) {
    const found = await db.query<WithdrawalDoc>('withdrawals', {
      filters: [{ field: 'providerPayoutId', op: '==', value: providerPayoutId }],
      limit: 1,
    });
    if (found.length > 0) wd = found[0].data;
  }

  if (!wd) {
    await logEvent(true, 'flagged', `Withdrawal not found for payout ${providerPayoutId}.`);
    return { httpStatus: 404, outcome: 'flagged', message: 'Withdrawal not found' };
  }

  if (status === 'finished') {
    await completeWithdrawalConfirmed(
      db,
      wd.withdrawalId,
      typeof payload.hash === 'string' ? payload.hash : null,
      'nowpayments_ipn',
      'Confirmed by NOWPayments payout IPN'
    );
    await logEvent(true, 'processed', `Withdrawal ${wd.withdrawalId} confirmed completed.`);
    return { httpStatus: 200, outcome: 'processed', message: 'Withdrawal completed' };
  }

  if (status === 'failed' || status === 'rejected') {
    await releaseWithdrawalFunds(
      db,
      wd.withdrawalId,
      'failed',
      `NOWPayments payout ${status}: ${String(payload.error ?? 'provider failure')}`,
      'nowpayments_ipn'
    );
    await logEvent(true, 'processed', `Withdrawal ${wd.withdrawalId} released after ${status}.`);
    return { httpStatus: 200, outcome: 'processed', message: 'Reserved funds released' };
  }

  await db.updateDoc('withdrawals', wd.withdrawalId, { status: 'processing', updatedAt: nowIso });
  await logEvent(true, 'processed', `Withdrawal ${wd.withdrawalId} updated to processing.`);
  return { httpStatus: 200, outcome: 'processed', message: 'Withdrawal processing updated' };
}
