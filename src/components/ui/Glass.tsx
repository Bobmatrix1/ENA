import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Loader2, Moon, Sun, X } from 'lucide-react';

export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

export function GlassCard({
  children,
  className,
  strong = false,
  subtle = false,
}: {
  children: React.ReactNode;
  className?: string;
  strong?: boolean;
  subtle?: boolean;
}) {
  return (
    <div
      className={cx(
        'rounded-2xl transition-all duration-200',
        strong ? 'glass-panel-strong' : subtle ? 'glass-panel-subtle' : 'glass-panel',
        className
      )}
    >
      {children}
    </div>
  );
}

export interface GlassButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'success';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}

export function GlassButton({
  children,
  className,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  ...rest
}: GlassButtonProps) {
  const sizes = {
    sm: 'px-3 py-1.5 text-xs rounded-xl gap-1.5',
    md: 'px-4 py-2.5 text-sm rounded-xl gap-2',
    lg: 'px-5 py-3 text-sm rounded-2xl gap-2',
  }[size];

  const variants = {
    primary: 'glass-btn-primary font-medium',
    secondary:
      'glass-panel-subtle text-charcoal dark:text-dusty-rose hover:bg-white/70 dark:hover:bg-white/10 font-medium border border-burgundy/15 dark:border-gold/20',
    danger:
      'bg-burgundy hover:bg-[#9c0030] text-pearl border border-gold/40 font-medium shadow-lg shadow-burgundy/30',
    success:
      'bg-emerald-teal hover:brightness-110 text-white border border-emerald-teal/40 font-medium shadow-lg shadow-emerald-teal/25',
    ghost:
      'bg-transparent hover:bg-burgundy/5 dark:hover:bg-white/10 text-slate-700 dark:text-slate-300 font-medium',
  }[variant];

  return (
    <button
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center justify-center whitespace-nowrap cursor-pointer select-none disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-150',
        sizes,
        variants,
        className
      )}
      {...rest}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
}

export function GlassInput({
  label,
  labelAction,
  error,
  hint,
  className,
  ...rest
}: React.InputHTMLAttributes<HTMLInputElement> & {
  label?: string;
  labelAction?: React.ReactNode;
  error?: string;
  hint?: string;
}) {
  return (
    <label className="block space-y-1.5 w-full">
      {label && (
        <span className="flex items-center justify-between gap-2 text-xs font-medium uppercase tracking-wider text-burgundy dark:text-dusty-rose">
          <span>{label}</span>
          {labelAction}
        </span>
      )}
      <input
        className={cx(
          'glass-input w-full rounded-xl px-3.5 py-3 sm:py-2.5 text-sm placeholder:text-slate-400 dark:placeholder:text-slate-500',
          error && 'border-rose-500 focus:border-rose-500',
          className
        )}
        {...rest}
      />
      {error && <span className="block text-xs text-rose-600 dark:text-rose-400">{error}</span>}
      {!error && hint && (
        <span className="block text-xs text-slate-500 dark:text-slate-400">{hint}</span>
      )}
    </label>
  );
}

export function GlassSelect({
  label,
  hint,
  children,
  className,
  ...rest
}: React.SelectHTMLAttributes<HTMLSelectElement> & {
  label?: string;
  hint?: string;
}) {
  return (
    <label className="block space-y-1.5 w-full">
      {label && (
        <span className="block text-xs font-medium uppercase tracking-wider text-burgundy dark:text-dusty-rose">
          {label}
        </span>
      )}
      <select
        className={cx('glass-input w-full rounded-xl px-3.5 py-3 sm:py-2.5 text-sm', className)}
        {...rest}
      >
        {children}
      </select>
      {hint && <span className="block text-xs text-slate-500 dark:text-slate-400">{hint}</span>}
    </label>
  );
}

export interface GlassPickerOption {
  value: string;
  label: string;
}

