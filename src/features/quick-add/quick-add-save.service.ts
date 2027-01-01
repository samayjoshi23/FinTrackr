import { inject, Injectable } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { NetworkService } from '../../core/offline/network.service';
import { FORM_LIMITS } from '../../shared/constants/form-limits';
import { Account } from '../../shared/models/account.model';
import { ExpenseSplit, Group } from '../../shared/models/group.model';
import { TransactionCreateInput, TransactionRecord } from '../../shared/models/transaction.model';
import { AccountsService } from '../accounts/accounts.service';
import { Category } from '../categories/types';
import { GroupCloudFunctionsService } from '../groups/group-cloud-functions.service';
import { GroupExpensesService } from '../groups/group-expenses.service';
import { ReportsService } from '../reports/reports.service';
import { TransactionsService } from '../transactions/transactions.service';
import { cents } from './engine/money';
import { isReady } from './engine/questions';
import { sharesOf } from './engine/sharing';
import { DraftEntry } from './models';

export interface SaveOptions {
  account: Account;
  categories: Category[];
  groups: Group[];
  /** The account balance already includes the entries read from a statement. */
  statementInBalance: boolean;
  /** Called whenever an entry changes, so the list can follow along. */
  onChange: (id: number, patch: Partial<DraftEntry>) => void;
}

/** The only place quick add writes anything: the same steps as the app's own forms, one by one. */
@Injectable({ providedIn: 'root' })
export class QuickAddSaveService {
  private readonly auth = inject(Auth);
  private readonly network = inject(NetworkService);
  private readonly accounts = inject(AccountsService);
  private readonly transactions = inject(TransactionsService);
  private readonly reports = inject(ReportsService);
  private readonly groupExpenses = inject(GroupExpensesService);
  private readonly groupFunctions = inject(GroupCloudFunctionsService);

  /** Saves the ready entries in order. One failing doesn't stop the rest. */
  async saveAll(entries: DraftEntry[], options: SaveOptions): Promise<{ saved: number; failed: number }> {
    const transactions: TransactionRecord[] = [];
    let saved = 0;
    let failed = 0;
    for (const entry of entries.filter(isReady)) {
      options.onChange(entry.id, { status: 'saving' });
      try {
        const tx = await this.saveOne(entry, options);
        if (tx) transactions.push(tx);
        saved++;
        options.onChange(entry.id, { status: 'saved' });
      } catch (e) {
        console.error('Quick add: entry not saved', e);
        failed++;
        options.onChange(entry.id, { status: 'failed' });
      }
    }
    void this.updateReports(transactions);
    return { saved, failed };
  }

  /** `null` when somebody else paid: then the user's own money hasn't moved. */
  private async saveOne(entry: DraftEntry, options: SaveOptions): Promise<TransactionRecord | null> {
    const { account } = options;
    const amount = Number(entry.amount);
    if (!(amount >= FORM_LIMITS.amountMin && amount <= FORM_LIMITS.amountMax)) {
      throw new Error('Amount out of range');
    }
    const uid = this.auth.currentUser?.uid;
    const isSplit = entry.kind === 'split';
    const expenseId = isSplit ? (entry.savedExpenseId ?? (await this.saveSplit(entry, amount, options))) : null;
    if (isSplit && entry.paidBy) return null;

    const category = options.categories.find((c) => c.name === entry.category);
    const paidBy = isSplit || account.accountType === 'multi-user' ? uid : undefined;
    const payload: TransactionCreateInput = {
      accountId: account.uid ?? '',
      amount,
      description: entry.description.trim(),
      category: entry.category,
      ...(paidBy ? { paidBy } : {}),
      icon: category?.icon ?? null,
      type: entry.kind === 'income' ? 'income' : 'expense',
      source: entry.payment,
      date: entry.date,
      ...(expenseId
        ? { linkedObject: { type: 'group-expense' as const, id: entry.groupId!, recordId: expenseId } }
        : {}),
    };
    const tx = await this.transactions.createTransaction(payload);

    if (!(options.statementInBalance && entry.origin === 'statement')) {
      // The transaction exists now: a balance problem must not make a retry add it again.
      await this.accounts
        .adjustBalanceForTransaction(account.id || account.uid, amount, entry.kind === 'income' ? 'income' : 'expense')
        .catch((e) => console.error('Quick add: balance not updated', e));
    }
    return tx;
  }

  /** The group's half of a split. */
  private async saveSplit(entry: DraftEntry, amount: number, options: SaveOptions): Promise<string> {
    const group = options.groups.find((g) => g.id === entry.groupId);
    const user = this.auth.currentUser;
    if (!group || !user) throw new Error('Group not available');

    const members = group.members.filter((m) => m.isActive);
    const myName = user.displayName ?? members.find((m) => m.memberId === user.uid)?.memberDisplayName ?? 'Me';
    const others = members.filter((m) => m.memberId !== user.uid);
    const payer = entry.paidBy
      ? others.find((m) => entry.paidBy!.includes(m.memberId))
      : { memberId: user.uid, memberDisplayName: myName };
    if (!payer) throw new Error('The person who paid is not in this group');
    const payerName = payer.memberDisplayName;

    const shares = sharesOf(
      { amount, sharing: entry.sharing },
      [{ id: user.uid, name: myName }, ...others.map((m) => ({ id: m.memberId, name: m.memberDisplayName }))],
      user.uid,
    );
    const sum = shares.reduce((total, s) => total + cents(s.amount), 0);
    if (sum !== cents(amount) || shares.some((s) => s.amount < 0)) throw new Error("Shares don't add up");

    const input = {
      groupId: group.id,
      description: entry.description.trim(),
      amount,
      currency: group.currency,
      paidById: payer.memberId,
      paidByName: payerName,
      paidByIds: [payer.memberId],
      paidByNames: [payerName],
      splits: shares.map(
        (s): ExpenseSplit => ({
          memberId: s.id,
          memberName: s.name,
          amount: s.amount,
          isPaid: s.id === payer.memberId,
        }),
      ),
      date: entry.date,
    };
    const otherIds = others.map((m) => m.memberId);
    const expense = await this.groupExpenses.addExpense(input, {
      postSyncCallablesBuilder: (id) => [
        this.groupFunctions.buildNotifyExpenseCallable(
          { ...input, id, createdAt: null, updatedAt: null },
          payerName,
          otherIds,
        ),
      ],
      onSuccess: (_id, saved) =>
        this.groupFunctions.invokeFireAndForget(
          'notifyGroupExpense',
          this.groupFunctions.buildNotifyExpenseCallable(saved, payerName, otherIds).payload,
        ),
    });
    options.onChange(entry.id, { savedExpenseId: expense.id });
    return expense.id;
  }

  /** Online a month is summed again from its transactions, so once per month is enough. */
  private async updateReports(saved: TransactionRecord[]): Promise<void> {
    const perMonth = new Map(saved.map((tx) => [tx.date?.slice(0, 7), tx]));
    for (const tx of this.network.isOnline() ? perMonth.values() : saved) {
      await this.reports.applyTransactionDelta({ kind: 'create', tx }).catch((e) => console.error(e));
    }
  }
}
