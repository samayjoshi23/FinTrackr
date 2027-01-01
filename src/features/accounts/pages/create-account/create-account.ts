import { Location } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { UserProfile } from 'firebase/auth';
import { Icon } from '../../../../shared/components/icon/icon';
import { DatePicker } from '../../../../shared/components/date-picker/date-picker';
import { NotifierService } from '../../../../shared/components/notifier/notifier.service';
import { AccountsService } from '../../accounts.service';
import { BudgetsService } from '../../../budgets/budgets.service';
import { CategoriesService } from '../../../categories/categories.service';
import { GoalsService } from '../../../goals/goals.service';
import { ReportsService } from '../../../reports/reports.service';
import { UsersLookupService, UserLookupHit } from '../../../../services/users-lookup.service';
import { FORM_LIMITS } from '../../../../shared/constants/form-limits';
import {
  Account,
  AccountCreateInput,
  AccountMember,
  AccountType,
} from '../../../../shared/models/account.model';
import { GoalCreateInput } from '../../../../shared/models/goal.model';
import { Modal } from '../../../../shared/components/modal/modal';
import {
  Category,
  CategoryCreateInput,
  DEFAULT_CATEGORIES,
} from '../../../categories/types';
import { currencies, budgetSuggestionCards } from '../../../../core/auth/onboarding/types';
import { AuthService } from '../../../../core/auth/auth.service';
import { SignedAmountPipe } from '../../../../shared/pipes/signed-amount.pipe';
import { UsersSearchFilterPipe } from '../../../../shared/pipes/users-search-filter.pipe';

const CREATE_ACCOUNT_PAGES: {
  sequence: number;
  title: string;
  description: string;
  skippable: boolean;
}[] = [
  {
    sequence: 1,
    title: 'Currency',
    description: 'Default currency for this account',
    skippable: false,
  },
  {
    sequence: 2,
    title: 'Account type',
    description: 'Single-user or shared with others',
    skippable: false,
  },
  {
    sequence: 3,
    title: 'Account details',
    description: 'Name and starting balance',
    skippable: false,
  },
  {
    sequence: 4,
    title: 'Optional budget',
    description: 'Set a monthly budget for a category',
    skippable: true,
  },
  {
    sequence: 5,
    title: 'Optional goal',
    description: 'Track a savings goal (optional)',
    skippable: true,
  },
];

@Component({
  selector: 'app-create-account',
  imports: [
    FormsModule,
    Icon,
    DatePicker,
    SignedAmountPipe,
    UsersSearchFilterPipe,
    Modal,
  ],
  templateUrl: './create-account.html',
  styleUrl: './create-account.css',
})
export class CreateAccount {
  private readonly authService = inject(AuthService);
  private readonly accountsService = inject(AccountsService);
  private readonly categoriesService = inject(CategoriesService);
  private readonly budgetsService = inject(BudgetsService);
  private readonly goalsService = inject(GoalsService);
  private readonly reportsService = inject(ReportsService);
  readonly usersLookup = inject(UsersLookupService);
  private readonly notifier = inject(NotifierService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);

  readonly pages = signal(CREATE_ACCOUNT_PAGES);
  readonly limits = FORM_LIMITS;
  currentPage = signal(1);

  userProfile = signal<UserProfile | null>(null);
  formModel = {
    account: {
      name: '',
      balance: '' as string | number,
      currency: 'INR',
    },
    budget: {
      limit: '',
      month: '',
      /** categoryId → monthly limit for the per-category allocation modal. */
      categoryBudgets: {} as Record<string, number>,
    },
    goal: {
      name: '',
      target: '',
      dueDate: '',
      currentAmount: '',
    },
  };

  currencies = signal(currencies.map((c) => ({ ...c })));
  budgetSuggestions = signal(budgetSuggestionCards.map((b) => ({ ...b })));