export function GlassPicker({
  label,
  value,
  options,
  onChange,
  placeholder = 'Select an option',
  hint,
  disabled = false,
  searchable = true,
  className,
}: {
  label?: string;
  value: string;
  options: GlassPickerOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  disabled?: boolean;
  searchable?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = options.find((o) => o.value === value);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)
    );
  }, [options, query]);

  const close = () => {
    setOpen(false);
    setQuery('');
  };

  return (
    <div className={cx('space-y-1.5 w-full', className)}>
      {label && (
        <span className="block text-xs font-medium uppercase tracking-wider text-burgundy dark:text-dusty-rose">
          {label}
        </span>
      )}
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="glass-input w-full rounded-xl px-3.5 py-3 sm:py-2.5 text-sm text-left flex items-center justify-between gap-3 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
      >
        <span
          className={cx(
            'truncate',
            selected
              ? 'text-slate-900 dark:text-slate-100'
              : 'text-slate-400 dark:text-slate-500'
          )}
        >
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-burgundy/70 dark:text-gold/80" />
      </button>
      {hint && <span className="block text-xs text-slate-500 dark:text-slate-400">{hint}</span>}

      <GlassModal open={open} title={label ?? 'Select'} size="sm" onClose={close}>
        <div className="space-y-3">
          {searchable && options.length > 7 && (
            <GlassInput
              label="Search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Type to search..."
              autoFocus
            />
          )}
          <div className="max-h-[min(55dvh,20rem)] overflow-y-auto overscroll-contain space-y-1 pr-1">
            {filtered.length === 0 ? (
              <div className="text-sm text-slate-500 dark:text-slate-400 py-4 text-center">
                No matches found.
              </div>
            ) : (
              filtered.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => {
                    onChange(o.value);
                    close();
                  }}
                  className={cx(
                    'w-full text-left px-3 py-3 sm:py-2.5 rounded-xl text-sm transition border touch-manipulation flex items-center justify-between gap-2',
                    o.value === value
                      ? 'bg-burgundy/15 border-gold/50 text-burgundy dark:text-dusty-rose'
                      : 'border-transparent hover:bg-gold/10 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200'
                  )}
                >
                  <span className="truncate">{o.label}</span>
                  {o.value === value && <Check className="h-4 w-4 shrink-0" />}
                </button>
              ))
            )}
          </div>
        </div>
      </GlassModal>
    </div>
  );
}

export function GlassTextarea({
  label,
  className,
  ...rest
}: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5 w-full">
      {label && (
        <span className="block text-xs font-medium uppercase tracking-wider text-burgundy dark:text-dusty-rose">
          {label}
        </span>
      )}
      <textarea
        className={cx('glass-input w-full rounded-xl px-3.5 py-3 sm:py-2.5 text-sm min-h-[100px]', className)}
        {...rest}
      />
    </label>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const s = (status ?? 'unknown').toLowerCase();
  const tone =
    [
      'verified',
      'active',
      'finished',
      'completed',
      'paid',
      'attributed',
      'success',
      'resolved',
      'posted',
      'healthy',
      'low',
    ].includes(s)
      ? 'bg-emerald-teal/15 text-emerald-teal dark:text-emerald-teal border-emerald-teal/35'
      : [
            'pending',
            'pending_review',
            'waiting',
            'confirming',
            'confirmed',
            'sending',
            'submitted',
            'processing',
            'approved',
            'in_progress',
            'medium',
            'open',
          ].includes(s)
        ? 'bg-gold/20 text-[#7a5b1f] dark:text-gold border-gold/40'
        : [
              'failed',
              'rejected',
              'suspended',
              'expired',
              'underpaid',
              'partially_paid',
              'flagged',
              'suspicious',
              'high',
              'reversed',
              'refunded',
            ].includes(s)
          ? 'bg-burgundy/15 text-burgundy dark:text-dusty-rose border-burgundy/30'
          : 'bg-dusty-rose/25 text-burgundy dark:text-dusty-rose border-gold/35';

  return (
    <span
      className={cx(
        'inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide',
        tone
      )}
    >
      {s.replace(/_/g, ' ')}
    </span>
  );
}

