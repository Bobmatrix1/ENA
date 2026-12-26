import { useEffect, useState } from 'react';
import { Award, CheckCircle2, Waves } from 'lucide-react';
import { apiRequest, formatDate, formatUsd } from '../lib/api';
import {
  AlertBanner,
  GlassCard,
  LoadingSpinner,
  StatCard,
  cx,
} from '../components/ui/Glass';

interface MemberLevelStatus {
  level: number;
  filled: boolean;
  released: boolean;
}

interface PoolAllocation {
  allocationId: string;
  periodId: string;
  level: number;
  uid: string;
  username: string;
  matrixLevel: number;
  amountCents: number;
  createdAt: string;
}

interface AutoPoolData {
  totalLevels: number;
  levels: MemberLevelStatus[];
  myAllocations: PoolAllocation[];
}

export function AutoPoolPage() {
  const [data, setData] = useState<AutoPoolData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<AutoPoolData>('/auto-pool/dashboard')
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load Auto Pool.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <LoadingSpinner label="Loading Auto Pool." />;
  if (error || !data) return <AlertBanner tone="error" title="Auto Pool" message={error ?? 'Unable to load.'} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-burgundy dark:text-dusty-rose flex items-center gap-2">
          <Waves className="h-6 w-6 text-gold" />
          Auto Pool
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          20-level progress and released distributions.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard label="Total Levels" value={String(data.totalLevels)} sublabel="Maximum 20 levels" icon={<Award className="h-4 w-4" />} accent="gold" />
      </div>

      <GlassCard className="p-6 space-y-4">
        <h2 className="text-base font-bold text-burgundy dark:text-dusty-rose">20-Level Matrix Progress</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {data.levels.map((l) => (
            <div
              key={l.level}
              className={cx(
                'rounded-xl p-3 border flex items-center justify-between gap-2 transition',
                l.filled
                  ? 'bg-emerald-teal/10 border-emerald-teal/35'
                  : 'glass-panel-subtle border-slate-900/10 dark:border-white/10'
              )}
            >
              <span className="text-xs font-semibold">Level {l.level}</span>
              <span
                className={cx(
                  'inline-flex items-center gap-1 text-[11px] font-semibold',
                  l.filled ? 'text-emerald-teal' : 'text-slate-400'
                )}
              >
                {l.filled ? <CheckCircle2 className="h-3.5 w-3.5" /> : null}
                {l.filled ? 'Filled' : 'Pending'}
              </span>
            </div>
          ))}
        </div>
      </GlassCard>

      <GlassCard className="p-6 space-y-3">
        <h2 className="text-base font-bold text-burgundy dark:text-dusty-rose">My Auto Pool Distributions</h2>
        {data.myAllocations.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
            No Auto Pool distributions have been released to you yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-slate-400">
                  <th className="py-2 pr-3">Period</th>
                  <th className="py-2 pr-3">Level</th>
                  <th className="py-2 pr-3 text-right">Amount</th>
                  <th className="py-2 text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {data.myAllocations.map((a) => (
                  <tr key={a.allocationId}>
                    <td className="py-2.5 pr-3 font-mono">{a.periodId}</td>
                    <td className="py-2.5 pr-3">Level {a.level}</td>
                    <td className="py-2.5 pr-3 text-right font-mono font-semibold text-emerald-teal">
                      {formatUsd(a.amountCents)}
                    </td>
                    <td className="py-2.5 text-right text-slate-500">{formatDate(a.createdAt)}</td>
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
