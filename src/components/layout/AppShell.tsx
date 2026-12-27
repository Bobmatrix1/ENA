import React, { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import logo from '../../assets/logo.png';
import {
  ArrowDownUp,
  ArrowUpRight,
  Bell,
  GitFork,
  GraduationCap,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  Waves,
  User,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { apiRequest, formatDate } from '../../lib/api';
import type { NotificationItem } from '../../types';
import { GlassCard, ThemeToggle, cx } from '../ui/Glass';

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, exact: true },
  { to: '/referrals', label: 'Referrals', icon: Users },
  { to: '/wallet', label: 'Wallet', icon: Wallet },
  { to: '/auto-pool', label: 'Auto Pool', icon: Waves },
  { to: '/skill-acquisition', label: 'Skill Acquisition', icon: GraduationCap },
  { to: '/transactions', label: 'Transactions', icon: ArrowDownUp },
  { to: '/withdrawals', label: 'Withdrawals', icon: ArrowUpRight },
  { to: '/profile', label: 'Profile', icon: User },
  { to: '/support', label: 'Support', icon: LifeBuoy },
  { to: '/settings', label: 'Settings', icon: Settings },
];

// Five primary destinations for the mobile bottom bar.
const MOBILE_NAV_ITEMS = [
  { to: '/', label: 'Home', icon: LayoutDashboard, exact: true },
  { to: '/auto-pool', label: 'Auto Pool', icon: Waves },
  { to: '/wallet', label: 'Wallet', icon: Wallet },
  { to: '/referrals', label: 'Referrals', icon: Users },
  { to: '/profile', label: 'Profile', icon: User },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { profile, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const notifRef = useRef<HTMLDivElement | null>(null);

  const isAdmin = Boolean(
    profile && ['support', 'finance', 'super_admin'].includes(profile.role)
  );

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  const loadNotifications = async () => {
    if (!profile) return;
    try {
      const res = await apiRequest<{ items: NotificationItem[] }>('/notifications');
      setNotifications(res.items);
    } catch {
      // ignore transient polling error
    }
  };

  useEffect(() => {
    loadNotifications();
    const id = setInterval(loadNotifications, 45_000);
    return () => clearInterval(id);
  }, [profile?.uid]);

  const unreadCount = notifications.filter((n) => !n.read).length;

  const markAllRead = async () => {
    await apiRequest('/notifications/read-all', { method: 'POST' });
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  };

  const toggleNotifications = async () => {
    if (notifOpen) {
      setNotifOpen(false);
      return;
    }
    setNotifOpen(true);
    if (!profile) return;
    try {
      const res = await apiRequest<{ items: NotificationItem[] }>('/notifications');
      setNotifications(res.items);
      // Opening the panel counts as viewing: clear unread state and the counter.
      if (res.items.some((n) => !n.read)) {
        await apiRequest('/notifications/read-all', { method: 'POST' });
        setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      }
    } catch {
      // ignore transient error; list keeps previous data
    }
  };

  // Tap/click outside closes the notifications popover.
  useEffect(() => {
    if (!notifOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [notifOpen]);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const SidebarContent = (
    <div className="flex flex-col h-full p-4 gap-5">
      <div className="relative flex items-center justify-center px-2 pt-2 pb-1">
        <img
          src={logo}
          alt="ENA logo"
          className="h-10 w-auto max-w-[170px] object-contain drop-shadow-md"
        />
        <button
          onClick={() => setMobileOpen(false)}
          className="lg:hidden absolute right-0 top-0 h-8 w-8 rounded-lg flex items-center justify-center hover:bg-white/10"
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map(({ to, label, icon: Icon, exact }) => (
          <NavLink
            key={to}
            to={to}
            end={exact}
            className={({ isActive }) =>
              cx(
                'flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all',
                isActive
                  ? 'bg-gradient-to-r from-burgundy/25 to-dusty-rose/20 text-burgundy dark:text-dusty-rose border border-gold/45 shadow-sm shadow-burgundy/20'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-burgundy/5 dark:hover:bg-white/10 border border-transparent'
              )
            }
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span>{label}</span>
          </NavLink>
        ))}

        {isAdmin && (
          <div className="pt-4 mt-4 border-t border-slate-900/10 dark:border-white/10">
            <div className="px-3 mb-2 text-[10px] font-semibold uppercase tracking-widest text-slate-400">
              Administration
            </div>
            <NavLink
              to="/matrix"
              className={({ isActive }) =>
                cx(
                  'flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all',
                  isActive
                    ? 'bg-gradient-to-r from-burgundy/25 to-dusty-rose/20 text-burgundy dark:text-dusty-rose border border-gold/45'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-burgundy/5 dark:hover:bg-white/10 border border-transparent'
                )
              }
            >
              <GitFork className="h-4 w-4 shrink-0" />
              <span>Matrix Tree</span>
            </NavLink>
            <NavLink
              to="/admin/skills"
              className={({ isActive }) =>
                cx(
                  'flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all',
                  isActive
                    ? 'bg-gradient-to-r from-burgundy/30 to-dusty-rose/20 text-burgundy dark:text-dusty-rose border border-gold/45'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-burgundy/5 dark:hover:bg-white/10 border border-transparent'
                )
              }
            >
              <GraduationCap className="h-4 w-4 shrink-0" />
              <span>Skill Training</span>
            </NavLink>
            <NavLink
              to="/admin"
              className={({ isActive }) =>
                cx(
                  'flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all',
                  isActive
                    ? 'bg-gradient-to-r from-burgundy/30 to-dusty-rose/20 text-burgundy dark:text-dusty-rose border border-gold/45'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-burgundy/5 dark:hover:bg-white/10 border border-transparent'
                )
              }
            >
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>Admin Console</span>
            </NavLink>
          </div>
        )}
      </nav>

      <GlassCard subtle className="p-3 space-y-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-8 w-8 shrink-0 rounded-full bg-burgundy/15 dark:bg-gold/15 border border-gold/35 flex items-center justify-center text-xs font-bold uppercase text-burgundy dark:text-gold">
            {(profile?.firstName || profile?.username || 'U').slice(0, 1)}
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold truncate capitalize text-burgundy dark:text-dusty-rose">
              {profile?.firstName || profile?.displayName || 'Account'}
            </div>
            <div className="text-[11px] truncate text-slate-500 dark:text-slate-400 font-mono">
              @{profile?.username}
            </div>
          </div>
        </div>
        <button
          onClick={handleLogout}
          className="w-full flex items-center justify-center gap-2 rounded-xl py-2 text-xs font-medium text-rose-600 dark:text-rose-300 hover:bg-rose-500/10 transition cursor-pointer"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign out
        </button>
      </GlassCard>
    </div>
  );

  return (
    <div className="liquid-canvas flex min-h-screen">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen p-3 pr-0">
        <GlassCard className="h-full">{SidebarContent}</GlassCard>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] h-[100dvh]">
            <GlassCard strong className="h-full">
              {SidebarContent}
            </GlassCard>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 px-3 sm:px-6 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
          <GlassCard className="px-3 sm:px-4 py-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                onClick={() => setMobileOpen(true)}
                className="lg:hidden h-10 w-10 shrink-0 rounded-xl glass-panel-subtle flex items-center justify-center text-slate-700 dark:text-slate-200"
                aria-label="Open menu"
              >
                <Menu className="h-4 w-4" />
              </button>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-burgundy dark:text-dusty-rose truncate">
                  {NAV_ITEMS.find((n) =>
                    n.exact
                      ? location.pathname === n.to
                      : location.pathname.startsWith(n.to) && n.to !== '/'
                  )?.label ?? (location.pathname.startsWith('/admin') ? 'Admin Console' : 'ENA')}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 relative" ref={notifRef}>
              <ThemeToggle theme={theme} onToggle={toggleTheme} />
              <button
                onClick={toggleNotifications}
                aria-label="Notifications"
                className="relative h-10 w-10 rounded-xl glass-panel-subtle flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-white/60 dark:hover:bg-slate-800/70 transition cursor-pointer"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <GlassCard
                  strong
                  className="absolute right-0 top-12 w-[calc(100vw-1.5rem)] max-w-sm sm:w-96 max-h-[min(70dvh,28rem)] overflow-y-auto overscroll-contain p-4 z-50"
                >
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-sm font-semibold">Notifications</span>
                    <div className="flex items-center gap-2">
                      {unreadCount > 0 && (
                        <button
                          onClick={markAllRead}
                          className="text-[11px] font-medium text-burgundy dark:text-gold hover:underline cursor-pointer"
                        >
                          Mark all read
                        </button>
                      )}
                      <button
                        onClick={() => setNotifOpen(false)}
                        className="text-slate-400 hover:text-slate-200 cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  <div className="space-y-2">
                    {notifications.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
                        No notifications yet.
                      </p>
                    ) : (
                      notifications.slice(0, 15).map((n) => (
                        <div
                          key={n.notificationId}
                          className={cx(
                            'rounded-xl p-3 border text-xs',
                            n.read
                              ? 'border-white/5 bg-white/5 opacity-75'
                              : 'border-gold/40 bg-burgundy/15'
                          )}
                        >
                          <div className="font-semibold text-burgundy dark:text-dusty-rose">
                            {n.title}
                          </div>
                          <div className="text-slate-600 dark:text-slate-300 mt-0.5">
                            {n.message}
                          </div>
                          <div className="text-[10px] text-slate-400 mt-1">
                            {formatDate(n.createdAt)}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </GlassCard>
              )}
            </div>
          </GlassCard>
        </header>

        <main className="flex-1 px-3 sm:px-6 pb-28 lg:pb-10 pt-3 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation (floating rounded liquid-glass pill, iOS style) */}
      <nav
        aria-label="Primary"
        className="lg:hidden fixed inset-x-0 bottom-0 z-40 px-4 pb-[max(0.875rem,env(safe-area-inset-bottom))] pointer-events-none"
      >
        <div className="pointer-events-auto mx-auto max-w-md rounded-full glass-nav px-2">
          <div className="grid grid-cols-5 h-[54px]">
            {MOBILE_NAV_ITEMS.map(({ to, label, icon: Icon, exact }) => (
              <NavLink
                key={to}
                to={to}
                end={exact}
                className={({ isActive }) =>
                  cx(
                    'relative flex flex-col items-center justify-center gap-[3px] px-1 text-[9px] font-medium leading-none transition-colors touch-manipulation',
                    isActive
                      ? 'text-burgundy dark:text-gold'
                      : 'text-slate-500 dark:text-slate-400 hover:text-burgundy dark:hover:text-dusty-rose'
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon
                      className={cx('h-5 w-5', isActive && 'drop-shadow-[0_0_6px_rgba(212,175,114,0.35)]')}
                      strokeWidth={isActive ? 2.25 : 1.9}
                    />
                    <span className="truncate max-w-full">{label}</span>
                    <span
                      className={cx(
                        'absolute bottom-[5px] h-1 w-1 rounded-full transition-opacity',
                        isActive ? 'bg-burgundy dark:bg-gold opacity-100' : 'opacity-0'
                      )}
                    />
                  </>
                )}
              </NavLink>
            ))}
          </div>
        </div>
      </nav>
    </div>
  );
}
