import { TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { Router } from '@angular/router';
import { deleteApp, initializeApp } from 'firebase/app';
import { disableNetwork, doc, getDocFromCache, getFirestore, setDoc } from 'firebase/firestore';
import { NotifierService } from '../../shared/components/notifier/notifier.service';
import { AppNotification } from '../../shared/models/notification.model';
import { deferred, settle } from '../../testing/fake-cache';
import { AccountInviteService } from '../accounts/account-invite.service';
import { AccountsService } from '../accounts/accounts.service';
import { GroupInviteService } from '../groups/group-invite.service';
import { FcmService } from './fcm.service';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationService } from './notification.service';
import { NotificationList } from './pages/notification-list/notification-list';
import { NotificationSettings } from './pages/notification-settings/notification-settings';

const notifier = { show: vi.fn(), success: vi.fn(), error: vi.fn() };
const router = { navigateByUrl: vi.fn() };
/** Stubs a private method. */
const stub = (target: object, method: string) => {
  const fn = vi.fn();
  Object.assign(target, { [method]: fn });
  return fn;
};
const provideAll = (services: [unknown, unknown][]) =>
  TestBed.configureTestingModule({
    providers: [
      [Firestore, {}],
      [NotifierService, notifier],
      [Router, router],
      ...services,
    ].map(([provide, useValue]) => ({ provide, useValue })),
  });

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.unstubAllGlobals());

describe('notification settings', () => {
  it('undo only the refused change, and say so', async () => {
    provideAll([]);
    const prefs = TestBed.inject(NotificationPreferencesService);
    const refused = deferred<void>();
    stub(prefs, 'save').mockReturnValueOnce(refused.promise).mockResolvedValue(undefined);
    const page = TestBed.runInInjectionContext(() => new NotificationSettings());

    const first = page.setPref('groupActivity', false);
    expect(prefs.prefs().groupActivity).toBe(false);
    await page.setPref('billReminders', false);
    refused.reject(new Error('permission-denied'));
    await first;

    expect(prefs.prefs()).toMatchObject({ groupActivity: true, billReminders: false });
    expect(JSON.parse(localStorage.getItem('fintrackr-notification-prefs')!)).toEqual(prefs.prefs());
    expect(notifier.error).toHaveBeenCalledTimes(1);
  });

  it('save a choice that only this device knew about', async () => {
    const app = initializeApp({ projectId: 'demo-test', apiKey: 'x', appId: 'x' }, 'prefs');
    const db = getFirestore(app);
    await disableNetwork(db);
    const ref = doc(db, 'users/u');
    void setDoc(ref, { displayName: 'U' });
    localStorage.setItem('fintrackr-notification-prefs', JSON.stringify({ groupActivity: false }));
    provideAll([[Firestore, db]]);

    void TestBed.inject(NotificationPreferencesService).init('u'); // the save waits for a server
    await vi.waitFor(async () =>
      expect((await getDocFromCache(ref)).data()).toMatchObject({
        displayName: 'U',
        notificationPreferences: { groupActivity: false, billReminders: true },
      }),
    );
    await deleteApp(app);
  });
});

describe('answering an invite', () => {
  const invite = (type: string) =>
    ({ id: 'n', type, entityId: 'x', accountId: null, actionData: {} }) as AppNotification;
  const event = { stopPropagation() {} } as Event;
  const respond = vi.fn();
  const markAsActionTaken = vi.fn();
  const page = () => {
    provideAll([
      [Auth, {}],
      [NotificationService, { markAsActionTaken, markAsRead: vi.fn() }],
      [AccountsService, {}],
      [AccountInviteService, { respond }],
      [GroupInviteService, { respond }],
    ]);
    return TestBed.runInInjectionContext(() => new NotificationList());
  };
  const fail = (code: string) => Object.assign(new Error('Group not found.'), { code });

  it('sends a double tap once, and closes the invite when the server has it', async () => {
    const answer = deferred<void>();
    respond.mockReturnValue(answer.promise);
    const list = page();
    list.onAction(event, invite('GROUP_INVITE'), 'ACCEPT');
    list.onAction(event, invite('GROUP_INVITE'), 'ACCEPT');
    expect(respond).toHaveBeenCalledTimes(1);
    expect(markAsActionTaken).not.toHaveBeenCalled();
    answer.resolve();
    await settle();
    expect(markAsActionTaken).toHaveBeenCalledWith('n');
    expect(router.navigateByUrl).toHaveBeenCalledWith('/user/groups/x');
  });

  it('can be tried again after a network failure', async () => {
    respond.mockRejectedValueOnce(fail('functions/internal')).mockResolvedValueOnce(undefined);
    const list = page();
    list.onAction(event, invite('ACCOUNT_INVITE'), 'REJECT');
    await settle();
    expect(markAsActionTaken).not.toHaveBeenCalled();
    list.onAction(event, invite('ACCOUNT_INVITE'), 'REJECT');
    await settle();
    expect(markAsActionTaken).toHaveBeenCalledTimes(1);
  });

  it('closes an invite that no longer exists, with the reason', async () => {
    respond.mockRejectedValue(fail('functions/not-found'));
    page().onAction(event, invite('GROUP_INVITE'), 'ACCEPT');
    await settle();
    expect(markAsActionTaken).toHaveBeenCalledWith('n');
    expect(notifier.error).toHaveBeenCalledWith('Group not found.');
  });

  it('does not open a group from its invite', () => {
    page().onNotificationClick({
      ...invite('GROUP_INVITE'),
      actionData: { deepLink: '/user/groups/x' },
    });
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });
});

describe('registering a device for push', () => {
  let token = 1;
  const sdk = {
    getMessaging: () => ({}),
    onMessage: () => () => {},
    getToken: async () => `token-${token}`,
    deleteToken: vi.fn(async () => !!++token),
  };
  const setup = () => {
    vi.stubGlobal('Notification', { requestPermission: async () => 'granted' });
    provideAll([]);
    const service = TestBed.inject(FcmService);
    stub(service, 'loadMessaging').mockResolvedValue(sdk);
    return { service, register: stub(service, 'registerDeviceToken') };
  };
  beforeEach(() => (token = 1));

  it('happens once, however often the sign-in is refreshed', async () => {
    const { service, register } = setup();
    await Promise.all([service.initForUser('a'), service.initForUser('a')]);
    await service.initForUser('a');
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('keeps the token for the same user after a reload', async () => {
    localStorage.setItem('fintrackr-push-owner', 'a');
    const { service, register } = setup();
    await service.initForUser('a');
    expect(sdk.deleteToken).not.toHaveBeenCalled();
    expect(register).toHaveBeenCalledWith('a', 'token-1');
  });

  it('gives the next person on this browser a new token', async () => {
    localStorage.setItem('fintrackr-push-owner', 'a');
    const { service, register } = setup();
    await service.initForUser('b');
    expect(register).toHaveBeenCalledWith('b', 'token-2');
    expect(localStorage.getItem('fintrackr-push-owner')).toBe('b');
  });

  it('logging out offline does not hang', async () => {
    const app = initializeApp({ projectId: 'demo-test', apiKey: 'x', appId: 'x' }, 'fcm');
    const db = getFirestore(app);
    await disableNetwork(db);
    localStorage.setItem('fintrackr-device-id', 'd');
    provideAll([[Firestore, db]]);
    const service = TestBed.inject(FcmService);
    stub(service, 'loadMessaging').mockResolvedValue(null);
    await service.teardown('a');
    expect(localStorage.getItem('fintrackr-push-owner')).toBeNull();
    await deleteApp(app);
  });
});
