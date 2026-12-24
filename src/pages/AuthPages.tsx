import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Lock, Mail, RefreshCw, UserPlus } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { apiRequest } from '../lib/api';
import { COUNTRIES } from '../lib/countries';
import {
  AlertBanner,
  GlassButton,
  GlassCard,
  GlassInput,
  GlassPicker,
  ThemeToggle,
} from '../components/ui/Glass';
import logo from '../assets/logo.png';

function generateCaptcha(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function CaptchaField({
  value,
  onChange,
  captcha,
  onRefresh,
  label = 'Security code',
}: {
  value: string;
  onChange: (v: string) => void;
  captcha: string;
  onRefresh: () => void;
  label?: string;
}) {
  return (
    <div className="space-y-1.5">
      <span className="block text-xs font-medium uppercase tracking-wider text-burgundy dark:text-dusty-rose">
        {label}
      </span>
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0 glass-panel-subtle rounded-xl px-3 py-3 sm:py-2.5 flex items-center justify-between gap-2 border border-gold/35">
          <div className="font-mono text-lg sm:text-xl font-bold tracking-[0.25em] sm:tracking-[0.35em] text-burgundy dark:text-gold select-none">
            {captcha}
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="h-9 w-9 shrink-0 rounded-lg flex items-center justify-center hover:bg-white/10 text-slate-500 dark:text-slate-300"
            aria-label="Refresh security code"
            title="Refresh security code"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
        <input
          className="glass-input w-28 sm:w-32 shrink-0 rounded-xl px-3 py-3 sm:py-2.5 text-sm font-mono tracking-widest placeholder:text-slate-400 dark:placeholder:text-slate-500"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
          placeholder="0000"
          inputMode="numeric"
          autoComplete="off"
          required
          maxLength={4}
          pattern="\d{4}"
        />
      </div>
      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        Enter the 4-digit security code shown.
      </p>
    </div>
  );
}

function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  const { theme, toggleTheme } = useTheme();
  return (
    <div className="liquid-canvas min-h-[100dvh] flex flex-col items-center justify-center p-3 sm:p-6 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div className="w-full max-w-md flex items-center justify-end mb-3 sm:mb-4">
        <ThemeToggle theme={theme} onToggle={toggleTheme} />
      </div>

      <GlassCard strong className="auth-card-glow w-full max-w-md p-6 sm:p-8 space-y-5">
        <div className="flex flex-col items-center text-center space-y-3">
          <img
            src={logo}
            alt="ENA logo"
            className="h-20 sm:h-24 w-auto max-w-[260px] object-contain drop-shadow-xl"
          />
          <div className="space-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-burgundy dark:text-dusty-rose">
              {title}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>
          </div>
        </div>
        {children}
      </GlassCard>

      <div className="mt-5 text-xs text-slate-500 dark:text-slate-400 text-center">
        ENA
      </div>
    </div>
  );
}

