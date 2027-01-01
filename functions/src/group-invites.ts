/**
 * Cloud Functions for group invitations.
 *
 * sendGroupInvite    — looks up the invitee by email, adds them as a pending
 *                      member, and sends a GROUP_INVITE notification.
 * respondGroupInvite — accepts or declines an invite; notifies the group creator.
 */

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { closeInvites, createNotification } from './notification-trigger';
import { resolveUserByEmail } from './user-directory';

interface GroupMember {
  memberId: string;
  memberDisplayName: string;
  memberEmail?: string;
  isActive: boolean;
  joinedAt: Timestamp | null;
}

function normalizeMembers(raw: unknown): GroupMember[] {
  if (!Array.isArray(raw)) return [];
  return raw as GroupMember[];
}

function deriveGroupMemberIndexes(members: GroupMember[]): {
  memberIds: string[];
  activeMemberIds: string[];
} {
  const memberIds = Array.from(new Set(members.map((m) => m.memberId).filter(Boolean)));
  const activeMemberIds = Array.from(
    new Set(members.filter((m) => m.isActive).map((m) => m.memberId).filter(Boolean)),
  );
  return { memberIds, activeMemberIds };
}

function commitMembersTx(
  tx: FirebaseFirestore.Transaction,
  ref: FirebaseFirestore.DocumentReference,
  members: GroupMember[],
): void {
  tx.update(ref, {
    members,
    ...deriveGroupMemberIndexes(members),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

// ─── sendGroupInvite ─────────────────────────────────────────────────────────

type SendPayload = { groupId: string; inviteeEmail: string };

export const sendGroupInvite = onCall(async (request) => {
  if (!request.auth?.uid) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }
  const uid = request.auth.uid;
  const { groupId, inviteeEmail } = request.data as SendPayload;

  if (!groupId || !inviteeEmail) {
    throw new HttpsError('invalid-argument', 'groupId and inviteeEmail are required.');
  }

  const db = getFirestore();

  // Look up the invitee
  const invitee = await resolveUserByEmail(inviteeEmail);
  if (!invitee) {
    throw new HttpsError('not-found', `No user found with email "${inviteeEmail}".`);
  }

  const inviteeId = invitee.uid;
  const inviteeName = invitee.displayName || inviteeEmail;

  if (inviteeId === uid) {
    throw new HttpsError('invalid-argument', "You can't invite yourself.");
  }

  // In a transaction, so a double tap or two invites at once can't add someone twice
  // or overwrite each other's change to the members list.
  const groupRef = db.doc(`groups/${groupId}`);
  const groupName = await db.runTransaction(async (tx) => {
    const groupSnap = await tx.get(groupRef);
    if (!groupSnap.exists) {
      throw new HttpsError('not-found', 'Group not found.');
    }
    const groupData = groupSnap.data()!;
    if (groupData['creatorId'] !== uid) {
      throw new HttpsError('permission-denied', 'Only the group creator can invite members.');
    }
    const members = normalizeMembers(groupData['members']);
    if (members.some((m) => m.memberId === inviteeId)) return null;

    members.push({
      memberId: inviteeId,
      memberDisplayName: inviteeName,
      memberEmail: inviteeEmail,
      isActive: false,
      joinedAt: null,
    });
    commitMembersTx(tx, groupRef, members);
    return String(groupData['name'] ?? 'a group');
  });
  // Already a member, or already invited.
  if (groupName === null) return { ok: true, skipped: true };

  // Load inviter profile
  const inviterDoc = await db.doc(`users/${uid}`).get();
  const inviterName = String(inviterDoc.data()?.['displayName'] ?? 'Someone');

  // Send GROUP_INVITE notification
  await createNotification(inviteeId, {
    type: 'GROUP_INVITE',
    title: 'Group invitation',
    body: `${inviterName} invited you to join "${groupName}".`,
    senderId: uid,
    receiverId: inviteeId,
    accountId: null,
    entityType: 'group',
    entityId: groupId,
    actionData: {
      actions: ['ACCEPT', 'REJECT'],
      groupId,
      groupName,
      inviterName,
      // The group itself can't be opened before joining; this page has Accept and Decline.
      deepLink: '/user/notifications',
    },
    category: 'group',
    subtitle: 'Group invite',
    source: 'social',
    priority: 'high',
  });

  return { ok: true };
});

// ─── respondGroupInvite ───────────────────────────────────────────────────────

type RespondPayload = { groupId: string; accept: boolean };

export const respondGroupInvite = onCall(async (request) => {
  if (!request.auth?.uid) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }
  const uid = request.auth.uid;
  const { groupId, accept } = request.data as RespondPayload;

  if (!groupId || typeof accept !== 'boolean') {
    throw new HttpsError('invalid-argument', 'groupId and accept are required.');
  }

  const db = getFirestore();
  const groupRef = db.doc(`groups/${groupId}`);

  const ctx = await db.runTransaction(async (tx) => {
    const groupSnap = await tx.get(groupRef);
    if (!groupSnap.exists) {
      throw new HttpsError('not-found', 'Group not found.');
    }
    const groupData = groupSnap.data()!;
    const members = normalizeMembers(groupData['members']);
    const idx = members.findIndex((m) => m.memberId === uid);
    if (idx < 0) {
      if (!accept) return null; // already declined (e.g. a repeated tap)
      throw new HttpsError('permission-denied', 'You are not invited to this group.');
    }
    if (members[idx].isActive) {
      if (accept) return null; // already joined
      // An old invite must not remove someone who has joined and may have expenses here.
      throw new HttpsError('failed-precondition', 'You have already joined this group.');
    }

    if (accept) {
      members[idx] = { ...members[idx], isActive: true, joinedAt: Timestamp.now() };
    } else {
      members.splice(idx, 1);
    }
    commitMembersTx(tx, groupRef, members);
    return {
      groupName: String(groupData['name'] ?? 'the group'),
      creatorId: String(groupData['creatorId'] ?? ''),
    };
  });

  await closeInvites(uid, 'GROUP_INVITE', groupId);
  if (!ctx?.creatorId) return { ok: true };

  const { groupName, creatorId } = ctx;
  const inviteeDoc = await db.doc(`users/${uid}`).get();
  const inviteeName = String(inviteeDoc.data()?.['displayName'] ?? 'A member');

  await createNotification(creatorId, {
    // Groups have no reply types of their own; `category` is what marks these as group activity.
    type: accept ? 'ACCOUNT_INVITE_ACCEPTED' : 'ACCOUNT_INVITE_DECLINED',
    title: accept ? 'Group invite accepted' : 'Group invite declined',
    body: accept
      ? `${inviteeName} joined "${groupName}".`
      : `${inviteeName} declined the invite to "${groupName}".`,
    senderId: uid,
    receiverId: creatorId,
    accountId: null,
    entityType: 'group',
    entityId: groupId,
    actionData: { deepLink: `/user/groups/${groupId}`, groupId, groupName },
    category: 'group',
    source: 'social',
    priority: accept ? 'normal' : 'low',
  });

  return { ok: true };
});
