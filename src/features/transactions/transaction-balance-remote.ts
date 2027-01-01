import { inject, Injectable } from '@angular/core';
import { doc, Firestore, runTransaction, serverTimestamp, Timestamp } from '@angular/fire/firestore';
import { isTombstone } from './transaction-mapper';

/** Soft-deleted docs carry `purgeAt`; a Firestore TTL policy on it may hard-delete them. */
export const TOMBSTONE_TTL_DAYS = 30;

export type TransactionChange = { kind: 'delete' } | { kind: 'amount'; amount: number };

export type TransactionChangeResult =
  | { outcome: 'applied'; accountId: string; balance: number }
  /** Someone already deleted it: nothing was changed. */
  | { outcome: 'deleted' }
  /** Not on the server, or no longer readable by this user. */
  | { outcome: 'missing' };

/** What a transaction adds to its account's balance. */
export function balanceEffect(type: string | null | undefined, amount: unknown): number {
  const n = Number(amount) || 0;
  return type === 'income' ? n : -n;
}

/**
 * Deletes a transaction, or changes its amount, together with the account balance. Both are
 * worked out from what the server holds at that moment, so two people (or a retry) acting on
 * the same transaction can't move the balance twice.
 */
@Injectable({ providedIn: 'root' })
export class TransactionBalanceRemote {
  private readonly firestore = inject(Firestore);

  async apply(transactionId: string, change: TransactionChange): Promise<TransactionChangeResult> {
    const ref = doc(this.firestore, `transactions/${transactionId}`);
    try {
      return await runTransaction(this.firestore, async (t): Promise<TransactionChangeResult> => {
        const snap = await t.get(ref);
        if (!snap.exists()) return { outcome: 'missing' };
        const data = snap.data();
        if (isTombstone(data)) return { outcome: 'deleted' };

        const accountId = String(data['accountId'] ?? '');
        const accountRef = doc(this.firestore, `accounts/${accountId}`);
        const account = await t.get(accountRef);
        if (!account.exists()) throw new Error('Account not found or access denied.');

        const before = balanceEffect(data['type'], data['amount']);
        const after = change.kind === 'delete' ? 0 : balanceEffect(data['type'], change.amount);
        const balance = Number(account.data()['balance'] ?? 0) + after - before;

        t.update(ref, {
          ...(change.kind === 'delete'
            ? {
                deletedAt: serverTimestamp(),
                purgeAt: Timestamp.fromMillis(
                  Date.now() + TOMBSTONE_TTL_DAYS * 24 * 60 * 60 * 1000,
                ),
              }
            : { amount: change.amount }),
          updatedAt: serverTimestamp(),
        });
        if (after !== before) t.update(accountRef, { balance, updatedAt: serverTimestamp() });
        return { outcome: 'applied', accountId, balance };
      });
    } catch (e) {
      // The rules read `resource.data`, so a document that doesn't exist is refused, not empty.
      if ((e as { code?: string } | null)?.code === 'permission-denied') {
        return { outcome: 'missing' };
      }
      throw e;
    }
  }
}
