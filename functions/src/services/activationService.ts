import { generateId, makeIdempotencyKey } from '../lib/crypto';
import { PROMO_TIERS, POINTS_PER_REFERRAL } from '../config/promoTiers';
import type {
  LedgerDoc,
  LedgerJournalDoc,
  ReferralDoc,
  UserDoc,
  WalletDoc,
} from '../types/domain';
import { createNotificationInTx } from './notificationService';
import { createEmptyWallet, postLedgerTransactionInTx } from './ledgerService';
import { resolveUserByTarget } from './userLookup';
import type { DbAdapter } from './firestoreAdapter';

export const ACTIVATION_COST_CENTS = 2000; // $20 one-time account activation
export const MIN_FUNDED_TRANSFER_CENTS = 2000; // Internal transfers start at $20 (no upper cap)

export interface ActivationResult {
  activated: boolean;
  accountStatus: UserDoc['accountStatus'];
  investedCents: number;
  fundedBalanceCents: number;
  transactionId?: string;
}

/**
 * Activates an account by consuming exactly $20 from the member's funded balance.
 * Idempotent, atomic, and recorded as an immutable double-entry journal:
 *   debit  FUNDED_BALANCE:<uid>   $20
 *   credit USER_INVESTED:<uid>    $20
 */
export async function activateAccount(
  db: DbAdapter,
  user: UserDoc,
  nowIso = new Date().toISOString()
): Promise<ActivationResult> {
  if (user.accountStatus === 'active') {
    const wallet = (await db.getDoc<WalletDoc>('wallets', user.uid)) ?? createEmptyWallet(user.uid, nowIso);
    return {
      activated: false,
      accountStatus: 'active',
      investedCents: wallet.totalInvestedCents ?? 0,
      fundedBalanceCents: wallet.fundedBalanceCents ?? 0,
    };
  }
  if (user.accountStatus === 'suspended' || user.accountStatus === 'restricted') {
    throw new Error('ACCOUNT_NOT_ELIGIBLE_FOR_FINANCE');
  }
  if (!user.emailVerified) {
    throw new Error('EMAIL_VERIFICATION_REQUIRED');
  }

  const result = await db.runTransaction(async (tx) => {
    const userRef = { collection: 'users', id: user.uid };
    const userSnap = await tx.get<UserDoc>(userRef);
    const currentUser = userSnap.exists && userSnap.data() ? userSnap.data()! : user;
    if (currentUser.accountStatus === 'active') {
      const wSnap = await tx.get<WalletDoc>({ collection: 'wallets', id: user.uid });
      const w = wSnap.exists && wSnap.data() ? wSnap.data()! : createEmptyWallet(user.uid, nowIso);
      return { alreadyActive: true, wallet: w };
    }
    if (currentUser.accountStatus === 'suspended' || currentUser.accountStatus === 'restricted') {
      throw new Error('ACCOUNT_NOT_ELIGIBLE_FOR_FINANCE');
    }

    const walletSnap = await tx.get<WalletDoc>({ collection: 'wallets', id: user.uid });
    const currentWallet = walletSnap.exists && walletSnap.data()
      ? walletSnap.data()!
      : createEmptyWallet(user.uid, nowIso);
    if ((currentWallet.fundedBalanceCents ?? 0) < ACTIVATION_COST_CENTS) {
      throw new Error('INSUFFICIENT_FUNDED_BALANCE');
    }

    // All reads must happen before any writes inside a Firestore transaction.
    const refs = await tx.query<ReferralDoc>('referrals', {
      filters: [{ field: 'referredUserId', op: '==', value: user.uid }],
      limit: 1,
    });
    const ref = refs[0]?.data;

    // Compute sponsor's live promo tier progress (all reads before writes).
    let sponsor: UserDoc | null = null;
    let sponsorRef: { collection: 'users'; id: string } | null = null;
    let newlyUnlockedTiers: typeof PROMO_TIERS = [];
    let sponsorPoints = 0;
    if (ref) {
      sponsorRef = { collection: 'users', id: ref.sponsorId };
      const sponsorSnap = await tx.get<UserDoc>(sponsorRef);
      sponsor = sponsorSnap.exists && sponsorSnap.data() ? sponsorSnap.data()! : null;
      const sponsorRefs = await tx.query<ReferralDoc>('referrals', {
        filters: [{ field: 'sponsorId', op: '==', value: ref.sponsorId }],
      });
      const referredSnaps = await Promise.all(
        sponsorRefs.map((r) => tx.get<UserDoc>({ collection: 'users', id: r.data.referredUserId }))
      );
      const activeReferred = referredSnaps.filter(
        (s, i) =>
          (s.exists && s.data()?.accountStatus === 'active') ||
          sponsorRefs[i].data.referredUserId === user.uid
      ).length;
      sponsorPoints = activeReferred * POINTS_PER_REFERRAL;
      const alreadyUnlocked = new Set(sponsor?.promoTierUnlocks ?? []);
      newlyUnlockedTiers = PROMO_TIERS.filter(
        (t) => sponsorPoints >= t.targetPoints && !alreadyUnlocked.has(t.tier)
      );
    }

    const post = await postLedgerTransactionInTx(tx, {
      uid: user.uid,
      transactionType: 'account_activation',
      amountCents: ACTIVATION_COST_CENTS,
      currency: 'USD',
      direction: 'debit',
      sourceReference: user.uid,
      idempotencyKey: makeIdempotencyKey('activate_account', user.uid),
      description: 'One-time account activation ($20)',
      lines: [
        { accountCode: `FUNDED_BALANCE:${user.uid}`, direction: 'debit', amountCents: ACTIVATION_COST_CENTS },
        { accountCode: `USER_INVESTED:${user.uid}`, direction: 'credit', amountCents: ACTIVATION_COST_CENTS },
      ],
      walletDelta: {
        fundedDeltaCents: -ACTIVATION_COST_CENTS,
        totalInvestedDeltaCents: ACTIVATION_COST_CENTS,
      },
      nowIso,
    });

    tx.set(userRef, {
      ...currentUser,
      accountStatus: 'active',
      activatedAt: nowIso,
      updatedAt: nowIso,
    });
    createNotificationInTx(
      tx,
      {
        uid: user.uid,
        category: 'system',
        title: 'Account activated',
        message: 'Your account is now active. $20 has been applied to your Total Invested Amount.',
        severity: 'success',
        metadata: { transactionId: post.transactionId },
      },
      nowIso
    );

    // Award sponsor points and any newly reached promo incentives.
    if (ref) {
      createNotificationInTx(
        tx,
        {
          uid: ref.sponsorId,
          category: 'reward',
          title: 'Referral activated — +10 points',
          message: `@${currentUser.username} activated their account. You earned 10 referral points.`,
          severity: 'success',
          metadata: { referralId: ref.referralId, points: POINTS_PER_REFERRAL },
        },
        nowIso
      );
      if (sponsor && sponsorRef && newlyUnlockedTiers.length > 0) {
        tx.set(sponsorRef, {
          ...sponsor,
          promoTierUnlocks: [
            ...(sponsor.promoTierUnlocks ?? []),
            ...newlyUnlockedTiers.map((t) => t.tier),
          ],
          updatedAt: nowIso,
        });
        for (const tier of newlyUnlockedTiers) {
          createNotificationInTx(
            tx,
            {
              uid: sponsor.uid,
              category: 'reward',
              title: `Promo package unlocked — ${tier.title}`,
              message: `You reached ${tier.targetPoints.toLocaleString()} points and unlocked ${tier.reward}!`,
              severity: 'success',
              metadata: { tier: tier.tier, targetPoints: tier.targetPoints },
            },
            nowIso
          );
        }
      }
    }

    return { alreadyActive: false, wallet: post.wallet, transactionId: post.transactionId };
  });

  return {
    activated: !result.alreadyActive,
    accountStatus: 'active',
    investedCents: result.wallet.totalInvestedCents ?? 0,
    fundedBalanceCents: result.wallet.fundedBalanceCents ?? 0,
    transactionId: result.transactionId,
  };
}

