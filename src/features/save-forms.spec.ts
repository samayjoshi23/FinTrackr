import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { NgForm } from '@angular/forms';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { Auth } from '@angular/fire/auth';
import { NotifierService } from '../shared/components/notifier/notifier.service';
import { deferred, settle } from '../testing/fake-cache';
import { AccountsService } from './accounts/accounts.service';
import { CategoriesService } from './categories/categories.service';
import { GoalsService } from './goals/goals.service';
import { Goals } from './goals/pages/goals/goals';
import { EditGoal } from './goals/pages/edit-goal/edit-goal';
import { AddRecurringTransaction } from './recurring/pages/add-recurring-transaction/add-recurring-transaction';
import { ReportsService } from './reports/reports.service';
import { AddTransaction } from './transactions/pages/add-transaction/add-transaction';
import { TransactionsService } from './transactions/transactions.service';

const form = { invalid: false } as NgForm;
const account = { id: 'a1', uid: 'a1', balance: 1000, currency: 'INR' };

describe('save forms', () => {
  let created: Record<string, unknown>[];
  let schedules: Record<string, unknown>[];
  let balance: unknown[][];
  let goalUpdates: unknown[][];
  let saveGate: Promise<void>;
  let errors: string[];

  beforeEach(() => {
    created = [];
    schedules = [];
    balance = [];
    goalUpdates = [];
    errors = [];
    saveGate = Promise.resolve();
    TestBed.configureTestingModule({
      providers: [
        { provide: Auth, useValue: {} },
        { provide: Location, useValue: {} },
        { provide: Router, useValue: { navigateByUrl: async () => true } },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: convertToParamMap({ id: 'g1' }),
              queryParamMap: convertToParamMap({}),
            },
          },
        },
        { provide: NotifierService, useValue: { error: (m: string) => errors.push(m) } },
        { provide: CategoriesService, useValue: {} },
        { provide: ReportsService, useValue: { applyTransactionDelta: async () => {} } },
        {
          provide: AccountsService,
          useValue: {
            getSelectedAccount: async () => account,
            adjustBalanceForTransaction: async (...a: unknown[]) => void balance.push(a),
          },
        },
        {
          provide: TransactionsService,
          useValue: {
            createTransaction: async (t: Record<string, unknown>) => {
              created.push(t);
              await saveGate;
              return { ...t, uid: 't1' };
            },
            createRecurringTransaction: async (r: Record<string, unknown>) => {
              schedules.push(r);
              return { ...r, uid: 's1' };
            },
            updateRecurringTransaction: async () => {},
          },
        },
        {
          provide: GoalsService,
          useValue: {
            getGoals: async () => [],
            // How a goal cached by an earlier version comes back.
            getGoal: async () => ({
              id: 'g1',
              name: 'Fund',
              target: 10000,
              dueDate: '2027-03-01T00:00:00.000Z',
              currentAmount: 0,
            }),
            updateGoal: async (...a: unknown[]) => void goalUpdates.push(a),
          },
        },
      ],
    });
  });
  const make = <T>(c: new () => T) => TestBed.runInInjectionContext(() => new c());

  it('double-tapping Save records one transaction and one balance change', async () => {
    const gate = deferred();
    saveGate = gate.promise;
    const page = make(AddTransaction);
    page.selectedAccount.set(account as never);
    page.transaction.update((t) => ({ ...t, amount: 50 }));

    const taps = [page.onSubmit(form), page.onSubmit(form)];
    gate.resolve();
    await Promise.all(taps);

    expect(created.length).toBe(1);
    expect(balance).toEqual([['a1', 50, 'expense']]);
  });

  it('double-tapping Delete removes a goal once and closes the dialog', async () => {
    const gate = deferred();
    let deletes = 0;
    const goals = TestBed.inject(GoalsService) as unknown as Record<string, unknown>;
    goals['deleteGoal'] = async () => {
      deletes++;
      await gate.promise;
    };
    const accounts = TestBed.inject(AccountsService) as unknown as Record<string, unknown>;
    accounts['isOwnerOfSelectedAccount'] = () => true;
    const notifier = TestBed.inject(NotifierService) as unknown as Record<string, unknown>;
    notifier['success'] = () => {};
    const page = make(Goals);
    page.onDeleteRequest(new Event('click'), { id: 'g1', name: 'Fund' } as never);

    const taps = [page.onDeleteConfirmed(true), page.onDeleteConfirmed(true)];
    expect(page.deletePromptOpen()).toBe(true); // stays open, locked, while deleting
    expect(page.deleting()).toBe(true);
    gate.resolve();
    await Promise.all(taps);

    expect(deletes).toBe(1);
    expect(page.deletePromptOpen()).toBe(false);
  });

  function recurringPage() {
    const page = make(AddRecurringTransaction);
    page.selectedAccount.set(account as never);
    page.amount.set(499);
    page.source.set('card');
    page.category.set('Bills');
    page.recurringFrequency.set('monthly');
    page.nextPaymentDate.set('2027-02-01');
    return page;
  }

  it('a new recurring payment charges nothing until its date', async () => {
    await recurringPage().onSubmit(form);
    expect(schedules).toMatchObject([{ lastPaymentDate: null, nextPaymentDate: new Date(2027, 1, 1) }]);
    expect(created).toEqual([]);
    expect(balance).toEqual([]);
  });

  it('a recurring payment already paid today is recorded once', async () => {
    const page = recurringPage();
    page.recordToday.set(true);
    await Promise.all([page.onSubmit(form), page.onSubmit(form)]);
    await settle();
    expect(schedules.length).toBe(1);
    expect(created.length).toBe(1);
    expect(balance).toEqual([['a1', 499, 'expense']]);
  });

  it('an edited goal is saved with its due date', async () => {
    const page = make(EditGoal);
    await page.ngOnInit();
    page.targetAmount = 12000;
    await page.onSave(form);
    expect(errors).toEqual([]);
    expect(goalUpdates).toEqual([
      ['g1', { name: 'Fund', target: 12000, dueDate: '2027-03-01', currentAmount: 0 }],
    ]);
  });
});
