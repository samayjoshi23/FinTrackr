import { Injectable, inject, signal } from '@angular/core';
import { Firestore, doc, getDoc, setDoc } from '@angular/fire/firestore';

export interface NotificationPreferences {
  expenseAlerts: boolean;
  budgetWarnings: boolean;
  billReminders: boolean;
  groupActivity: boolean;
  transactionUpdates: boolean;
}

const STORAGE_KEY = 'fintrackr-notification-prefs';

const DEFAULTS: NotificationPreferences = {
  expenseAlerts: true,
  budgetWarnings: true,
  billReminders: true,
  groupActivity: true,
  transactionUpdates: false,
};

function loadFromLocalStorage(): NotificationPreferences {
  if (typeof localStorage === 'undefined') return { ...DEFAULTS };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const p = JSON.parse(raw) as Partial<NotificationPreferences>;
    return { ...DEFAULTS, ...p };
  } catch {
    return { ...DEFAULTS };
  }
}

@Injectable({ providedIn: 'root' })
export class NotificationPreferencesService {
  private readonly firestore = inject(Firestore);
  private userId: string | null = null;

  readonly prefs = signal<NotificationPreferences>(loadFromLocalStorage());

  async init(userId: string): Promise<void> {
    this.userId = userId;
    try {
      const userRef = doc(this.firestore, `users/${userId}`);
      const snap = await getDoc(userRef);
      const remote = snap.data()?.['notificationPreferences'] as Partial<NotificationPreferences> | undefined;
      if (remote) {
        const merged = { ...DEFAULTS, ...remote };
        this.prefs.set(merged);
        this.persistLocal(merged);
      } else if (localStorage.getItem(STORAGE_KEY)) {
        // Chosen on this device but never saved (the rules used to reject it): save it now.
        await this.save(this.prefs());
      }
    } catch {
      // Offline — keep localStorage values
    }
  }

  /**
   * Applies a change at once and saves it. Offline, Firestore queues the write and the promise
   * stays pending; it only rejects if the server refuses, and then the change is undone.
   */
  async patch(update: Partial<NotificationPreferences>): Promise<void> {
    const before = this.prefs();
    this.apply({ ...before, ...update });
    try {
      await this.save(this.prefs());
    } catch (e) {
      const undo = Object.keys(update).map((k) => [k, before[k as keyof NotificationPreferences]]);
      this.apply({ ...this.prefs(), ...Object.fromEntries(undo) });
      throw e;
    }
  }

  private apply(prefs: NotificationPreferences): void {
    this.prefs.set(prefs);
    this.persistLocal(prefs);
  }

  private async save(prefs: NotificationPreferences): Promise<void> {
    if (!this.userId) return;
    const userRef = doc(this.firestore, `users/${this.userId}`);
    await setDoc(userRef, { notificationPreferences: prefs }, { merge: true });
  }

  teardown(): void {
    this.userId = null;
    this.prefs.set({ ...DEFAULTS });
  }

  private persistLocal(prefs: NotificationPreferences): void {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    }
  }
}
