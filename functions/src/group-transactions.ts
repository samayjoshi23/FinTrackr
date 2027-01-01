/**
 * Cloud Functions for group expense and settlement transaction management.
 *
 * recordGroupSettlement — records an income transaction for the creditor when a debtor settles,
 *                         updates the creditor's monthly report, and notifies them.
 * notifyGroupExpense    — notifies group members when a new expense is added.
 */

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { formatMoney } from './format-money';
import { createNotification } from './notification-trigger';
import { recomputeMonthlyReportForAccount } from './monthly-report-sync';

const TRANSACTIONS_COLLECTION = 'transactions';

// Guard limits for amount validation — reject clearly-invalid numbers early
// so a compromised client can't submit NaN, Infinity, or absurd values.
const MAX_AMOUNT = 1e9;
const AMOUNT_TOLERANCE = 0.01;

// ─── Authorization helpers ────────────────────────────────────────────────────

/**
 * Read a group doc and confirm both `callerUid` and `otherUid` are members
 * (creator counts as a member). Throws `permission-denied` if not.
 * Returns the group data on success.
 */
async function requireGroupMembership(
  db: FirebaseFirestore.Firestore,
  groupId: string,
  callerUid: string,
  otherUid: string,
): Promise<FirebaseFirestore.DocumentData> {
  const snap = await db.collection('groups').doc(groupId).get();
  if (!snap.exists) {
    throw new HttpsError('not-found', `Group ${groupId} not found.`);
  }
  const data = snap.data() ?? {};
  const active: string[] = Array.isArray(data['activeMemberIds']) ? data['activeMemberIds'] : [];
  const creator = data['creatorId'] as string | undefined;
  const isMember = (uid: string) => uid === creator || active.includes(uid);
  if (!isMember(callerUid)) {
    throw new HttpsError('permission-denied', 'Caller is not a member of this group.');
  }
  if (!isMember(otherUid)) {
    throw new HttpsError('permission-denied', 'Target user is not a member of this group.');
  }
  return data;
}

function requireFiniteAmount(amount: unknown): number {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_AMOUNT) {
    throw new HttpsError('invalid-argument', 'Amount must be a positive finite number.');
  }
  return n;
}

// ─── Shared helpers ───────────────────────────────────────────────────────────

function todayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// ─── recordGroupSettlement ────────────────────────────────────────────────────

interface RecordGroupSettlementPayload {
  groupId: string;
  settlementId: string;
  creditorId: string;
  debtorId: string;
  debtorName: string;
  amount: number;
  description: string;
  category: string;
  source: string;
  currency: string;
}

/**
 * Called by the debtor's client after creating a settlement record.
 * 1. Finds the creditor's account.
 * 2. Creates an income transaction for the creditor.
 * 3. Updates the creditor's balance.
 * 4. Recomputes the creditor's monthly report.
 * 5. Sends a SETTLEMENT_DONE notification to the creditor.
 */
