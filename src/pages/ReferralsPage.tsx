import { useEffect, useState } from 'react';
import { Check, Copy, Link2, ShieldCheck, Users } from 'lucide-react';
import { apiRequest, formatDate } from '../lib/api';
import {
  AlertBanner,
  EmptyState,
  GlassButton,
  GlassCard,
  LoadingSpinner,
  StatCard,
  StatusBadge,
} from '../components/ui/Glass';

interface ReferralSummary {
  referralCode: string;
  sponsor: { uid: string; username: string } | null;
  totalReferrals: number;
  items: Array<{
    referralId: string;
    referredUserId: string;
    referredUsername: string;
    referralCode: string;
    accountStatus: string;
    registrationSource: string;
    createdAt: string;
  }>;
}

export function ReferralsPage() {
  const [data, setData] = useState<ReferralSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    apiRequest<ReferralSummary>('/referrals/summary')
      .then(setData)
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <LoadingSpinner label="Loading referral attributions…" />;
  if (!data) return <AlertBanner tone="error" title="Error" message="Could not load referrals." />;

  const baseUrl = import.meta.env.VITE_PUBLIC_APP_URL || window.location.origin;
  const link = `${baseUrl.replace(/\/$/, '')}/register?ref=${data.referralCode}`;

  const copy = async () => {
    await navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          label="Active Referrals"
          value={String(data.totalReferrals)}
          sublabel="Members who joined through your link"
          icon={<Users className="h-4 w-4" />}
          accent="sky"
        />
        <StatCard
          label="Your Referral Code"
          value={data.referralCode}
          sublabel="Unique permanent identifier"
          icon={<Link2 className="h-4 w-4" />}
          accent="indigo"
        />
        <StatCard
          label="Your Original Sponsor"
          value={data.sponsor ? `@${data.sponsor.username}` : 'Direct Signup'}
          sublabel="Registered sponsor from signup"
          icon={<ShieldCheck className="h-4 w-4" />}
          accent="emerald"
        />
      </div>

      <GlassCard className="p-6 space-y-3">
        <h2 className="text-base font-semibold">Share Your Referral Link</h2>
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            readOnly
            value={link}
            className="glass-input flex-1 rounded-xl px-3.5 py-2.5 text-xs font-mono"
          />
          <GlassButton onClick={copy}>
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Copied' : 'Copy link'}
          </GlassButton>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Share this link with people you invite. You earn 10 points for each person who registers through it.
        </p>
      </GlassCard>

      <GlassCard className="p-6 space-y-4">
        <h2 className="text-base font-semibold">Referral History</h2>
        {data.items.length === 0 ? (
          <EmptyState
            icon={<Users className="h-5 w-5" />}
            title="No attributed referrals yet"
            description="Share your referral link to track verified registrations attributed to your account."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/10 dark:border-white/10 text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Referred User</th>
                  <th className="py-2.5 pr-4 font-medium">Source</th>
                  <th className="py-2.5 pr-4 font-medium">Activation Status</th>
                  <th className="py-2.5 font-medium text-right">Registered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/5 dark:divide-white/5">
                {data.items.map((r) => (
                  <tr key={r.referralId}>
                    <td className="py-3 pr-4 font-semibold">@{r.referredUsername}</td>
                    <td className="py-3 pr-4 text-slate-500 capitalize">
                      {r.registrationSource.replace(/_/g, ' ')}
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge status={r.accountStatus === 'active' ? 'active' : 'inactive'} />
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
