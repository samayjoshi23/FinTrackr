import { Component, computed, effect, inject, signal } from '@angular/core';
import { UserProfile } from 'firebase/auth';
import { CommonModule } from '@angular/common';
import { ConnectedPosition, OverlayModule } from '@angular/cdk/overlay';
import { Icon } from '../../../shared/components/icon/icon';
import { quickActions } from '../types';
import { AccountsService } from '../../accounts/accounts.service';
import { TransactionsService } from '../../transactions/transactions.service';
import { transactionIcon } from '../../transactions/transaction-icon';
import { ReportsService } from '../../reports/reports.service';
import { Account } from '../../../shared/models/account.model';
import { CategoryBreakdownEntry, MonthlyReport } from '../../../shared/models/report.model';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { QuickAddEvents } from '../../quick-add/quick-add-events.service';
import { TransactionRecord } from '../../../shared/models/transaction.model';
import { budgetUsageBarClass } from '../../../shared/utils/budget-usage-color';
import { TransactionDetailModal } from '../../../shared/components/transaction-detail-modal/transaction-detail-modal';
import { InstallBanner } from '../../../shared/components/install-banner/install-banner';
import { SignedAmountPipe } from '../../../shared/pipes/signed-amount.pipe';
import { RecordAction, RecordActionType } from '../../../shared/enums/recordActions.enum';
import { NotificationService } from '../../../features/notifications/notification.service';
import { AuthService } from '../../../core/auth/auth.service';
import { QuickAddIntro } from '../../quick-add/ui/quick-add-intro';
import { PrivacyPreferencesService } from '../../../core/services/privacy-preferences.service';

@Component({
  selector: 'app-dashboard',
  imports: [CommonModule, OverlayModule, Icon, TransactionDetailModal, SignedAmountPipe, InstallBanner, QuickAddIntro],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.css',
})
export class Dashboard {
  protected readonly iconFor = transactionIcon;
  private readonly accountsService = inject(AccountsService);
  private readonly transactionsService = inject(TransactionsService);
  private readonly reportsService = inject(ReportsService);
  private readonly router = inject(Router);
  private readonly authService = inject(AuthService);
  readonly notificationService = inject(NotificationService);
  readonly privacyPrefs = inject(PrivacyPreferencesService);
  readonly balancesRevealed = signal(false);

  constructor() {
    effect(() => {
      this.applyMonthlyReport(this.reportsService.dashboardMonthReport());
    });
    effect(() => {
      if (!this.txDetailOpen()) this.selectedTransaction.set(null);
    });
    inject(QuickAddEvents)
      .saved$.pipe(takeUntilDestroyed())
      .subscribe(() => void this.initDashboard());
  }

  userProfile = signal<UserProfile | null>(null);
  userInitials = signal<string>('');
  userPhotoURL = signal<string | null>(null);
  greetingMessage = signal<string>('');
  quickActions = quickActions;
  accounts = signal<Account[]>([]);
  selectedAccount = signal<Account | null>(null);
  recentTransactions = signal<TransactionRecord[]>([]);
  currency = signal<string>('INR');
  loading = signal(true);
  txDetailOpen = signal(false);
  selectedTransaction = signal<TransactionRecord | null>(null);

