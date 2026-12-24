import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowDownLeft,
  ArrowRightLeft,
  Award,
  Check,
  Copy,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  apiRequest,
  formatDate,
  formatUsd,
  newIdempotencyKey,
  shortHash,
} from '../lib/api';
import type { CurrencyConfig, PaymentRecord, WalletData } from '../types';
import {
  AlertBanner,
  EmptyState,
  GlassButton,
  GlassCard,
  GlassInput,
  GlassPicker,
  LoadingSpinner,
  StatCard,
  StatusBadge,
} from '../components/ui/Glass';

export function WalletPage() {
  const { emailVerified, profile, refreshProfile } = useAuth();
  const [wallet, setWallet] = useState<WalletData | null>(null);
  const [currencies, setCurrencies] = useState<CurrencyConfig[]>([]);
  const [providerConfigured, setProviderConfigured] = useState(false);
  const [deposits, setDeposits] = useState<PaymentRecord[]>([]);
  const [totalReferrals, setTotalReferrals] = useState(0);
  const [loading, setLoading] = useState(true);

  const [selectedCode, setSelectedCode] = useState('');
  const [amountUsd, setAmountUsd] = useState('20');
  const [estimate, setEstimate] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [activating, setActivating] = useState(false);
  const [transferUid, setTransferUid] = useState('');
  const [transferTo, setTransferTo] = useState('');
  const [transferAmount, setTransferAmount] = useState('20');
  const [transferring, setTransferring] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [activePayment, setActivePayment] = useState<PaymentRecord | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [copiedAmount, setCopiedAmount] = useState(false);
  const [copiedEstimate, setCopiedEstimate] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [w, c, d, refs] = await Promise.all([
        apiRequest<{ wallet: WalletData }>('/wallet'),
        apiRequest<{
          currencies: CurrencyConfig[];
          providerConfigured?: boolean;
        }>('/payments/currencies'),
        apiRequest<{ items: PaymentRecord[] }>('/payments/deposits'),
        apiRequest<{ totalReferrals: number }>('/referrals/summary'),
      ]);
      setWallet(w.wallet);
      setProviderConfigured(Boolean(c.providerConfigured));
      setTotalReferrals(refs.totalReferrals);
      const depCurrencies = c.currencies.filter((x) => x.depositEnabled);
      setCurrencies(depCurrencies);
      if (!selectedCode && depCurrencies.length > 0) {
        setSelectedCode(depCurrencies[0].code);
      }
      setDeposits(d.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load wallet.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (activePayment?.payAddress) {
      QRCode.toDataURL(activePayment.payAddress, { width: 200, margin: 1 })
        .then(setQrUrl)
        .catch(() => setQrUrl(null));
    } else {
      setQrUrl(null);
    }
  }, [activePayment?.payAddress]);

  const currentCurrency = currencies.find((c) => c.code === selectedCode) ?? null;
  const depositAmount = Number(amountUsd);
  const canDeposit =
    emailVerified &&
    providerConfigured &&
    Boolean(currentCurrency) &&
    Number.isFinite(depositAmount) &&
    depositAmount >= 20 &&
    depositAmount % 20 === 0 &&
    (currentCurrency
      ? depositAmount <= currentCurrency.maxDepositUsdCents / 100
      : true);

  const fetchEstimate = async () => {
    if (!providerConfigured || !currentCurrency || !canDeposit) return;
    try {
      const res = await apiRequest<{ estimate: { estimated_amount: number } }>(
        '/payments/estimate',
        {
          method: 'POST',
          body: { amountUsd: depositAmount, currency: currentCurrency.code },
        }
      );
      setEstimate(res.estimate.estimated_amount);
    } catch {
      setEstimate(null);
    }
  };

  useEffect(() => {
    if (!providerConfigured || !canDeposit) {
      setEstimate(null);
      return;
    }
    const t = setTimeout(fetchEstimate, 450);
    return () => clearTimeout(t);
  }, [amountUsd, selectedCode, providerConfigured, canDeposit]);

  const createDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentCurrency || !canDeposit) return;
    setError(null);
    setNotice(null);
    setCreating(true);
    try {
      const res = await apiRequest<{ payment: PaymentRecord }>('/payments/deposits', {
        method: 'POST',
        idempotencyKey: newIdempotencyKey(),
        body: {
          amountUsd: depositAmount,
          currency: currentCurrency.code,
          network: currentCurrency.network,
        },
      });
      setActivePayment(res.payment);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create deposit.');
    } finally {
      setCreating(false);
    }
  };

  const activate = async () => {
    setNotice(null);
    setActivating(true);
    try {
      await apiRequest('/auth/activate-account', { method: 'POST' });
      await loadAll();
      await refreshProfile();
      setNotice({ tone: 'success', text: 'Account activated. $20 applied to your Total Invested Amount.' });
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'Activation failed.' });
    } finally {
      setActivating(false);
    }
  };

  const sendTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setTransferring(true);
    try {
      const res = await apiRequest<{ transfer: { amountCents: number } }>('/transfers', {
        method: 'POST',
        idempotencyKey: newIdempotencyKey(),
        body: {
          recipientUid: transferUid.trim() || undefined,
          recipientUsername: transferUid.trim() ? undefined : transferTo.trim(),
          amountUsd: Number(transferAmount),
        },
      });
      setTransferUid('');
      setTransferTo('');
      await loadAll();
      setNotice({
        tone: 'success',
        text: `Transferred ${formatUsd(res.transfer.amountCents)} from your Funded Balance.`,
      });
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'Transfer failed.' });
    } finally {
      setTransferring(false);
    }
  };

  const copyValue = async (value: string, setFlag: (v: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(value);
      setFlag(true);
      setTimeout(() => setFlag(false), 2000);
    } catch {
      // Clipboard unavailable in insecure context
    }
  };

  const syncPayment = async (paymentId: string) => {
    setSyncingId(paymentId);
    setError(null);
    try {
      const res = await apiRequest<{ payment: PaymentRecord }>(
        `/payments/deposits/${encodeURIComponent(paymentId)}/sync`,
        { method: 'POST' }
      );
      if (activePayment?.paymentId === paymentId) {
        setActivePayment(res.payment);
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setSyncingId(null);
    }
  };

  if (loading) return <LoadingSpinner label="Loading authoritative wallet ledger." />;

  const isActive = profile?.accountStatus === 'active';
  const fundedCents = wallet?.fundedBalanceCents ?? 0;
  const canActivate = !isActive && emailVerified && fundedCents >= 2000;

  return (
    <div className="space-y-6">
      {notice && (
        <AlertBanner tone={notice.tone} title={notice.tone === 'success' ? 'Updated' : 'Error'} message={notice.text} />
      )}
      {!emailVerified && (
        <AlertBanner
          tone="warning"
          title="Verify your email first"
          message="Verify your email address before creating crypto deposit addresses."
        />
      )}

      {error && <AlertBanner tone="error" title="Wallet error" message={error} />}

      {/* Funded Balance — Activation & Internal Transfer */}
      <GlassCard strong className="p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">Funded Balance</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Deposits land here first. Activate your account with $20; any extra stays here for internal transfer.
            </p>
          </div>
          <StatusBadge status={isActive ? 'active' : 'inactive'} />
        </div>
        <div className="text-3xl font-extrabold tracking-tight tabular-nums text-burgundy dark:text-dusty-rose">
          {formatUsd(fundedCents)}
        </div>

        {!isActive && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <GlassButton onClick={activate} loading={activating} disabled={!canActivate}>
              Activate Account ($20)
            </GlassButton>
            {!canActivate && (
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Deposit at least $20 to enable activation.
              </span>
            )}
          </div>
        )}

        {isActive && fundedCents >= 100 && (
          <form onSubmit={sendTransfer} className="space-y-3 pt-2 border-t border-white/10">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <ArrowRightLeft className="h-4 w-4 text-gold" />
              Internal Transfer (from $20)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Send $20 or more from your Funded Balance to another inactive user so they can activate their account. Only $20 is used for their activation; any excess stays in their Funded Balance.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <GlassInput
                label="Recipient UID (exact target, optional)"
                value={transferUid}
                onChange={(e) => setTransferUid(e.target.value.trim())}
                disabled={Boolean(transferTo.trim())}
                placeholder="Paste UID, or use username"
              />
              <GlassInput
                label="Recipient username"
                required={!transferUid.trim()}
                value={transferTo}
                onChange={(e) => setTransferTo(e.target.value.toLowerCase())}
                disabled={Boolean(transferUid.trim())}
                placeholder="username"
              />
              <GlassInput
                label="Amount (USD, multiples of $20)"
                type="number"
                min={20}
                step={20}
                required
                value={transferAmount}
                onChange={(e) => setTransferAmount(e.target.value)}
                hint="$20, $40, $60, …"
              />
            </div>
            <GlassButton
              type="submit"
              loading={transferring}
              disabled={
                (!transferUid.trim() && !transferTo.trim()) ||
                !Number.isFinite(Number(transferAmount)) ||
                Number(transferAmount) < 20 ||
                Number(transferAmount) % 20 !== 0 ||
                Number(transferAmount) * 100 > fundedCents
              }
            >
              Transfer funded balance
            </GlassButton>
          </form>
        )}
      </GlassCard>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        <StatCard
          label="Available Balance"
          value={formatUsd(wallet?.availableBalanceCents)}
          sublabel="Withdrawable amount"
          icon={<Wallet className="h-4 w-4" />}
          accent="emerald"
        />
        <StatCard
          label="Pending Withdrawal"
          value={formatUsd(wallet?.reservedBalanceCents)}
          sublabel="Held until payout completes"
          icon={<ShieldCheck className="h-4 w-4" />}
          accent="amber"
        />
        <StatCard
          label="Pending Rewards"
          value={formatUsd(wallet?.pendingRewardsCents)}
          sublabel="Holding period from verified sales to autopool income"
          icon={<ArrowDownLeft className="h-4 w-4" />}
          accent="indigo"
        />
        <StatCard
          label="Total Invested Amount"
          value={formatUsd(wallet?.totalInvestedCents)}
          sublabel="One-time $20 account activation"
          icon={<ArrowDownLeft className="h-4 w-4" />}
          accent="sky"
        />
        <StatCard
          label="Total Deposited"
          value={formatUsd(wallet?.totalDepositsCents)}
          sublabel="Verified deposits"
          icon={<ArrowDownLeft className="h-4 w-4" />}
          accent="dustyRose"
        />
        <StatCard
          label="Total Income Earned"
          value={formatUsd(wallet?.totalRewardsEarnedCents)}
          sublabel="Total earned in the system so far"
          icon={<Award className="h-4 w-4" />}
          accent="emerald"
        />
        <StatCard
          label="Points Earned"
          value={String(totalReferrals * 10)}
          sublabel="10 points per referral"
          icon={<Sparkles className="h-4 w-4" />}
          accent="gold"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Create Deposit Form */}
        <GlassCard className="p-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold">Deposit Cryptocurrency</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Choose a coin and network, enter an amount of $20 or more, and generate your deposit address.
            </p>
          </div>
          <form onSubmit={createDeposit} className="space-y-4">
            <GlassPicker
              label="Currency & Network"
              value={selectedCode}
              onChange={setSelectedCode}
              options={currencies.map((c) => ({
                value: c.code,
                label: `${c.name} - ${c.networkLabel}`,
              }))}
            />
            <GlassInput
              label="Deposit Amount (USD)"
              type="number"
              min={20}
              max={currentCurrency ? currentCurrency.maxDepositUsdCents / 100 : undefined}
              step={20}
              required
              value={amountUsd}
              onChange={(e) => setAmountUsd(e.target.value)}
              hint="Multiples of $20 only ($20, $40, $60, …)."
            />
            {estimate !== null && currentCurrency && (
              <div className="glass-panel-subtle rounded-xl p-3 flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-500 dark:text-slate-400">Estimated crypto amount</span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono font-semibold text-burgundy dark:text-gold">
                    {estimate} {currentCurrency.code.toUpperCase()}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyValue(String(estimate), setCopiedEstimate)}
                    aria-label="Copy estimated crypto amount"
                    title="Copy amount"
                    className="h-7 w-7 rounded-lg flex items-center justify-center hover:bg-gold/15 text-burgundy dark:text-gold transition cursor-pointer"
                  >
                    {copiedEstimate ? (
                      <Check className="h-3.5 w-3.5 text-emerald-teal" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            )}
            {!providerConfigured && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Deposits are currently unavailable while payment provider setup is pending.
              </p>
            )}
            <GlassButton
              type="submit"
              loading={creating}
              disabled={!canDeposit}
              className="w-full"
              size="lg"
            >
              Generate deposit instructions
            </GlassButton>
          </form>
        </GlassCard>

        {/* Active Payment Instructions */}
        <GlassCard strong className="p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">Payment Instructions</h2>
            {activePayment && <StatusBadge status={activePayment.paymentStatus} />}
          </div>
          {!activePayment ? (
            <EmptyState
              icon={<Wallet className="h-5 w-5" />}
              title="No active deposit selected"
              description="Generate a deposit request on the left or click any row in your deposit history to inspect payment details."
            />
          ) : (
            <div className="space-y-4 text-xs">
              <div className="flex flex-col sm:flex-row items-center gap-4">
                {qrUrl && (
                  <img
                    src={qrUrl}
                    alt="Deposit QR code"
                    className="h-36 w-36 rounded-xl bg-white p-2 border border-white/40 shadow"
                  />
                )}
                <div className="space-y-2 flex-1 w-full">
                  <div>
                    <div className="text-slate-400">Send exact amount</div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-lg font-bold font-mono">
                        {activePayment.expectedAmountCrypto}{' '}
                        {activePayment.expectedCurrency.toUpperCase()}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyValue(String(activePayment.expectedAmountCrypto), setCopiedAmount)}
                        aria-label="Copy exact coin amount"
                        title="Copy exact coin amount"
                        className="h-7 w-7 rounded-lg flex items-center justify-center hover:bg-gold/15 text-burgundy dark:text-gold transition cursor-pointer"
                      >
                        {copiedAmount ? (
                          <Check className="h-3.5 w-3.5 text-emerald-teal" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">Network</div>
                    <div className="font-semibold">{activePayment.network}</div>
                  </div>
                  <div>
                    <div className="text-slate-400">Provider Payment ID</div>
                    <div className="font-mono">{activePayment.providerPaymentId}</div>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-slate-400">Deposit Address</div>
                <div className="flex gap-2">
                  <input
                    readOnly
                    value={activePayment.payAddress}
                    className="glass-input flex-1 rounded-xl px-3 py-2 font-mono text-xs"
                  />
                  <GlassButton
                    size="sm"
                    variant="secondary"
                    onClick={() => copyValue(activePayment.payAddress, setCopiedAddr)}
                  >
                    {copiedAddr ? <Check className="h-4 w-4 text-emerald-teal" /> : <Copy className="h-4 w-4" />}
                  </GlassButton>
                </div>
              </div>

              {activePayment.payinExtraId && (
                <div className="glass-panel-subtle rounded-xl p-3">
                  <div className="text-slate-400">Required Memo / Destination Tag</div>
                  <div className="font-mono font-semibold mt-0.5">{activePayment.payinExtraId}</div>
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <span className="text-slate-500">
                  Expires: {formatDate(activePayment.expiresAt)}
                </span>
                <GlassButton
                  size="sm"
                  variant="secondary"
                  loading={syncingId === activePayment.paymentId}
                  onClick={() => syncPayment(activePayment.paymentId)}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Verify status
                </GlassButton>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Send the exact amount on the selected network. Your Funded Balance updates once the payment is confirmed.
              </p>
            </div>
          )}
        </GlassCard>
      </div>

      {/* Deposit History */}
      <GlassCard className="p-6 space-y-4">
        <h2 className="text-base font-semibold">Deposit History</h2>
        {deposits.length === 0 ? (
          <EmptyState
            icon={<ArrowDownLeft className="h-5 w-5" />}
            title="No deposits yet"
            description="Your crypto deposit requests and their statuses will appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/10 dark:border-white/10 text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Payment ID</th>
                  <th className="py-2.5 pr-4 font-medium">USD</th>
                  <th className="py-2.5 pr-4 font-medium">Crypto / Network</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 pr-4 font-medium">Tx Hash</th>
                  <th className="py-2.5 pr-4 font-medium">Created</th>
                  <th className="py-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/5 dark:divide-white/5">
                {deposits.map((p) => (
                  <tr key={p.paymentId} className="hover:bg-white/5">
                    <td className="py-3 pr-4 font-mono">{shortHash(p.paymentId, 8, 4)}</td>
                    <td className="py-3 pr-4 font-mono font-semibold">
                      {formatUsd(p.requestedAmountCents)}
                    </td>
                    <td className="py-3 pr-4 font-mono uppercase">
                      {p.expectedAmountCrypto} {p.expectedCurrency} ({p.network})
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge status={p.paymentStatus} />
                    </td>
                    <td className="py-3 pr-4 font-mono text-slate-500">
                      {shortHash(p.providerTransactionHash)}
                    </td>
                    <td className="py-3 pr-4 text-slate-500 whitespace-nowrap">
                      {formatDate(p.createdAt)}
                    </td>
                    <td className="py-3 text-right space-x-2">
                      <GlassButton
                        size="sm"
                        variant="ghost"
                        onClick={() => setActivePayment(p)}
                      >
                        Inspect
                      </GlassButton>
                      <GlassButton
                        size="sm"
                        variant="secondary"
                        loading={syncingId === p.paymentId}
                        onClick={() => syncPayment(p.paymentId)}
                      >
                        Sync
                      </GlassButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>
    </div>
  );
}
