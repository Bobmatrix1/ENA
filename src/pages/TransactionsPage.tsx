import { useEffect, useState } from 'react';
import { ArrowDownUp, Award, Search } from 'lucide-react';
import { apiRequest, formatDate, formatUsd, shortHash } from '../lib/api';
import type { LedgerTransaction, RewardRecord } from '../types';
import {
  EmptyState,
  GlassCard,
  GlassInput,
  GlassPicker,
  LoadingSpinner,
  StatusBadge,
} from '../components/ui/Glass';

export function TransactionsPage() {
  const [tab, setTab] = useState<'ledger' | 'rewards'>('ledger');
  const [typeFilter, setTypeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<LedgerTransaction[]>([]);
  const [rewards, setRewards] = useState<RewardRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      apiRequest<{ items: LedgerTransaction[] }>(
        `/transactions?type=${encodeURIComponent(typeFilter)}&limit=100`
      ),
      apiRequest<{ items: RewardRecord[] }>('/rewards'),
    ])
      .then(([txRes, rwRes]) => {
        setItems(txRes.items);
        setRewards(rwRes.items);
      })
      .finally(() => setLoading(false));
  }, [typeFilter]);

  const filtered = items.filter((tx) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      tx.transactionId.toLowerCase().includes(q) ||
      tx.description.toLowerCase().includes(q) ||
      tx.sourceReference.toLowerCase().includes(q) ||
      (tx.providerTxHash ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="glass-panel-subtle rounded-xl p-1 inline-flex gap-1">
          <button
            onClick={() => setTab('ledger')}
            className={`px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer transition ${
              tab === 'ledger'
                ? 'bg-burgundy/15 text-burgundy dark:text-gold'
                : 'text-slate-500 hover:text-slate-900 dark:hover:text-dusty-rose'
            }`}
          >
            Activity
          </button>
          <button
            onClick={() => setTab('rewards')}
            className={`px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer transition ${
              tab === 'rewards'
                ? 'bg-burgundy/15 text-burgundy dark:text-gold'
                : 'text-slate-500 hover:text-slate-900 dark:hover:text-dusty-rose'
            }`}
          >
            Revenue Rewards
          </button>
        </div>

        {tab === 'ledger' && (
          <div className="flex flex-wrap gap-2 items-center">
            <div className="relative w-56">
              <GlassInput
                placeholder="Search ID, ref, hash…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="w-48">
              <GlassPicker
                value={typeFilter}
                onChange={setTypeFilter}
                placeholder="All types"
                options={[
                  { value: 'all', label: 'All types' },
                  { value: 'deposit', label: 'Deposits' },
                  { value: 'deposit_refund', label: 'Deposit Refunds' },
                  { value: 'withdrawal_reserve', label: 'Withdrawal Reserves' },
                  { value: 'withdrawal_complete', label: 'Withdrawals Completed' },
                  { value: 'withdrawal_release', label: 'Withdrawal Releases' },
                  { value: 'reward_pending', label: 'Rewards Pending' },
                  { value: 'reward_pay', label: 'Rewards Paid' },
                  { value: 'reward_reversal', label: 'Reward Reversals' },
                ]}
              />
            </div>
          </div>
        )}
      </div>

      <GlassCard className="p-6">
        {loading ? (
          <LoadingSpinner label="Loading activity." />
        ) : tab === 'ledger' ? (
          filtered.length === 0 ? (
            <EmptyState
              icon={search ? <Search className="h-5 w-5" /> : <ArrowDownUp className="h-5 w-5" />}
              title="No matching ledger entries"
              description="Your balance changes will appear here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-900/10 dark:border-white/10 text-slate-400">
                    <th className="py-2.5 pr-4 font-medium">Tx ID</th>
                    <th className="py-2.5 pr-4 font-medium">Type</th>
                    <th className="py-2.5 pr-4 font-medium">Description</th>
                    <th className="py-2.5 pr-4 font-medium text-right">Amount</th>
                    <th className="py-2.5 pr-4 font-medium text-right">Avail After</th>
                    <th className="py-2.5 pr-4 font-medium">Status</th>
                    <th className="py-2.5 font-medium text-right">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900/5 dark:divide-white/5">
                  {filtered.map((tx) => (
                    <tr key={tx.transactionId} className="hover:bg-white/5">
                      <td className="py-3 pr-4 font-mono">{shortHash(tx.transactionId, 7, 4)}</td>
                      <td className="py-3 pr-4 font-mono uppercase text-[11px]">
                        {tx.transactionType.replace(/_/g, ' ')}
                      </td>
                      <td className="py-3 pr-4 max-w-xs">
                        <div className="truncate">{tx.description}</div>
                        <div className="text-[10px] font-mono text-slate-400">
                          Ref: {shortHash(tx.sourceReference, 8, 4)}
                          {tx.providerTxHash ? ` · Hash: ${shortHash(tx.providerTxHash)}` : ''}
                        </div>
                      </td>
                      <td
                        className={`py-3 pr-4 text-right font-mono font-semibold tabular-nums ${
                          tx.direction === 'credit'
                            ? 'text-emerald-teal'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {tx.direction === 'credit' ? '+' : '-'}
                        {formatUsd(tx.amountCents)}
                      </td>
                      <td className="py-3 pr-4 text-right font-mono tabular-nums">
                        {formatUsd(tx.balanceAfterCents)}
                      </td>
                      <td className="py-3 pr-4">
                        <StatusBadge status={tx.status} />
                      </td>
                      <td className="py-3 text-right text-slate-500 whitespace-nowrap">
                        {formatDate(tx.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : rewards.length === 0 ? (
          <EmptyState
            icon={<Award className="h-5 w-5" />}
            title="No revenue-based rewards yet"
            description="Rewards are earned only from verified completed product or service sales attributed to your referral code."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/10 dark:border-white/10 text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Reward ID</th>
                  <th className="py-2.5 pr-4 font-medium">Policy</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Sale Revenue</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Reward</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 font-medium text-right">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/5 dark:divide-white/5">
                {rewards.map((r) => (
                  <tr key={r.rewardId}>
                    <td className="py-3 pr-4 font-mono">{shortHash(r.rewardId, 7, 4)}</td>
                    <td className="py-3 pr-4">{r.policyName}</td>
                    <td className="py-3 pr-4 text-right font-mono">
                      {formatUsd(r.grossSaleCents)}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono font-semibold text-emerald-teal">
                      {formatUsd(r.amountCents)}
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="py-3 text-right text-slate-500">{formatDate(r.createdAt)}</td>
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
