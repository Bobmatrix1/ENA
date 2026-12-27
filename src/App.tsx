import React, { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { LoadingSpinner } from './components/ui/Glass';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { AdminPage } from './pages/AdminPage';
import { AutoPoolPage } from './pages/AutoPoolPage';
import { ForgotPasswordPage, LoginPage, RegisterPage } from './pages/AuthPages';
import { DashboardPage } from './pages/DashboardPage';
import { MatrixPage } from './pages/MatrixPage';
import { ProfilePage } from './pages/ProfilePage';
import { AdminSkillAcquisitionPage } from './pages/AdminSkillAcquisitionPage';
import { SkillAcquisitionPage } from './pages/SkillAcquisitionPage';
import { VerifyCertificatePage } from './pages/VerifyCertificatePage';
import { ReferralsPage } from './pages/ReferralsPage';
import { SettingsPage } from './pages/SettingsPage';
import { SupportPage } from './pages/SupportPage';
import { TransactionsPage } from './pages/TransactionsPage';
import { WalletPage } from './pages/WalletPage';
import { WithdrawalsPage } from './pages/WithdrawalsPage';

function ProtectedRoute({
  children,
  adminOnly = false,
}: {
  children: React.ReactNode;
  adminOnly?: boolean;
}) {
  const { firebaseUser, profile, loading } = useAuth();
  if (loading) {
    return (
      <div className="liquid-canvas min-h-screen flex items-center justify-center">
        <LoadingSpinner label="Verifying secure session…" />
      </div>
    );
  }
  if (!firebaseUser) {
    return <Navigate to="/login" replace />;
  }
  if (!profile) {
    return <Navigate to="/register" replace />;
  }
  if (adminOnly && !['support', 'finance', 'super_admin'].includes(profile.role)) {
    return <Navigate to="/" replace />;
  }
  return <AppShell>{children}</AppShell>;
}

function PublicOnlyRoute({ children }: { children: React.ReactNode }) {
  const { firebaseUser, profile, loading } = useAuth();
  if (loading) {
    return (
      <div className="liquid-canvas min-h-screen flex items-center justify-center">
        <LoadingSpinner />
      </div>
    );
  }
  // Only leave public pages once a backend profile exists; otherwise /register
  // stays reachable to finish registration (prevents redirect loops).
  if (firebaseUser && profile) return <Navigate to="/" replace />;
  return <>{children}</>;
}

// A fresh browser page load (refresh) lands signed-in users on Home.
// In-app navigation (including Vite HMR) is unaffected: the path is captured once
// per real page load on `window`, so subsequent SPA route changes never re-trigger it.
const INITIAL_PATH_KEY = '__ena_initial_path__';
const win = window as unknown as Record<string, unknown>;
if (!win[INITIAL_PATH_KEY]) win[INITIAL_PATH_KEY] = window.location.pathname;
const INITIAL_PATH = String(win[INITIAL_PATH_KEY]);
const PUBLIC_AUTH_PATHS = ['/login', '/register', '/forgot-password'];
let redirectHandled = false;

function ReloadHomeRedirect() {
  const { firebaseUser, loading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (redirectHandled || loading) return;
    redirectHandled = true;
    const PUBLIC_LANDING_PATHS = ['/join-community/', '/verify-certificate/'];
    if (
      firebaseUser &&
      INITIAL_PATH !== '/' &&
      !PUBLIC_AUTH_PATHS.includes(INITIAL_PATH) &&
      !PUBLIC_LANDING_PATHS.some((p) => INITIAL_PATH.startsWith(p))
    ) {
      navigate('/', { replace: true });
    }
  }, [firebaseUser, loading, navigate]);

  return null;
}

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <ReloadHomeRedirect />
          <Routes>
            <Route path="/login" element={<PublicOnlyRoute><LoginPage /></PublicOnlyRoute>} />
            <Route path="/register" element={<PublicOnlyRoute><RegisterPage /></PublicOnlyRoute>} />
            <Route path="/forgot-password" element={<PublicOnlyRoute><ForgotPasswordPage /></PublicOnlyRoute>} />

            <Route path="/" element={<ProtectedRoute><DashboardPage /></ProtectedRoute>} />
            <Route path="/matrix" element={<ProtectedRoute adminOnly><MatrixPage /></ProtectedRoute>} />
            <Route path="/referrals" element={<ProtectedRoute><ReferralsPage /></ProtectedRoute>} />
            <Route path="/wallet" element={<ProtectedRoute><WalletPage /></ProtectedRoute>} />
            <Route path="/auto-pool" element={<ProtectedRoute><AutoPoolPage /></ProtectedRoute>} />
            <Route path="/skill-acquisition" element={<ProtectedRoute><SkillAcquisitionPage /></ProtectedRoute>} />
            <Route path="/join-community/:inviteCode" element={<ProtectedRoute><SkillAcquisitionPage /></ProtectedRoute>} />
            <Route path="/verify-certificate/:certificateNumber" element={<VerifyCertificatePage />} />
            <Route path="/transactions" element={<ProtectedRoute><TransactionsPage /></ProtectedRoute>} />
            <Route path="/withdrawals" element={<ProtectedRoute><WithdrawalsPage /></ProtectedRoute>} />
            <Route path="/profile" element={<ProtectedRoute><ProfilePage /></ProtectedRoute>} />
            <Route path="/support" element={<ProtectedRoute><SupportPage /></ProtectedRoute>} />
            <Route path="/settings" element={<ProtectedRoute><SettingsPage /></ProtectedRoute>} />
            <Route
              path="/admin"
              element={
                <ProtectedRoute adminOnly>
                  <AdminPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/skills"
              element={
                <ProtectedRoute adminOnly>
                  <AdminSkillAcquisitionPage />
                </ProtectedRoute>
              }
            />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
