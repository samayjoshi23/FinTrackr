import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AuthService } from '../../../../core/auth/auth.service';
import { UsersLookupService } from '../../../../services/users-lookup.service';
import { NotifierService } from '../../../../shared/components/notifier/notifier.service';
import { BudgetsService } from '../../../budgets/budgets.service';
import { CategoriesService } from '../../../categories/categories.service';
import { GoalsService } from '../../../goals/goals.service';
import { ReportsService } from '../../../reports/reports.service';
import { AccountsService } from '../../accounts.service';
import { CreateAccount } from './create-account';

describe('CreateAccount', () => {
  it('double-tapping Continue creates one account and moves one step', async () => {
    const created: string[] = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: { getCachedProfile: () => ({ uid: 'u1' }) } },
        {
          provide: AccountsService,
          useValue: {
            getAccounts: async () => [],
            createAdditionalAccount: async (a: { name: string }) => {
              created.push(a.name);
              return { ...a, id: `a${created.length}` };
            },
            selectAccount: async () => {},
          },
        },
        {
          provide: CategoriesService,
          useValue: { getCategories: async () => [], createCategory: async (c: object) => c },
        },
        { provide: BudgetsService, useValue: {} },
        { provide: GoalsService, useValue: {} },
        { provide: ReportsService, useValue: {} },
        { provide: UsersLookupService, useValue: {} },
        { provide: NotifierService, useValue: { error: () => {} } },
        { provide: Router, useValue: {} },
        { provide: Location, useValue: {} },
      ],
    });
    const page = TestBed.runInInjectionContext(() => new CreateAccount());
    page.ngOnInit();
    page.currentPage.set(3);
    page.formModel.account.name = 'Trip';
    page.formModel.account.balance = '100' as never;

    await Promise.all([page.goToNextStep(), page.goToNextStep()]);

    expect(created).toEqual(['Trip']);
    expect(page.currentPage()).toBe(4);
  });
});
