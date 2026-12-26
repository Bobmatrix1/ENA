import React, { useEffect, useState } from 'react';
import { ArrowUpRight, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  apiRequest,
  formatDate,
  formatUsd,
  newIdempotencyKey,
  shortHash,
} from '../lib/api';
import type { CurrencyConfig, WalletData, WithdrawalRecord } from '../types';
import {
  AlertBanner,
  EmptyState,
  GlassButton,
  GlassCard,
  GlassInput,
  GlassPicker,
  LoadingSpinner,
  StatusBadge,
} from '../components/ui/Glass';

interface SavedAddress {
  id: string;
  label: string;
  currency: string;
  network: string;
  address: string;
  coolingOffUntil: string;
}

export function WithdrawalsPage() {
  const { financeEligible } = useAuth();
  const [wallet, setWallet] = useState<WalletData | null>(null);
  const [currencies, setCurrencies] = useState<CurrencyConfig[]>([]);
  const [coolingOffHours, setCoolingOffHours] = useState(24);
  const [windowOpen, setWindowOpen] = useState(true);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedCode, setSelectedCode] = useState('');
  const [amountUsd, setAmountUsd] = useState('');
  const [destinationAddress, setDestinationAddress] = useState('');
  const [extraId, setExtraId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [addrLabel, setAddrLabel] = useState('');
  const [addrValue, setAddrValue] = useState('');
  const [savingAddr, setSavingAddr] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [w, c, wd, ad] = await Promise.all([
        apiRequest<{ wallet: WalletData }>('/wallet'),
        apiRequest<{
          currencies: CurrencyConfig[];
          withdrawalCoolingOffHours: number;
          windowOpen?: boolean;
        }>('/payments/currencies'),
        apiRequest<{ items: WithdrawalRecord[] }>('/withdrawals'),
        apiRequest<{ items: SavedAddress[] }>('/withdrawals/addresses'),
      ]);
      setWallet(w.wallet);
      const wdCurr = c.currencies.filter((x) => x.withdrawalEnabled);
      setCurrencies(wdCurr);
      setCoolingOffHours(c.withdrawalCoolingOffHours);
      setWindowOpen(c.windowOpen !== false);
      if (!selectedCode && wdCurr.length > 0) setSelectedCode(wdCurr[0].code);
      setWithdrawals(wd.items);
      setAddresses(ad.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load withdrawals.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const curr = currencies.find((c) => c.code === selectedCode) ?? null;
  const amountCents = Math.round((Number(amountUsd) || 0) * 100);
  const feeCents = curr && amountCents > 0
    ? Math.floor((amountCents * curr.withdrawalFeeBps) / 10000) + curr.withdrawalFixedFeeCents
    : 0;
  const netCents = Math.max(0, amountCents - feeCents);

  const submitWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!curr) return;
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      await apiRequest('/withdrawals', {
        method: 'POST',
        idempotencyKey: newIdempotencyKey(),
        body: {
          amountUsd: Number(amountUsd),
          currency: curr.code,
          network: curr.network,
          destinationAddress: destinationAddress.trim(),
          destinationExtraId: extraId.trim() || undefined,
          confirmedByUser: confirmed,
        },
      });
      setSuccess("Your withdrawal request has been submitted. We'll let you know once it's processed.");
      setAmountUsd('');
      setConfirmed(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Withdrawal request failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const cancelWithdrawal = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/withdrawals/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel withdrawal.');
    }
  };

  const addAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!curr) return;
    setSavingAddr(true);
    setError(null);
    try {
      await apiRequest('/withdrawals/addresses', {
        method: 'POST',
        body: {
          label: addrLabel.trim(),
          currency: curr.code,
          network: curr.network,
          address: addrValue.trim(),
        },
      });
      setAddrLabel('');
      setAddrValue('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save address.');
    } finally {
      setSavingAddr(false);
    }
  };

  if (loading) return <LoadingSpinner label="Loading withdrawal engine…" />;

  return (
    <div className="space-y-6">
      {!financeEligible && (
        <AlertBanner
          tone="warning"
          title="Activate your account"
          message="Deposit at least $20 and activate your account on the Wallet page before submitting withdrawals."
        />
      )}
      <AlertBanner
        tone={windowOpen ? 'info' : 'warning'}
        title={windowOpen ? 'Withdrawals are open now' : 'Withdrawals are closed right now'}
        message={
          windowOpen
            ? 'Withdrawals are open every Sunday, Wednesday and Friday, from 8:00 AM to 6:00 PM. You can submit a withdrawal right now.'
            : 'Withdrawals are open every Sunday, Wednesday and Friday, from 8:00 AM to 6:00 PM. It is currently outside those hours — please come back on the next withdrawal day.'
        }
      />
      {error && <AlertBanner tone="error" title="Withdrawal error" message={error} />}
      {success && <AlertBanner tone="success" title="Withdrawal submitted" message={success} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <GlassCard className="lg:col-span-2 p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold">Request Withdrawal</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Available: <span className="font-mono font-semibold text-emerald-teal">{formatUsd(wallet?.availableBalanceCents)}</span>
                {' · '}Reserved: <span className="font-mono">{formatUsd(wallet?.reservedBalanceCents)}</span>
              </p>
            </div>
          </div>

          <form onSubmit={submitWithdrawal} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <GlassPicker
                label="Cryptocurrency & Network"
                value={selectedCode}
                onChange={setSelectedCode}
                options={currencies.map((c) => ({
                  value: c.code,
                  label: `${c.name} - ${c.networkLabel}`,
                }))}
              />
              <GlassInput
                label="Withdrawal Amount (USD)"
                type="number"
                step="0.01"
                required
                min={curr ? Math.max(10, curr.minWithdrawalUsdCents / 100) : 10}
                max={5000}
                value={amountUsd}
                onChange={(e) => setAmountUsd(e.target.value)}
                hint="Minimum $10. Maximum $5000."
              />
            </div>

            <GlassInput
              label={`Destination ${curr?.network ?? ''} Wallet Address`}
              required
              value={destinationAddress}
              onChange={(e) => setDestinationAddress(e.target.value)}
              placeholder="Paste exact destination wallet address"
              className="font-mono text-xs"
            />

            {curr?.requiresExtraId && (
              <GlassInput
                label="Memo / Destination Tag"
                value={extraId}
                onChange={(e) => setExtraId(e.target.value)}
                className="font-mono text-xs"
              />
            )}

            {amountCents > 0 && curr && (
              <div className="glass-panel-subtle rounded-xl p-4 space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-400">Requested gross amount</span>
                  <span className="font-mono">{formatUsd(amountCents)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">
                    Processing fee ({(curr.withdrawalFeeBps / 100).toFixed(2)}%{curr.withdrawalFixedFeeCents > 0 ? ` + ${formatUsd(curr.withdrawalFixedFeeCents)}` : ''})
                  </span>
                  <span className="font-mono text-amber-500">-{formatUsd(feeCents)}</span>
                </div>
                <div className="flex justify-between border-t border-white/10 pt-1.5 font-semibold">
                  <span>Estimated net payout</span>
                  <span className="font-mono text-emerald-teal">{formatUsd(netCents)}</span>
                </div>
              </div>
            )}

            <label className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="mt-0.5 accent-burgundy"
              />
              <span>
                I confirm the destination wallet address matches the <strong>{curr?.network}</strong>{' '}
                network. Transfers sent to an incompatible network cannot be recovered.
              </span>
            </label>

            <GlassButton
              type="submit"
              loading={submitting}
              disabled={
                !financeEligible ||
                !confirmed ||
                !windowOpen ||
                !Number.isFinite(Number(amountUsd)) ||
                Number(amountUsd) < 10 ||
                Number(amountUsd) > 5000
              }
              className="w-full"
              size="lg"
            >
              <ArrowUpRight className="h-4 w-4" />
              Reserve funds &amp; submit withdrawal
            </GlassButton>
          </form>
        </GlassCard>

        {/* Saved Addresses */}
        <GlassCard className="p-6 space-y-4">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-amber-500" />
            <h3 className="text-base font-semibold">Saved Addresses</h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            New addresses can be used after a {coolingOffHours}-hour safety wait to protect your funds.
          </p>

          <form onSubmit={addAddress} className="space-y-2.5">
            <GlassInput
              placeholder="Label (e.g. My main wallet)"
              required
              value={addrLabel}
              onChange={(e) => setAddrLabel(e.target.value)}
            />
            <GlassInput
              placeholder={`Address (${curr?.network ?? ''})`}
              required
              value={addrValue}
              onChange={(e) => setAddrValue(e.target.value)}
              className="font-mono text-xs"
            />
            <GlassButton type="submit" size="sm" variant="secondary" loading={savingAddr} className="w-full">
              <Plus className="h-3.5 w-3.5" />
              Save address for {curr?.code.toUpperCase()}
            </GlassButton>
          </form>

          <div className="space-y-2 pt-2">
            {addresses.map((a) => (
              <div key={a.id} className="glass-panel-subtle rounded-xl p-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{a.label}</span>
                  <button
                    onClick={async () => {
                      await apiRequest(`/withdrawals/addresses/${a.id}`, { method: 'DELETE' });
                      await loadAll();
                    }}
                    className="text-rose-400 hover:text-rose-300 cursor-pointer"
                    aria-label="Remove address"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="font-mono text-[11px] text-slate-400 truncate">{a.address}</div>
                <div className="flex items-center justify-between">
                  <span className="text-[10px] uppercase text-gold">
                    {a.currency} · {a.network}
                  </span>
                  <button
                    className="text-[10px] font-medium text-gold hover:underline cursor-pointer"
                    onClick={() => {
                      setSelectedCode(a.currency);
                      setDestinationAddress(a.address);
                    }}
                  >
                    Use
                  </button>
                </div>
              </div>
            ))}
          </div>
        </GlassCard>
      </div>

      {/* Withdrawal History */}
      <GlassCard className="p-6 space-y-4">
        <h2 className="text-base font-semibold">Withdrawal History</h2>
        {withdrawals.length === 0 ? (
          <EmptyState
            icon={<ArrowUpRight className="h-5 w-5" />}
            title="No withdrawals requested"
            description="All withdrawal requests track reserve, risk review, payout submission, and provider completion states."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/10 dark:border-white/10 text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">ID</th>
                  <th className="py-2.5 pr-4 font-medium">Amount / Fee</th>
                  <th className="py-2.5 pr-4 font-medium">Destination</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 pr-4 font-medium">Risk</th>
                  <th className="py-2.5 pr-4 font-medium">Created</th>
                  <th className="py-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/5 dark:divide-white/5">
                {withdrawals.map((w) => (
                  <tr key={w.withdrawalId}>
                    <td className="py-3 pr-4 font-mono">{shortHash(w.withdrawalId, 7, 4)}</td>
                    <td className="py-3 pr-4 font-mono">
                      <div className="font-semibold">{formatUsd(w.amountCents)}</div>
                      <div className="text-[10px] text-slate-400">Fee {formatUsd(w.feeCents)}</div>
                    </td>
                    <td className="py-3 pr-4 font-mono text-[11px]">
                      <div>{shortHash(w.destinationAddress, 8, 6)}</div>
                      <div className="text-slate-400 uppercase">{w.currency} · {w.network}</div>
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge status={w.status} />
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge status={w.riskStatus} />
                    </td>
                    <td className="py-3 pr-4 text-slate-500 whitespace-nowrap">
                      {formatDate(w.createdAt)}
                    </td>
                    <td className="py-3 text-right">
                      {w.status === 'pending_review' && (
                        <GlassButton
                          size="sm"
                          variant="danger"
                          onClick={() => cancelWithdrawal(w.withdrawalId)}
                        >
                          Cancel
                        </GlassButton>
                      )}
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
