/**
 * Cloud Function: onNotificationCreate
 *
 * Triggers whenever a document is written to `users/{userId}/notifications/{notificationId}`.
 * Fetches the receiver's active device tokens, sends a push via FCM, and marks isPushSent = true.
 */

import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getMessaging, MulticastMessage } from 'firebase-admin/messaging';
import {
  DeviceDocument,
  NotificationDocument,
  NotificationPreferences,
  NotificationType,
  NOTIFICATION_PREF_DEFAULTS,
  NOTIFICATION_TYPE_TO_PREF_KEY,
} from './types';

const MAX_TOKENS_PER_BATCH = 500;
/** gRPC status of a `create` whose document is already there. */
const ALREADY_EXISTS = 6;
const DEFAULT_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

export const onNotificationCreate = onDocumentCreated(
  'users/{userId}/notifications/{notificationId}',
  async (event) => {
    const { userId, notificationId } = event.params;
    const snap = event.data;
    if (!snap) return;

    const notification = snap.data() as NotificationDocument;

    if (notification.isPushSent) return;

    const db = getFirestore();
    const messaging = getMessaging();

    // Group invite replies reuse the ACCOUNT_* types, so the category decides for groups.
    const prefKey =
      notification.category === 'group'
        ? 'groupActivity'
        : NOTIFICATION_TYPE_TO_PREF_KEY[notification.type];
    if (prefKey) {
      const userSnap = await db.doc(`users/${userId}`).get();
      const userPrefs: NotificationPreferences = {
        ...NOTIFICATION_PREF_DEFAULTS,
        ...userSnap.data()?.['notificationPreferences'],
      };
      if (!userPrefs[prefKey]) return;
    }

    const devicesSnap = await db.collection(`users/${userId}/devices`).get();
    // One push per token: the same browser can be registered under two device ids.
    const tokens = Array.from(
      new Set(devicesSnap.docs.map((d) => (d.data() as DeviceDocument).token).filter(Boolean)),
    );
    if (tokens.length === 0) return;

    // Triggers can run more than once for one event: only the run that claims it sends.
    const claimed = await db.runTransaction(async (tx) => {
      const current = await tx.get(snap.ref);
      if (!current.exists || current.data()?.['isPushSent']) return false;
      tx.update(snap.ref, { isPushSent: true });
      return true;
    });
    if (!claimed) return;

    const deepLink = notification.actionData?.deepLink ?? '/user/notifications';
    const actions = notification.actionData?.actions ?? [];
    const expiresAt = notification.expiresAt as Timestamp | undefined;
    const expiresMs = expiresAt?.toMillis?.() ?? Date.now() + DEFAULT_EXPIRY_MS;

    const fcmData: Record<string, string> = {
      notificationId,
      type: notification.type,
      deepLink,
      priority: notification.priority ?? 'normal',
      source: notification.source ?? 'system',
      ...(notification.category ? { category: notification.category } : {}),
      ...(notification.subtitle ? { subtitle: notification.subtitle } : {}),
      expiresAtMs: String(expiresMs),
      ...(actions.length > 0 ? { actions: JSON.stringify(actions) } : {}),
      ...(notification.actionData?.recurringId
        ? { recurringId: notification.actionData.recurringId }
        : {}),
      ...(notification.actionData?.accountId
        ? { actionAccountId: notification.actionData.accountId }
        : {}),
    };

    let delivered = 0;

    for (let i = 0; i < tokens.length; i += MAX_TOKENS_PER_BATCH) {
      const batch = tokens.slice(i, i + MAX_TOKENS_PER_BATCH);
      const message: MulticastMessage = {
        tokens: batch,
        notification: {
          title: notification.title,
          body: notification.subtitle ? `${notification.body}\n${notification.subtitle}` : notification.body,
        },
        data: fcmData,
        webpush: {
          // The browser shows this itself; firebase-messaging-sw.js only handles the click.
          notification: {
            icon: '/icons/icon-192x192.png',
            badge: '/icons/icon-72x72.png',
            tag: notificationId,
          },
          fcmOptions: { link: deepLink },
        },
        android: {
          priority: 'high',
        },
      };

      try {
        const result = await messaging.sendEachForMulticast(message);
        delivered += result.responses.filter((r) => r.success).length;

        const staleTokenIds: string[] = [];
        result.responses.forEach((resp, idx) => {
          if (
            !resp.success &&
            (resp.error?.code === 'messaging/registration-token-not-registered' ||
              resp.error?.code === 'messaging/invalid-registration-token')
          ) {
            staleTokenIds.push(batch[idx]!);
          }
        });

        if (staleTokenIds.length > 0) {
          const deviceDocs = devicesSnap.docs.filter((d) =>
            staleTokenIds.includes((d.data() as DeviceDocument).token),
          );
          await Promise.all(deviceDocs.map((d) => d.ref.delete()));
        }
      } catch (e) {
        console.error('push failed', e);
      }
    }

    if (delivered === 0) await snap.ref.update({ isPushSent: false });
  },
);

/**
 * Create a notification under `users/{userId}/notifications`.
 * Sets 7-day expiry unless `expiresAt` is passed.
 *
 * Pass `id` when the same event can be reported twice (a retried trigger, a repeated call):
 * the second notification is then dropped.
 */
export async function createNotification(
  userId: string,
  data: Omit<NotificationDocument, 'createdAt' | 'readAt' | 'isPushSent' | 'status' | 'expiresAt'> &
    Partial<Pick<NotificationDocument, 'expiresAt'>>,
  id?: string,
): Promise<void> {
  const notifications = getFirestore().collection(`users/${userId}/notifications`);
  const ref = id ? notifications.doc(id) : notifications.doc();
  const expiresAt = data.expiresAt ?? Timestamp.fromMillis(Date.now() + DEFAULT_EXPIRY_MS);

  const notification = {
    type: data.type,
    title: data.title,
    body: data.body,
    senderId: data.senderId ?? null,
    receiverId: data.receiverId,
    accountId: data.accountId ?? null,
    entityType: data.entityType ?? null,
    entityId: data.entityId ?? null,
    actionData: data.actionData ?? {},
    status: 'UNREAD',
    createdAt: FieldValue.serverTimestamp(),
    readAt: null,
    isPushSent: false,
    expiresAt,
    priority: data.priority ?? 'normal',
    source: data.source ?? 'system',
    category: data.category ?? null,
    subtitle: data.subtitle ?? null,
  };
  try {
    await ref.create(notification);
  } catch (e) {
    if ((e as { code?: unknown }).code !== ALREADY_EXISTS) throw e;
  }
}

/**
 * Takes the Accept/Decline buttons off a user's invites to one account or group, once they are
 * answered, withdrawn or replaced by a newer invite (`exceptId`).
 */
export async function closeInvites(
  userId: string,
  type: Extract<NotificationType, 'ACCOUNT_INVITE' | 'GROUP_INVITE'>,
  entityId: string,
  exceptId?: string,
): Promise<void> {
  const open = await getFirestore()
    .collection(`users/${userId}/notifications`)
    .where('type', '==', type)
    .where('entityId', '==', entityId)
    .get();
  await Promise.all(
    open.docs
      .filter((d) => d.id !== exceptId && d.data()['status'] !== 'ACTION_TAKEN')
      .map((d) => d.ref.update({ status: 'ACTION_TAKEN' })),
  );
}
