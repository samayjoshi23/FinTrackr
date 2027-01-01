import { SyncQueueEntry } from './sync-queue.model';
import { SyncService } from './sync.service';

/** Runs the worker's delete step against stand-in services that record what was deleted. */
async function runDelete(storeName: string, payload: Record<string, unknown> = {}) {
  const deleted: string[] = [];
  const record = async (...args: string[]) => void deleted.push(args.join('/'));
  const worker = {
    goalsService: { applyPendingGoalDelete: record },
    categoriesService: { applyPendingCategoryDelete: record },
    transactionsService: { applyPendingRecurringDelete: record },
    groupExpensesService: { applyPendingGroupExpenseDelete: record },
  };
  const step = (
    SyncService.prototype as unknown as {
      processDelete(this: unknown, entry: SyncQueueEntry): Promise<boolean>;
    }
  ).processDelete;
  const done = await step.call(worker, { storeName, docId: 'x1', payload } as SyncQueueEntry);
  return { done, deleted };
}

describe('deletes made offline reach the server', () => {
  for (const store of ['goals', 'categories', 'recurring-transactions']) {
    it(store, async () => {
      expect(await runDelete(store)).toEqual({ done: true, deleted: ['x1'] });
    });
  }

  it('group-expenses', async () => {
    expect(await runDelete('group-expenses', { _groupId: 'g1' })).toEqual({
      done: true,
      deleted: ['g1/x1'],
    });
  });
});
