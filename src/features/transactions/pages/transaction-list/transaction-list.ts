import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { ScrollingModule } from '@angular/cdk/scrolling';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Icon } from '../../../../shared/components/icon/icon';
import { TransactionRecord } from '../../../../shared/models/transaction.model';
import { Account, AccountMember, memberStatusOf } from '../../../../shared/models/account.model';
import { TransactionListFilter } from '../../../../shared/models/transaction-query.model';
import { TransactionsService } from '../../transactions.service';
import { transactionIcon } from '../../transaction-icon';
import { NotifierService } from '../../../../shared/components/notifier/notifier.service';
import { Category } from '../../../categories/types';
import { AccountsService } from '../../../accounts/accounts.service';
import { CategoriesService } from '../../../categories/categories.service';
import { TypeFilter, DateFilter, typeFilterOptions, dateFilterOptions } from '../../types';
import { TransactionDetailModal } from '../../../../shared/components/transaction-detail-modal/transaction-detail-modal';
import { DatePicker } from '../../../../shared/components/date-picker/date-picker';
import { SignedAmountPipe } from '../../../../shared/pipes/signed-amount.pipe';
import { RecordAction, RecordActionType } from '../../../../shared/enums/recordActions.enum';

@Component({
  selector: 'app-transaction-list',
  imports: [
    CommonModule,
    Icon,
    FormsModule,
    TransactionDetailModal,
    DatePicker,
    SignedAmountPipe,
    ScrollingModule,
  ],
  templateUrl: './transaction-list.html',
  styleUrl: './transaction-list.css',
})
export class TransactionList {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly transactionsService = inject(TransactionsService);
  private readonly notifier = inject(NotifierService);
  private readonly accountsService = inject(AccountsService);
  private readonly categoriesService = inject(CategoriesService);
  private readonly auth = inject(Auth);

  private readonly pageSize = 25;
  private searchDebounceHandle?: ReturnType<typeof setTimeout>;

  readonly typeFilters = typeFilterOptions;
  readonly dateFilters = dateFilterOptions;

  currency = signal<string>('INR');
  searchQuery = signal('');
  typeFilter = signal<TypeFilter>('all');
  dateFilter = signal<DateFilter>('month');
  /** ISO local `YYYY-MM-DD`; only used when dateFilter === 'custom'. */
  dateFrom = signal<string>('');
  dateTo = signal<string>('');
  categoryFilter = signal<string>('all');
  /** `'all'` or a member uid; only relevant when the account is multi-user. */
  paidByFilter = signal<string>('all');
  /** Multi-user only: joined + active members. Empty for single-user accounts. */
  accountMembers = signal<AccountMember[]>([]);
  isMultiUser = computed(() => this.accountMembers().length > 0);
  isFilterActive = signal(false);

  displayedTransactions = signal<TransactionRecord[]>([]);
  totalFiltered = signal(0);
  totalIncome = signal(0);
  totalExpense = signal(0);
  hasMore = signal(false);
  loading = signal(true);
  loadingMore = signal(false);

  categories = signal<Category[]>([]);

  txDetailOpen = signal(false);
  selectedTransaction = signal<TransactionRecord | null>(null);

  constructor() {
    effect(() => {
      if (!this.txDetailOpen()) this.selectedTransaction.set(null);
    });

    // Rows changed: an edit made here, or a change by someone else on a shared account.
    effect(() => {
      this.transactionsService.myTransactions();
      untracked(() => {
        if (!this.loading()) void this.refreshShownRows();
      });
    });
  }

  /** trackBy for *cdkVirtualFor (keeps DOM nodes stable across pages). */
  readonly trackByUid = (_: number, t: TransactionRecord) => t.uid;

  /** Category chips from the catalog only (no full transaction scan). */
  readonly categoryChipLabels = computed(() => {
    const names = this.categories()
      .map((c) => c.name?.trim())
      .filter((n): n is string => !!n);
    return ['All', ...Array.from(new Set(names)).sort((a, b) => a.localeCompare(b))];
  });

  async ngOnInit() {
    try {
      const account = await this.accountsService.getSelectedAccount();
      this.currency.set(account?.currency ?? 'INR');
      this.accountMembers.set(this.resolveJoinedMembers(account));

      this.applyQueryParams();

      try {
        const cats = await this.categoriesService.getCategories();
        this.categories.set(cats ?? []);
      } catch {
        this.categories.set([]);
      }

      if (!(account?.uid ?? account?.id)) {
        this.notifier.error('No account selected.');
        return;
      }

      await this.reloadFromFilters();
    } catch (e) {
      console.error(e);
      this.notifier.error('Could not load transactions.');
      this.displayedTransactions.set([]);
      this.totalFiltered.set(0);
      this.hasMore.set(false);
    } finally {
      this.loading.set(false);
    }
  }

