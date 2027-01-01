import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { IndexedDbCacheService } from '../../core/offline/indexed-db-cache.service';
import { NetworkService } from '../../core/offline/network.service';
import { SyncQueueService } from '../../core/offline/sync-queue.service';
import { FakeCache } from '../../testing/fake-cache';
import { AccountsService } from '../accounts/accounts.service';
import { BudgetsService } from '../budgets/budgets.service';
import { CategoriesService } from './categories.service';
import { CategoryRenameRemote } from './category-rename-remote';

describe('renaming a category', () => {
  let cache: FakeCache;
  let renames: unknown[][];
  let categories: CategoriesService;
  const online = signal(true);
  const names = async (store: string) =>
    (await cache.getAll<{ uid: string; category: string }>(store)).map((r) => r.category);

  beforeEach(async () => {
    cache = new FakeCache();
    renames = [];
    online.set(true);
    await cache.put('categories', { uid: 'c1', accountId: 'a1', name: 'Food', _pendingSync: true });
    await cache.put('transactions', { uid: 't1', accountId: 'a1', category: 'Food' });
    await cache.put('transactions', { uid: 't2', accountId: 'a1', category: 'Travel' });
    await cache.put('transactions', { uid: 't3', accountId: 'a2', category: 'Food' });
    await cache.put('recurring-transactions', { uid: 's1', accountId: 'a1', category: 'Food' });
    TestBed.configureTestingModule({
      providers: [
        { provide: Auth, useValue: { currentUser: { uid: 'u1' } } },
        { provide: Firestore, useValue: {} },
        { provide: IndexedDbCacheService, useValue: cache },
        { provide: NetworkService, useValue: { isOnline: online, pendingSyncCount: signal(0) } },
        { provide: SyncQueueService, useValue: { pendingDeleteIdsForStore: async () => new Set() } },
        { provide: AccountsService, useValue: {} },
        { provide: BudgetsService, useValue: {} },
        {
          provide: CategoryRenameRemote,
          useValue: { rename: async (...args: unknown[]) => void renames.push(args) },
        },
      ],
    });
    categories = TestBed.inject(CategoriesService);
  });

  it('moves its transactions and schedules, and nothing else', async () => {
    await categories.updateCategory('c1', { name: ' Dining ' });

    expect(renames).toEqual([['a1', 'c1', 'Food', { name: 'Dining' }]]);
    expect(await names('transactions')).toEqual(['Dining', 'Travel', 'Food']);
    expect(await names('recurring-transactions')).toEqual(['Dining']);
    expect((await cache.getByKey<{ name: string }>('categories', 'c1'))?.name).toBe('Dining');
  });

  it('is refused offline and changes nothing', async () => {
    online.set(false);
    await expect(categories.updateCategory('c1', { name: 'Dining' })).rejects.toThrow();
    expect(renames).toEqual([]);
    expect(await names('transactions')).toEqual(['Food', 'Travel', 'Food']);
  });
});