  accountType = signal<AccountType>('single-user');
  memberSearchQuery = '';
  /** Users invited to a multi-user account (pending join). */
  invitedMembers = signal<UserLookupHit[]>([]);
  readonly memberSearchExcludeUids = computed(() => [
    this.ownerUid,
    ...this.invitedMembers().map((m) => m.uid),
  ]);

  accountCategories = signal<Category[]>([]);

  /** Per-category budget allocation modal. */
  categoryBudgetModalOpen = signal(false);
  /** Working copy of per-category limits while the modal is open (categoryId → amount). */
  categoryBudgetDraft: Record<string, number | null> = {};

  /** Set after step 3 create + seed. */
  createdAccount = signal<Account | null>(null);
  accountCommitted = signal(false);
  /** True while creating account, budget, goal, or finishing. */
  stepBusy = signal(false);

  private ownerUid = '';

  ngOnInit() {
    const profile = this.authService.getCachedProfile() as UserProfile | null;
    this.userProfile.set(profile);
    this.ownerUid = (profile?.['uid'] as string) ?? '';
    this.formModel.budget.month = new Date().toLocaleString('en-US', { month: 'long' });
    this.onSelectCurrency(this.formModel.account.currency);
  }

  onSelectCurrency(value: string) {
    this.formModel.account.currency = value;
    this.currencies.update((prev) => prev.map((c) => ({ ...c, isSelected: c.value === value })));
  }

  onSelectBudgetSuggestion(amount: string) {
    this.formModel.budget.limit = amount;
    this.budgetSuggestions.update((prev) =>
      prev.map((s) => ({ ...s, isSelected: s.amount === amount })),
    );
  }

  /** Whole monthly budget entered on the budget step. */
  monthlyBudgetAmount(): number {
    return Number(this.formModel.budget.limit) || 0;
  }

  openCategoryBudgetModal(): void {
    if (this.monthlyBudgetAmount() <= 0) {
      this.notifier.error('Enter a monthly budget first.');
      return;
    }
    const draft: Record<string, number | null> = {};
    for (const c of this.accountCategories()) {
      const existing = this.formModel.budget.categoryBudgets[c.uid];
      draft[c.uid] = existing && existing > 0 ? existing : null;
    }
    this.categoryBudgetDraft = draft;
    this.categoryBudgetModalOpen.set(true);
  }

  /** Σ of the draft per-category inputs. */
  categoryBudgetTotal(): number {
    return Object.values(this.categoryBudgetDraft).reduce<number>(
      (acc, v) => acc + (Number(v) || 0),
      0,
    );
  }

  /** Monthly budget left to allocate (can go negative to warn the user). */
  categoryBudgetRemaining(): number {
    return this.monthlyBudgetAmount() - this.categoryBudgetTotal();
  }

  canSaveCategoryBudgets(): boolean {
    return this.monthlyBudgetAmount() > 0 && this.categoryBudgetTotal() <= this.monthlyBudgetAmount();
  }

  saveCategoryBudgets(): void {
    if (!this.canSaveCategoryBudgets()) return;
    const map: Record<string, number> = {};
    for (const [id, v] of Object.entries(this.categoryBudgetDraft)) {
      const n = Number(v);
      if (id && Number.isFinite(n) && n > 0) map[id] = n;
    }
    this.formModel.budget.categoryBudgets = map;
    this.categoryBudgetModalOpen.set(false);
  }

  cancelCategoryBudgets(): void {
    this.categoryBudgetModalOpen.set(false);
  }

  setAccountType(t: AccountType) {
    this.accountType.set(t);
    if (t === 'single-user') {
      this.invitedMembers.set([]);
      this.memberSearchQuery = '';
      this.usersLookup.resetDirectory();
      return;
    }
  }

  removeInvitedMember(uid: string) {
    this.invitedMembers.update((list) => list.filter((m) => m.uid !== uid));
  }

  onMemberSearchChange(): void {
    const q = this.memberSearchQuery.trim();
    void this.usersLookup.searchByEmail(q);
  }

