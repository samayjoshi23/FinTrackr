import { Injectable, inject } from '@angular/core';
import { AccountsService } from '../../features/accounts/accounts.service';
import { GroupExpensesService } from '../../features/groups/group-expenses.service';
import { GroupSettlementsService } from '../../features/groups/group-settlements.service';
import { FcmService } from '../../features/notifications/fcm.service';
import { NotificationPreferencesService } from '../../features/notifications/notification-preferences.service';
import { NotificationService } from '../../features/notifications/notification.service';
import { UsersLookupService } from '../../services/users-lookup.service';
import { SyncService } from '../offline/sync.service';

/**
 * Everything that only runs while someone is signed in: sync, live listeners, notifications.
 *
 * It pulls in most feature services, so only `AuthService` may use it, and only through a
 * dynamic `import()`. A static import puts all of it back into the start bundle.
 */
@Injectable({ providedIn: 'root' })
export class UserSessionService {
  private readonly sync = inject(SyncService);
  private readonly fcm = inject(FcmService);
  private readonly notifications = inject(NotificationService);
  private readonly notificationPrefs = inject(NotificationPreferencesService);
  private readonly accounts = inject(AccountsService);
  private readonly groupExpenses = inject(GroupExpensesService);
  private readonly groupSettlements = inject(GroupSettlementsService);
  private readonly usersLookup = inject(UsersLookupService);

  /** Safe to repeat: Firebase emits the same user again on token refresh. */
  start(uid: string): void {
    void this.notifications.init(uid);
    void this.notificationPrefs.init(uid);
    void this.fcm.initForUser(uid);
    this.accounts.initRealtime(uid);
  }

  stop(): void {
    void this.notifications.clearAll();
    this.accounts.stopRealtime();
    // Release per-group live listeners so a signed-out session doesn't keep
    // charging Firestore quota. Transactions/budgets listeners tear down
    // automatically when `selectedAccount` clears (their effect rebinds to null).
    this.groupExpenses.stopAllGroupListeners();
    this.groupSettlements.stopAllGroupListeners();
  }

  /** Must run before sign-out: removing the device needs the outgoing session. */
  async removeDevice(uid: string | null): Promise<void> {
    await this.fcm.teardown(uid).catch(() => {
      /* FCM optional — non-fatal */
    });
  }

  /** Deletes the user's data from this device and from memory. */
  async clearData(): Promise<void> {
    // First, so no listener can write to the stores again after they are cleared.
    this.stop();
    try {
      await this.sync.clearAllData();
    } finally {
      this.notificationPrefs.teardown();
      this.usersLookup.resetDirectory();
      this.sync.failedEntries.set([]);
    }
  }
}
