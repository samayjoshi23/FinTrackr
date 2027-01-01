import { Injectable, inject } from '@angular/core';
import {
  doc,
  Firestore,
  getDoc,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from '@angular/fire/firestore';
import { increment } from 'firebase/firestore';

/**
 * Server-side balance changes on `accounts/{id}`. Kept apart from `AccountsService` so the
 * balance rules can be unit-tested with a fake.
 */
@Injectable({ providedIn: 'root' })
export class AccountBalanceRemote {
  private readonly firestore = inject(Firestore);

  /**
   * Live path. The SDK persists this write, so it survives a dropped connection or a closed
   * tab on its own; a rejection therefore means the server refused it.
   */
  async add(accountId: string, delta: number): Promise<void> {
    await updateDoc(this.ref(accountId), {
      balance: increment(delta),
      updatedAt: serverTimestamp(),
    });
  }

  /**
   * Replay path for changes made offline. A transaction needs the server and is never
   * persisted by the SDK, so a failed attempt can be retried from our own queue without the
   * SDK also sending it. Returns the new balance.
   */
  async addOnServer(accountId: string, delta: number): Promise<number> {
    const ref = this.ref(accountId);
    return runTransaction(this.firestore, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Account not found or access denied.');
      const balance = Number(snap.data()['balance'] ?? 0) + delta;
      if (delta !== 0) tx.update(ref, { balance, updatedAt: serverTimestamp() });
      return balance;
    });
  }

  /** Current balance, or `null` when it can't be read. */
  async read(accountId: string): Promise<number | null> {
    try {
      const snap = await getDoc(this.ref(accountId));
      return snap.exists() ? Number(snap.data()['balance'] ?? 0) : null;
    } catch {
      return null;
    }
  }

  private ref(accountId: string) {
    return doc(this.firestore, `accounts/${accountId}`);
  }
}