export function LoginPage() {
  const { login, configured } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState(generateCaptcha);
  const [captchaInput, setCaptchaInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const refreshCaptcha = () => {
    setCaptcha(generateCaptcha());
    setCaptchaInput('');
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (captchaInput.trim() !== captcha) {
      setErr('Security code is incorrect. Please enter the current 4-digit code.');
      refreshCaptcha();
      return;
    }
    setLoading(true);
    try {
      await login(email, password);
      navigate('/');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to sign in.');
      refreshCaptcha();
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="member login"
      subtitle="put in your credentials to login"
    >
      {!configured && (
        <AlertBanner
          tone="warning"
          title="Environment configuration required"
          message="Set VITE_FIREBASE_* values in .env.local to connect Firebase Authentication."
        />
      )}
      {err && <AlertBanner tone="error" title="Sign-in failed" message={err} />}
      <form onSubmit={onSubmit} className="space-y-4">
        <GlassInput
          label="Email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@domain.com"
        />
        <GlassInput
          label="Password"
          labelAction={
            <Link
              to="/forgot-password"
              className="text-[11px] font-semibold normal-case tracking-normal text-burgundy dark:text-gold hover:underline"
            >
              Forgot password?
            </Link>
          }
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Enter password"
        />
        <CaptchaField
          value={captchaInput}
          onChange={setCaptchaInput}
          captcha={captcha}
          onRefresh={refreshCaptcha}
        />
        <GlassButton type="submit" loading={loading} className="w-full" size="lg">
          <Lock className="h-4 w-4" />
          Login
        </GlassButton>
      </form>
      <p className="text-center text-xs text-slate-500 dark:text-slate-400">
        Don&apos;t have an account?{' '}
        <Link to="/register" className="font-semibold text-burgundy dark:text-gold hover:underline">
          Register
        </Link>
      </p>
    </AuthLayout>
  );
}

export function RegisterPage() {
  const { register, configured, firebaseUser } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const refCodeFromLink = (params.get('ref') ?? '').trim().toUpperCase();
  const sponsorFromLink = (params.get('sponsor') ?? '').trim().toLowerCase();

  const [sponsorUsername, setSponsorUsername] = useState(sponsorFromLink);
  const [username, setUsername] = useState('');
  const [firstName, setFirstName] = useState('');
  const [email, setEmail] = useState(firebaseUser?.email ?? '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [country, setCountry] = useState('');
  const [captcha, setCaptcha] = useState(generateCaptcha);
  const [captchaInput, setCaptchaInput] = useState('');
  const [referralCode, setReferralCode] = useState(refCodeFromLink);
  const [bootstrapAvailable, setBootstrapAvailable] = useState(false);
  const [bootstrapChecked, setBootstrapChecked] = useState(false);
  const [sponsorStatus, setSponsorStatus] = useState<{
    checked: boolean;
    valid: boolean;
    username?: string | null;
    fromLink?: boolean;
  }>({ checked: false, valid: false });
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);


  const refreshCaptcha = () => {
    setCaptcha(generateCaptcha());
    setCaptchaInput('');
  };

  // Bootstrap mode: if no users exist yet, the first account can register without sponsor.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiRequest<{ bootstrapAvailable: boolean }>('/auth/bootstrap-status', {
          requireAuth: false,
        });
        if (!cancelled) setBootstrapAvailable(Boolean(res.bootstrapAvailable));
      } catch {
        if (!cancelled) setBootstrapAvailable(false);
      } finally {
        if (!cancelled) setBootstrapChecked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // If user arrived via referral link (?ref=CODE), resolve sponsor and prefill.
  useEffect(() => {
    const code = refCodeFromLink;
    if (!code) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiRequest<{ valid: boolean; sponsorUsername: string | null }>(
          `/referrals/validate/${encodeURIComponent(code)}`,
          { requireAuth: false }
        );
        if (cancelled) return;
        if (res.valid && res.sponsorUsername) {
          setSponsorUsername(res.sponsorUsername);
          setReferralCode(code);
          setSponsorStatus({ checked: true, valid: true, username: res.sponsorUsername, fromLink: true });
        } else {
          setSponsorStatus({ checked: true, valid: false, fromLink: true });
        }
      } catch {
        if (!cancelled) setSponsorStatus({ checked: false, valid: false });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refCodeFromLink]);

  // Validate sponsor username (manual entry or link-resolved).
  useEffect(() => {
    const name = sponsorUsername.trim().toLowerCase();
    if (!name || name.length < 3) {
      if (!refCodeFromLink) setSponsorStatus({ checked: false, valid: false });
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await apiRequest<{
          valid: boolean;
          sponsorUsername: string | null;
          referralCode: string | null;
        }>(`/referrals/validate-sponsor/${encodeURIComponent(name)}`, { requireAuth: false });
        setSponsorStatus({ checked: true, valid: res.valid, username: res.sponsorUsername, fromLink: !!refCodeFromLink });
        if (res.valid && res.referralCode && !refCodeFromLink) {
          setReferralCode(res.referralCode);
        }
        if (!res.valid && !refCodeFromLink) {
          setReferralCode('');
        }
      } catch {
        setSponsorStatus({ checked: false, valid: false });
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [sponsorUsername, refCodeFromLink]);

  const sponsorLocked = Boolean(refCodeFromLink && sponsorStatus.valid);
  const sponsorRequired = !bootstrapAvailable;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);

    if (sponsorRequired) {
      if (!sponsorUsername.trim()) {
        setErr('Sponsor username is required. Use a sponsor referral link or enter a registered sponsor username.');
        return;
      }
      if (!sponsorStatus.valid) {
        setErr('Please enter a valid registered sponsor username.');
        return;
      }
    } else if (sponsorUsername.trim() && !sponsorStatus.valid) {
      // Bootstrap mode: sponsor is optional, but if entered it must be valid.
      setErr('Sponsor username was entered but is not valid. Clear it or enter a valid sponsor.');
      return;
    }
    if (username.trim().length < 3) {
      setErr('Username must be at least 3 characters.');
      return;
    }
    if (!firstName.trim()) {
      setErr('First name is required.');
      return;
    }
    if (!country) {
      setErr('Please select your country.');
      return;
    }
    if (password.length < 6) {
      setErr('Password must be at least 6 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setErr('Password and confirm password do not match.');
      return;
    }
    if (captchaInput.trim() !== captcha) {
      setErr('Security code is incorrect. Please enter the current 4-digit code.');
      refreshCaptcha();
      return;
    }

    setLoading(true);
    try {
      await register({
        email,
        password,
        username,
        firstName,
        country,
        sponsorUsername,
        referralCode: referralCode || undefined,
      });
      navigate('/');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Registration failed.');
      refreshCaptcha();
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="member registration"
      subtitle="enter your details below to register your account"
    >
      {!configured && (
        <AlertBanner
          tone="warning"
          title="Environment configuration required"
          message="Set VITE_FIREBASE_* values in .env.local to connect Firebase Authentication."
        />
      )}
      {err && <AlertBanner tone="error" title="Registration error" message={err} />}
      <form onSubmit={onSubmit} className="space-y-3.5">
        <div className="space-y-1">
          <GlassInput
            label="Enter sponsor username"
            required={sponsorRequired}
            value={sponsorUsername}
            onChange={(e) => setSponsorUsername(e.target.value.toLowerCase())}
            placeholder={bootstrapAvailable ? 'optional for first account' : 'sponsor_username'}
            disabled={sponsorLocked}
            hint={
              sponsorLocked
                ? 'Sponsor prefilled from your referral link.'
                : bootstrapAvailable
                  ? 'Bootstrap mode: this is the first account, so sponsor is not required.'
                  : !bootstrapChecked
                    ? 'Checking registration mode...'
                    : 'Required. Use your sponsor/upline username.'
            }
          />
          {bootstrapAvailable && !sponsorLocked && (
            <div className="text-xs text-emerald-teal dark:text-emerald-teal">
              First account setup detected. You can register now without a sponsor.
            </div>
          )}
          {sponsorStatus.checked && sponsorUsername.trim() && (
            <div
              className={`flex items-center gap-1.5 text-xs ${
                sponsorStatus.valid
                  ? 'text-emerald-teal dark:text-emerald-teal'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {sponsorStatus.valid
                ? `Valid sponsor: @${sponsorStatus.username}`
                : 'Sponsor username not found or unavailable.'}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <GlassInput
            label="Enter your username"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="your_username"
            pattern="^[a-zA-Z0-9_]{3,24}$"
          />
          <GlassInput
            label="Enter your first name"
            required
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            placeholder="First name"
          />
        </div>

        <GlassInput
          label="Enter your email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@domain.com"
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <GlassInput
            label="Enter password"
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 6 characters"
          />
          <GlassInput
            label="Confirm password"
            type="password"
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Confirm password"
          />
        </div>

        <GlassPicker
          label="Select country"
          value={country}
          onChange={setCountry}
          options={COUNTRIES.map((c) => ({ value: c, label: c }))}
          placeholder="Select your country"
          searchable
        />

        <CaptchaField
          value={captchaInput}
          onChange={setCaptchaInput}
          captcha={captcha}
          onRefresh={refreshCaptcha}
        />

        <GlassButton type="submit" loading={loading} className="w-full" size="lg">
          <UserPlus className="h-4 w-4" />
          Register account
        </GlassButton>
      </form>
      <p className="text-center text-xs text-slate-500 dark:text-slate-400">
        Already registered?{' '}
        <Link to="/login" className="font-semibold text-burgundy dark:text-gold hover:underline">
          Login
        </Link>
      </p>
    </AuthLayout>
  );
}

export function ForgotPasswordPage() {
  const { resetPassword } = useAuth();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setLoading(true);
    try {
      await resetPassword(email);
      setSent(true);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to send reset email.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Reset password"
      subtitle="Enter your account email and we will send a secure password reset link."
    >
      {sent && (
        <AlertBanner
          tone="success"
          title="Reset email sent"
          message="Check your inbox for instructions to choose a new password."
        />
      )}
      {err && <AlertBanner tone="error" title="Error" message={err} />}
      <form onSubmit={onSubmit} className="space-y-4">
        <GlassInput
          label="Email address"
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@domain.com"
        />
        <GlassButton type="submit" loading={loading} className="w-full" size="lg">
          <Mail className="h-4 w-4" />
          Send reset link
        </GlassButton>
      </form>
      <p className="text-center text-xs text-slate-500 dark:text-slate-400">
        <Link to="/login" className="font-semibold text-burgundy dark:text-gold hover:underline">
          Back to sign in
        </Link>
      </p>
    </AuthLayout>
  );
}

