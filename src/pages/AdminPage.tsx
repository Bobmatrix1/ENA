import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Megaphone,
  Network,
  RefreshCw,
  Settings,
  ShieldCheck,
  Waves,
  Users,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../contexts/AuthContext';
import {
  apiRequest,
  downloadAuthorizedCsv,
  formatDate,
  formatUsd,
  newIdempotencyKey,
  shortHash,
} from '../lib/api';
import type {
  CurrencyConfig,
  PaymentRecord,
  SupportTicket,
  UserProfile,
  WithdrawalRecord,
} from '../types';
import {
  AlertBanner,
  GlassButton,
  GlassCard,
  GlassInput,
  GlassModal,
  GlassPicker,
  GlassTextarea,
  LoadingSpinner,
  StatCard,
  StatusBadge,
} from '../components/ui/Glass';

type AdminTab =
  | 'overview'
  | 'users'
  | 'payments'
  | 'withdrawals'
  | 'bonus'
  | 'flagged'
  | 'audit'
  | 'config'
  | 'tickets'
  | 'broadcast'
  | 'ipGroups'
  | 'fundAccount'
  | 'autoPool';

interface OverviewData {
  totalUsers: number;
  activeUsers: number;
  poolReserveCents: number;
  verifiedUsers: number;
  pendingVerifications: number;
  suspendedUsers: number;
  totalVerifiedSalesCents: number;
  totalVerifiedDepositsCents: number;
  totalCompletedWithdrawalsCents: number;
  pendingDepositsCount: number;
  pendingWithdrawalsCount: number;
  failedPaymentsCount: number;
  flaggedPaymentsCount: number;
  flaggedWithdrawalsCount: number;
  flaggedReferralsCount: number;
  totalReferrals: number;
  outstandingRewardsCents: number;
  paidRewardsCents: number;
  availableCompanyRevenueCents: number;
  matrix: { totalNodes: number; maxLevel: number; rootUid: string | null };
  latestReconciliation: {
    reportId: string;
    healthy: boolean;
    walletDiscrepancies: unknown[];
    unbalancedJournals: number;
    createdAt: string;
  } | null;
}

interface PromoData {
  tiers: Array<{ tier: number; title: string; reward: string; targetPoints: number }>;
  pointsPerReferral: number;
  members: Array<{
    uid: string;
    username: string;
    email: string;
    accountStatus: string;
    activeReferrals: number;
    points: number;
    unlockedTiers: number[];
    awardedTiers: number[];
  }>;
  totalPoints: number;
  totalUnlocks: number;
}

interface AutoPoolOverview {
  totalLevels: number;
  totalNodes: number;
  completedLevels: number;
  inProgressLevels: number;
  levels: Array<{
    level: number;
    requiredPositions: number;
    filledPositions: number;
    completionPercent: number;
    completed: boolean;
    completedAt: string | null;
    released: boolean;
    releaseEventId: string | null;
  }>;
  finance: { netRevenueCents: number; reserveCents: number; distributedCents: number };
  config: { version: number; levels: Array<{ level: number; percentBps: number }> } | null;
  lastDistribution: { periodId: string; level: number; postedAt: string | null } | null;
  distributionCount: number;
}

interface PoolPeriod {
  periodId: string;
  level: number;
  percentBps: number;
  splitMode: 'equal' | 'weighted';
  stage: string;
  fundingCents: number;
  allocatedCents: number;
  remainderCents: number;
  eligibleCount: number;
  createdBy: string;
  createdAt: string;
}

interface AuditLog {
  logId: string;
  adminEmail: string;
  adminRole: string;
  action: string;
  affectedCollection: string;
  affectedRecord: string;
  reason: string;
  timestamp: string;
}



interface SystemConfig {
  supportedCurrencies: CurrencyConfig[];
  withdrawalCoolingOffHours: number;
  autoApproveWithdrawalMaxCents: number;
  highRiskWithdrawalThresholdCents: number;
  maxDailyWithdrawalsPerUser: number;
  maxDailyWithdrawalUsdCents: number;
  maintenanceMode: boolean;
}