export interface FundedTransferResult {
  transferId: string;
  amountCents: number;
  senderFundedBalanceCents: number;
  recipientFundedBalanceCents: number;
}

/**
 * Internal transfer of $20 or more from sender's funded balance to another inactive
 * member's funded balance. Both wallets are updated atomically with an immutable
 * balanced double-entry journal and idempotency protection.
 */
export async function transferFundedBalance(
  db: DbAdapter,
  input: {
    sender: UserDoc;
    recipientUid?: string;
    recipientUsername?: string;
    amountCents: number;
    idempotencyKey: string;
    nowIso?: string;
  }
): Promise<FundedTransferResult> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const amountCents = Math.trunc(input.amountCents);
  if (
    !Number.isInteger(amountCents) ||
    amountCents < MIN_FUNDED_TRANSFER_CENTS ||
    amountCents % ACTIVATION_COST_CENTS !== 0
  ) {
    throw new Error('INVALID_FUNDED_TRANSFER_AMOUNT');
  }
  const recipient = await resolveUserByTarget(db, {
    uid: input.recipientUid,
    username: input.recipientUsername,
  });
  if (recipient.uid === input.sender.uid) {
    throw new Error('RECIPIENT_NOT_FOUND');
  }
  if (recipient.accountStatus === 'active') {
    throw new Error('RECIPIENT_ALREADY_ACTIVE');
  }
  if (recipient.accountStatus === 'suspended' || recipient.accountStatus === 'restricted') {
    throw new Error('RECIPIENT_NOT_ELIGIBLE');
  }

  const idemId = makeIdempotencyKey('funded_transfer', input.idempotencyKey);
  return db.runTransaction(async (tx) => {
    const idemRef = { collection: 'idempotencyKeys', id: idemId };
    const idemSnap = await tx.get<{ result: FundedTransferResult }>(idemRef);
    if (idemSnap.exists && idemSnap.data()) {
      return idemSnap.data()!.result;
    }

    const senderRef = { collection: 'wallets', id: input.sender.uid };
    const recipientRef = { collection: 'wallets', id: recipient.uid };
    const [senderSnap, recipientSnap] = await Promise.all([
      tx.get<WalletDoc>(senderRef),
      tx.get<WalletDoc>(recipientRef),
    ]);
    const senderWallet = senderSnap.exists && senderSnap.data()
      ? senderSnap.data()!
      : createEmptyWallet(input.sender.uid, nowIso);
    const recipientWallet = recipientSnap.exists && recipientSnap.data()
      ? recipientSnap.data()!
      : createEmptyWallet(recipient.uid, nowIso);

    if ((senderWallet.fundedBalanceCents ?? 0) < amountCents) {
      throw new Error('INSUFFICIENT_FUNDED_BALANCE');
    }

    const nextSenderFunded = senderWallet.fundedBalanceCents - amountCents;
    const nextRecipientFunded = (recipientWallet.fundedBalanceCents ?? 0) + amountCents;
    const transactionId = generateId('tx');
    const journalId = generateId('jrn');
    const lines = [
      { accountCode: `FUNDED_BALANCE:${input.sender.uid}`, direction: 'debit' as const, amountCents },
      { accountCode: `FUNDED_BALANCE:${recipient.uid}`, direction: 'credit' as const, amountCents },
    ];

    const senderLedger: LedgerDoc = {
      transactionId,
      journalId,
      uid: input.sender.uid,
      transactionType: 'funded_transfer',
      amountCents,
      currency: 'USD',
      direction: 'debit',
      sourceReference: recipient.uid,
      reversesTransactionId: null,
      status: 'posted',
      idempotencyKey: input.idempotencyKey,
      balanceAfterCents: senderWallet.availableBalanceCents,
      reservedAfterCents: senderWallet.reservedBalanceCents,
      fundedAfterCents: nextSenderFunded,
      description: `Funded transfer to @${recipient.username}`,
      createdAt: nowIso,
    };
    const recipientLedger: LedgerDoc = {
      ...senderLedger,
      uid: recipient.uid,
      direction: 'credit',
      sourceReference: input.sender.uid,
      balanceAfterCents: recipientWallet.availableBalanceCents,
      reservedAfterCents: recipientWallet.reservedBalanceCents,
      fundedAfterCents: nextRecipientFunded,
      description: `Funded transfer from @${input.sender.username}`,
    };
    const journalDoc: LedgerJournalDoc = {
      journalId,
      transactionId,
      uid: input.sender.uid,
      transactionType: 'funded_transfer',
      currency: 'USD',
      lines,
      totalDebitCents: amountCents,
      totalCreditCents: amountCents,
      sourceReference: recipient.uid,
      idempotencyKey: input.idempotencyKey,
      createdAt: nowIso,
    };

    tx.set(senderRef, {
      ...senderWallet,
      fundedBalanceCents: nextSenderFunded,
      updatedAt: nowIso,
    });
    tx.set(recipientRef, {
      ...recipientWallet,
      fundedBalanceCents: nextRecipientFunded,
      updatedAt: nowIso,
    });
    tx.set({ collection: 'ledger', id: `${transactionId}_sender` }, senderLedger);
    tx.set({ collection: 'ledger', id: `${transactionId}_recipient` }, recipientLedger);
    tx.set({ collection: 'ledgerEntries', id: journalId }, journalDoc);
    tx.set(idemRef, { result: {
      transferId: transactionId,
      amountCents,
      senderFundedBalanceCents: nextSenderFunded,
      recipientFundedBalanceCents: nextRecipientFunded,
    }, createdAt: nowIso });

    createNotificationInTx(tx, {
      uid: recipient.uid,
      category: 'system',
      title: 'Funds received',
      message: `$${(amountCents / 100).toFixed(2)} was transferred to your Funded Balance by @${input.sender.username}. Activate your account when ready.`,
      severity: 'success',
      metadata: { transactionId },
    }, nowIso);

    return {
      transferId: transactionId,
      amountCents,
      senderFundedBalanceCents: nextSenderFunded,
      recipientFundedBalanceCents: nextRecipientFunded,
    };
  });
}