  accountSwitcherOpen = signal(false);
  readonly switcherPosition: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
  ];
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;

  /** Current calendar month summary from {@link ReportsService.ensureCurrentMonthReport}. */
  summaryMonthLabel = signal<string>('');
  monthlyIncome = signal<number>(0);
  monthlyExpense = signal<number>(0);
  budgetUsedPercent = signal<number>(0);
  monthlyBudgetTotal = signal<number>(0);

  /** Animate budget bar from 0 → width after first data + layout. */
  budgetProgressShown = signal(false);

  hasMonthlyBudget = computed(() => this.monthlyBudgetTotal() > 0);
  budgetBarWidth = computed(() => {
    const p = this.budgetUsedPercent();
    return `${Math.min(100, Math.max(0, p))}%`;
  });
  budgetBarFillClass = computed(() => budgetUsageBarClass(this.budgetUsedPercent()));
  budgetRemaining = computed(() => this.monthlyBudgetTotal() - this.monthlyExpense());
  /** Positive amount past the monthly budget total. */
  budgetOverAmount = computed(() => Math.max(0, this.monthlyExpense() - this.monthlyBudgetTotal()));
  isBudgetOver = computed(
    () => this.monthlyBudgetTotal() > 0 && this.monthlyExpense() > this.monthlyBudgetTotal(),
  );

  async ngOnInit() {
    const profile = this.authService.getCachedProfile() as UserProfile | null;
    this.userProfile.set(profile ?? null);
    this.setUserInitials();
    this.setUserPhoto();
    this.setGreetingMessage();

    await this.initDashboard();
  }

  async initDashboard(): Promise<void> {
    this.loading.set(true);
    this.balancesRevealed.set(false);
    try {
      let account = await this.accountsService.getSelectedAccount();
      if (!account) {
        account = await this.accountsService.selectAccount(null);
      }
      this.selectedAccount.set(account ?? null);
      this.currency.set(account?.currency ?? 'INR');
      const allAccounts = await this.accountsService.getAccounts().catch(() => []);
      this.accounts.set(allAccounts);
      if (this.selectedAccount()) {
        const [recentTransactions, report] = await Promise.all([
          this.transactionsService.getTransactionsPage(
            {
              search: '',
              type: 'all',
              category: 'all',
            },
            0,
            10,
          ),
          this.reportsService.ensureCurrentMonthReport(),
        ]);
        this.applyMonthlyReport(report);
        this.recentTransactions.set(recentTransactions.items);
      }

      this.queueBudgetProgressAnimation();
    } finally {
      this.loading.set(false);
    }
  }

  private queueBudgetProgressAnimation(): void {
    this.budgetProgressShown.set(false);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => this.budgetProgressShown.set(true));
    });
  }

  private applyMonthlyReport(report: MonthlyReport | null): void {
    if (!report) {
      this.summaryMonthLabel.set('');
      this.monthlyIncome.set(0);
      this.monthlyExpense.set(0);
      this.budgetUsedPercent.set(0);
      this.monthlyBudgetTotal.set(0);
      return;
    }
    this.summaryMonthLabel.set(this.formatMonthLong(report.month));
    this.monthlyIncome.set(report.totalIncome);
    this.monthlyExpense.set(report.totalExpense);
    this.budgetUsedPercent.set(report.totalBudgetUsed);
    this.monthlyBudgetTotal.set(this.sumCategoryBudgets(report.categoryBreakdown));
  }

  private formatMonthLong(monthKey: string): string {
    const parts = (monthKey ?? '').split('-');
    const y = Number(parts[0]);
    const m = Number(parts[1]);
    if (!y || !m) return '';
    return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long' });
  }

  private sumCategoryBudgets(breakdown: Record<string, CategoryBreakdownEntry>): number {
    let sum = 0;
    for (const e of Object.values(breakdown)) {
      if (e.budget != null && e.budget > 0) sum += e.budget;
    }
    return sum;
  }

  goToQuickAction(path: string) {
    const clean = (path ?? '').toString().replace(/^\/+/, '');
    this.router.navigateByUrl(`/${clean}`);
  }

  private static readonly txListPrefillQuery = {
    date: 'month',
    category: 'all',
    advanced: '1',
  } as const;

  goToIncomeTransactions(): void {
    void this.router.navigate(['/user/transactions/list'], {
      queryParams: { type: 'income', ...Dashboard.txListPrefillQuery },
    });
  }

  goToExpenseTransactions(): void {
    void this.router.navigate(['/user/transactions/list'], {
      queryParams: { type: 'expense', ...Dashboard.txListPrefillQuery },
    });
  }

  goToBudgets(): void {
    void this.router.navigate(['/user/budgets']);
  }

  setUserInitials() {
    const displayName = (this.userProfile()?.['displayName'] as string) ?? '';
    const displayNameArr = displayName.split(' ');
    if (displayNameArr.length > 0) {
      this.userInitials.set(displayNameArr[0].charAt(0));
    }

    if (displayNameArr.length > 1) {
      this.userInitials.set(this.userInitials() + displayNameArr[1].charAt(0));
    }
  }

  private setUserPhoto() {
    const photoURL = (this.userProfile()?.['photoURL'] as string) ?? null;
    this.userPhotoURL.set(photoURL || null);
  }

  setGreetingMessage() {
    const hour = new Date().getHours();
    let greeting = '';
    let displayName = (this.userProfile()?.['displayName'] as string) ?? '';
    displayName = displayName.split(' ')[0] ?? '';
    if (displayName.length === 0) {
      displayName = 'User';
    }
    if (hour < 12) {
      greeting = 'Good morning';
    } else if (hour < 18) {
      greeting = 'Good afternoon';
    } else {
      greeting = 'Good evening';
    }
    this.greetingMessage.set(`${greeting}, ${displayName}`);
  }

  toggleBalanceVisibility(): void {
    this.balancesRevealed.update((v) => !v);
  }

  goToProfile() {
    this.router.navigateByUrl('/user/settings');
  }

  onAvatarPointerDown(): void {
    this.longPressTimer = setTimeout(() => {
      this.longPressTimer = null;
      this.accountSwitcherOpen.set(true);
    }, 500);
  }

  onAvatarPointerUp(): void {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
      this.goToProfile();
    }
  }

  onAvatarPointerLeave(): void {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }

  openAccountSwitcher(): void {
    this.accountSwitcherOpen.set(true);
  }

  closeAccountSwitcher(): void {
    this.accountSwitcherOpen.set(false);
  }

  async switchAccount(accountId: string): Promise<void> {
    this.accountSwitcherOpen.set(false);
    const selected = await this.accountsService.selectAccount(accountId);
    if (selected) {
      await this.initDashboard();
    }
  }

  goToNotifications(): void {
    void this.router.navigateByUrl('/user/notifications');
  }

  openTransactionDetail(t: TransactionRecord): void {
    this.selectedTransaction.set(t);
    this.txDetailOpen.set(true);
  }

  async onTransactionUpdated(event: {
    transaction: TransactionRecord | null;
    action: RecordActionType;
  }): Promise<void> {
    let { transaction, action } = event;
    await this.initDashboard();
    if (transaction && action === RecordAction.UPDATE) {
      this.selectedTransaction.set(transaction);
    } else if (action === RecordAction.DELETE) {
      this.selectedTransaction.set(null);
    }
  }
}