export function AdminPage() {
  const { profile } = useAuth();
  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [userQuery, setUserQuery] = useState('');
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [promoData, setPromoData] = useState<PromoData | null>(null);
  const [flagged, setFlagged] = useState<{
    flaggedPayments: PaymentRecord[];
    highRiskWithdrawals: WithdrawalRecord[];
    flaggedReferrals: Array<{ referralId: string; referredUsername: string; flagReasons: string[] }>;
    suspiciousLogins: Array<{ eventId: string; email: string; deviceLabel: string; flags: string[]; createdAt: string }>;
  } | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [config, setConfig] = useState<SystemConfig | null>(null);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [broadcastTitle, setBroadcastTitle] = useState('');
  const [broadcastMessage, setBroadcastMessage] = useState('');
  const [broadcastSeverity, setBroadcastSeverity] = useState('info');
  const [sendingBroadcast, setSendingBroadcast] = useState(false);
  const [fundUid, setFundUid] = useState('');
  const [fundUsername, setFundUsername] = useState('');
  const [fundAmount, setFundAmount] = useState('20');
  const [fundReason, setFundReason] = useState('');
  const [fundingAccount, setFundingAccount] = useState(false);
  const [copiedAdminUid, setCopiedAdminUid] = useState<string | null>(null);
  const [poolOverview, setPoolOverview] = useState<AutoPoolOverview | null>(null);
  const [poolPeriods, setPoolPeriods] = useState<PoolPeriod[]>([]);
  const [poolPercents, setPoolPercents] = useState<number[]>(Array(20).fill(0));
  const [poolBusy, setPoolBusy] = useState(false);
  const [releaseLevel, setReleaseLevel] = useState<number | null>(null);
  const [releasePercent, setReleasePercent] = useState('10');
  const [releaseMode, setReleaseMode] = useState<'equal' | 'weighted'>('equal');
  const [boostActiveReferrers, setBoostActiveReferrers] = useState(true);
  const [ipGroups, setIpGroups] = useState<Array<{
    ipHash: string;
    count: number;
    members: Array<{
      uid: string;
      username: string;
      email: string;
      sponsorId: string | null;
      createdAt: string;
      source: string;
    }>;
  }>>([]);

  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  // Confirm modal for sensitive actions
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    description: string;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);
  const [modalReason, setModalReason] = useState('');
  const [modalBusy, setModalBusy] = useState(false);

  // New Sale form

  const isFinanceOrSuper = Boolean(
    profile && ['finance', 'super_admin'].includes(profile.role)
  );
  const isSuper = profile?.role === 'super_admin';

  const loadTab = async (activeTab: AdminTab) => {
    setLoading(true);
    setMsg(null);
    try {
      if (activeTab === 'overview') {
        setOverview(await apiRequest<OverviewData>('/admin/overview'));
      } else if (activeTab === 'users') {
        const res = await apiRequest<{ items: UserProfile[] }>(
          `/admin/users?q=${encodeURIComponent(userQuery)}`
        );
        setUsers(res.items);
      } else if (activeTab === 'payments') {
        const res = await apiRequest<{ items: PaymentRecord[] }>('/admin/payments');
        setPayments(res.items);
      } else if (activeTab === 'withdrawals') {
        const res = await apiRequest<{ items: WithdrawalRecord[] }>('/admin/withdrawals');
        setWithdrawals(res.items);
      } else if (activeTab === 'autoPool') {
        const [ov, periods] = await Promise.all([
          apiRequest<AutoPoolOverview>('/admin/auto-pool/overview'),
          apiRequest<{ items: PoolPeriod[] }>('/admin/auto-pool/periods'),
        ]);
        setPoolOverview(ov);
        setPoolPeriods(periods.items);
        if (ov.config) {
          setPoolPercents(Array.from({ length: 20 }, (_, i) => (ov.config?.levels[i]?.percentBps ?? 0) / 100));
        }
      } else if (activeTab === 'bonus') {
        setPromoData(await apiRequest<PromoData>('/admin/promo'));
      } else if (activeTab === 'flagged') {
        setFlagged(await apiRequest('/admin/flagged'));
      } else if (activeTab === 'audit') {
        const res = await apiRequest<{ items: AuditLog[] }>('/admin/audit-logs');
        setAuditLogs(res.items);
      } else if (activeTab === 'config') {
        const res = await apiRequest<{ config: SystemConfig }>('/admin/config');
        setConfig(res.config);
      } else if (activeTab === 'tickets') {
        const res = await apiRequest<{ items: SupportTicket[] }>('/admin/tickets');
        setTickets(res.items);
      } else if (activeTab === 'ipGroups') {
        const res = await apiRequest<{ items: typeof ipGroups }>('/admin/ip-groups');
        setIpGroups(res.items);
      }
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof Error ? err.message : 'Admin request failed.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTab(tab);
  }, [tab]);

  const runConfirmed = async () => {
    if (!confirmModal || modalReason.trim().length < 4) return;
    setModalBusy(true);
    try {
      await confirmModal.onConfirm(modalReason.trim());
      setConfirmModal(null);
      setModalReason('');
      await loadTab(tab);
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setModalBusy(false);
    }
  };

  const runReconciliation = async () => {
    setMsg(null);
    try {
      const res = await apiRequest<{ report: { reportId: string; healthy: boolean; walletDiscrepancies: unknown[] } }>(
        '/admin/reconciliation/run',
        { method: 'POST', body: { checkProvider: true } }
      );
      setMsg({
        tone: res.report.healthy ? 'success' : 'error',
        text: `Reconciliation ${res.report.reportId} completed — ${
          res.report.healthy
            ? 'All ledger journals and wallets are balanced.'
            : `Discrepancies detected: ${res.report.walletDiscrepancies.length}`
        }`,
      });
      await loadTab('overview');
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof Error ? err.message : 'Reconciliation failed.' });
    }
  };

  const sendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    setSendingBroadcast(true);
    setMsg(null);
    try {
      const res = await apiRequest<{ sent: number; recipients: number }>('/admin/broadcast', {
        method: 'POST',
        body: {
          title: broadcastTitle.trim(),
          message: broadcastMessage.trim(),
          severity: broadcastSeverity,
        },
      });
      setBroadcastTitle('');
      setBroadcastMessage('');
      setMsg({
        tone: 'success',
        text: `Broadcast delivered to ${res.sent} of ${res.recipients} member notifications.`,
      });
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof Error ? err.message : 'Broadcast failed.' });
    } finally {
      setSendingBroadcast(false);
    }
  };

  const fundAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setFundingAccount(true);
    setMsg(null);
    try {
      const res = await apiRequest<{ username: string; amountCents: number }>('/admin/fund', {
        method: 'POST',
        idempotencyKey: newIdempotencyKey(),
        body: {
          uid: fundUid.trim() || undefined,
          username: fundUid.trim() ? undefined : fundUsername.trim(),
          amountUsd: Number(fundAmount),
          reason: fundReason.trim() || 'Admin funded account',
        },
      });
      setFundUid('');
      setFundUsername('');
      setFundReason('');
      setMsg({
        tone: 'success',
        text: `Funded @${res.username} with ${formatUsd(res.amountCents)} (non-cash bonus).`,
      });
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof Error ? err.message : 'Funding failed.' });
    } finally {
      setFundingAccount(false);
    }
  };

  const poolTotalPercent = poolPercents.reduce((a, b) => a + (Number(b) || 0), 0);
  const activePeriodForLevel = (level: number) =>
    poolPeriods.find((p) => p.level === level && p.stage !== 'POSTED') ?? null;

  const savePoolConfig = async () => {
    setPoolBusy(true);
    setMsg(null);
    try {
      await apiRequest('/admin/auto-pool/config', {
        method: 'PUT',
        body: {
          levels: poolPercents.map((pct, i) => ({
            level: i + 1,
            percentBps: Math.round((Number(pct) || 0) * 100),
          })),
        },
      });
      await loadTab('autoPool');
      setMsg({ tone: 'success', text: 'Auto Pool level percentages saved as a new version.' });
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof Error ? err.message : 'Could not save configuration.' });
    } finally {
      setPoolBusy(false);
    }
  };

  const advancePoolPeriod = async (period: PoolPeriod) => {
    const next: Record<string, string> = {
      DRAFT: 'snapshot',
      SNAPSHOTTED: 'calculate',
      CALCULATED: 'review',
      REVIEWED: 'approve',
      APPROVED: 'post',
    };
    const action = next[period.stage];
    if (!action) return;
    setPoolBusy(true);
    setMsg(null);
    try {
      await apiRequest(`/admin/auto-pool/periods/${period.periodId}/${action}`, { method: 'POST' });
      await loadTab('autoPool');
      setMsg({ tone: 'success', text: `Distribution moved to next stage (${action}).` });
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setPoolBusy(false);
    }
  };

  const startPoolRelease = async (level: number) => {
    setPoolBusy(true);
    setMsg(null);
    try {
      await apiRequest('/admin/auto-pool/periods', {
        method: 'POST',
        body: {
          level,
          percentBps: Math.round((Number(releasePercent) || 0) * 100),
          splitMode: releaseMode,
          boostActiveReferrers,
        },
      });
      setReleaseLevel(null);
      await loadTab('autoPool');
      setMsg({ tone: 'success', text: `Distribution draft created for Level ${level}. Continue through the steps to release.` });
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof Error ? err.message : 'Could not start release.' });
    } finally {
      setPoolBusy(false);
    }
  };

  const TABS: Array<{ id: AdminTab; label: string }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'users', label: 'Users' },
    { id: 'payments', label: 'Payments' },
    { id: 'withdrawals', label: 'Withdrawals' },
    { id: 'bonus', label: 'Promo Bonuses' },
    { id: 'flagged', label: 'Flagged Activity' },
    { id: 'audit', label: 'Audit Logs' },
    { id: 'config', label: 'System Config' },
    { id: 'tickets', label: 'Support Queue' },
    { id: 'broadcast', label: 'Broadcast' },
    { id: 'ipGroups', label: 'IP Groups' },
    ...(isSuper ? [{ id: 'fundAccount' as AdminTab, label: 'Fund Account' }] : []),
    { id: 'autoPool', label: 'Auto Pool' },
  ];

  const chartData = overview
    ? [
        { name: 'Verified Sales', usd: overview.totalVerifiedSalesCents / 100 },
        { name: 'Deposits', usd: overview.totalVerifiedDepositsCents / 100 },
        { name: 'Withdrawals', usd: overview.totalCompletedWithdrawalsCents / 100 },
        { name: 'Pending Rewards', usd: overview.outstandingRewardsCents / 100 },
        { name: 'Paid Rewards', usd: overview.paidRewardsCents / 100 },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-gold" />
            Administration &amp; Reconciliation Console
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Role: <strong className="uppercase">{profile?.role}</strong> · All sensitive actions are
            confirmation-gated and immutably logged.
          </p>
        </div>
        {isFinanceOrSuper && (
          <div className="flex flex-wrap gap-2">
            <GlassButton size="sm" variant="secondary" onClick={runReconciliation}>
              <RefreshCw className="h-3.5 w-3.5" />
              Run reconciliation
            </GlassButton>
            <GlassButton
              size="sm"
              variant="secondary"
              onClick={() => downloadAuthorizedCsv('/admin/reports/export?type=ledger', 'ena-ledger.csv')}
            >
              <Download className="h-3.5 w-3.5" />
              Export Ledger CSV
            </GlassButton>
          </div>
        )}
      </div>

      {msg && (
        <AlertBanner
          tone={msg.tone}
          title={msg.tone === 'success' ? 'Completed' : 'Notice'}
          message={msg.text}
        />
      )}

      {/* Navigation Tabs */}
      <div className="overflow-x-auto pb-1">
        <div className="glass-panel-subtle rounded-2xl p-1.5 inline-flex gap-1 min-w-max">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer transition ${
                tab === t.id
                  ? 'bg-gradient-to-r from-burgundy/30 to-gold/20 text-burgundy dark:text-dusty-rose border border-gold/40'
                  : 'text-slate-500 dark:text-slate-300 hover:bg-white/10'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <LoadingSpinner label={`Loading ${tab}…`} />
      ) : tab === 'overview' && overview ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <StatCard
              label="Registered / Activated"
              value={`${overview.totalUsers} / ${overview.activeUsers}`}
              sublabel={`${overview.pendingVerifications} awaiting verification`}
              icon={<Users className="h-4 w-4" />}
              accent="sky"
            />
            <StatCard
              label="Verified Crypto Deposits"
              value={formatUsd(overview.totalVerifiedDepositsCents)}
              sublabel={`${overview.pendingDepositsCount} pending · ${overview.failedPaymentsCount} failed/exp`}
              icon={<Wallet className="h-4 w-4" />}
              accent="emerald"
            />
            <StatCard
              label="Completed Withdrawals"
              value={formatUsd(overview.totalCompletedWithdrawalsCents)}
              sublabel={`${overview.pendingWithdrawalsCount} pending review/payout`}
              icon={<Activity className="h-4 w-4" />}
              accent="indigo"
            />
            <StatCard
              label="Company Net Revenue"
              value={formatUsd(overview.availableCompanyRevenueCents)}
              sublabel={`Sales ${formatUsd(overview.totalVerifiedSalesCents)} · Reward liab. ${formatUsd(overview.outstandingRewardsCents)}`}
              icon={<Award className="h-4 w-4" />}
              accent="amber"
            />
            <StatCard
              label="Pool Reserve"
              value={formatUsd(overview.poolReserveCents)}
              sublabel="20% of net revenue reserved for Auto Pool"
              icon={<Waves className="h-4 w-4" />}
              accent="gold"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <GlassCard className="lg:col-span-2 p-6 space-y-4">
              <h2 className="text-base font-semibold">Financial Totals (USD)</h2>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <XAxis dataKey="name" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                    <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} />
                    <Tooltip
                      contentStyle={{
                        background: 'rgba(15,23,42,0.9)',
                        border: '1px solid rgba(255,255,255,0.15)',
                        borderRadius: '12px',
                        color: '#fff',
                        fontSize: '12px',
                      }}
                    />
                    <Bar dataKey="usd" fill="#38bdf8" radius={[8, 8, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </GlassCard>

            <GlassCard className="p-6 space-y-4">
              <h2 className="text-base font-semibold">Platform Health</h2>
              <div className="space-y-3 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-400">Reconciliation Status</span>
                  <StatusBadge
                    status={
                      overview.latestReconciliation
                        ? overview.latestReconciliation.healthy
                          ? 'healthy'
                          : 'flagged'
                        : 'pending'
                    }
                  />
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Matrix Nodes / Depth</span>
                  <span className="font-mono font-semibold">
                    {overview.matrix.totalNodes} nodes · L{overview.matrix.maxLevel}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Total Referrals</span>
                  <span className="font-mono font-semibold">{overview.totalReferrals}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Flagged Payments</span>
                  <span className="font-mono font-semibold text-rose-400">
                    {overview.flaggedPaymentsCount}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">High-Risk Withdrawals</span>
                  <span className="font-mono font-semibold text-amber-400">
                    {overview.flaggedWithdrawalsCount}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Flagged Referrals</span>
                  <span className="font-mono font-semibold text-amber-400">
                    {overview.flaggedReferralsCount}
                  </span>
                </div>
              </div>
            </GlassCard>
          </div>
        </div>
      ) : tab === 'users' ? (
        <GlassCard className="p-6 space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadTab('users');
            }}
            className="flex flex-wrap gap-2"
          >
            <div className="w-72">
              <GlassInput
                placeholder="Search email, username, UID, ref code…"
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
              />
            </div>
            <GlassButton type="submit" size="sm" variant="secondary">
              Search
            </GlassButton>
          </form>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-slate-400">
                  <th className="py-2 pr-3">User</th>
                  <th className="py-2 pr-3">Role</th>
                  <th className="py-2 pr-3">Account</th>
                  <th className="py-2 pr-3">Verification</th>
                  <th className="py-2 pr-3">Matrix</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {users.map((u) => (
                  <tr key={u.uid}>
                    <td className="py-3 pr-3">
                      <div className="font-semibold">@{u.username}</div>
                      <div className="text-[11px] text-slate-400">{u.email}</div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-[10px] font-mono text-slate-400" title={u.uid}>
                          UID: {shortHash(u.uid, 10, 6)}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(u.uid);
                              setCopiedAdminUid(u.uid);
                              setTimeout(
                                () => setCopiedAdminUid((prev) => (prev === u.uid ? null : prev)),
                                2500
                              );
                            } catch {
                              // Clipboard unavailable
                            }
                          }}
                          aria-label="Copy user ID"
                          title="Copy exact User UID"
                          className="h-6 w-6 rounded-lg flex items-center justify-center hover:bg-gold/15 text-burgundy dark:text-gold transition cursor-pointer"
                        >
                          {copiedAdminUid === u.uid ? (
                            <Check className="h-3.5 w-3.5 text-emerald-teal" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                        {copiedAdminUid === u.uid && (
                          <span className="text-[10px] font-medium text-emerald-teal">Copied</span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 pr-3 uppercase font-mono text-[11px]">{u.role}</td>
                    <td className="py-3 pr-3"><StatusBadge status={u.accountStatus} /></td>
                    <td className="py-3 pr-3"><StatusBadge status={u.verificationStatus} /></td>
                    <td className="py-3 pr-3 font-mono">
                      {u.matrixSequence ? `#${u.matrixSequence} (L${u.matrixLevel})` : '—'}
                    </td>
                    <td className="py-3 text-right space-x-1.5 whitespace-nowrap">
                      {u.verificationStatus !== 'verified' && (
                        <GlassButton
                          size="sm"
                          variant="success"
                          onClick={() =>
                            setConfirmModal({
                              title: `Verify @${u.username}`,
                              description:
                                'Approving verification enables financial operations and assigns the next atomic global 2×2 BFS matrix position.',
                              onConfirm: async (reason) => {
                                await apiRequest(`/admin/users/${u.uid}/verify`, {
                                  method: 'POST',
                                  body: { verificationStatus: 'verified', reason },
                                });
                              },
                            })
                          }
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Verify
                        </GlassButton>
                      )}
                      {isFinanceOrSuper && (
                        <GlassButton
                          size="sm"
                          variant={u.accountStatus === 'suspended' ? 'secondary' : 'danger'}
                          onClick={() =>
                            setConfirmModal({
                              title:
                                u.accountStatus === 'suspended'
                                  ? `Restore @${u.username}`
                                  : `Suspend @${u.username}`,
                              description: 'Change account status with a mandatory audit reason.',
                              onConfirm: async (reason) => {
                                await apiRequest(`/admin/users/${u.uid}/status`, {
                                  method: 'POST',
                                  body: {
                                    accountStatus:
                                      u.accountStatus === 'suspended' ? 'active' : 'suspended',
                                    reason,
                                  },
                                });
                              },
                            })
                          }
                        >
                          {u.accountStatus === 'suspended' ? 'Restore' : 'Suspend'}
                        </GlassButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      ) : tab === 'payments' ? (
        <GlassCard className="p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">NOWPayments Deposit Records</h2>
            {isFinanceOrSuper && (
              <GlassButton
                size="sm"
                variant="secondary"
                onClick={() =>
                  downloadAuthorizedCsv('/admin/reports/export?type=payments', 'ena-payments.csv')
                }
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </GlassButton>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-slate-400">
                  <th className="py-2 pr-3">Payment ID</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2 pr-3">Currency / Net</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Credited</th>
                  <th className="py-2 pr-3">Created</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {payments.map((p) => (
                  <tr key={p.paymentId}>
                    <td className="py-3 pr-3 font-mono">{shortHash(p.paymentId, 8, 4)}</td>
                    <td className="py-3 pr-3 font-mono font-semibold">
                      {formatUsd(p.requestedAmountCents)}
                    </td>
                    <td className="py-3 pr-3 font-mono uppercase">
                      {p.expectedCurrency} · {p.network}
                    </td>
                    <td className="py-3 pr-3"><StatusBadge status={p.paymentStatus} /></td>
                    <td className="py-3 pr-3">{p.credited ? 'Yes' : 'No'}</td>
                    <td className="py-3 pr-3 text-slate-500">{formatDate(p.createdAt)}</td>
                    <td className="py-3 text-right">
                      {isFinanceOrSuper && (
                        <GlassButton
                          size="sm"
                          variant="secondary"
                          onClick={async () => {
                            await apiRequest(`/admin/payments/${p.paymentId}/reconcile`, {
                              method: 'POST',
                            });
                            await loadTab('payments');
                          }}
                        >
                          Reconcile
                        </GlassButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      ) : tab === 'withdrawals' ? (
        <GlassCard className="p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">Withdrawal Review Queue</h2>
            {isFinanceOrSuper && (
              <GlassButton
                size="sm"
                variant="secondary"
                onClick={() =>
                  downloadAuthorizedCsv(
                    '/admin/reports/export?type=withdrawals',
                    'ena-withdrawals.csv'
                  )
                }
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </GlassButton>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-slate-400">
                  <th className="py-2 pr-3">ID</th>
                  <th className="py-2 pr-3">Gross / Net</th>
                  <th className="py-2 pr-3">Destination</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Risk</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {withdrawals.map((w) => (
                  <tr key={w.withdrawalId}>
                    <td className="py-3 pr-3 font-mono">{shortHash(w.withdrawalId, 7, 4)}</td>
                    <td className="py-3 pr-3 font-mono">
                      <div>{formatUsd(w.amountCents)}</div>
                      <div className="text-[10px] text-slate-400">Net {formatUsd(w.netAmountCents)}</div>
                    </td>
                    <td className="py-3 pr-3 font-mono text-[11px]">
                      <div>{shortHash(w.destinationAddress, 8, 6)}</div>
                      <div className="text-slate-400 uppercase">{w.currency} · {w.network}</div>
                    </td>
                    <td className="py-3 pr-3"><StatusBadge status={w.status} /></td>
                    <td className="py-3 pr-3">
                      <StatusBadge status={w.riskStatus} />
                      {w.riskFlags.length > 0 && (
                        <div className="text-[10px] text-amber-400 mt-0.5">
                          {w.riskFlags.join(', ')}
                        </div>
                      )}
                    </td>
                    <td className="py-3 text-right space-x-1.5 whitespace-nowrap">
                      {isFinanceOrSuper && w.status === 'pending_review' && (
                        <>
                          <GlassButton
                            size="sm"
                            variant="success"
                            onClick={() =>
                              setConfirmModal({
                                title: 'Submit Payout to NOWPayments',
                                description: `Dispatch ${formatUsd(w.netAmountCents)} to ${w.destinationAddress} (${w.network}). Status becomes "submitted" until provider confirms completion.`,
                                onConfirm: async (note) => {
                                  await apiRequest(`/admin/withdrawals/${w.withdrawalId}/review`, {
                                    method: 'POST',
                                    body: { action: 'approve_and_submit', note },
                                  });
                                },
                              })
                            }
                          >
                            Approve &amp; Send
                          </GlassButton>
                          <GlassButton
                            size="sm"
                            variant="danger"
                            onClick={() =>
                              setConfirmModal({
                                title: 'Reject & Release Funds',
                                description: `Reject withdrawal ${w.withdrawalId} and atomically return ${formatUsd(w.amountCents)} to available balance.`,
                                onConfirm: async (note) => {
                                  await apiRequest(`/admin/withdrawals/${w.withdrawalId}/review`, {
                                    method: 'POST',
                                    body: { action: 'reject', note },
                                  });
                                },
                              })
                            }
                          >
                            Reject
                          </GlassButton>
                        </>
                      )}
                      {isFinanceOrSuper && (w.status === 'submitted' || w.status === 'processing') && (
                        <>
                          <GlassButton
                            size="sm"
                            variant="success"
                            onClick={() =>
                              setConfirmModal({
                                title: 'Manually Confirm Completed Payout',
                                description: `Use only when provider confirmation was verified out-of-band. This posts the final immutable ledger completion for ${w.withdrawalId}.`,
                                onConfirm: async (note) => {
                                  await apiRequest(`/admin/withdrawals/${w.withdrawalId}/review`, {
                                    method: 'POST',
                                    body: { action: 'mark_completed', note },
                                  });
                                },
                              })
                            }
                          >
                            Mark completed
                          </GlassButton>
                          <GlassButton
                            size="sm"
                            variant="danger"
                            onClick={() =>
                              setConfirmModal({
                                title: 'Mark Payout Failed & Release Funds',
                                description: `Use only when the provider confirms definitive failure. This releases reserved funds back to available balance for ${w.withdrawalId}.`,
                                onConfirm: async (note) => {
                                  await apiRequest(`/admin/withdrawals/${w.withdrawalId}/review`, {
                                    method: 'POST',
                                    body: { action: 'mark_failed', note },
                                  });
                                },
                              })
                            }
                          >
                            Mark failed
                          </GlassButton>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      ) : tab === 'bonus' && promoData ? (
        <div className="space-y-6">
          <div>
            <h2 className="text-lg font-bold text-burgundy dark:text-dusty-rose flex items-center gap-2">
              <Award className="h-5 w-5 text-gold" />
              Exclusive Promo Package — Bonus Tracking
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              {promoData.pointsPerReferral} points per activated referral ($20 investment). Incentives unlock automatically when a member reaches the target and they are notified immediately.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <StatCard label="Total Points Issued" value={promoData.totalPoints.toLocaleString()} sublabel="Across all members" icon={<Award className="h-4 w-4" />} accent="gold" />
            <StatCard label="Incentives Unlocked" value={String(promoData.totalUnlocks)} sublabel="All tiers reached" icon={<CheckCircle2 className="h-4 w-4" />} accent="emerald" />
            <StatCard label="Participants" value={String(promoData.members.length)} sublabel="Registered members" icon={<Users className="h-4 w-4" />} accent="sky" />
          </div>

          <GlassCard className="p-6 space-y-3">
            <h3 className="text-base font-semibold">Incentive Tiers</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {promoData.tiers.map((t) => (
                <div key={t.tier} className="glass-panel-subtle rounded-xl p-3 text-xs flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-burgundy dark:text-dusty-rose">{t.title}</div>
                    <div className="text-slate-400">{t.reward}</div>
                  </div>
                  <span className="font-mono font-bold text-gold shrink-0">{t.targetPoints.toLocaleString()} pts</span>
                </div>
              ))}
            </div>
          </GlassCard>

          <GlassCard className="p-6 space-y-3">
            <h3 className="text-base font-semibold">Member Progress</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-slate-400">
                    <th className="py-2 pr-3">Member</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3 text-right">Active Referrals</th>
                    <th className="py-2 pr-3 text-right">Points</th>
                    <th className="py-2">Unlocked Incentives / Award Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {promoData.members.map((m) => (
                    <tr key={m.uid}>
                      <td className="py-3 pr-3">
                        <div className="font-semibold">@{m.username}</div>
                        <div className="text-[11px] text-slate-400 font-mono" title={m.uid}>
                          UID: {shortHash(m.uid, 10, 6)}
                        </div>
                      </td>
                      <td className="py-3 pr-3"><StatusBadge status={m.accountStatus} /></td>
                      <td className="py-3 pr-3 text-right font-mono">{m.activeReferrals}</td>
                      <td className="py-3 pr-3 text-right font-mono font-semibold text-gold">
                        {m.points.toLocaleString()}
                      </td>
                      <td className="py-3">
                        {m.unlockedTiers.length === 0 ? (
                          <span className="text-slate-400">None yet</span>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {m.unlockedTiers.map((tierNum) => {
                              const t = promoData.tiers.find((x) => x.tier === tierNum);
                              const awarded = m.awardedTiers.includes(tierNum);
                              return isSuper && !awarded ? (
                                <GlassButton
                                  key={tierNum}
                                  size="sm"
                                  variant="success"
                                  title={`Mark ${t?.title} as awarded`}
                                  onClick={async () => {
                                    await apiRequest(`/admin/promo/${m.uid}/award`, {
                                      method: 'POST',
                                      body: { tier: tierNum },
                                    });
                                    await loadTab('bonus');
                                  }}
                                >
                                  Award T{tierNum}: {t?.reward}
                                </GlassButton>
                              ) : (
                                <StatusBadge key={tierNum} status={awarded ? 'paid' : 'unlocked'} />
                              );
                            })}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </GlassCard>
        </div>
      ) : tab === 'flagged' && flagged ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <GlassCard className="p-6 space-y-3">
            <h3 className="text-base font-semibold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-400" />
              Flagged Payments ({flagged.flaggedPayments.length})
            </h3>
            {flagged.flaggedPayments.map((p) => (
              <div key={p.paymentId} className="glass-panel-subtle rounded-xl p-3 text-xs">
                <div className="flex justify-between font-mono">
                  <span>{shortHash(p.paymentId, 8, 4)}</span>
                  <StatusBadge status={p.paymentStatus} />
                </div>
                <div className="text-rose-400 mt-1">{p.flagReason}</div>
              </div>
            ))}
          </GlassCard>
          <GlassCard className="p-6 space-y-3">
            <h3 className="text-base font-semibold">
              High-Risk Withdrawals ({flagged.highRiskWithdrawals.length})
            </h3>
            {flagged.highRiskWithdrawals.map((w) => (
              <div key={w.withdrawalId} className="glass-panel-subtle rounded-xl p-3 text-xs">
                <div className="flex justify-between font-mono">
                  <span>{formatUsd(w.amountCents)}</span>
                  <StatusBadge status={w.status} />
                </div>
                <div className="text-amber-400 mt-1">{w.riskFlags.join(', ')}</div>
              </div>
            ))}
          </GlassCard>
          <GlassCard className="p-6 space-y-3">
            <h3 className="text-base font-semibold">
              Flagged Referrals ({flagged.flaggedReferrals.length})
            </h3>
            {flagged.flaggedReferrals.map((r) => (
              <div key={r.referralId} className="glass-panel-subtle rounded-xl p-3 text-xs">
                <div className="font-semibold">@{r.referredUsername}</div>
                <div className="text-amber-400">{r.flagReasons.join(', ')}</div>
              </div>
            ))}
          </GlassCard>
          <GlassCard className="p-6 space-y-3">
            <h3 className="text-base font-semibold">
              Suspicious Sign-Ins ({flagged.suspiciousLogins.length})
            </h3>
            {flagged.suspiciousLogins.map((l) => (
              <div key={l.eventId} className="glass-panel-subtle rounded-xl p-3 text-xs">
                <div className="font-semibold">{l.email} — {l.deviceLabel}</div>
                <div className="text-amber-400">{l.flags.join(', ')} · {formatDate(l.createdAt)}</div>
              </div>
            ))}
          </GlassCard>
        </div>
      ) : tab === 'audit' ? (
        <GlassCard className="p-6 space-y-4">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <FileText className="h-4 w-4 text-gold" />
            Immutable Administrative Audit Logs
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-slate-400">
                  <th className="py-2 pr-3">Timestamp</th>
                  <th className="py-2 pr-3">Admin</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2 pr-3">Target</th>
                  <th className="py-2">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {auditLogs.map((l) => (
                  <tr key={l.logId}>
                    <td className="py-2.5 pr-3 whitespace-nowrap text-slate-400">
                      {formatDate(l.timestamp)}
                    </td>
                    <td className="py-2.5 pr-3">{l.adminEmail} ({l.adminRole})</td>
                    <td className="py-2.5 pr-3 font-mono text-gold">{l.action}</td>
                    <td className="py-2.5 pr-3 font-mono">{l.affectedCollection}/{shortHash(l.affectedRecord, 6, 4)}</td>
                    <td className="py-2.5">{l.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      ) : tab === 'config' && config ? (
        <GlassCard className="p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Settings className="h-4 w-4 text-gold" />
              System Limits &amp; Supported Currencies
            </h2>
            {!isSuper && (
              <span className="text-xs text-amber-400">Read-only (super_admin required to modify)</span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="glass-panel-subtle rounded-xl p-3">
              <div className="text-slate-400">Cooling-off Period</div>
              <div className="text-lg font-bold font-mono">{config.withdrawalCoolingOffHours}h</div>
            </div>
            <div className="glass-panel-subtle rounded-xl p-3">
              <div className="text-slate-400">High-Risk Threshold</div>
              <div className="text-lg font-bold font-mono">
                {formatUsd(config.highRiskWithdrawalThresholdCents)}
              </div>
            </div>
            <div className="glass-panel-subtle rounded-xl p-3">
              <div className="text-slate-400">Max Daily Withdrawal</div>
              <div className="text-lg font-bold font-mono">
                {formatUsd(config.maxDailyWithdrawalUsdCents)}
              </div>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-slate-400">
                  <th className="py-2 pr-3">Asset</th>
                  <th className="py-2 pr-3">Network</th>
                  <th className="py-2 pr-3">Deposit Range</th>
                  <th className="py-2 pr-3">Withdrawal Range</th>
                  <th className="py-2 pr-3">Fee</th>
                  <th className="py-2">Enabled</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {config.supportedCurrencies.map((c) => (
                  <tr key={`${c.code}-${c.network}`}>
                    <td className="py-2.5 pr-3 font-semibold">{c.name}</td>
                    <td className="py-2.5 pr-3 font-mono">{c.networkLabel}</td>
                    <td className="py-2.5 pr-3 font-mono">
                      {formatUsd(c.minDepositUsdCents)} – {formatUsd(c.maxDepositUsdCents)}
                    </td>
                    <td className="py-2.5 pr-3 font-mono">
                      {formatUsd(c.minWithdrawalUsdCents)} – {formatUsd(c.maxWithdrawalUsdCents)}
                    </td>
                    <td className="py-2.5 pr-3 font-mono">
                      {(c.withdrawalFeeBps / 100).toFixed(2)}% + {formatUsd(c.withdrawalFixedFeeCents)}
                    </td>
                    <td className="py-2.5">
                      <StatusBadge status={c.enabled ? 'active' : 'closed'} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      ) : tab === 'tickets' ? (
        <GlassCard className="p-6 space-y-3">
          <h2 className="text-base font-semibold">Support Ticket Queue</h2>
          {tickets.map((t) => (
            <div key={t.ticketId} className="glass-panel-subtle rounded-xl p-4 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="font-semibold">{t.subject}</div>
                <div className="text-slate-400">
                  {t.userEmail} · {t.category} · {formatDate(t.updatedAt)}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge status={t.status} />
                {t.status !== 'resolved' && (
                  <GlassButton
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      await apiRequest(`/admin/tickets/${t.ticketId}/status`, {
                        method: 'PATCH',
                        body: { status: 'resolved' },
                      });
                      await loadTab('tickets');
                    }}
                  >
                    Mark resolved
                  </GlassButton>
                )}
              </div>
            </div>
          ))}
        </GlassCard>
      ) : tab === 'ipGroups' ? (
        <GlassCard className="p-6 space-y-4">
          <div>
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Network className="h-4 w-4 text-gold" />
              Registration IP Groups
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Accounts are grouped by their registration IP hash for admin visibility. Multiple
              accounts from the same IP are allowed and never auto-flagged.
            </p>
          </div>
          {ipGroups.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
              No registration IP data available yet.
            </p>
          ) : (
            <div className="space-y-3">
              {ipGroups.map((g) => (
                <div key={g.ipHash} className="glass-panel-subtle rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-slate-500 dark:text-slate-400 truncate">
                      {g.ipHash}
                    </span>
                    <StatusBadge status={g.count > 1 ? 'warning' : 'attributed'} />
                  </div>
                  <div className="text-xs font-semibold">
                    {g.count} {g.count === 1 ? 'account' : 'accounts'} under this IP
                  </div>
                  <div className="space-y-1">
                    {g.members.map((m) => (
                      <div key={m.uid} className="text-xs flex flex-wrap items-center gap-x-3 gap-y-0.5">
                        <span className="font-semibold">@{m.username}</span>
                        <span className="text-slate-500 dark:text-slate-400">{m.email}</span>
                        <span className="text-[10px] text-slate-400">
                          joined {formatDate(m.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </GlassCard>
      ) : tab === 'fundAccount' ? (
        <GlassCard className="p-6 space-y-4 max-w-2xl">
          <div>
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Wallet className="h-4 w-4 text-gold" />
              Fund Member Account (Super Admin)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Adds non-cash funds to a member&apos;s Funded Balance. This does <strong>not</strong> count as a verified crypto deposit or company revenue, and can be used to activate the account ($20) or transferred internally. Every grant is audit-logged.
            </p>
          </div>
          <form onSubmit={fundAccount} className="space-y-3">
            <GlassInput
              label="User UID (exact target — recommended)"
              value={fundUid}
              onChange={(e) => setFundUid(e.target.value.trim())}
              disabled={Boolean(fundUsername.trim())}
              placeholder="Paste UID from Users tab, or leave blank to use username"
            />
            <GlassInput
              label="Member username (used when UID is blank)"
              required={!fundUid.trim()}
              value={fundUsername}
              onChange={(e) => setFundUsername(e.target.value.toLowerCase())}
              disabled={Boolean(fundUid.trim())}
              placeholder="username"
            />
            <GlassInput
              label="Amount (USD, multiples of $20)"
              type="number"
              min={20}
              max={10000}
              step={20}
              required
              value={fundAmount}
              onChange={(e) => setFundAmount(e.target.value)}
              hint="$20, $40, $60, … up to $10,000"
            />
            <GlassInput
              label="Audit reason"
              required
              value={fundReason}
              onChange={(e) => setFundReason(e.target.value)}
              placeholder="Why this account is being funded"
            />
            <GlassButton
              type="submit"
              loading={fundingAccount}
              disabled={
                !Number.isFinite(Number(fundAmount)) ||
                Number(fundAmount) < 20 ||
                Number(fundAmount) % 20 !== 0 ||
                Number(fundAmount) > 10000
              }
              className="w-full"
            >
              Fund account
            </GlassButton>
          </form>
        </GlassCard>
      ) : tab === 'broadcast' ? (
        <GlassCard className="p-6 space-y-4 max-w-2xl">
          <div>
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Megaphone className="h-4 w-4 text-gold" />
              Broadcast Message
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Sends an in-app notification to every active member. Suspended accounts are skipped.
            </p>
          </div>
          <form onSubmit={sendBroadcast} className="space-y-3">
            <GlassInput
              label="Title"
              required
              maxLength={80}
              value={broadcastTitle}
              onChange={(e) => setBroadcastTitle(e.target.value)}
              placeholder="e.g. Scheduled maintenance"
            />
            <GlassTextarea
              label="Message"
              required
              maxLength={500}
              value={broadcastMessage}
              onChange={(e) => setBroadcastMessage(e.target.value)}
              placeholder="Write the message members will see in their notifications."
            />
            <GlassPicker
              label="Severity"
              value={broadcastSeverity}
              onChange={setBroadcastSeverity}
              searchable={false}
              options={[
                { value: 'info', label: 'Info' },
                { value: 'success', label: 'Success' },
                { value: 'warning', label: 'Warning' },
                { value: 'error', label: 'Error' },
              ]}
            />
            <GlassButton type="submit" loading={sendingBroadcast} className="w-full">
              Send broadcast
            </GlassButton>
          </form>
        </GlassCard>
      ) : tab === 'autoPool' && poolOverview ? (
        <div className="space-y-6">
          <div>
            <h2 className="text-lg font-bold text-burgundy dark:text-dusty-rose flex items-center gap-2">
              <Waves className="h-5 w-5 text-gold" />
              Auto Pool Management
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              20% of company net revenue is reserved here. When a level fills, set its percentage and split mode, then release to members from the top of the matrix down to that level.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <StatCard label="Pool Reserve" value={formatUsd(poolOverview.finance.reserveCents)} sublabel="Available to distribute" icon={<Waves className="h-4 w-4" />} accent="gold" />
            <StatCard label="Net Revenue" value={formatUsd(poolOverview.finance.netRevenueCents)} sublabel="Verified deposits after commissions" icon={<Award className="h-4 w-4" />} accent="emerald" />
            <StatCard label="Distributed" value={formatUsd(poolOverview.finance.distributedCents)} sublabel="Released to members" icon={<CheckCircle2 className="h-4 w-4" />} accent="sky" />
          </div>

          <GlassCard className="p-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold">Level Percentages (must total 100%)</h3>
                <p className="text-xs text-slate-400">Current total: <strong className={poolTotalPercent === 100 ? 'text-emerald-teal' : 'text-amber-400'}>{poolTotalPercent.toFixed(2)}%</strong></p>
              </div>
              {isSuper && (
                <GlassButton size="sm" loading={poolBusy} disabled={poolTotalPercent !== 100} onClick={savePoolConfig}>
                  Save configuration
                </GlassButton>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2">
              {poolPercents.map((pct, i) => (
                <label key={i} className="glass-panel-subtle rounded-xl p-2 text-xs space-y-1">
                  <span className="text-slate-400">Level {i + 1}</span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      disabled={!isSuper}
                      value={pct}
                      onChange={(e) => setPoolPercents((prev) => prev.map((x, idx) => (idx === i ? Number(e.target.value) : x)))}
                      className="glass-input w-full rounded-lg px-2 py-1 text-xs font-mono"
                    />
                    <span>%</span>
                  </div>
                </label>
              ))}
            </div>
          </GlassCard>

          <GlassCard className="p-6 space-y-3">
            <h3 className="text-base font-semibold">Level Progress &amp; Release</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-slate-400">
                    <th className="py-2 pr-3">Level</th>
                    <th className="py-2 pr-3 text-right">Filled / Required</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Release</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {poolOverview.levels.map((l) => {
                    const period = activePeriodForLevel(l.level);
                    return (
                      <tr key={l.level}>
                        <td className="py-2.5 pr-3 font-semibold">Level {l.level}</td>
                        <td className="py-2.5 pr-3 text-right font-mono">
                          {l.filledPositions.toLocaleString()} / {l.requiredPositions.toLocaleString()}
                        </td>
                        <td className="py-2.5 pr-3">
                          <StatusBadge status={l.released ? 'paid' : l.completed ? 'unlocked' : 'pending'} />
                        </td>
                        <td className="py-2.5 text-right">
                          {period ? (
                            <GlassButton size="sm" loading={poolBusy} disabled={!isSuper} onClick={() => advancePoolPeriod(period)}>
                              {period.stage === 'DRAFT' ? 'Snapshot' : period.stage === 'SNAPSHOTTED' ? 'Calculate' : period.stage === 'CALCULATED' ? 'Review' : period.stage === 'REVIEWED' ? 'Approve' : 'Release funds'}
                            </GlassButton>
                          ) : l.completed && !l.released && isSuper ? (
                            <GlassButton size="sm" variant="secondary" onClick={() => { setReleaseLevel(l.level); setReleasePercent(String(poolPercents[l.level - 1] || 10)); }}>
                              Set % &amp; Release
                            </GlassButton>
                          ) : (
                            <span className="text-slate-500">-</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </GlassCard>

          <GlassCard className="p-6 space-y-3">
            <h3 className="text-base font-semibold">Distribution Events</h3>
            {poolPeriods.length === 0 ? (
              <p className="text-xs text-slate-400">No distribution events yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-slate-400">
                      <th className="py-2 pr-3">Period</th>
                      <th className="py-2 pr-3">Level</th>
                      <th className="py-2 pr-3">Percent / Split</th>
                      <th className="py-2 pr-3 text-right">Funding</th>
                      <th className="py-2 pr-3 text-right">Allocated</th>
                      <th className="py-2 pr-3">Stage</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {poolPeriods.map((p) => (
                      <tr key={p.periodId}>
                        <td className="py-2.5 pr-3 font-mono">{shortHash(p.periodId, 8, 4)}</td>
                        <td className="py-2.5 pr-3">L{p.level}</td>
                        <td className="py-2.5 pr-3">{(p.percentBps / 100).toFixed(2)}% · {p.splitMode}</td>
                        <td className="py-2.5 pr-3 text-right font-mono">{formatUsd(p.fundingCents)}</td>
                        <td className="py-2.5 pr-3 text-right font-mono">{formatUsd(p.allocatedCents)}</td>
                        <td className="py-2.5 pr-3"><StatusBadge status={p.stage === 'POSTED' ? 'paid' : 'pending'} /></td>
                        <td className="py-2.5 text-right">
                          {p.stage !== 'POSTED' && isSuper ? (
                            <GlassButton size="sm" loading={poolBusy} onClick={() => advancePoolPeriod(p)}>Next step</GlassButton>
                          ) : <span className="text-slate-500">{p.stage}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </GlassCard>
        </div>
      ) : null}

      <GlassModal open={releaseLevel !== null} title={`Release Auto Pool — Level ${releaseLevel}`} onClose={() => setReleaseLevel(null)}>
        <div className="space-y-3">
          <p className="text-xs text-slate-400">
            Set the percentage of the Pool Reserve to divide among members from the top of the matrix down to Level {releaseLevel}.
          </p>
          <GlassInput label="Release percentage (%)" type="number" min={0.01} max={100} step="0.01" value={releasePercent} onChange={(e) => setReleasePercent(e.target.value)} />
          <GlassPicker
            label="Split between members"
            value={releaseMode}
            onChange={(v) => setReleaseMode(v as 'equal' | 'weighted')}
            searchable={false}
            options={[
              { value: 'equal', label: 'Split equally' },
              { value: 'weighted', label: 'Give higher matrix levels more' },
            ]}
          />
          <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={boostActiveReferrers}
              onChange={(e) => setBoostActiveReferrers(e.target.checked)}
              className="mt-0.5 accent-burgundy"
            />
            <span>Active referrers (with at least one activated referral) earn 2× more than non-referring members.</span>
          </label>
          <GlassButton loading={poolBusy} className="w-full" onClick={() => releaseLevel !== null && startPoolRelease(releaseLevel)}>
            Create distribution draft
          </GlassButton>
        </div>
      </GlassModal>

      <GlassModal
        open={Boolean(confirmModal)}
        title={confirmModal?.title ?? ''}
        onClose={() => setConfirmModal(null)}
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-300">
            {confirmModal?.description}
          </p>
          <GlassInput
            label="Audit Reason (required)"
            required
            placeholder="Explain why this administrative action is performed"
            value={modalReason}
            onChange={(e) => setModalReason(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <GlassButton variant="ghost" onClick={() => setConfirmModal(null)}>
              Cancel
            </GlassButton>
            <GlassButton
              loading={modalBusy}
              disabled={modalReason.trim().length < 4}
              onClick={runConfirmed}
            >
              Confirm &amp; log action
            </GlassButton>
          </div>
        </div>
      </GlassModal>
    </div>
  );
}
