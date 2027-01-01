/**
 * Keeps the payer's own transaction in step with the group expense it came from.
 *
 * Adding a group expense also records what the payer fronted in their own account, and the app
 * locks that entry. So when the expense is deleted, or its amount or payers change, the entry,
 * the account balance and the monthly report are corrected here. It can't be done by the app:
 * whoever makes the change may not have access to the payer's account.
 */

import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { recomputeMonthlyReportForAccount } from './monthly-report-sync';

const MAX_AMOUNT = 1e9;
/** Same as in the app: deleted transactions stay as markers so other devices notice. */
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type Data = FirebaseFirestore.DocumentData;

function payersOf(expense: Data): string[] {
  const ids = expense['paidByIds'];
  return Array.isArray(ids) && ids.length ? ids : [String(expense['paidById'] ?? '')];
}

/**
 * What `uid` fronted: 0 once the expense is gone or paid by others, `null` if the saved amount
 * makes no sense (nothing is changed then). Mirrors `add-group-transaction` in the app.
 */
function paidShare(expense: Data | undefined, uid: string): number | null {
  if (!expense) return 0;
  const payers = payersOf(expense);
  if (!payers.includes(uid)) return 0;
  const amount = expense['amount'];
  if (typeof amount !== 'number' || !(amount > 0 && amount <= MAX_AMOUNT)) return null;
  return Number((amount / payers.length).toFixed(2));
}

export const onGroupExpenseWritten = onDocumentWritten(
  'groups/{groupId}/expenses/{expenseId}',
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before) return; // just added: the app records the payer's entry
    if (
      after &&
      before['amount'] === after['amount'] &&
      JSON.stringify(payersOf(before)) === JSON.stringify(payersOf(after))
    ) {
      return;
    }

    const { groupId, expenseId } = event.params;
    const db = getFirestore();
    const groupRef = db.collection('groups').doc(groupId);
    // Removing a whole group doesn't undo what people spent in it.
    const group = (await groupRef.get()).data();
    if (!group || group['deleting']) return;

    const linked = await db
      .collection('transactions')
      .where('linkedObject.recordId', '==', expenseId)
      .get();

    for (const { ref } of linked.docs) {
      const changed = await db.runTransaction(async (t) => {
        const entry = (await t.get(ref)).data();
        const link = entry?.['linkedObject'];
        if (!entry || link?.type !== 'group-expense' || link.id !== groupId) return null;
        if (entry['type'] !== 'expense') return null;
        const accountRef = db.collection('accounts').doc(String(entry['accountId']));
        const account = (await t.get(accountRef)).data();
        if (!account) return null;

        // Read again rather than trusting the event: events can repeat or arrive out of order.
        const expense = (await t.get(groupRef.collection('expenses').doc(expenseId))).data();
        const target = paidShare(expense, String(entry['paidBy'] ?? ''));
        const counted = entry['deletedAt'] != null ? 0 : Number(entry['amount'] ?? 0);
        if (target === null || target === counted) return null;

        const now = FieldValue.serverTimestamp();
        t.update(
          ref,
          target === 0
            ? {
                deletedAt: now,
                purgeAt: Timestamp.fromMillis(Date.now() + TOMBSTONE_TTL_MS),
                updatedAt: now,
              }
            : {
                amount: target,
                deletedAt: FieldValue.delete(),
                purgeAt: FieldValue.delete(),
                updatedAt: now,
              },
        );
        t.update(accountRef, { balance: FieldValue.increment(counted - target), updatedAt: now });
        return {
          accountId: accountRef.id,
          ownerId: String(account['ownerId'] ?? ''),
          month: String(entry['date'] ?? '').slice(0, 7),
        };
      });

      if (changed && /^\d{4}-\d{2}$/.test(changed.month)) {
        await recomputeMonthlyReportForAccount(
          changed.accountId,
          changed.ownerId,
          changed.month,
        ).catch((e) => console.error('report recompute failed', e));
      }
    }
  },
);
