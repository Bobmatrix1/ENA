import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Award,
  Check,
  Copy,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { apiRequest, formatDate, formatUsd } from '../lib/api';
import type { LedgerTransaction, WalletData } from '../types';
import {
  AlertBanner,
  EmptyState,
  GlassButton,
  GlassCard,
  LoadingSpinner,
  StatCard,
  StatusBadge,
  cx,
} from '../components/ui/Glass';

interface DashboardPayload {
  wallet: WalletData;
  referralCount: number;
  promo: {
    points: number;
    unlockedTiers: number[];
    awardedTiers: number[];
    tiers: Array<{
      tier: number;
      title: string;
      reward: string;
      targetPoints: number;
      status: string;
    }>;
  };
  recentTransactions: LedgerTransaction[];
  financeEligible: boolean;
  unreadNotifications: number;
}

function getGreeting(date: Date): string {
  const hour = date.getHours(); // local timezone of the viewer
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  if (hour >= 17 && hour < 22) return 'Good evening';
  return 'Welcome back';
}

export function DashboardPage() {
  const { profile, emailVerified, resendVerificationEmail } = useAuth();
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendNotice, setResendNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [resendFading, setResendFading] = useState(false);
  const [now, setNow] = useState(() => new Date());

  // Keep the greeting in sync with the viewer's local clock.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  const load = async () => {
    try {
      setError(null);
      const res = await apiRequest<DashboardPayload>('/me/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  // Show resend status for ~5 seconds, then fade out.
  useEffect(() => {
    if (!resendNotice) return;
    setResendFading(false);
    const fade = setTimeout(() => setResendFading(true), 4500);
    const clear = setTimeout(() => {
      setResendNotice(null);
      setResendFading(false);
    }, 5000);
    return () => {
      clearTimeout(fade);
      clearTimeout(clear);
    };
  }, [resendNotice]);

  if (loading) return <LoadingSpinner label="Loading authoritative account ledger…" />;
  if (error || !data) {
    return (
      <AlertBanner
        tone="error"
        title="Dashboard unavailable"
        message={error ?? 'No data returned.'}
        action={<GlassButton size="sm" onClick={load}>Retry</GlassButton>}
      />
    );
  }

  const promo = data.promo ?? {
    points: data.referralCount * 10,
    unlockedTiers: [] as number[],
    awardedTiers: [] as number[],
    tiers: [] as Array<{
      tier: number;
      title: string;
      reward: string;
      targetPoints: number;
      status: string;
    }>,
  };

  const baseUrl = import.meta.env.VITE_PUBLIC_APP_URL || window.location.origin;
  const referralLink = `${baseUrl.replace(/\/$/, '')}/register?ref=${profile?.referralCode ?? ''}`;

  const copyLink = async () => {
    await navigator.clipboard.writeText(referralLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-6">
      {/* Time-aware greeting (viewer's local timezone) */}
      <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-burgundy dark:text-dusty-rose capitalize">
        {getGreeting(now)}, {profile?.firstName || profile?.username || 'member'}
      </h1>

      {/* Email verification banner (auto-clears once verified) */}
      {!emailVerified && (
        <div className="space-y-2">
          <AlertBanner
            tone="info"
            title="Verify your email address"
            message="We sent a verification link to your inbox (if it's not there, check Spam or Promotions and mark it as Not Spam). This page updates automatically once verified."
            action={
              <GlassButton
                size="sm"
                variant="secondary"
                loading={resending}
                onClick={async () => {
                  setResending(true);
                  setResendNotice(null);
                  try {
                    await resendVerificationEmail();
                    setResendNotice({
                      tone: 'success',
                      text: 'Verification email sent. Check your inbox and Spam folder.',
                    });
                  } catch (err) {
                    const code = (err as { code?: string } | null)?.code;
                    setResendNotice({
                      tone: 'error',
                      text:
                        code === 'auth/too-many-requests'
                          ? 'Too many emails sent recently. Please wait a few minutes before trying again.'
                          : err instanceof Error
                            ? err.message
                            : 'Could not send the verification email.',
                    });
                  } finally {
                    setResending(false);
                  }
                }}
              >
                Resend email
              </GlassButton>
            }
          />
          {resendNotice && (
            <div className={`transition-opacity duration-500 ${resendFading ? 'opacity-0' : 'opacity-100'}`}>
              <AlertBanner tone={resendNotice.tone} title="Email status" message={resendNotice.text} />
            </div>
          )}
        </div>
      )}

      {/* Hero Balance Bar */}
      <GlassCard strong className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <ShieldCheck className="h-4 w-4 text-emerald-teal" />
            <span>Available Balance</span>
            <StatusBadge status={profile?.accountStatus ?? 'inactive'} />
          </div>
          <div className="text-4xl font-extrabold tracking-tight tabular-nums text-burgundy dark:text-dusty-rose">
            {formatUsd(data.wallet.availableBalanceCents)}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Pending withdrawal: <span className="font-mono font-medium">{formatUsd(data.wallet.reservedBalanceCents)}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <Link to="/wallet">
            <GlassButton size="lg">
              <ArrowDownLeft className="h-4 w-4" />
              Deposit
            </GlassButton>
          </Link>
          <Link to="/withdrawals">
            <GlassButton size="lg" variant="secondary">
              <ArrowUpRight className="h-4 w-4" />
              Withdraw
            </GlassButton>
          </Link>
        </div>
      </GlassCard>

      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard
          label="Total Income Earned"
          value={formatUsd(data.wallet.totalRewardsEarnedCents)}
          sublabel="Total earned in the system so far"
          icon={<Award className="h-4 w-4" />}
          accent="emerald"
        />
        <StatCard
          label="Total Invested Amount"
          value={formatUsd(data.wallet.totalInvestedCents)}
          sublabel="One-time $20 account activation"
          icon={<Wallet className="h-4 w-4" />}
          accent="sky"
        />
        <StatCard
          label="Funded Balance"
          value={formatUsd(data.wallet.fundedBalanceCents)}
          sublabel="Ready for activation or transfer"
          icon={<ShieldCheck className="h-4 w-4" />}
          accent="gold"
        />
        <StatCard
          label="Total Withdrawals"
          value={formatUsd(data.wallet.totalWithdrawalsCents)}
          sublabel="Confirmed by payout provider"
          icon={<ArrowUpRight className="h-4 w-4" />}
          accent="indigo"
        />
        <StatCard
          label="Direct Referrals"
          value={String(data.referralCount)}
          sublabel="10 points per referral"
          icon={<Users className="h-4 w-4" />}
          accent="amber"
        />
      </div>

      {/* Referral Link */}
      <GlassCard className="p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-burgundy dark:text-dusty-rose">
                Your Permanent Referral Link
              </h2>
            </div>
            <span className="font-mono text-xs px-2.5 py-1 rounded-lg bg-gold/15 text-burgundy dark:text-gold border border-gold/35">
              {profile?.referralCode}
            </span>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              readOnly
              value={referralLink}
              className="glass-input flex-1 rounded-xl px-3.5 py-2.5 text-xs font-mono"
            />
            <GlassButton onClick={copyLink} variant="secondary">
              {copied ? <Check className="h-4 w-4 text-emerald-teal" /> : <Copy className="h-4 w-4" />}
              {copied ? 'Copied' : 'Copy referral link'}
            </GlassButton>
          </div>
        </GlassCard>

      {/* Exclusive Promo Package */}
      {promo.tiers.length > 0 && <GlassCard strong className="p-6 space-y-5 border border-gold/30">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-burgundy dark:text-dusty-rose flex items-center gap-2">
              <Award className="h-5 w-5 text-gold" />
              Exclusive Promo Package
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Invite friends and earn 10 points each time someone joins and activates their account with $20.
            </p>
          </div>
          <div className="shrink-0 rounded-2xl bg-burgundy/10 dark:bg-gold/10 border border-gold/35 px-4 py-2 text-center">
            <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Your Points
            </div>
            <div className="text-2xl font-extrabold tabular-nums text-burgundy dark:text-gold">
              {promo.points.toLocaleString()}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-gold/30 text-slate-500 dark:text-slate-400 uppercase tracking-wider text-[10px]">
                <th className="py-3 pr-4 font-semibold">Incentive</th>
                <th className="py-3 pr-4 font-semibold">Reward</th>
                <th className="py-3 pr-4 font-semibold text-right">Target Points</th>
                <th className="py-3 font-semibold text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gold/15">
              {promo.tiers.map((t) => {
                const reached = t.status === 'unlocked';
                const awarded = promo.awardedTiers.includes(t.tier);
                const pct = Math.min(100, Math.round((promo.points / t.targetPoints) * 100));
                return (
                  <tr
                    key={t.tier}
                    className={reached ? 'bg-emerald-teal/5' : 'hover:bg-burgundy/5 transition'}
                  >
                    <td className="py-3 pr-4 font-semibold text-burgundy dark:text-dusty-rose">
                      {t.title}
                      <div className="mt-1.5 h-1 w-28 rounded-full bg-slate-900/10 dark:bg-white/10 overflow-hidden">
                        <div
                          className={cx(
                            'h-full rounded-full transition-all',
                            reached ? 'bg-emerald-teal' : 'bg-gold'
                          )}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </td>
                    <td className="py-3 pr-4 font-medium">{t.reward}</td>
                    <td className="py-3 pr-4 text-right font-mono font-semibold tabular-nums">
                      {t.targetPoints.toLocaleString()}
                    </td>
                    <td className="py-3 text-right">
                      <span
                        className={cx(
                          'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold',
                          awarded
                            ? 'bg-gold/20 border-gold/45 text-[#7a5b1f] dark:text-gold'
                            : reached
                              ? 'bg-emerald-teal/15 border-emerald-teal/35 text-emerald-teal'
                              : 'bg-slate-900/5 dark:bg-white/5 border-slate-900/10 dark:border-white/10 text-slate-500 dark:text-slate-400'
                        )}
                      >
                        {reached ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <span className="h-2.5 w-2.5 rounded-full border border-current" />
                        )}
                        {awarded ? 'Awarded' : reached ? 'Target reached' : 'Pending'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap gap-4 text-[11px] text-slate-500 dark:text-slate-400 pt-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border border-current" />
            Target not yet reached
          </span>
          <span className="inline-flex items-center gap-1.5 text-emerald-teal">
            <Check className="h-3 w-3" />
            Target reached
          </span>
        </div>
      </GlassCard>}

      {/* Recent Ledger Transactions */}
      <GlassCard className="p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-burgundy dark:text-dusty-rose">
              Recent Activity
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Your latest deposits, earnings, and withdrawals
            </p>
          </div>
          <Link to="/transactions">
            <GlassButton variant="ghost" size="sm">
              View all
            </GlassButton>
          </Link>
        </div>

        {data.recentTransactions.length === 0 ? (
          <EmptyState
            icon={<Wallet className="h-5 w-5" />}
            title="No ledger transactions yet"
            description="Your deposits, earnings, and withdrawals will appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/10 dark:border-white/10 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Type</th>
                  <th className="py-2.5 pr-4 font-medium">Description</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Amount</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Balance After</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 font-medium text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/5 dark:divide-white/5">
                {data.recentTransactions.map((tx) => (
                  <tr key={tx.transactionId} className="hover:bg-white/5 transition">
                    <td className="py-3 pr-4 font-mono uppercase text-[11px]">
                      {tx.transactionType.replace(/_/g, ' ')}
                    </td>
                    <td className="py-3 pr-4 text-slate-600 dark:text-slate-300 max-w-xs truncate">
                      {tx.description}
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
                    <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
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
        )}
      </GlassCard>
    </div>
  );
}
