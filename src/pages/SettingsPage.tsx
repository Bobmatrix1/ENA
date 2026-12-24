import React, { useEffect, useState } from 'react';
import { Award, Bell, Palette } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { apiRequest, formatUsd } from '../lib/api';
import type { RewardPolicy } from '../types';
import {
  AlertBanner,
  GlassButton,
  GlassCard,
  GlassInput,
  StatusBadge,
} from '../components/ui/Glass';

export function SettingsPage() {
  const { profile, refreshProfile } = useAuth();
  const { theme, setTheme } = useTheme();
  const [displayName, setDisplayName] = useState(profile?.displayName ?? '');
  const [prefs, setPrefs] = useState(
    profile?.notificationPrefs ?? {
      deposits: true,
      withdrawals: true,
      rewards: true,
      security: true,
      emailEnabled: false,
    }
  );
  const [policies, setPolicies] = useState<RewardPolicy[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ items: RewardPolicy[] }>('/rewards/policies')
      .then((res) => setPolicies(res.items))
      .catch(() => undefined);
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    await apiRequest('/me/profile', {
      method: 'PATCH',
      body: { displayName, notificationPrefs: prefs },
    });
    await refreshProfile();
    setSavedMsg('Settings saved successfully.');
    setSaving(false);
  };

  return (
    <div className="space-y-6">
      {savedMsg && <AlertBanner tone="success" title="Saved" message={savedMsg} />}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <GlassCard className="p-6 space-y-5">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Palette className="h-5 w-5 text-gold" />
            Appearance &amp; Profile
          </h2>
          <div className="flex gap-2">
            <GlassButton
              variant={theme === 'dark' ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setTheme('dark')}
            >
              Dark Glass
            </GlassButton>
            <GlassButton
              variant={theme === 'light' ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setTheme('light')}
            >
              Light Glass
            </GlassButton>
          </div>
          <form onSubmit={save} className="space-y-4">
            <GlassInput
              label="Display Name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-burgundy dark:text-dusty-rose">
                <Bell className="h-3.5 w-3.5" />
                Notification Preferences
              </div>
              {(['deposits', 'withdrawals', 'rewards', 'security', 'emailEnabled'] as const).map(
                (key) => (
                  <label key={key} className="flex items-center justify-between text-xs glass-panel-subtle rounded-xl px-3 py-2.5 cursor-pointer">
                    <span className="capitalize">
                      {key === 'emailEnabled' ? 'Optional email alerts' : `${key} alerts`}
                    </span>
                    <input
                      type="checkbox"
                      checked={prefs[key]}
                      onChange={(e) =>
                        setPrefs((prev) => ({ ...prev, [key]: e.target.checked }))
                      }
                      className="accent-burgundy"
                    />
                  </label>
                )
              )}
            </div>
            <GlassButton type="submit" loading={saving}>
              Save preferences
            </GlassButton>
          </form>
        </GlassCard>

        <GlassCard className="p-6 space-y-4">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Award className="h-5 w-5 text-emerald-teal" />
            Documented Reward Policies
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            All referral rewards are strictly derived from verified product or service revenue.
            Rewards come from verified product and service sales only.
          </p>
          <div className="space-y-3">
            {policies.map((p) => (
              <div key={p.policyId} className="glass-panel-subtle rounded-xl p-4 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{p.name}</span>
                  <StatusBadge status={p.active ? 'active' : 'closed'} />
                </div>
                <p className="text-slate-500 dark:text-slate-400">{p.description}</p>
                <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-[11px]">
                  <div>
                    Rate:{' '}
                    {p.rewardType === 'percentage'
                      ? `${(p.percentageBps / 100).toFixed(2)}%`
                      : formatUsd(p.fixedAmountCents)}
                  </div>
                  <div>Sale cap: {formatUsd(p.maxRewardCentsPerSale)}</div>
                  <div>Monthly cap: {formatUsd(p.maxMonthlyRewardCents)}</div>
                  <div>Hold: {p.holdingPeriodHours}h</div>
                </div>
              </div>
            ))}
          </div>
        </GlassCard>
      </div>
    </div>
  );
}
