import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  type ActionCodeSettings,
  type User,
} from 'firebase/auth';
import { apiRequest } from '../lib/api';
import { auth, isFirebaseConfigured } from '../lib/firebase';
import type { UserProfile } from '../types';

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  financeEligible: boolean;
  emailVerified: boolean;
  loading: boolean;
  configured: boolean;
  error: string | null;
  needsRegistration: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (input: {
    email: string;
    password: string;
    username: string;
    firstName: string;
    country: string;
    sponsorUsername: string;
    referralCode?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  resendVerificationEmail: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Firebase requires action-code URLs to be on an Authorized Domain.
// Local dev hosts (localhost / 127.0.0.1) can be missing from that list, so use
// the default Firebase-hosted link locally and the app domain in production.
function emailActionCodeSettings(path = '/'): ActionCodeSettings | undefined {
  const host = window.location.hostname;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.startsWith('192.168.') ||
    host.startsWith('10.')
  ) {
    return undefined;
  }
  return { url: `${window.location.origin}${path}`, handleCodeInApp: false };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [financeEligible, setFinanceEligible] = useState(false);
  const [emailVerified, setEmailVerified] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [needsRegistration, setNeedsRegistration] = useState(false);
  const registeringRef = useRef(false);

  const loadBackendProfile = useCallback(async () => {
    if (!auth?.currentUser) {
      setProfile(null);
      setFinanceEligible(false);
      setNeedsRegistration(false);
      return;
    }
    try {
      const data = await apiRequest<{ user: UserProfile; financeEligible: boolean }>('/me');
      setProfile(data.user);
      setFinanceEligible(data.financeEligible);
      setNeedsRegistration(false);
      setError(null);
    } catch (err) {
      // Duck-typed check (robust across dev HMR module reloads where instanceof can fail).
      const code = (err as { code?: unknown } | null)?.code;
      if (code === 'PROFILE_NOT_INITIALIZED') {
        setProfile(null);
        setFinanceEligible(false);
        setNeedsRegistration(true);
        setError(null);
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to load account profile.');
    }
  }, []);

  useEffect(() => {
    if (!isFirebaseConfigured || !auth) {
      setLoading(false);
      return;
    }
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      setEmailVerified(Boolean(user?.emailVerified));
      if (user) {
        // Avoid a transient /api/me 403 while the registration request is still running.
        if (!registeringRef.current) await loadBackendProfile();
      } else {
        setProfile(null);
        setFinanceEligible(false);
        setNeedsRegistration(false);
      }
      setLoading(false);
    });
    return () => unsub();
  }, [loadBackendProfile]);

  // Auto-detect email verification: poll the Firebase user while unverified so
  // the UI updates by itself after the user clicks the link in their inbox.
  useEffect(() => {
    if (!auth || !firebaseUser || emailVerified) return;
    const authInstance = auth;
    let cancelled = false;
    const timer = setInterval(async () => {
      const current = authInstance.currentUser;
      if (!current) return;
      try {
        await current.reload();
      } catch {
        return;
      }
      if (cancelled || !current.emailVerified) return;
      try {
        await current.getIdToken(true);
      } catch {
        // Token refresh is retried by the API client on the next call.
      }
      setEmailVerified(true);
    }, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [firebaseUser, emailVerified]);

  // Once Firebase reports a verified email, persist it to the backend profile
  // (and activate a pending account) without any manual button click.
  const needsEmailSync = Boolean(
    emailVerified && (!profile?.emailVerified || profile?.accountStatus === 'pending')
  );
  useEffect(() => {
    if (!needsEmailSync || !firebaseUser || registeringRef.current) return;
    let cancelled = false;
    (async () => {
      try {
        await apiRequest('/auth/verify-email-sync', { method: 'POST' });
      } catch {
        // Profile may not exist yet; the next load will surface it.
      }
      if (!cancelled) await loadBackendProfile();
    })();
    return () => {
      cancelled = true;
    };
  }, [needsEmailSync, firebaseUser, loadBackendProfile]);

  const login = async (email: string, password: string) => {
    if (!auth) throw new Error('Firebase is not configured. Add VITE_FIREBASE_* env variables.');
    await signInWithEmailAndPassword(auth, email.trim(), password);
    try {
      await apiRequest('/auth/login-event', { method: 'POST', body: {} });
    } catch {
      // Non-fatal telemetry failure should not lock out valid user
    }
    await loadBackendProfile();
  };

  const register = async (input: {
    email: string;
    password: string;
    username: string;
    firstName: string;
    country: string;
    sponsorUsername: string;
    referralCode?: string;
  }) => {
    if (!auth) throw new Error('Firebase is not configured. Add VITE_FIREBASE_* env variables.');

    registeringRef.current = true;
    try {
      // Support recovery when Firebase account exists but backend profile creation failed earlier.
      let credUser = auth.currentUser;
      if (!credUser) {
        const cred = await createUserWithEmailAndPassword(auth, input.email.trim(), input.password);
        credUser = cred.user;
        try {
          await sendEmailVerification(credUser, emailActionCodeSettings());
        } catch {
          // Allow continuing even if email rate-limit occurs
        }
      } else {
        // Ensure we have a fresh token before calling protected backend registration endpoint.
        await credUser.getIdToken(true);
      }

      await apiRequest('/auth/register', {
        method: 'POST',
        body: {
          username: input.username.trim(),
          firstName: input.firstName.trim(),
          country: input.country.trim(),
          sponsorUsername: input.sponsorUsername.trim(),
          referralCode: input.referralCode?.trim() || undefined,
          registrationSource: input.referralCode ? 'referral_link' : 'direct',
        },
      });
    } finally {
      registeringRef.current = false;
    }

    await loadBackendProfile();
  };

  const logout = async () => {
    if (auth) await signOut(auth);
    setProfile(null);
    setFirebaseUser(null);
    setFinanceEligible(false);
    setEmailVerified(false);
  };

  const resetPassword = async (email: string) => {
    if (!auth) throw new Error('Firebase is not configured.');
    await sendPasswordResetEmail(auth, email.trim(), emailActionCodeSettings('/login'));
  };

  const resendVerificationEmail = async () => {
    if (!auth?.currentUser) throw new Error('Not signed in.');
    await sendEmailVerification(auth.currentUser, emailActionCodeSettings());
  };

  const refreshProfile = async () => {
    if (auth?.currentUser) {
      await auth.currentUser.reload();
      await auth.currentUser.getIdToken(true);
      try {
        await apiRequest('/auth/verify-email-sync', { method: 'POST' });
      } catch {
        // Ignore if profile not yet created
      }
    }
    await loadBackendProfile();
  };

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        financeEligible,
        emailVerified,
        loading,
        configured: isFirebaseConfigured,
        error,
        needsRegistration,
        login,
        register,
        logout,
        resetPassword,
        resendVerificationEmail,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
