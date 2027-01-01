import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Firestore } from '@angular/fire/firestore';
import { deferred, FakeCache, settle } from '../../testing/fake-cache';
import { IndexedDbCacheService } from './indexed-db-cache.service';
import { NetworkService } from './network.service';
import { OfflineCrudService } from './offline-crud.service';
import { consolidateQueue } from './sync-queue-consolidator';
import { SyncQueueEntry } from './sync-queue.model';
import { SyncQueueService } from './sync-queue.service';

const STORE = 'monthly-reports';
interface Row {
  uid: string;
  accountId: string;
  total: number;
  _pendingSync?: boolean;
}
const row = (total: number): Row => ({ uid: 'r1', accountId: 'a1', total });

describe('OfflineCrudService', () => {
  let cache: FakeCache;
  let crud: OfflineCrudService;
  const cached = () => cache.getByKey<Row>(STORE, 'r1');

  beforeEach(() => {
    cache = new FakeCache();
    TestBed.configureTestingModule({
      providers: [
        { provide: Firestore, useValue: {} },
        { provide: IndexedDbCacheService, useValue: cache },
        { provide: NetworkService, useValue: { isOnline: signal(true) } },
        {
          provide: SyncQueueService,
          useValue: { enqueue: async () => {},
            getAllPending: async () => [],
            getFailedEntries: async () => [],
            pendingDeleteIdsForStore: async () => new Set(),
          },
        },
      ],
    });
    crud = TestBed.inject(OfflineCrudService);
  });

  it('discards a background read that started before a local update', async () => {
    await cache.put(STORE, row(0));
    const read = deferred<Row>();
    const before = (await crud.fetchOne<Row>(STORE, 'r1', () => read.promise))!;

    await crud.update<Row>(STORE, 'r1', async () => {}, { total: 1000 }, { ...before });
    await settle(); // the server has accepted the update
    read.resolve(row(0)); // ...and only now does the old read arrive
    await settle();

    expect((await cached())?.total).toBe(1000);
    expect((await cached())?._pendingSync).toBe(false);
  });

  it('discards a list read that started before a local update', async () => {
    await cache.put(STORE, row(0));
    const first = deferred<Row[]>();
    let server = row(0);
    let calls = 0;
    const list = () => (calls++ === 0 ? first.promise : Promise.resolve([server]));
    await crud.fetchAll<Row>(STORE, list, { indexName: 'accountId', value: 'a1' });

    await crud.update<Row>(
      STORE,
      'r1',
      async () => void (server = row(1000)),
      { total: 1000 },
      { ...row(0) },
    );
    await settle();
    first.resolve([row(0)]);
    await settle();

    expect((await cached())?.total).toBe(1000);
  });

  it('reads again when the first load of an empty list is outdated', async () => {
    const first = deferred<Row[]>();
    let calls = 0;
    const list = () => (calls++ === 0 ? first.promise : Promise.resolve([row(7)]));
    const loading = crud.fetchAll<Row>(STORE, list, { indexName: 'accountId', value: 'a1' });
    await settle();
    await crud.patchLocalRow<Row>(STORE, 'another-row', () => ({}));
    first.resolve([row(1)]);

    expect((await loading).map((r) => r.total)).toEqual([7]);
  });

  it('deleting something not synced yet cancels its queued create', async () => {
    const queue = [
      { storeName: STORE, operation: 'create', docId: 'r1', id: 'c', timestamp: 1, payload: {} },
    ] as unknown as SyncQueueEntry[];
    const syncQueue = TestBed.inject(SyncQueueService) as unknown as Record<string, unknown>;
    syncQueue['getAllPending'] = async () => queue;
    syncQueue['getFailedEntries'] = async () => [];
    syncQueue['enqueue'] = async (e: SyncQueueEntry) => void queue.push({ ...e, id: 'd' });
    let sent = 0;

    await crud.remove(STORE, 'r1', async () => void sent++);

    expect(sent).toBe(0);
    expect(consolidateQueue(queue)).toEqual([]); // nothing left to bring it back
  });

  it('sends writes to one document in order and stays pending until the last is saved', async () => {
    await cache.put(STORE, row(0));
    const first = deferred();
    const second = deferred();
    const sent: number[] = [];
    await crud.update<Row>(STORE, 'r1', () => (sent.push(1), first.promise), { total: 1 }, row(0) as never);
    await crud.update<Row>(STORE, 'r1', () => (sent.push(2), second.promise), { total: 2 }, row(1) as never);
    await settle();
    expect(sent).toEqual([1]);

    first.resolve();
    await settle();
    expect(sent).toEqual([1, 2]);
    expect((await cached())?._pendingSync).toBe(true);

    second.resolve();
    await settle();
    expect(await cached()).toMatchObject({ total: 2, _pendingSync: false });
  });

  it('readThrough keeps a local row that changed while the server was read', async () => {
    await cache.put(STORE, row(0));
    const read = deferred<Row>();
    const result = crud.readThrough<Row>(STORE, () => read.promise, async () => (await cached())!);
    await crud.patchLocalRow<Row>(STORE, 'r1', () => ({ total: 1000 }));
    read.resolve(row(0));

    expect((await result)?.total).toBe(1000);
    expect((await cached())?.total).toBe(1000);
  });
});