  /**
   * Deep links from budgets, reports, dashboard.
   * Accepts: `type`, `category`, `advanced`, `date` (preset), and `dateFrom`+`dateTo`
   * (which force `custom`).
   */
  private applyQueryParams(): void {
    const q = this.route.snapshot.queryParamMap;
    const type = q.get('type');
    if (type === 'income' || type === 'expense' || type === 'all') {
      this.typeFilter.set(type);
    }
    const dateFrom = q.get('dateFrom');
    const dateTo = q.get('dateTo');
    if (isIsoDate(dateFrom) && isIsoDate(dateTo)) {
      this.dateFilter.set('custom');
      this.dateFrom.set(dateFrom);
      this.dateTo.set(dateTo);
    } else {
      const date = q.get('date');
      if (
        date === 'month' ||
        date === '3m' ||
        date === '6m' ||
        date === 'all' ||
        date === 'custom'
      ) {
        this.dateFilter.set(date);
      }
    }
    const category = q.get('category');
    if (category === 'all') {
      this.categoryFilter.set('all');
    } else if (category?.trim()) {
      this.categoryFilter.set(category.trim());
    }
    const advanced = q.get('advanced');
    if (advanced === '1' || advanced === 'true' || advanced === 'yes') {
      this.isFilterActive.set(true);
    }
    const paidBy = q.get('paidBy');
    if (paidBy?.trim()) this.paidByFilter.set(paidBy.trim());
  }

  /**
   * Users who can appear as `paidBy` on a multi-user account.
   *
   * Device-relative: the signed-in user's chip is always labeled **"You"** and sits
   * right after the fixed "All" chip; every other user's chip shows their plain name
   * (no role suffix — that would double-label the owner). Owner + all non-inactive
   * members are included, so both the owner's device and a member's device see the
   * same set of users, just with "You" pointing at whichever one is signed in.
   *
   * Empty for single-user accounts.
   */
  private resolveJoinedMembers(
    account: Account | null | undefined,
  ): AccountMember[] {
    if (!account || account.accountType !== 'multi-user') return [];
    const myUid = this.auth.currentUser?.uid ?? null;

    // Build (uid, name) pairs deduped by uid, including the owner (who isn't in
    // `account.members`) and every non-inactive listed member.
    const byUid = new Map<string, string>();
    if (account.ownerId) {
      const ownerHit = (account.members ?? []).find((m) => m?.memberId === account.ownerId);
      byUid.set(account.ownerId, ownerHit?.memberDisplayName?.trim() || 'Owner');
    }
    for (const m of account.members ?? []) {
      if (!m?.memberId) continue;
      if (memberStatusOf(m) === 'inactive') continue;
      if (byUid.has(m.memberId)) continue;
      byUid.set(m.memberId, (m.memberDisplayName || 'Member').trim());
    }

    // Sort: "You" first (signed-in user), then everyone else alphabetically by name.
    const rows: AccountMember[] = [...byUid.entries()]
      .map(([uid, name]) => ({ uid, name }))
      .sort((a, b) => {
        if (a.uid === myUid) return -1;
        if (b.uid === myUid) return 1;
        return a.name.localeCompare(b.name);
      })
      .map(({ uid, name }) => ({
        memberId: uid,
        memberDisplayName: uid === myUid ? 'You' : name,
        status: 'active',
        isJoined: true,
        isActive: true,
      }));
    return rows;
  }

  onBack() {
    this.router.navigateByUrl('/user/dashboard');
  }

  onSearchQueryChange(value: string) {
    this.searchQuery.set(value);
    clearTimeout(this.searchDebounceHandle);
    this.searchDebounceHandle = setTimeout(() => void this.reloadFromFilters(), 300);
  }

  private currentFilter(): TransactionListFilter {
    return {
      search: this.searchQuery().trim() || undefined,
      type: this.typeFilter(),
      category: this.categoryFilter(),
      datePreset: this.dateFilter(),
      dateFrom: this.dateFrom() || undefined,
      dateTo: this.dateTo() || undefined,
      paidBy: this.paidByFilter(),
    };
  }