export function StatCard({
  label,
  value,
  sublabel,
  icon,
  accent = 'sky',
}: {
  label: string;
  value: string;
  sublabel?: string;
  icon: React.ReactNode;
  accent?: 'sky' | 'emerald' | 'indigo' | 'amber' | 'rose' | 'burgundy' | 'gold' | 'dustyRose' | 'teal';
}) {
  const accentBg = {
    sky: 'from-burgundy/25 to-dusty-rose/15 text-burgundy dark:text-gold',
    burgundy: 'from-burgundy/25 to-dusty-rose/15 text-burgundy dark:text-dusty-rose',
    gold: 'from-gold/25 to-gold/10 text-[#8a671f] dark:text-gold',
    dustyRose: 'from-dusty-rose/35 to-gold/10 text-burgundy dark:text-dusty-rose',
    teal: 'from-emerald-teal/25 to-emerald-teal/10 text-emerald-teal',
    emerald: 'from-emerald-teal/25 to-emerald-teal/10 text-emerald-teal',
    indigo: 'from-burgundy/25 to-dusty-rose/15 text-burgundy dark:text-gold',
    amber: 'from-gold/25 to-gold/10 text-[#8a671f] dark:text-gold',
    rose: 'from-burgundy/25 to-dusty-rose/15 text-burgundy dark:text-dusty-rose',
  }[accent];

  return (
    <GlassCard className="p-5 flex flex-col justify-between gap-3">
      <div className="flex items-start justify-between gap-3">
        <span className="text-xs font-medium uppercase tracking-wider text-burgundy dark:text-dusty-rose">
          {label}
        </span>
        <div
          className={cx(
            'h-9 w-9 rounded-xl bg-gradient-to-br flex items-center justify-center border border-white/25',
            accentBg
          )}
        >
          {icon}
        </div>
      </div>
      <div>
        <div className="text-2xl font-bold tracking-tight tabular-nums text-burgundy dark:text-dusty-rose">
          {value}
        </div>
        {sublabel && (
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{sublabel}</p>
        )}
      </div>
    </GlassCard>
  );
}

export function GlassModal({
  open,
  title,
  onClose,
  children,
  size = 'lg',
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  size?: 'sm' | 'lg';
}) {
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) return null;

  // Render in a portal on document.body so backdrop-filtered glass ancestors
  // cannot become the containing block for this fixed overlay on mobile.
  return createPortal(
    <div
      className="fixed inset-0 z-[100] h-[100dvh] w-screen flex items-center justify-center p-3 sm:p-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-slate-950/65 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <GlassCard
        strong
        className={cx(
          'w-full my-auto flex flex-col overflow-hidden p-5 sm:p-6 relative',
          'max-h-[calc(100dvh-1.5rem)] sm:max-h-[90vh]',
          size === 'sm' ? 'max-w-sm sm:max-w-md' : 'max-w-lg'
        )}
      >
        <div className="flex items-center justify-between gap-4 mb-4 shrink-0">
          <h3 className="text-lg font-semibold text-burgundy dark:text-dusty-rose">{title}</h3>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className="h-9 w-9 rounded-lg flex items-center justify-center hover:bg-slate-900/10 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain">{children}</div>
      </GlassCard>
    </div>,
    document.body
  );
}

export function AlertBanner({
  tone = 'info',
  title,
  message,
  action,
}: {
  tone?: 'info' | 'warning' | 'error' | 'success';
  title: string;
  message: string;
  action?: React.ReactNode;
}) {
  const styles = {
    info: 'border-gold/40 bg-burgundy/10 text-burgundy dark:text-dusty-rose',
    warning: 'border-gold/45 bg-gold/15 text-[#6b4f15] dark:text-gold',
    error: 'border-burgundy/40 bg-burgundy/12 text-burgundy dark:text-dusty-rose',
    success: 'border-emerald-teal/40 bg-emerald-teal/12 text-emerald-teal dark:text-dusty-rose',
  }[tone];

  return (
    <div
      className={cx(
        'rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 backdrop-blur-md',
        styles
      )}
    >
      <div>
        <div className="text-sm font-semibold">{title}</div>
        <div className="text-xs opacity-90 mt-0.5">{message}</div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="py-12 px-4 text-center flex flex-col items-center gap-3">
      <div className="h-12 w-12 rounded-2xl glass-panel-subtle flex items-center justify-center text-slate-500 dark:text-slate-400">
        {icon}
      </div>
      <div>
        <h4 className="text-sm font-semibold text-burgundy dark:text-dusty-rose">{title}</h4>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm mx-auto">
          {description}
        </p>
      </div>
      {action}
    </div>
  );
}

export function ThemeToggle({
  theme,
  onToggle,
}: {
  theme: 'dark' | 'light';
  onToggle: () => void;
}) {
  return (
    <button
      onClick={onToggle}
      title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
      aria-label="Toggle color theme"
      className="h-10 w-10 rounded-xl glass-panel-subtle flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-white/60 dark:hover:bg-slate-800/70 transition cursor-pointer"
    >
      {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}

export function LoadingSpinner({ label = 'Loading secure data…' }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 gap-3 text-slate-500 dark:text-slate-400">
      <Loader2 className="h-7 w-7 animate-spin text-gold" />
      <span className="text-xs font-medium">{label}</span>
    </div>
  );
}
