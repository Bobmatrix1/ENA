import React, { useEffect, useState } from 'react';
import { Check, Copy, Monitor, Trash2, UserCheck, Wallet } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { apiRequest, formatDate } from '../lib/api';
import type { SavedAddress } from '../types';
import {
  AlertBanner,
  GlassButton,
  GlassCard,
  GlassInput,
  StatusBadge,
} from '../components/ui/Glass';

interface LoginRow {
  eventId: string;
  deviceLabel: string;
  ipHash: string;
  status: string;
  flags: string[];
  createdAt: string;
}

interface SessionRow {
  sessionId: string;
  deviceLabel: string;
  active: boolean;
  lastSeenAt: string;
}

// USDT on TRON (TRC20) addresses start with "T" and are 34 base58 characters.
const USDT_TRC20_PATTERN = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

export function ProfilePage() {
  const { profile, emailVerified, resendVerificationEmail } = useAuth();
  const [logins, setLogins] = useState<LoginRow[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [walletAddress, setWalletAddress] = useState('');
  const [savingAddress, setSavingAddress] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [copiedField, setCopiedField] = useState<'username' | 'uid' | 'adminUid' | null>(null);

  const copyValue = async (value: string, field: 'username' | 'uid' | 'adminUid') => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 2500);
    } catch {
      // Clipboard may be unavailable in insecure context
    }
  };

  const loadSecurity = async () => {
    const [l, s] = await Promise.all([
      apiRequest<{ items: LoginRow[] }>('/auth/login-history'),
      apiRequest<{ items: SessionRow[] }>('/auth/sessions'),
    ]);
    setLogins(l.items);
    setSessions(s.items);
  };

  const loadAddresses = async () => {
    const res = await apiRequest<{ items: SavedAddress[] }>('/withdrawals/addresses');
    setAddresses(res.items);
  };

  useEffect(() => {
    loadSecurity().catch(() => undefined);
    loadAddresses().catch(() => undefined);
  }, []);

  const saveAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    const address = walletAddress.trim();
    if (!USDT_TRC20_PATTERN.test(address)) {
      setMsg({
        tone: 'error',
        text: 'Enter a valid USDT TRC20 (Tron) wallet address. It starts with “T” and is 34 characters long.',
      });
      return;
    }
    setSavingAddress(true);
    try {
      await apiRequest('/withdrawals/addresses', {
        method: 'POST',
        body: {
          label: 'USDT TRC20 wallet',
          currency: 'usdttrc20',
          network: 'TRC20',
          address,
        },
      });
      setWalletAddress('');
      await loadAddresses();
      setMsg({ tone: 'success', text: 'Withdrawal wallet saved.' });
    } catch (err) {
      setMsg({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to save your wallet address.',
      });
    } finally {
      setSavingAddress(false);
    }
  };

  const deleteAddress = async (id: string) => {
    try {
      await apiRequest(`/withdrawals/addresses/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await loadAddresses();
    } catch (err) {
      setMsg({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to remove that address.',
      });
    }
  };

  const revokeSession = async (sessionId: string) => {
    await apiRequest(`/auth/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    await loadSecurity();
  };

  return (
    <div className="space-y-6">
      {msg && (
        <AlertBanner
          tone={msg.tone}
          title={msg.tone === 'success' ? 'Updated' : 'Error'}
          message={msg.text}
        />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <GlassCard className="p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <UserCheck className="h-5 w-5 text-gold" />
              Account Identity
            </h2>
            <StatusBadge status={emailVerified ? 'verified' : 'pending'} />
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="glass-panel-subtle rounded-xl p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Username</span>
                <button
                  type="button"
                  onClick={() => copyValue(profile?.username ?? '', 'username')}
                  aria-label="Copy username"
                  title="Copy username"
                  className="h-7 w-7 rounded-lg flex items-center justify-center hover:bg-gold/15 text-burgundy dark:text-gold transition cursor-pointer"
                >
                  {copiedField === 'username' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-teal" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              <div className="font-mono font-semibold mt-0.5 flex items-center gap-1.5">
                <span>@{profile?.username}</span>
                {copiedField === 'username' && (
                  <span className="text-[10px] font-sans font-medium text-emerald-teal">Copied</span>
                )}
              </div>
            </div>
            <div className="glass-panel-subtle rounded-xl p-3">
              <div className="text-slate-400">Role</div>
              <div className="font-semibold uppercase mt-0.5">{profile?.role}</div>
            </div>
            <div className="glass-panel-subtle rounded-xl p-3">
              <div className="text-slate-400">First Name</div>
              <div className="font-semibold mt-0.5">{profile?.firstName ?? '-'}</div>
            </div>
            <div className="glass-panel-subtle rounded-xl p-3">
              <div className="text-slate-400">Country</div>
              <div className="font-semibold mt-0.5">{profile?.country ?? '-'}</div>
            </div>
            <div className="glass-panel-subtle rounded-xl p-3 col-span-2">
              <div className="text-slate-400">Email Address</div>
              <div className="flex items-center justify-between gap-2 mt-0.5">
                <span className="font-medium break-all">{profile?.email}</span>
                <StatusBadge status={emailVerified ? 'verified' : 'unverified'} />
              </div>
            </div>
            <div className="glass-panel-subtle rounded-xl p-3 col-span-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Unique User ID</span>
                <button
                  type="button"
                  onClick={() => copyValue(profile?.uid ?? '', 'uid')}
                  aria-label="Copy user ID"
                  title="Copy user ID"
                  className="h-7 w-7 rounded-lg flex items-center justify-center hover:bg-gold/15 text-burgundy dark:text-gold transition cursor-pointer"
                >
                  {copiedField === 'uid' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-teal" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              <div className="font-mono text-[11px] break-all mt-0.5 flex items-center gap-2">
                <span>{profile?.uid}</span>
                {copiedField === 'uid' && (
                  <span className="text-[10px] font-sans font-medium text-emerald-teal">Copied</span>
                )}
              </div>
            </div>
          </div>

          {!emailVerified && (
            <div className="space-y-2">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                We&apos;ll update this automatically once your email is verified.
              </p>
              <GlassButton size="sm" variant="secondary" onClick={resendVerificationEmail}>
                Resend verification email
              </GlassButton>
            </div>
          )}
        </GlassCard>

        <GlassCard className="p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <Wallet className="h-5 w-5 text-gold" />
              Withdrawal Wallet
            </h2>
            <StatusBadge status={addresses.length > 0 ? 'active' : 'pending'} />
          </div>

          <AlertBanner
            tone="warning"
            title="USDT TRC20 only"
            message="Only use your USDT TRC20 (Tron) wallet address. Funds sent to any other network or address may be permanently lost."
          />

          <form onSubmit={saveAddress} className="space-y-3">
            <GlassInput
              label="USDT TRC20 wallet address"
              required
              value={walletAddress}
              onChange={(e) => setWalletAddress(e.target.value.trim())}
              placeholder="T..."
              autoComplete="off"
              spellCheck={false}
              hint="Starts with T, 34 characters (TRON network)."
            />
            <GlassButton type="submit" loading={savingAddress} className="w-full">
              Save wallet address
            </GlassButton>
          </form>

          <div className="space-y-2">
            {addresses.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No withdrawal wallet saved yet.
              </p>
            ) : (
              addresses.map((a) => (
                <div
                  key={a.id}
                  className="glass-panel-subtle rounded-xl p-3 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold flex items-center gap-2">
                      {a.label}
                      <span className="text-[10px] uppercase text-slate-400">
                        {a.network}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-400 truncate">
                      {a.address}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => deleteAddress(a.id)}
                    aria-label="Remove address"
                    className="h-8 w-8 shrink-0 rounded-lg flex items-center justify-center text-rose-500 hover:bg-rose-500/10 transition cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </GlassCard>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <GlassCard className="p-6 space-y-4">
          <h3 className="text-base font-semibold flex items-center gap-2">
            <Monitor className="h-4 w-4 text-gold" />
            Active &amp; Recent Sessions
          </h3>
          <div className="space-y-2">
            {sessions.map((s) => (
              <div
                key={s.sessionId}
                className="glass-panel-subtle rounded-xl p-3 flex items-center justify-between gap-2 text-xs"
              >
                <div>
                  <div className="font-semibold">{s.deviceLabel}</div>
                  <div className="text-slate-400">Last seen {formatDate(s.lastSeenAt)}</div>
                </div>
                {s.active ? (
                  <GlassButton size="sm" variant="danger" onClick={() => revokeSession(s.sessionId)}>
                    Revoke
                  </GlassButton>
                ) : (
                  <StatusBadge status="closed" />
                )}
              </div>
            ))}
          </div>
        </GlassCard>

        <GlassCard className="p-6 space-y-4">
          <h3 className="text-base font-semibold">Login History</h3>
          <div className="space-y-2 max-h-80 overflow-y-auto">
            {logins.map((l) => (
              <div
                key={l.eventId}
                className="glass-panel-subtle rounded-xl p-3 flex items-center justify-between gap-2 text-xs"
              >
                <div>
                  <div className="font-semibold">{l.deviceLabel}</div>
                  <div className="text-[11px] font-mono text-slate-400">
                    IP hash: {l.ipHash} · {formatDate(l.createdAt)}
                  </div>
                </div>
                <StatusBadge status={l.status} />
              </div>
            ))}
          </div>
        </GlassCard>
      </div>
    </div>
  );
}