  /** Re-read the rows already on screen, without the loading state or losing the scroll position. */
  private async refreshShownRows(): Promise<void> {
    const shown = Math.max(this.pageSize, this.displayedTransactions().length);
    try {
      const filter = this.currentFilter();
      const r = await this.transactionsService.getTransactionsPage(filter, 0, shown);
      const outdated =
        this.loading() ||
        this.loadingMore() ||
        JSON.stringify(filter) !== JSON.stringify(this.currentFilter());
      if (outdated) return;
      this.displayedTransactions.set(r.items);
      this.totalFiltered.set(r.total);
      this.totalIncome.set(r.totals.income);
      this.totalExpense.set(r.totals.expense);
      this.hasMore.set(r.hasMore || r.historyComplete === false);
    } catch (e) {
      console.warn('Could not refresh the transaction list', e);
    }
  }

  async reloadFromFilters() {
    this.loading.set(true);
    try {
      const r = await this.transactionsService.getTransactionsPage(
        this.currentFilter(),
        0,
        this.pageSize,
      );
      this.displayedTransactions.set(r.items);
      this.totalFiltered.set(r.total);
      this.totalIncome.set(r.totals.income);
      this.totalExpense.set(r.totals.expense);
      this.hasMore.set(r.hasMore || r.historyComplete === false);
    } catch (e) {
      console.error(e);
      this.notifier.error('Could not load transactions.');
      this.displayedTransactions.set([]);
      this.totalFiltered.set(0);
      this.totalIncome.set(0);
      this.totalExpense.set(0);
      this.hasMore.set(false);
    } finally {
      this.loading.set(false);
    }
  }

  async loadMore() {
    if (!this.hasMore() || this.loadingMore() || this.loading()) return;
    this.loadingMore.set(true);
    try {
      const offset = this.displayedTransactions().length;
      // Cached rows exhausted → pull the next page of older history from the server.
      if (offset >= this.totalFiltered()) {
        await this.transactionsService.loadOlderTransactions();
      }
      const r = await this.transactionsService.getTransactionsPage(
        this.currentFilter(),
        offset,
        this.pageSize,
      );
      this.displayedTransactions.update((rows) => [...rows, ...r.items]);
      this.totalFiltered.set(r.total);
      this.totalIncome.set(r.totals.income);
      this.totalExpense.set(r.totals.expense);
      this.hasMore.set(r.hasMore || r.historyComplete === false);
    } catch (e) {
      console.error(e);
      this.notifier.error('Could not load more transactions.');
    } finally {
      this.loadingMore.set(false);
    }
  }

  clearSearch() {
    this.searchQuery.set('');
    void this.reloadFromFilters();
  }

  protected readonly iconForRow = transactionIcon;

  sourceLabel(t: TransactionRecord): string {
    const s = t.source?.trim();
    if (s) return s.toUpperCase();
    return (t.category ?? '').toUpperCase();
  }

  setTypeFilter(value: TypeFilter) {
    this.typeFilter.set(value);
    void this.reloadFromFilters();
  }

  setDateFilter(value: DateFilter) {
    this.dateFilter.set(value);
    if (value !== 'custom') {
      this.dateFrom.set('');
      this.dateTo.set('');
    }
    void this.reloadFromFilters();
  }

  onCustomDateFromChange(value: string): void {
    this.dateFrom.set(value ?? '');
    if (this.dateFilter() !== 'custom') this.dateFilter.set('custom');
    if (this.dateFrom() && this.dateTo()) void this.reloadFromFilters();
  }

  onCustomDateToChange(value: string): void {
    this.dateTo.set(value ?? '');
    if (this.dateFilter() !== 'custom') this.dateFilter.set('custom');
    if (this.dateFrom() && this.dateTo()) void this.reloadFromFilters();
  }

  setCategoryChip(label: string) {
    this.categoryFilter.set(label === 'All' ? 'all' : label);
    void this.reloadFromFilters();
  }

  setPaidByFilter(memberId: string): void {
    this.paidByFilter.set(memberId || 'all');
    void this.reloadFromFilters();
  }

  isPaidByChipActive(memberId: string): boolean {
    return this.paidByFilter() === (memberId || 'all');
  }

  isTypeChipActive(value: TypeFilter): boolean {
    return this.typeFilter() === value;
  }

  isDateChipActive(value: DateFilter): boolean {
    return this.dateFilter() === value;
  }

  isCategoryChipActive(label: string): boolean {
    const current = this.categoryFilter();
    if (label === 'All') return current === 'all';
    return current === label;
  }

  setIsFilterActive(value: boolean) {
    this.isFilterActive.set(value);
    if (!value) {
      this.clearSearch();
    }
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
    if (transaction && action === RecordAction.UPDATE) {
      this.selectedTransaction.set(transaction);
    } else if (action === RecordAction.DELETE) {
      this.selectedTransaction.set(null);
      await this.reloadFromFilters();
    }
  }
}

function isIsoDate(v: string | null | undefined): v is string {
  return !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
}
