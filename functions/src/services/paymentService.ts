import {
  centsToDollars,
  compareCryptoAmounts,
  dollarsToCents,
  generateId,
  makeIdempotencyKey,
  sha256Hex,
  verifyNowPaymentsSignature,
} from '../lib/crypto';
import type {
  PaymentDoc,
  PaymentStatus,
  SystemConfigDoc,
  UserDoc,
  WebhookEventDoc,
} from '../types/domain';
import type { DbAdapter } from './firestoreAdapter';
import { postLedgerTransactionInTx } from './ledgerService';
import { executeRefundClawbackInTx, planRefundClawback } from './refundService';
import { syncCommunitiesForReferredUser } from './skillSyncService';
import { createNotification, createNotificationInTx } from './notificationService';
import type { NowPaymentsClient } from './nowpaymentsClient';

function mapProviderStatus(raw: string): PaymentStatus {
  switch ((raw ?? '').toLowerCase()) {
    case 'waiting':
      return 'waiting';
    case 'confirming':
      return 'confirming';
    case 'confirmed':
      return 'confirmed';
    case 'sending':
      return 'sending';
    case 'partially_paid':
      return 'partially_paid';
    case 'finished':
      return 'finished';
    case 'failed':
      return 'failed';
    case 'refunded':
      return 'refunded';
    case 'expired':
      return 'expired';
    default:
      return 'waiting';
  }
}

export async function createDepositPayment(
  db: DbAdapter,
  npClient: NowPaymentsClient,
  config: SystemConfigDoc,
  publicApiBaseUrl: string,
  input: {
    user: UserDoc;
    amountUsd: number;
    currency: string;
    network: string;
    idempotencyKey?: string;
    nowIso?: string;
  }
): Promise<PaymentDoc> {
  const nowIso = input.nowIso ?? new Date().toISOString();

  if (config.maintenanceMode) {
    throw new Error('MAINTENANCE_MODE');
  }
  if (input.user.accountStatus === 'suspended' || input.user.accountStatus === 'restricted') {
    throw new Error('ACCOUNT_NOT_ELIGIBLE_FOR_FINANCE');
  }
  if (config.requireEmailVerificationForFinance && !input.user.emailVerified) {
    throw new Error('EMAIL_VERIFICATION_REQUIRED');
  }
  if (
    config.requireAccountVerificationForFinance &&
    input.user.verificationStatus !== 'verified'
  ) {
    throw new Error('ACCOUNT_VERIFICATION_REQUIRED');
  }

  const currencyCfg = config.supportedCurrencies.find(
    (c) =>
      c.enabled &&
      c.depositEnabled &&
      c.code.toLowerCase() === input.currency.toLowerCase() &&
      c.network.toUpperCase() === input.network.toUpperCase()
  );
  if (!currencyCfg) {
    throw new Error('UNSUPPORTED_CURRENCY_OR_NETWORK');
  }

  const amountCents = dollarsToCents(input.amountUsd);
  if (amountCents < currencyCfg.minDepositUsdCents) {
    throw new Error(`AMOUNT_BELOW_MINIMUM:${centsToDollars(currencyCfg.minDepositUsdCents)}`);
  }
  if (amountCents > currencyCfg.maxDepositUsdCents) {
    throw new Error(`AMOUNT_ABOVE_MAXIMUM:${centsToDollars(currencyCfg.maxDepositUsdCents)}`);
  }
  if (amountCents % 2000 !== 0) {
    throw new Error('INVALID_DEPOSIT_AMOUNT');
  }

  // Idempotent deposit request check
  if (input.idempotencyKey) {
    const existing = await db.query<PaymentDoc>('payments', {
      filters: [
        { field: 'uid', op: '==', value: input.user.uid },
        { field: 'orderId', op: '==', value: makeIdempotencyKey('dep_req', `${input.user.uid}:${input.idempotencyKey}`) },
      ],
      limit: 1,
    });
    if (existing.length > 0) {
      return existing[0].data;
    }
  }

  const paymentId = generateId('pay');
  const orderId = input.idempotencyKey
    ? makeIdempotencyKey('dep_req', `${input.user.uid}:${input.idempotencyKey}`)
    : paymentId;

  const ipnCallbackUrl = `${publicApiBaseUrl.replace(/\/$/, '')}/webhooks/nowpayments`;
  const npRes = await npClient.createPayment({
    priceAmountUsd: centsToDollars(amountCents),
    payCurrency: currencyCfg.code,
    orderId,
    orderDescription: `ENA Platform Deposit ${paymentId}`,
    ipnCallbackUrl,
  });

  const payment: PaymentDoc = {
    paymentId,
    uid: input.user.uid,
    provider: 'nowpayments',
    providerPaymentId: String(npRes.payment_id),
    orderId,
    requestedAmountCents: amountCents,
    requestedCurrency: 'USD',
    expectedAmountCrypto: String(npRes.pay_amount),
    expectedCurrency: currencyCfg.code,
    network: currencyCfg.network,
    payAddress: npRes.pay_address,
    payinExtraId: npRes.payin_extra_id ?? null,
    receivedAmountCrypto: null,
    receivedAmountCents: null,
    overpaidAmountCrypto: null,
    paymentStatus: mapProviderStatus(npRes.payment_status),
    providerTransactionHash: npRes.payin_hash ?? null,
    credited: false,
    creditedLedgerTxId: null,
    refundLedgerTxId: null,
    flagged: false,
    flagReason: null,
    ipnEventsCount: 0,
    lastWebhookAt: null,
    expiresAt: npRes.expiration_estimate_date ?? new Date(Date.now() + 60 * 60_000).toISOString(),
    createdAt: nowIso,
    confirmedAt: null,
    updatedAt: nowIso,
  };

  await db.setDoc('payments', paymentId, payment);
  await createNotification(db, {
    uid: input.user.uid,
    category: 'deposit',
    title: 'Deposit address created',
    message: `Send exactly ${payment.expectedAmountCrypto} ${payment.expectedCurrency.toUpperCase()} on ${payment.network} to complete your $${centsToDollars(amountCents).toFixed(2)} deposit.`,
    severity: 'info',
    metadata: { paymentId, providerPaymentId: payment.providerPaymentId },
  });

  return payment;
}

