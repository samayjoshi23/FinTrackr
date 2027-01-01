import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Firestore } from '@angular/fire/firestore';
import { currentMonthKey } from '../../core/date';
import { IndexedDbCacheService } from '../../core/offline/indexed-db-cache.service';
import { NetworkService } from '../../core/offline/network.service';
import { OfflineCrudService } from '../../core/offline/offline-crud.service';
import { MonthlyReport } from '../../shared/models/report.model';
import { TransactionRecord } from '../../shared/models/transaction.model';
import { FakeCache } from '../../testing/fake-cache';
import { AccountsService } from '../accounts/accounts.service';
import { BudgetsService } from '../budgets/budgets.service';
import { CategoriesService } from '../categories/categories.service';
import { TransactionsService } from '../transactions/transactions.service';
import { ReportsService } from './reports.service';

const month = currentMonthKey();
const tx = (uid: string, type: string, amount: number, category = 'Food') =>
  ({ uid, accountId: 'a1', type, amount, category, date: `${month}-01`, createdAt: null }) as unknown as TransactionRecord;

describe('month report', () => {
  let cache: FakeCache;
  let transactions: TransactionRecord[];
  let historyLoaded: boolean;
  let plan: { monthlyBudget: number; categoryBudgets: Record<string, number> };
  let reports: ReportsService;
  const report = async () => (await cache.getAll<MonthlyReport>('monthly-reports'))[0];

  beforeEach(async () => {
    cache = new FakeCache();
    transactions = [];
    historyLoaded = true;
    plan = { monthlyBudget: 5000, categoryBudgets: { c1: 2000 } };
    await cache.put('monthly-reports', {
      uid: 'r1', accountId: 'a1', month, totalIncome: 0, totalExpense: 0, categoryBreakdown: {},
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: Firestore, useValue: {} },
        { provide: IndexedDbCacheService, useValue: cache },
        { provide: NetworkService, useValue: { isOnline: signal(true) } },
        { provide: AccountsService, useValue: { getSelectedAccount: async () => ({ uid: 'a1' }) } },
        { provide: BudgetsService, useValue: { getBudgetPlan: async () => plan } },
        {
          provide: CategoriesService,
          useValue: { getCategories: async () => [{ uid: 'c1', name: 'Food' }, { uid: 'default', name: 'Other' }, { uid: 'inc', name: 'Income' }] },
        },
        {
          provide: TransactionsService,
          useValue: { ensureHistorySince: async () => historyLoaded, getTransactions: async () => transactions },
        },
        {
          provide: OfflineCrudService,
          useValue: {
            fetchOne: (s: string, k: string) => cache.getByKey(s, k),
            update: (s: string, _: string, __: unknown, patch: object, doc: object) =>
              cache.put(s, { ...doc, ...patch }),
          },
        },
      ],
    });
    reports = TestBed.inject(ReportsService);
  });

  it('counts every transaction when several are added at once', async () => {
    const added = [tx('1', 'income', 5000), tx('2', 'income', 1000), tx('3', 'expense', 200)];
    await Promise.all(
      added.map((t) => {
        transactions = [...transactions, t];
        return reports.applyTransactionDelta({ kind: 'create', tx: t });
      }),
    );
    expect(await report()).toMatchObject({ totalIncome: 6000, totalExpense: 200, savings: 5800 });
    expect(reports.dashboardMonthReport()?.totalIncome).toBe(6000);
  });

  it('repairs totals that were already wrong', async () => {
    transactions = [tx('1', 'income', 5000)]; // the stored report says 0
    const next = tx('2', 'income', 1000);
    transactions.push(next);
    await reports.applyTransactionDelta({ kind: 'create', tx: next });
    expect((await report()).totalIncome).toBe(6000);
  });

  it('still counts a change when older history is not loaded', async () => {
    historyLoaded = false;
    await reports.applyTransactionDelta({ kind: 'create', tx: tx('1', 'expense', 300) });
    expect((await report()).totalExpense).toBe(300);
  });

  it('lists "Other" once', async () => {
    const t = tx('1', 'expense', 50, 'Other');
    transactions = [t];
    await reports.applyTransactionDelta({ kind: 'create', tx: t });
    const names = Object.values((await report()).categoryBreakdown).map((e) => e.name);
    expect(names.sort()).toEqual(['Food', 'Income', 'Other']);
    const [history] = await reports.getBudgetHistory('a1');
    expect(history.categories.map((c) => c.category).sort()).toEqual(['Food', 'Income', 'Other']);
  });

  it('gives limits of deleted categories and Income to "Other", like the Budgets page', async () => {
    plan.categoryBudgets = { c1: 2000, deleted: 700, inc: 100 };
    const t = tx('1', 'expense', 50, 'Transport');
    transactions = [t];
    await reports.applyTransactionDelta({ kind: 'create', tx: t });
    const limits = Object.values((await report()).categoryBreakdown)
      .filter((e) => e.budget)
      .map((e) => [e.name, e.budget]);
    expect(limits).toEqual([['Food', 2000], ['Other', 3000]]);

    const { budgetCards } = await reports.getReportViewData('1M');
    expect(budgetCards.map((c) => [c.category, c.amount, c.budget])).toEqual([
      ['Food', 0, 2000],
      ['Other', 50, 3000],
    ]);
  });
});
