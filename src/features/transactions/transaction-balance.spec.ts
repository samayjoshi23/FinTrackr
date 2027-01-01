import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { IndexedDbCacheService } from '../../core/offline/indexed-db-cache.service';
import { NetworkService } from '../../core/offline/network.service';
import { consolidateQueue } from '../../core/offline/sync-queue-consolidator';
import {
  BALANCE_DELTA_KEY,
  MOVES_BALANCE_KEY,
  SyncQueueEntry,
} from '../../core/offline/sync-queue.model';
import { SyncQueueService } from '../../core/offline/sync-queue.service';
import { NotifierService } from '../../shared/components/notifier/notifier.service';
import { Account } from '../../shared/models/account.model';
import { TransactionRecord } from '../../shared/models/transaction.model';
import { FakeCache } from '../../testing/fake-cache';
import { AccountBalanceRemote } from '../accounts/account-balance-remote';
import { AccountsService } from '../accounts/accounts.service';
import {
  balanceEffect,
  TransactionBalanceRemote,
  TransactionChange,
  TransactionChangeResult,
} from './transaction-balance-remote';
import { TransactionSyncService } from './transaction-sync.service';
import { TransactionsService } from './transactions.service';

const lunch = { uid: 't1', accountId: 'a1', amount: 150, type: 'expense' } as TransactionRecord;
const dinner = { ...lunch, uid: 't2', amount: 400 } as TransactionRecord;