export interface ProcessWebhookResult {
  httpStatus: number;
  outcome: WebhookEventDoc['outcome'];
  message: string;
  payment?: PaymentDoc;
}

/**
 * Secure NOWPayments IPN handler:
 * 1. Constant-time HMAC-SHA512 signature verification against recursively sorted payload.
 * 2. Matches internal paymentId / providerPaymentId / orderId / currency.
 * 3. Cross-checks payment status with NOWPayments REST API (optional/default true when configured).
 * 4. Handles waiting, confirming, confirmed, partially_paid, underpaid, overpaid, failed, expired, refunded.
 * 5. Credits balance STRICTLY once inside an atomic double-entry Firestore transaction on final 'finished' status.
 */
export async function processNowPaymentsDepositWebhook(
  db: DbAdapter,
  npClient: NowPaymentsClient,
  ipnSecret: string,
  payload: Record<string, unknown>,
  signatureHeader: string | undefined,
  opts?: { verifyWithProviderApi?: boolean; nowIso?: string }
): Promise<ProcessWebhookResult> {
  const nowIso = opts?.nowIso ?? new Date().toISOString();
  const payloadHash = sha256Hex(JSON.stringify(payload ?? {}));
  const rawPaymentId = payload?.payment_id !== undefined ? String(payload.payment_id) : null;
  const rawStatus = typeof payload?.payment_status === 'string' ? payload.payment_status : 'unknown';

  const logEvent = async (
    signatureValid: boolean,
    outcome: WebhookEventDoc['outcome'],
    detail: string
  ) => {
    const evt: WebhookEventDoc = {
      eventId: generateId('whk'),
      provider: 'nowpayments',
      channel: 'payment',
      providerPaymentId: rawPaymentId,
      signatureValid,
      payloadHash,
      status: rawStatus,
      outcome,
      detail,
      createdAt: nowIso,
    };
    await db.setDoc('webhookEvents', evt.eventId, evt);
  };

  // Step 1: Verify official NOWPayments HMAC-SHA512 signature
  if (!verifyNowPaymentsSignature(payload, signatureHeader, ipnSecret)) {
    await logEvent(false, 'rejected_signature', 'Invalid or missing x-nowpayments-sig header.');
    return {
      httpStatus: 401,
      outcome: 'rejected_signature',
      message: 'Invalid webhook signature',
    };
  }

  if (!rawPaymentId) {
    await logEvent(true, 'ignored', 'Missing payment_id in IPN body.');
    return { httpStatus: 400, outcome: 'ignored', message: 'Missing payment_id' };
  }

  // Step 2: Locate payment record by providerPaymentId
  const matches = await db.query<PaymentDoc>('payments', {
    filters: [{ field: 'providerPaymentId', op: '==', value: rawPaymentId }],
    limit: 1,
  });
  if (matches.length === 0) {
    await logEvent(true, 'flagged', `Unknown providerPaymentId ${rawPaymentId}.`);
    return { httpStatus: 404, outcome: 'flagged', message: 'Payment record not found' };
  }

  const paymentId = matches[0].id;
  const existing = matches[0].data;

  // Step 3: Validate order_id and currency consistency
  const incomingOrderId = typeof payload.order_id === 'string' ? payload.order_id : '';
  const incomingCurrency =
    typeof payload.pay_currency === 'string' ? payload.pay_currency.toLowerCase() : '';

  if (incomingOrderId && incomingOrderId !== existing.orderId) {
    await logEvent(true, 'flagged', `Order ID mismatch for ${paymentId}.`);
    return { httpStatus: 400, outcome: 'flagged', message: 'Order ID mismatch' };
  }
  if (incomingCurrency && incomingCurrency !== existing.expectedCurrency.toLowerCase()) {
    await logEvent(true, 'flagged', `Currency mismatch for ${paymentId}: got ${incomingCurrency}.`);
    return { httpStatus: 400, outcome: 'flagged', message: 'Currency mismatch' };
  }

  // Step 4: Cross-check authoritative status directly against NOWPayments API
  let authoritativeStatus = mapProviderStatus(rawStatus);
  let actuallyPaidStr =
    payload.actually_paid !== undefined && payload.actually_paid !== null
      ? String(payload.actually_paid)
      : existing.receivedAmountCrypto ?? '0';
  let providerTxHash =
    typeof payload.payin_hash === 'string' && payload.payin_hash
      ? payload.payin_hash
      : existing.providerTransactionHash;

  if (opts?.verifyWithProviderApi !== false) {
    try {
      const live = await npClient.getPaymentStatus(rawPaymentId);
      authoritativeStatus = mapProviderStatus(live.payment_status);
      if (live.actually_paid !== undefined && live.actually_paid !== null) {
        actuallyPaidStr = String(live.actually_paid);
      }
      if (live.payin_hash) {
        providerTxHash = live.payin_hash;
      }
    } catch (err) {
      await logEvent(
        true,
        'error',
        `Provider verification unavailable: ${err instanceof Error ? err.message : 'unknown'}`
      );
      return {
        httpStatus: 503,
        outcome: 'error',
        message: 'Could not verify payment with provider; retry later',
      };
    }
  }

  // Pre-read clawback plan for post-activation refunds (all reads before transaction writes).
  const refundPlan =
    authoritativeStatus === 'refunded' && existing.credited && !existing.refundLedgerTxId
      ? await planRefundClawback(db, existing, nowIso)
      : null;
  if (refundPlan?.alreadyProcessed) {
    await logEvent(true, 'ignored', `Duplicate refund webhook for ${paymentId}.`);
    return { httpStatus: 200, outcome: 'duplicate', message: 'Refund already processed' };
  }

  // Step 5: Atomic state transition & idempotent ledger credit/reversal
  const txResult = await db.runTransaction(async (tx) => {
    const ref = { collection: 'payments', id: paymentId };
    const snap = await tx.get<PaymentDoc>(ref);
    if (!snap.exists || !snap.data()) {
      throw new Error('PAYMENT_NOT_FOUND');
    }
    const p = snap.data()!;
    const cmp = compareCryptoAmounts(actuallyPaidStr, p.expectedAmountCrypto);

    // Handle refund of a previously credited payment via immutable reversal ledger entry
    if (authoritativeStatus === 'refunded' && p.credited && !p.refundLedgerTxId && refundPlan) {
      const claw = await executeRefundClawbackInTx(tx, refundPlan, p, nowIso);
      await logEvent(true, 'processed', `Refund clawback $${(claw.clawedBackCents / 100).toFixed(2)} for ${paymentId}.`);
      return { outcome: 'processed' as const, message: 'Deposit refund recorded and commissions clawed back' };
    }
    if (authoritativeStatus === 'refunded' && p.credited && !p.refundLedgerTxId) {
      const revRes = await postLedgerTransactionInTx(tx, {
        uid: p.uid,
        transactionType: 'deposit_refund',
        amountCents: p.requestedAmountCents,
        currency: 'USD',
        direction: 'debit',
        sourceReference: p.paymentId,
        reversesTransactionId: p.creditedLedgerTxId,
        idempotencyKey: makeIdempotencyKey('dep_refund', p.providerPaymentId),
        description: `Refund reversal for deposit ${p.paymentId} (${p.expectedCurrency.toUpperCase()})`,
        lines: [
          { accountCode: `FUNDED_BALANCE:${p.uid}`, direction: 'debit', amountCents: p.requestedAmountCents },
          { accountCode: 'CLEARING_DEPOSITS', direction: 'credit', amountCents: p.requestedAmountCents },
        ],
        walletDelta: {
          fundedDeltaCents: -p.requestedAmountCents,
          depositFundedDeltaCents: -p.requestedAmountCents,
          bonusFundedDeltaCents: 0,
          totalDepositsDeltaCents: -p.requestedAmountCents,
        },
        cryptoAmount: actuallyPaidStr,
        cryptoCurrency: p.expectedCurrency,
        network: p.network,
        providerTxHash,
        nowIso,
      });

      const refunded: PaymentDoc = {
        ...p,
        paymentStatus: 'refunded',
        refundLedgerTxId: revRes.transactionId,
        ipnEventsCount: p.ipnEventsCount + 1,
        lastWebhookAt: nowIso,
        updatedAt: nowIso,
      };
      tx.set(ref, refunded);
      createNotificationInTx(
        tx,
        {
          uid: p.uid,
          category: 'deposit',
          title: 'Deposit refunded',
          message: `Deposit ${p.paymentId} ($${centsToDollars(p.requestedAmountCents).toFixed(2)}) was refunded and reversed from your ledger.`,
          severity: 'warning',
          metadata: { paymentId: p.paymentId },
        },
        nowIso
      );
      return { outcome: 'processed' as const, payment: refunded, message: 'Deposit refund recorded' };
    }

    // Already credited — protect strictly against double-crediting!
    if (p.credited) {
      const updatedDup: PaymentDoc = {
        ...p,
        ipnEventsCount: p.ipnEventsCount + 1,
        lastWebhookAt: nowIso,
        providerTransactionHash: providerTxHash,
        updatedAt: nowIso,
      };
      tx.set(ref, updatedDup);
      return { outcome: 'duplicate' as const, payment: updatedDup, message: 'Payment already credited' };
    }

    // Final settlement check — only 'finished' triggers credit!
    if (authoritativeStatus === 'finished') {
      // Detect underpayment (tolerance 0.5% for minor rounding/network precision)
      if (cmp.expected > 0 && cmp.ratio < 0.995) {
        const underpaid: PaymentDoc = {
          ...p,
          paymentStatus: 'underpaid',
          receivedAmountCrypto: actuallyPaidStr,
          receivedAmountCents: Math.round(p.requestedAmountCents * cmp.ratio),
          providerTransactionHash: providerTxHash,
          flagged: true,
          flagReason: `UNDERPAID: Received ${actuallyPaidStr} vs expected ${p.expectedAmountCrypto} ${p.expectedCurrency.toUpperCase()}`,
          ipnEventsCount: p.ipnEventsCount + 1,
          lastWebhookAt: nowIso,
          updatedAt: nowIso,
        };
        tx.set(ref, underpaid);
        createNotificationInTx(
          tx,
          {
            uid: p.uid,
            category: 'deposit',
            title: 'Deposit underpaid — review required',
            message: `We received ${actuallyPaidStr} ${p.expectedCurrency.toUpperCase()} instead of ${p.expectedAmountCrypto}. Our finance team has flagged it for review.`,
            severity: 'warning',
            metadata: { paymentId: p.paymentId },
          },
          nowIso
        );
        return { outcome: 'flagged' as const, payment: underpaid, message: 'Underpaid deposit flagged for manual review' };
      }

      const isOverpaid = cmp.expected > 0 && cmp.ratio > 1.005;
      const creditCents = p.requestedAmountCents; // Credit verified requested amount; excess flagged for finance reconciliation
      const overpaidCrypto = isOverpaid
        ? (cmp.received - cmp.expected).toFixed(8)
        : null;

      const ledgerRes = await postLedgerTransactionInTx(tx, {
        uid: p.uid,
        transactionType: 'deposit',
        amountCents: creditCents,
        currency: 'USD',
        direction: 'credit',
        sourceReference: p.paymentId,
        idempotencyKey: makeIdempotencyKey('deposit_credit', p.providerPaymentId),
        description: `Verified NOWPayments deposit (${p.expectedCurrency.toUpperCase()} on ${p.network})`,
        lines: [
          { accountCode: 'CLEARING_DEPOSITS', direction: 'debit', amountCents: creditCents },
          { accountCode: `FUNDED_BALANCE:${p.uid}`, direction: 'credit', amountCents: creditCents },
        ],
        walletDelta: {
          fundedDeltaCents: creditCents,
          depositFundedDeltaCents: creditCents,
          bonusFundedDeltaCents: 0,
          totalDepositsDeltaCents: creditCents,
        },
        cryptoAmount: actuallyPaidStr,
        cryptoCurrency: p.expectedCurrency,
        network: p.network,
        providerTxHash,
        nowIso,
      });

      const credited: PaymentDoc = {
        ...p,
        paymentStatus: isOverpaid ? 'overpaid' : 'finished',
        receivedAmountCrypto: actuallyPaidStr,
        receivedAmountCents: creditCents,
        overpaidAmountCrypto: overpaidCrypto,
        providerTransactionHash: providerTxHash,
        credited: !ledgerRes.duplicate,
        creditedLedgerTxId: ledgerRes.transactionId,
        flagged: isOverpaid,
        flagReason: isOverpaid
          ? `OVERPAID: Excess ${overpaidCrypto} ${p.expectedCurrency.toUpperCase()} awaiting finance review.`
          : null,
        ipnEventsCount: p.ipnEventsCount + 1,
        lastWebhookAt: nowIso,
        confirmedAt: nowIso,
        updatedAt: nowIso,
      };
      tx.set(ref, credited);

      createNotificationInTx(
        tx,
        {
          uid: p.uid,
          category: 'deposit',
          title: 'Deposit confirmed & credited',
          message: isOverpaid
            ? `$${centsToDollars(creditCents).toFixed(2)} credited. An overpayment of ${overpaidCrypto} ${p.expectedCurrency.toUpperCase()} was flagged for finance reconciliation.`
            : `$${centsToDollars(creditCents).toFixed(2)} has been verified and added to your Funded Balance. Activate your account to invest $20.`,
          severity: 'success',
          metadata: { paymentId: p.paymentId, txId: ledgerRes.transactionId },
        },
        nowIso
      );

      return {
        outcome: ledgerRes.duplicate ? ('duplicate' as const) : ('processed' as const),
        payment: credited,
        message: isOverpaid ? 'Credited expected amount; overpayment flagged' : 'Deposit credited',
      };
    }

    // Non-final status updates (waiting, confirming, confirmed, sending, partially_paid, failed, expired)
    const shouldFlag = authoritativeStatus === 'partially_paid';
    const updated: PaymentDoc = {
      ...p,
      paymentStatus: authoritativeStatus,
      receivedAmountCrypto: actuallyPaidStr !== '0' ? actuallyPaidStr : p.receivedAmountCrypto,
      providerTransactionHash: providerTxHash,
      flagged: shouldFlag || p.flagged,
      flagReason: shouldFlag
        ? `PARTIALLY_PAID: Received ${actuallyPaidStr} of ${p.expectedAmountCrypto} ${p.expectedCurrency.toUpperCase()}`
        : p.flagReason,
      ipnEventsCount: p.ipnEventsCount + 1,
      lastWebhookAt: nowIso,
      updatedAt: nowIso,
    };
    tx.set(ref, updated);

    if (authoritativeStatus === 'failed' || authoritativeStatus === 'expired') {
      createNotificationInTx(
        tx,
        {
          uid: p.uid,
          category: 'deposit',
          title: `Deposit ${authoritativeStatus}`,
          message: `Deposit ${p.paymentId} is now ${authoritativeStatus}. No funds were credited.`,
          severity: 'error',
          metadata: { paymentId: p.paymentId },
        },
        nowIso
      );
    } else if (authoritativeStatus === 'confirming' || authoritativeStatus === 'confirmed') {
      createNotificationInTx(
        tx,
        {
          uid: p.uid,
          category: 'deposit',
          title: 'Deposit confirming on-chain',
          message: `We detected your transfer for deposit ${p.paymentId}. Balance will credit once NOWPayments confirms final settlement.`,
          severity: 'info',
          metadata: { paymentId: p.paymentId },
        },
        nowIso
      );
    } else if (authoritativeStatus === 'partially_paid') {
      createNotificationInTx(
        tx,
        {
          uid: p.uid,
          category: 'deposit',
          title: 'Partial deposit detected',
          message: `Deposit ${p.paymentId} received ${actuallyPaidStr} of ${p.expectedAmountCrypto} ${p.expectedCurrency.toUpperCase()}. Held for review.`,
          severity: 'warning',
          metadata: { paymentId: p.paymentId },
        },
        nowIso
      );
    }

    return {
      outcome: shouldFlag ? ('flagged' as const) : ('processed' as const),
      payment: updated,
      message: `Status updated to ${authoritativeStatus}`,
    };
  });

  await logEvent(true, txResult.outcome, txResult.message);
  if (authoritativeStatus === 'refunded' && txResult.outcome === 'processed' && txResult.payment) {
    await syncCommunitiesForReferredUser(db, txResult.payment.uid);
  }
  return {
    httpStatus: 200,
    outcome: txResult.outcome,
    message: txResult.message,
    payment: txResult.payment,
  };
}

/**
 * Reconciles a single deposit payment directly against the NOWPayments API.
 */
export async function reconcileSinglePayment(
  db: DbAdapter,
  npClient: NowPaymentsClient,
  ipnSecret: string,
  paymentId: string
): Promise<PaymentDoc> {
  const payment = await db.getDoc<PaymentDoc>('payments', paymentId);
  if (!payment) throw new Error('PAYMENT_NOT_FOUND');

  const live = await npClient.getPaymentStatus(payment.providerPaymentId);
  const { computeNowPaymentsSignature } = await import('../lib/crypto');
  const syntheticPayload: Record<string, unknown> = {
    payment_id: live.payment_id,
    payment_status: live.payment_status,
    pay_currency: live.pay_currency,
    order_id: live.order_id,
    actually_paid: live.actually_paid ?? 0,
    payin_hash: live.payin_hash ?? '',
  };
  const internalSig = computeNowPaymentsSignature(syntheticPayload, ipnSecret);
  const res = await processNowPaymentsDepositWebhook(
    db,
    npClient,
    ipnSecret,
    syntheticPayload,
    internalSig,
    { verifyWithProviderApi: false }
  );
  if (!res.payment) throw new Error(res.message);
  return res.payment;
}