  pickMember(hit: UserLookupHit, ev: Event): void {
    ev.preventDefault();
    ev.stopPropagation();
    if (hit.uid === this.ownerUid) {
      this.notifier.error("You can't add yourself as a member.");
      return;
    }
    if (this.invitedMembers().some((m) => m.uid === hit.uid)) {
      this.notifier.show('That person is already added.');
      return;
    }
    this.invitedMembers.update((list) => [...list, hit]);
    this.memberSearchQuery = '';
  }

  goToPreviousStep() {
    const page = this.currentPage();
    if (page === 1) {
      this.location.back();
      return;
    }
    if (page === 4 && this.accountCommitted()) {
      this.currentPage.set(3);
      return;
    }
    if (page === 5 && this.accountCommitted()) {
      this.currentPage.set(4);
      return;
    }
    if (page === 3 && this.accountCommitted()) {
      this.notifier.show('This account is already created. Continue or finish the setup.');
      return;
    }
    this.currentPage.set(page - 1);
  }

  async goToNextStep(skip = false) {
    if (this.stepBusy()) return;
    if (!skip) {
      switch (this.currentPage()) {
        case 1: {
          if (!this.formModel.account.currency) {
            this.notifier.error('Select a currency.');
            return;
          }
          break;
        }
        case 2: {
          // Account type always has a valid default (single-user); no validation needed.
          break;
        }
        case 3: {
          if (!this.accountCommitted()) {
            const n = this.formModel.account.name?.trim();
            const bal = this.formModel.account.balance;
            if (!n || bal === '' || bal === null || Number.isNaN(Number(bal))) {
              this.notifier.error('Enter account name and balance.');
              return;
            }
            // Busy from before the first `await`, or a second tap creates a second account.
            this.stepBusy.set(true);
            try {
              const nameErr = await this.checkNameUniqueness(n);
              if (nameErr) {
                this.notifier.error(nameErr);
                return;
              }
              const err = await this.runCreateAccountAndSeedCategories();
              if (err) {
                console.error(err);
                return;
              }
            } finally {
              this.stepBusy.set(false);
            }
          }
          break;
        }
        case 4: {
          const lim = this.formModel.budget.limit?.toString().trim();
          if (lim) {
            this.stepBusy.set(true);
            try {
              await this.createBudgetRow();
            } catch (e) {
              console.error(e);
              this.notifier.error('Could not create budget.');
              return;
            } finally {
              this.stepBusy.set(false);
            }
          }
          break;
        }
        case 5: {
          const g = this.formModel.goal;
          const hasCurrent =
            g.currentAmount !== '' && g.currentAmount !== null && g.currentAmount !== undefined;
          if (g.name?.trim() || g.target !== '' || g.dueDate || hasCurrent) {
            if (!g.name?.trim() || g.target === '' || !g.dueDate || !hasCurrent) {
              this.notifier.error('Fill all goal fields or skip.');
              return;
            }
            this.stepBusy.set(true);
            try {
              await this.createGoalRow();
            } catch (e) {
              console.error(e);
              this.notifier.error('Could not create goal.');
              return;
            } finally {
              this.stepBusy.set(false);
            }
          }
          break;
        }
      }
    }

    if (this.currentPage() === this.pages().length) {
      this.stepBusy.set(true);
      try {
        await this.finalize();
      } finally {
        this.stepBusy.set(false);
      }
      return;
    }
    this.currentPage.set(this.currentPage() + 1);
  }