export const recordGroupSettlement = onCall(async (request) => {
  if (!request.auth?.uid) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }
  const callerUid = request.auth.uid;

  const data = request.data as RecordGroupSettlementPayload;
  const { groupId, settlementId, creditorId, debtorId, debtorName, description, category, source } = data;

  if (!groupId || !settlementId || !creditorId || !debtorId) {
    throw new HttpsError('invalid-argument', 'Missing required fields.');
  }
  const amount = requireFiniteAmount(data.amount);

  const db = getFirestore();

  // ─── Authorization ──────────────────────────────────────────────────────
  // 1. Caller must be the debtor (they are settling their own debt).
  if (callerUid !== debtorId) {
    throw new HttpsError('permission-denied', 'Only the debtor can record this settlement.');
  }
  // 2. Both parties must be active members of the group.
  await requireGroupMembership(db, groupId, callerUid, creditorId);
  // Find the creditor's primary account (owner is stored as `ownerId`).
  const accountSnap = await db
    .collection('accounts')
    .where('ownerId', '==', creditorId)
    .limit(1)
    .get();
  const creditorAccountId = accountSnap.empty ? null : accountSnap.docs[0].id;
  const day = todayDateString();

  // 3. Credit each settlement once. The check, the transaction, the balance and the
  //    `recordedAt` marker commit together, so repeated or parallel calls can't credit again.
  //    Clients can't change `recordedAt` after creation, and settlements can't be deleted.
  const settlementRef = db
    .collection('groups').doc(groupId)
    .collection('settlements').doc(settlementId);
  const recorded = await db.runTransaction(async (tx) => {
    const settlementSnap = await tx.get(settlementRef);
    if (!settlementSnap.exists) {
      throw new HttpsError('not-found', 'Settlement record not found.');
    }
    const settlement = settlementSnap.data() ?? {};
    // The record must match the call — prevents forging arbitrary transfers.
    if (
      settlement['fromId'] !== debtorId ||
      settlement['toId'] !== creditorId ||
      Math.abs(Number(settlement['amount'] ?? 0) - amount) > AMOUNT_TOLERANCE
    ) {
      throw new HttpsError('invalid-argument', 'Settlement payload does not match the stored record.');
    }
    if (settlement['recordedAt']) return false;

    if (creditorAccountId) {
      // Settlements credited before `recordedAt` existed are recognised by their transaction.
      const earlier = await tx.get(
        db
          .collection(TRANSACTIONS_COLLECTION)
          .where('accountId', '==', creditorAccountId)
          .where('linkedObject.recordId', '==', settlementId)
          .limit(1),
      );
      if (!earlier.empty) {
        tx.update(settlementRef, { recordedAt: FieldValue.serverTimestamp() });
        return null;
      }

      tx.set(db.collection(TRANSACTIONS_COLLECTION).doc(), {
        accountId: creditorAccountId,
        amount,
        description: description || `Settlement from ${debtorName}`,
        category: category || 'Other',
        type: 'income',
        source: source || 'UPI',
        // Authoritative: callerUid === debtorId was verified above.
        paidBy: callerUid,
        icon: null,
        date: day,
        linkedObject: { type: 'group-settlement', id: groupId, recordId: settlementId },
        isRecurring: false,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(db.collection('accounts').doc(creditorAccountId), {
        balance: FieldValue.increment(amount),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    tx.update(settlementRef, { recordedAt: FieldValue.serverTimestamp() });
    return true;
  });
  if (recorded === null) return { ok: true, alreadyRecorded: true };

  // Also on a repeated call, in case the first one stopped before this; it is only kept once.
  const notify = () =>
    notifySettlement(
      creditorId, debtorName, amount, description, groupId, settlementId, data.currency,
    );
  if (!recorded) {
    await notify();
    return { ok: true, alreadyRecorded: true };
  }
  if (!creditorAccountId) {
    // Creditor has no account yet — skip but still notify
    await notify();
    return { ok: true, skippedTransaction: true };
  }

  // Recompute creditor's monthly report
  const currentMonth = day.slice(0, 7); // 'YYYY-MM'
  await recomputeMonthlyReportForAccount(creditorAccountId, creditorId, currentMonth).catch((e) =>
    console.error('report recompute failed', e),
  );

  // Notify creditor
  await notify();

  return { ok: true };
});

async function notifySettlement(
  creditorId: string,
  debtorName: string,
  amount: number,
  description: string,
  groupId: string,
  settlementId: string,
  currency?: string,
): Promise<void> {
  const formatted = formatMoney(amount, currency);

  await createNotification(creditorId, {
    type: 'SETTLEMENT_DONE',
    title: 'Settlement received',
    body: `${debtorName} settled ${formatted}${description ? ` for "${description}"` : ''}.`,
    senderId: null,
    receiverId: creditorId,
    accountId: null,
    entityType: 'group',
    entityId: groupId,
    actionData: {
      deepLink: `/user/groups/${groupId}`,
      groupId,
      amount,
    },
    category: 'group',
    source: 'social',
    priority: 'high',
  }, `settlement-${settlementId}`);
}

// ─── notifyGroupExpense ───────────────────────────────────────────────────────

interface NotifyGroupExpensePayload {
  groupId: string;
  expenseId: string;
  // Older clients also send the description, amount and names; those come from the record.
}

/**
 * Sends a notification to all group members (except the caller) about a new
 * expense, once per expense. The text comes from the saved expense and the recipients from
 * the group, so a caller can't send made-up notifications or reach people outside it.
 */
export const notifyGroupExpense = onCall(async (request) => {
  if (!request.auth?.uid) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }
  const callerUid = request.auth.uid;

  const data = request.data as NotifyGroupExpensePayload;
  const { groupId, expenseId } = data;

  if (!groupId || !expenseId) {
    return { ok: true, skipped: true };
  }

  const db = getFirestore();

  // Recipients: active members of the group, minus the caller.
  const groupSnap = await db.collection('groups').doc(groupId).get();
  if (!groupSnap.exists) {
    throw new HttpsError('not-found', 'Group not found.');
  }
  const groupData = groupSnap.data() ?? {};
  const active: string[] = Array.isArray(groupData['activeMemberIds'])
    ? groupData['activeMemberIds']
    : [];
  const creator = groupData['creatorId'] as string | undefined;
  // Caller must be a member to notify the group at all.
  if (callerUid !== creator && !active.includes(callerUid)) {
    throw new HttpsError('permission-denied', 'Caller is not a member of this group.');
  }
  const recipients = Array.from(new Set([...active, ...(creator ? [creator] : [])])).filter(
    (uid) => uid && uid !== callerUid,
  );
  if (recipients.length === 0) {
    return { ok: true, skipped: true };
  }

  const expenseSnap = await groupSnap.ref.collection('expenses').doc(expenseId).get();
  const expense = expenseSnap.data();
  if (!expense || expense['createdBy'] !== callerUid) {
    throw new HttpsError('not-found', 'Expense not found.');
  }
  const amount = Number(expense['amount'] ?? 0);
  const formatted = formatMoney(amount, groupData['currency']);
  // The person who added it, who need not be the one who paid.
  const caller = (await db.doc(`users/${callerUid}`).get()).data();
  const addedBy = String(caller?.['displayName'] || 'Someone');

  await Promise.allSettled(
    recipients.map((uid) =>
      createNotification(uid, {
        type: 'PAYMENT_REQUEST',
        title: 'New group expense',
        body: `${addedBy} added "${expense['description'] ?? 'an expense'}" for ${formatted}.`,
        senderId: callerUid,
        receiverId: uid,
        accountId: null,
        entityType: 'group-expense',
        entityId: expenseId,
        actionData: {
          deepLink: `/user/groups/${groupId}`,
          groupId,
          amount,
        },
        category: 'group',
        source: 'social',
        priority: 'normal',
      }, `group-expense-${expenseId}`),
    ),
  );

  return { ok: true };
});
