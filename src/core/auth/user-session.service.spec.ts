import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AccountsService } from '../../features/accounts/accounts.service';
import { GroupExpensesService } from '../../features/groups/group-expenses.service';
import { GroupSettlementsService } from '../../features/groups/group-settlements.service';
import { FcmService } from '../../features/notifications/fcm.service';
import { NotificationPreferencesService } from '../../features/notifications/notification-preferences.service';
import { NotificationService } from '../../features/notifications/notification.service';
import { UsersLookupService } from '../../services/users-lookup.service';
import { SyncService } from '../offline/sync.service';
import { UserSessionService } from './user-session.service';

describe('UserSessionService', () => {
  const calls: string[] = [];
  const log = (name: string) => async () => void calls.push(name);
  const failedEntries = signal<unknown[]>(['old']);
  let wipe: () => Promise<void>;

  beforeEach(() => {
    calls.length = 0;
    failedEntries.set(['old']);
    wipe = log('wipe');
    const provide = (token: unknown, useValue: unknown) => ({ provide: token, useValue });
    TestBed.configureTestingModule({
      providers: [
        provide(SyncService, { clearAllData: () => wipe(), failedEntries }),
        provide(FcmService, { initForUser: log('fcm'), teardown: () => Promise.reject(new Error('offline')) }),
        provide(NotificationService, { init: log('notifications'), clearAll: log('stop notifications') }),
        provide(NotificationPreferencesService, { init: log('prefs'), teardown: log('reset prefs') }),
        provide(AccountsService, { initRealtime: log('accounts'), stopRealtime: log('stop accounts') }),
        provide(GroupExpensesService, { stopAllGroupListeners: log('stop expenses') }),
        provide(GroupSettlementsService, { stopAllGroupListeners: log('stop settlements') }),
        provide(UsersLookupService, { resetDirectory: log('reset people') }),
      ],
    });
  });

  it('starts everything', () => {
    TestBed.inject(UserSessionService).start('u1');
    expect(calls).toEqual(['notifications', 'prefs', 'fcm', 'accounts']);
  });

  it('stops every listener before deleting data, then forgets what is in memory', async () => {
    await TestBed.inject(UserSessionService).clearData();
    expect(calls).toEqual([
      'stop notifications', 'stop accounts', 'stop expenses', 'stop settlements', 'wipe', 'reset prefs', 'reset people',
    ]);
    expect(failedEntries()).toEqual([]);
  });

  it('forgets what is in memory even when deleting fails, and reports the failure', async () => {
    wipe = () => Promise.reject(new Error('no database'));
    await expect(TestBed.inject(UserSessionService).clearData()).rejects.toThrow('no database');
    expect(failedEntries()).toEqual([]);
  });

  it('does not let a push problem block sign-out', async () => {
    await expect(TestBed.inject(UserSessionService).removeDevice('u1')).resolves.toBeUndefined();
  });
});