  private async checkNameUniqueness(name: string): Promise<string | null> {
    const all = await this.accountsService.getAccounts();
    const conflict = all.find(
      (a) => a.name.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    return conflict ? `An account named "${conflict.name}" already exists.` : null;
  }

  private buildMemberRows(): AccountMember[] {
    return this.invitedMembers().map((m) => ({
      memberId: m.uid,
      memberDisplayName: m.displayName || m.email || 'Member',
      status: 'invited' as const,
      isJoined: false,
      isActive: false,
    }));
  }

  private async runCreateAccountAndSeedCategories(): Promise<string | null> {
    try {
      const ownerId = this.ownerUid;
      if (!ownerId) return 'Not signed in.';

      const input: AccountCreateInput = {
        name: this.formModel.account.name,
        balance: Number(this.formModel.account.balance),
        currency: this.formModel.account.currency,
        isSelected: false,
        isActive: false,
        ownerId,
        accountType: this.accountType(),
        members: this.accountType() === 'multi-user' ? this.buildMemberRows() : [],
      };

      const account = await this.accountsService.createAdditionalAccount(input);
      this.createdAccount.set(account);
      this.accountCommitted.set(true);
      await this.accountsService.selectAccount(account.id);

      await this.seedDefaultCategories(account.id, ownerId);

      const list = await this.categoriesService.getCategories();
      const key = (n: string) => n.trim().toLowerCase();
      const byName = new Map(list.map((c) => [key(c.name), c]));
      const ordered: Category[] = [];
      for (const tmpl of DEFAULT_CATEGORIES) {
        const c = byName.get(key(tmpl.name));
        if (c) ordered.push(c);
      }
      this.accountCategories.set(ordered);

      // TODO: Send notification to each invited member asking them to join this account.

      return null;
    } catch (e) {
      console.error(e);
      return 'Could not create account.';
    }
  }

  private async seedDefaultCategories(accountId: string, ownerUid: string): Promise<void> {
    const existing = await this.categoriesService.getCategories();
    const key = (n: string) => n.trim().toLowerCase();
    const byName = new Map(existing.map((c) => [key(c.name), c]));

    for (const tmpl of DEFAULT_CATEGORIES) {
      const k = key(tmpl.name);
      if (byName.has(k)) continue;
      const rowInput: CategoryCreateInput = {
        accountId,
        name: tmpl.name,
        description: tmpl.description ?? '',
        icon: tmpl.icon,
      };
      const row = await this.categoriesService.createCategory(rowInput, ownerUid);
      byName.set(k, row);
    }
  }

  private async createBudgetRow(): Promise<void> {
    const acc = this.createdAccount();
    if (!acc) throw new Error('No account');
    const monthlyBudget = Number(this.formModel.budget.limit) || 0;
    if (monthlyBudget <= 0) return;
    await this.budgetsService.upsertBudgetPlan({
      accountId: acc.id,
      monthlyBudget,
      categoryBudgets: this.formModel.budget.categoryBudgets ?? {},
    });
  }

  private async createGoalRow(): Promise<void> {
    const acc = this.createdAccount();
    if (!acc) throw new Error('No account');
    const g = this.formModel.goal;
    const data: GoalCreateInput = {
      accountId: acc.id,
      name: g.name,
      target: g.target,
      dueDate: g.dueDate,
      currentAmount: g.currentAmount,
    };
    await this.goalsService.createGoal(data);
  }

  private async finalize(): Promise<void> {
    const acc = this.createdAccount();
    if (!acc) {
      this.notifier.error('Missing account.');
      return;
    }
    try {
      await this.accountsService.selectAccount(acc.id);
      const ordered = this.accountCategories();
      if (ordered.length > 0) {
        const b = this.formModel.budget;
        const monthlyBudget = Number(b.limit) || 0;
        const budgetMeta =
          monthlyBudget > 0
            ? { monthlyBudget, categoryBudgets: b.categoryBudgets ?? {} }
            : null;
        const initialBalance = acc.initialBalance ?? Number(this.formModel.account.balance);
        await this.reportsService
          .createOnboardingStarterMonthlyReport(
            acc.id,
            ordered.map((c) => ({ uid: c.uid, name: c.name })),
            budgetMeta,
            initialBalance,
          )
          .catch((e) => console.warn('Initial monthly report seed failed', e));
      }
      this.notifier.success('Account created.');
      await this.router.navigateByUrl('/user/settings', { replaceUrl: true });
    } catch (e) {
      console.error(e);
      this.notifier.error('Could not activate the new account.');
    }
  }
}
