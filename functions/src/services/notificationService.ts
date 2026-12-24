import { generateId } from '../lib/crypto';
import type { NotificationDoc } from '../types/domain';
import type { DbAdapter, TxContext } from './firestoreAdapter';

export interface NotifyInput {
  uid: string;
  category: NotificationDoc['category'];
  title: string;
  message: string;
  severity: NotificationDoc['severity'];
  metadata?: Record<string, unknown>;
}

export function buildNotification(input: NotifyInput, nowIso = new Date().toISOString()): NotificationDoc {
  return {
    notificationId: generateId('ntf'),
    uid: input.uid,
    category: input.category,
    title: input.title,
    message: input.message,
    severity: input.severity,
    read: false,
    metadata: input.metadata ?? {},
    createdAt: nowIso,
  };
}

export async function createNotification(db: DbAdapter, input: NotifyInput): Promise<NotificationDoc> {
  const doc = buildNotification(input);
  await db.setDoc('notifications', doc.notificationId, doc);
  return doc;
}

export function createNotificationInTx(tx: TxContext, input: NotifyInput, nowIso?: string): NotificationDoc {
  const doc = buildNotification(input, nowIso);
  tx.set({ collection: 'notifications', id: doc.notificationId }, doc);
  return doc;
}
