import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { IndexedDbCacheService } from '../../core/offline/indexed-db-cache.service';
import { NetworkService } from '../../core/offline/network.service';
import { consolidateQueue } from '../../core/offline/sync-queue-consolidator';
import { BALANCE_DELTA_KEY, SyncQueueEntry } from '../../core/offline/sync-queue.model';
import { SyncQueueService } from '../../core/offline/sync-queue.service';
import { NotifierService } from '../../shared/components/notifier/notifier.service';
import { Account } from '../../shared/models/account.model';
import { FakeCache } from '../../testing/fake-cache';
import { AccountBalanceRemote } from './account-balance-remote';
import { AccountsService } from './accounts.service';

describe('AccountsService balance', () => {
  let cache: FakeCache;
  let server: number;
  let refuse: boolean;
  let queue: SyncQueueEntry[];
  const online = signal(true);
  let accounts: AccountsService;
  const cached = async () => (await cache.getByKey<Account>('accounts', 'a1'))!;

  /** What the sync worker does with queued account entries. */
  async function sync() {
    for (const e of consolidateQueue(queue)) {
      for (const q of queue) if (e.sourceIds.includes(q.id)) q.status = 'in-progress';
      await accounts.applyPendingBalanceDelta(e.docId!, Number(e.payload[BALANCE_DELTA_KEY]));
    }
    queue = [];
  }

  beforeEach(async () => {
    cache = new FakeCache();
    server = 1000;
    refuse = false;
    queue = [];
    online.set(true);
    await cache.put('accounts', { id: 'a1', balance: 1000 });
    TestBed.configureTestingModule({
      providers: [
        { provide: Auth, useValue: { currentUser: null } },
        { provide: Firestore, useValue: {} },
        { provide: Functions, useValue: {} },
        { provide: Router, useValue: {} },
        { provide: NotifierService, useValue: {} },
        { provide: IndexedDbCacheService, useValue: cache },
        { provide: NetworkService, useValue: { isOnline: online } },
        {
          provide: SyncQueueService,
          useValue: {
            enqueue: async (e: Partial<SyncQueueEntry>) =>
              queue.push({ ...e, id: `q${queue.length}`, status: 'pending' } as SyncQueueEntry),
            getAllPending: async () => queue,
            pendingDeleteIdsForStore: async () => new Set(),
          },
        },
        {
          provide: AccountBalanceRemote,
          useValue: {
            add: async (_: string, d: number) => {
              if (refuse) throw new Error('permission-denied');
              server += d;
            },
            addOnServer: async (_: string, d: number) => (server += d),
            read: async () => server,
          },
        },
      ],
    });
    accounts = TestBed.inject(AccountsService);
  });

  it('online: changes the balance once, here and on the server', async () => {
    await accounts.adjustBalanceForTransaction('a1', 100, 'expense');
    expect(server).toBe(900);
    expect((await cached()).balance).toBe(900);
    expect(queue).toEqual([]);
  });

  it('offline: subtracts once locally, then once on the server after syncing', async () => {
    online.set(false);
    await accounts.adjustBalanceForTransaction('a1', 100, 'expense');
    expect((await cached()).balance).toBe(900);
    expect(server).toBe(1000);

    online.set(true);
    await sync();
    expect(server).toBe(900);
    expect(await cached()).toMatchObject({ balance: 900, _pendingSync: false });
  });

  it('offline: several changes add up, including ones from another device', async () => {
    online.set(false);
    await Promise.all([
      accounts.adjustBalanceForTransaction('a1', 100, 'expense'),
      accounts.adjustBalanceForTransaction('a1', 30, 'income'),
    ]);
    expect((await cached()).balance).toBe(930);
    server = 1500; // someone else added 500 meanwhile

    await sync();
    expect(server).toBe(1430);
    expect((await cached()).balance).toBe(1430);
  });

  it('keeps the change queued when the server refuses it', async () => {
    refuse = true;
    await accounts.adjustBalanceForTransaction('a1', 100, 'expense');
    expect(queue.length).toBe(1);
    expect(await cached()).toMatchObject({ balance: 900, _pendingSync: true });
  });
});
