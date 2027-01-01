/**
 * Public user profiles, and email lookups for invites.
 *
 * onUserProfileWrite — mirrors `users/{uid}` into `/user-directory/{uid}` with only
 *                      `{ uid, displayName, photoURL, updatedAt }`.
 * findUserByEmail    — resolves an exact email to a user for the invite flows.
 *
 * Emails are resolved through Firebase Auth, never through a profile field: users can
 * write their own profile, so trusting it would let anyone receive another person's invites.
 */

import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const DIRECTORY = 'user-directory';

export interface ResolvedUser {
  uid: string;
  displayName: string;
  photoURL: string | null;
}

/**
 * The user who owns `email`, or null. Ownership means Auth has verified the address, or an
 * admin exempted the user (`skipEmailVerification`, which clients can't set).
 */
export async function resolveUserByEmail(email: string): Promise<ResolvedUser | null> {
  let user;
  try {
    user = await getAuth().getUserByEmail(email.trim().toLowerCase());
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'auth/user-not-found' || code === 'auth/invalid-email') return null;
    throw e;
  }
  if (user.disabled) return null;

  const profile = (await getFirestore().doc(`users/${user.uid}`).get()).data();
  if (!user.emailVerified && profile?.['skipEmailVerification'] !== true) return null;

  return {
    uid: user.uid,
    displayName: String(profile?.['displayName'] || user.displayName || ''),
    photoURL: (profile?.['photoURL'] as string | undefined) ?? user.photoURL ?? null,
  };
}

export const findUserByEmail = onCall(async (request) => {
  if (!request.auth?.uid) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }
  const email = (request.data as { email?: unknown } | null)?.email;
  if (typeof email !== 'string' || !email.trim()) {
    throw new HttpsError('invalid-argument', 'email is required.');
  }
  return { user: await resolveUserByEmail(email) };
});

export const onUserProfileWrite = onDocumentWritten('users/{uid}', async (event) => {
  const uid = event.params.uid;
  const after = event.data?.after?.data();
  const dirRef = getFirestore().collection(DIRECTORY).doc(uid);

  // Delete: remove the mirror entry.
  if (!after) {
    await dirRef.delete().catch(() => {
      /* mirror may not exist yet — non-fatal */
    });
    return;
  }

  const displayName = (after['displayName'] as string | undefined) ?? null;
  const photoURL = (after['photoURL'] as string | undefined) ?? null;

  // Skip when the mirror is already right. Entries from before email lookups moved to
  // Auth still hold an `emailHash`; those are rewritten to drop it.
  const current = (await dirRef.get()).data();
  if (
    current &&
    current['displayName'] === displayName &&
    current['photoURL'] === photoURL &&
    !('emailHash' in current)
  ) {
    return;
  }

  await dirRef.set({ uid, displayName, photoURL, updatedAt: FieldValue.serverTimestamp() });
});
