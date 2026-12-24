import type { NextFunction, Request, Response } from 'express';
import type { UserDoc, UserRole } from '../types/domain';
import type { DbAdapter } from '../services/firestoreAdapter';

export interface DecodedAuthToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  role?: UserRole;
  authTime?: number;
}

export interface TokenVerifier {
  verifyIdToken(token: string): Promise<DecodedAuthToken>;
  setCustomUserClaims?(uid: string, claims: Record<string, unknown>): Promise<void>;
}

export interface AuthenticatedRequest extends Request {
  auth?: DecodedAuthToken;
  userDoc?: UserDoc | null;
}

export function createAuthMiddleware(verifier: TokenVerifier, db: DbAdapter) {
  const requireAuth = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) {
        res.status(401).json({ error: 'AUTHENTICATION_REQUIRED', message: 'Missing bearer token.' });
        return;
      }
      const token = header.slice('Bearer '.length).trim();
      if (!token) {
        res.status(401).json({ error: 'AUTHENTICATION_REQUIRED', message: 'Empty bearer token.' });
        return;
      }
      const decoded = await verifier.verifyIdToken(token);
      req.auth = decoded;
      req.userDoc = await db.getDoc<UserDoc>('users', decoded.uid);
      next();
    } catch {
      res.status(401).json({ error: 'INVALID_TOKEN', message: 'Invalid or expired authentication token.' });
    }
  };

  const requireUserProfile = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.userDoc) {
      res.status(403).json({
        error: 'PROFILE_NOT_INITIALIZED',
        message: 'Complete account registration before accessing this resource.',
      });
      return;
    }
    if (req.userDoc.accountStatus === 'suspended') {
      res.status(403).json({
        error: 'ACCOUNT_SUSPENDED',
        message: 'Your account is currently suspended. Contact support.',
      });
      return;
    }
    next();
  };

  const requireRole = (allowed: UserRole[]) => {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      if (!req.auth) {
        res.status(401).json({ error: 'AUTHENTICATION_REQUIRED' });
        return;
      }
      // Authoritative role resolved from database record OR verified custom token claim
      const effectiveRole: UserRole = req.userDoc?.role ?? req.auth.role ?? 'user';
      if (!allowed.includes(effectiveRole)) {
        res.status(403).json({
          error: 'FORBIDDEN',
          message: 'You do not have permission to perform this action.',
        });
        return;
      }
      next();
    };
  };

  return { requireAuth, requireUserProfile, requireRole };
}
