import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { FirestoreCacheService } from '../offline/firestore-cache.service';
import { IndexedDbCacheService } from '../offline/indexed-db-cache.service';
import { indexedDbConfig } from '../offline/indexed-db.config';
import { BiometricLockService } from '../services/biometric-lock.service';
import { AuthService } from './auth.service';
import { UserSessionService } from './user-session.service';

describe('AuthService session', () => {
  const calls: string[] = [];
  const log = (name: string) => vi.fn(async (...args: unknown[]) => void calls.push([name, ...args].join(' ')));
  let emit: (uid: string | null) => void;
  let loads: number;
  let loadFails: boolean;
  const session = { start: log('start'), stop: log('stop'), removeDevice: log('removeDevice'), clearData: log('clearData') };

  beforeEach(() => {
    calls.length = 0;
    loads = 0;
    loadFails = false;
    session.clearData.mockClear();
    const auth = {
      currentUser: null as { uid: string } | null,
      onIdTokenChanged: (next: (u: unknown) => void) => {
        emit = (uid) => {
          auth.currentUser = uid ? { uid } : null;
          next(auth.currentUser);
        };
        return () => undefined;
      },
      signOut: async () => {
        calls.push('signOut');
        emit(null);
      },
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: Auth, useValue: auth },
        { provide: Firestore, useValue: {} },
        { provide: Router, useValue: {} },
        { provide: BiometricLockService, useValue: { forget: () => undefined } },
        { provide: IndexedDbCacheService, useValue: { clear: log('clear') } },
        { provide: FirestoreCacheService, useValue: { clear: log('firestoreCache'), restartAt: log('restartAt') } },
        {
          provide: UserSessionService,
          useFactory: () => {
            loads++;
            return session;
          },
        },
      ],
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // Stands in for a download that failed.
    const injector = TestBed.inject(Injector);
    const get = injector.get.bind(injector) as (...args: unknown[]) => unknown;
    vi.spyOn(injector, 'get').mockImplementation(((...args: unknown[]) => {
      if (loadFails && args[0] === UserSessionService) throw new Error('offline');
      return get(...args);
    }) as never);
  });
  afterEach(() => vi.restoreAllMocks());

  const settle = () => new Promise((r) => setTimeout(r, 50));

  it('loads nothing for a signed-out visitor, but clears old notifications', async () => {
    TestBed.inject(AuthService);
    emit(null);
    await settle();
    expect(loads).toBe(0);
    expect(calls).toEqual(['clear notifications']);
  });

  it('starts when someone is signed in and stops when the session ends', async () => {
    TestBed.inject(AuthService);
    emit('u1');
    await settle();
    emit(null);
    await settle();
    expect(calls).toEqual(['start u1', 'stop']);
  });

  it('does not start for a user who signed out while it was loading', async () => {
    TestBed.inject(AuthService);
    emit('u1');
    emit(null);
    await settle();
    expect(calls).toEqual(['stop']);
  });

  it('signs out in order: device, sign-out, data, page reload', async () => {
    const service = TestBed.inject(AuthService);
    emit('u1');
    await settle();
    await service.logout();
    expect(calls.filter((c) => c !== 'stop')).toEqual(['start u1', 'removeDevice u1', 'signOut', 'clearData', 'firestoreCache', 'restartAt /login']);
  });

  it('still deletes every local store when the session code cannot be loaded', async () => {
    loadFails = true;
    const service = TestBed.inject(AuthService);
    emit('u1');
    await settle();
    await service.logout();
    for (const { store } of indexedDbConfig.objectStoresMeta) expect(calls).toContain(`clear ${store}`);
    expect(calls.at(-1)).toBe('restartAt /login');
  });

  it('tries again after a failed load', async () => {
    loadFails = true;
    TestBed.inject(AuthService);
    emit('u1');
    await settle();
    loadFails = false;
    emit('u1');
    await settle();
    expect(calls).toEqual(['start u1']);
  });
});
