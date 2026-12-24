import type { UserDoc } from '../types/domain';
import type { DbAdapter } from './firestoreAdapter';

/**
 * Resolves a target member unambiguously.
 * Prefer `uid` (immutable, unique) for exact targeting; username lookup rejects
 * ambiguous matches instead of arbitrarily picking one.
 */
export async function resolveUserByTarget(
  db: DbAdapter,
  input: { uid?: string; username?: string }
): Promise<UserDoc> {
  if (input.uid?.trim() && input.username?.trim()) {
    throw new Error('CONFLICTING_TARGET');
  }
  const uid = input.uid?.trim();
  if (uid) {
    const user = await db.getDoc<UserDoc>('users', uid);
    if (!user) throw new Error('USER_NOT_FOUND');
    return user;
  }
  const username = input.username?.trim().toLowerCase();
  if (!username) throw new Error('TARGET_REQUIRED');
  const rows = await db.query<UserDoc>('users', {
    filters: [{ field: 'username', op: '==', value: username }],
    limit: 2,
  });
  if (rows.length > 1) throw new Error('AMBIGUOUS_USERNAME');
  if (rows.length === 0) throw new Error('USER_NOT_FOUND');
  return rows[0].data;
}