describe('deleting or editing a transaction moves the balance once', () => {
  let cache: FakeCache;
  let queue: SyncQueueEntry[];
  /** What the server holds. */
  let server: { balance: number; tx: { amount: number; deleted: boolean } | null };
  let serverDinner: { amount: number; deleted: boolean };
  let failOnce: 'before' | 'after' | null;
  const online = signal(true);
  let service: TransactionsService;
  let accounts: AccountsService;

  const account = async () => (await cache.getByKey<Account>('accounts', 'a1'))!;
  const row = () => cache.getByKey<TransactionRecord>('transactions', 't1');

  async function apply(id: string, c: TransactionChange): Promise<TransactionChangeResult> {
    const fail = failOnce;
    failOnce = null;
    if (fail === 'before') throw new Error('offline');
    const tx = id === dinner.uid ? serverDinner : server.tx;
    if (!tx) return { outcome: 'missing' };
    if (tx.deleted) return { outcome: 'deleted' };
    const after = c.kind === 'delete' ? 0 : balanceEffect('expense', c.amount);
    server.balance += after - balanceEffect('expense', tx.amount);
    if (c.kind === 'delete') tx.deleted = true;
    else tx.amount = c.amount;
    if (fail === 'after') throw new Error('timed out'); // it got through, we never heard back
    return { outcome: 'applied', accountId: 'a1', balance: server.balance };
  }

  /** What the sync worker does with the queue: what fails stays in it for the next pass. */
  async function sync() {
    for (const e of consolidateQueue(queue)) {
      const sources = queue.filter((q) => e.sourceIds.includes(q.id));
      for (const q of sources) q.status = 'in-progress';
      if (e.storeName !== 'accounts') expect(e.payload[MOVES_BALANCE_KEY]).toBe(true);
      try {
        if (e.storeName === 'accounts') {
          await accounts.applyPendingBalanceDelta(e.docId!, Number(e.payload[BALANCE_DELTA_KEY]));
        } else {
          await service.applyPendingChangeWithBalance(
            e.docId!,
            e.operation === 'delete'
              ? { kind: 'delete' }
              : { kind: 'amount', amount: Number(e.payload['amount']) },
          );
        }
        queue = queue.filter((q) => !sources.includes(q));
      } catch {
        for (const q of sources) q.status = 'pending';
      }
    }
  }

  beforeEach(async () => {
    cache = new FakeCache();
    queue = [];
    server = { balance: 9850, tx: { amount: 150, deleted: false } };
    serverDinner = { amount: 400, deleted: false };
    failOnce = null;
    online.set(true);
    await cache.put('accounts', { id: 'a1', balance: 9850 });
    await cache.put('transactions', lunch);
    await cache.put('transactions', dinner);
    TestBed.configureTestingModule({
      providers: [
        { provide: Auth, useValue: { currentUser: null } },
        { provide: Firestore, useValue: {} },
        { provide: Functions, useValue: {} },
        { provide: Router, useValue: {} },
        { provide: NotifierService, useValue: {} },
        { provide: IndexedDbCacheService, useValue: cache },
        { provide: NetworkService, useValue: { isOnline: online } },
        { provide: TransactionSyncService, useValue: { revision: signal(0), stopLive: () => {} } },
        {
          provide: SyncQueueService,
          useValue: {
            // Later than the one before, as with a real person, however fast the test runs.
            enqueue: async (e: Partial<SyncQueueEntry>) =>
              queue.push({
                ...e,
                id: `q${queue.length}`,
                timestamp: 1000 + queue.length,
                status: 'pending',
              } as SyncQueueEntry),
            getAllPending: async () => queue,
            getFailedEntries: async () => [],
            pendingDeleteIdsForStore: async () => new Set(),
          },
        },
        {
          provide: AccountBalanceRemote,
          useValue: {
            add: async (_: string, d: number) => void (server.balance += d),
            addOnServer: async (_: string, d: number) => (server.balance += d),
            read: async () => server.balance,
          },
        },
        { provide: TransactionBalanceRemote, useValue: { apply } },
      ],
    });
    service = TestBed.inject(TransactionsService);
    accounts = TestBed.inject(AccountsService);
  });

  it('refunds a deleted expense', async () => {
    expect(await service.deleteAndRefund(lunch)).toBe(true);
    expect(server.balance).toBe(10000);
    expect((await account()).balance).toBe(10000);
    expect(await row()).toBeUndefined();
    expect(queue).toEqual([]);
  });

  it('does not refund again when someone else already deleted it', async () => {
    server = { balance: 10000, tx: { amount: 150, deleted: true } };
    expect(await service.deleteAndRefund(lunch)).toBe(false);
    expect(server.balance).toBe(10000);
    expect(await row()).toBeUndefined();
  });

  it('refunds once when two deletes run together', async () => {
    const both = await Promise.all([service.deleteAndRefund(lunch), service.deleteAndRefund(lunch)]);
    expect(both.filter(Boolean).length).toBe(1);
    expect(server.balance).toBe(10000);
  });

  it('works out an edit from the amount on the server, not the one on screen', async () => {
    server = { balance: 9800, tx: { amount: 200, deleted: false } }; // someone changed 150 → 200
    await service.changeAmount(lunch, 300);
    expect(server.balance).toBe(9700);
    expect((await account()).balance).toBe(9700);
    expect((await row())!.amount).toBe(300);
  });

  it('offline: shows the refund at once and makes it once after syncing', async () => {
    online.set(false);
    await service.changeAmount(lunch, 100);
    await service.deleteAndRefund({ ...lunch, amount: 100 });
    expect((await account()).balance).toBe(10000);
    expect(server.balance).toBe(9850);

    online.set(true);
    await sync();
    expect(server.balance).toBe(10000);
    expect(await account()).toMatchObject({ balance: 10000, _pendingSync: false });
  });

  it('offline: shows the right balance after changes to several transactions', async () => {
    online.set(false);
    await service.changeAmount(lunch, 100);
    await service.deleteAndRefund(dinner);
    expect((await account()).balance).toBe(10300);

    online.set(true);
    await sync();
    expect(server.balance).toBe(10300);
    expect(await account()).toMatchObject({ balance: 10300, _pendingSync: false });
  });

  it('offline: shows the right balance when a change only gets through on the next try', async () => {
    online.set(false);
    await service.deleteAndRefund(lunch);
    online.set(true);
    failOnce = 'before';
    await sync();
    expect(server.balance).toBe(9850);
    expect(queue.length).toBe(1);

    await sync();
    expect(server.balance).toBe(10000);
    expect(await account()).toMatchObject({ balance: 10000, _pendingSync: false });
    expect(queue).toEqual([]);
  });

  it('offline: a synced change leaves the shown balance alone while others still wait', async () => {
    online.set(false);
    await service.changeAmount(lunch, 100);
    const [first] = queue;
    await service.deleteAndRefund(dinner);
    online.set(true);
    await service.applyPendingChangeWithBalance(first.docId!, { kind: 'amount', amount: 100 });
    expect(server.balance).toBe(9900);
    expect(await account()).toMatchObject({ balance: 10300, _pendingSync: true });
  });

  it('offline: no refund when someone else deleted it meanwhile', async () => {
    online.set(false);
    await service.deleteAndRefund(lunch);
    server = { balance: 10000, tx: { amount: 150, deleted: true } };
    online.set(true);
    await sync();
    expect(server.balance).toBe(10000);
    expect((await account()).balance).toBe(10000);
  });

  for (const when of ['before', 'after'] as const) {
    it(`a connection lost ${when} the server acted still refunds once`, async () => {
      failOnce = when;
      expect(await service.deleteAndRefund(lunch)).toBe(true);
      expect(queue.length).toBe(2);
      await sync();
      expect(server.balance).toBe(10000);
      expect(await account()).toMatchObject({ balance: 10000, _pendingSync: false });
    });
  }

  it('offline: adding then deleting leaves nothing to sync but a zero change', async () => {
    online.set(false);
    server = { balance: 10000, tx: null };
    queue.push(
      {
        id: 'c',
        storeName: 'transactions',
        operation: 'create',
        tempLocalId: 't1',
        payload: {},
        timestamp: 1,
        status: 'pending',
        retryCount: 0,
      },
      {
        id: 'd',
        storeName: 'accounts',
        operation: 'update',
        docId: 'a1',
        payload: { [BALANCE_DELTA_KEY]: -150 },
        timestamp: 1,
        status: 'pending',
        retryCount: 0,
      },
    );
    await service.deleteAndRefund(lunch);
    await sync();
    expect(server.balance).toBe(10000);
  });
});
