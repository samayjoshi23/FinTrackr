import { CommonModule } from '@angular/common';
import { Component, effect, inject, input, model, output, signal } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { FormsModule } from '@angular/forms';
import { TransactionRecord } from '../../models/transaction.model';
import { Icon } from '../icon/icon';
import { Modal } from '../modal/modal';
import { ConfirmPrompt } from '../confirm-prompt/confirm-prompt';
import { SignedAmountPipe } from '../../pipes/signed-amount.pipe';
import { TransactionsService } from '../../../features/transactions/transactions.service';
import { transactionIcon } from '../../../features/transactions/transaction-icon';
import { AccountsService } from '../../../features/accounts/accounts.service';
import { ReportsService } from '../../../features/reports/reports.service';
import { NotifierService } from '../notifier/notifier.service';
import { RecordAction, RecordActionType } from '../../enums/recordActions.enum';
import { Router } from '@angular/router';

@Component({
  selector: 'app-transaction-detail-modal',
  imports: [CommonModule, Modal, Icon, FormsModule, ConfirmPrompt, SignedAmountPipe],
  templateUrl: './transaction-detail-modal.html',
  styleUrl: './transaction-detail-modal.css',
})
export class TransactionDetailModal {
  private readonly transactionsService = inject(TransactionsService);
  private readonly accountsService = inject(AccountsService);
  private readonly reportsService = inject(ReportsService);
  private readonly notifier = inject(NotifierService);
  private readonly router = inject(Router);
  private readonly auth = inject(Auth);

  open = model(false);
  transaction = input<TransactionRecord | null>(null);
  currency = input<string>('INR');

  /** Emits the updated record after a successful amount edit. */
  transactionUpdated = output<{
    transaction: TransactionRecord | null;
    action: RecordActionType;
  }>();

  editMode = signal(false);
  editAmountValue = signal<number | null>(null);
  deletePromptOpen = signal(false);
  deleting = signal(false);
  saving = signal(false);
  /** When the selected account is multi-user and the transaction has `paidBy`. */
  showPaidByRow = signal(false);
  /**
   * Human-readable "Paid by" label. `tx.paidBy` is a uid; resolve it via the current
   * account's owner + members list so the modal shows a name instead of a raw uid.
   * Falls back to a short-form uid so we never render nothing.
   */
  paidByLabel = signal<string>('');

  constructor() {
    effect(() => {
      const open = this.open();
      const tx = this.transaction();
      if (!open || !tx) {
        this.showPaidByRow.set(false);
        this.paidByLabel.set('');
        return;
      }
      void this.accountsService.getSelectedAccount().then((acc) => {
        const multi = acc?.accountType === 'multi-user';
        const paidByUid = (tx.paidBy ?? '').trim();
        this.showPaidByRow.set(Boolean(multi && paidByUid));
        this.paidByLabel.set(paidByUid ? this.resolvePaidByLabel(paidByUid, acc) : '');
      });
    });
  }

  /**
   * Resolve a paidBy uid to a display label. Device-relative: the signed-in user is
   * always "You", every other user is their plain name. No role suffix — role is a
   * separate concept from identity, and the "Owner" chip already lives elsewhere.
   *
   *   1. If it's the signed-in user on THIS device → "You".
   *   2. If it's a listed member (any status) → their memberDisplayName.
   *   3. If it's the account owner (not in `members`) → "Owner" as a name fallback.
   *   4. Fallback → the last 4 chars of the uid, so the row is never empty.
   */
  private resolvePaidByLabel(
    paidByUid: string,
    account: { ownerId?: string; members?: Array<{ memberId: string; memberDisplayName: string; status?: unknown; isJoined?: unknown; isActive?: unknown }> } | null | undefined,
  ): string {
    const myUid = this.auth.currentUser?.uid;
    if (myUid && paidByUid === myUid) return 'You';
    const members = Array.isArray(account?.members) ? account!.members! : [];
    const hit = members.find((m) => m?.memberId === paidByUid);
    if (hit?.memberDisplayName?.trim()) return hit.memberDisplayName.trim();
    if (account?.ownerId === paidByUid) return 'Owner';
    // Last resort — a short-form uid keeps the row informative and not a raw 28-char id.
    return `User ${paidByUid.slice(-4)}`;
  }

  protected readonly iconFor = transactionIcon;

  protected sourceLabel(t: TransactionRecord): string {
    const s = t.source?.trim();
    if (s) return s.toUpperCase();
    const c = t.category?.trim();
    return c ? c.toUpperCase() : '—';
  }

  onEditStart(tx: TransactionRecord): void {
    this.editAmountValue.set(tx.amount ?? 0);
    this.editMode.set(true);
  }

  onEditCancel(): void {
    this.editMode.set(false);
    this.editAmountValue.set(null);
  }

  async onEditSave(tx: TransactionRecord): Promise<void> {
    if (this.saving()) return; // a second tap while the first is still saving
    const newAmount = this.editAmountValue();
    if (newAmount == null || newAmount <= 0) {
      this.notifier.error('Enter a valid amount greater than 0.');
      return;
    }

    this.saving.set(true);
    try {
      if (!(await this.transactionsService.changeAmount(tx, newAmount))) {
        this.editMode.set(false);
        this.editAmountValue.set(null);
        this.closeAlreadyDeleted();
        return;
      }

      await this.reportsService.applyTransactionDelta({
        kind: 'update',
        before: tx,
        after: { ...tx, amount: newAmount },
      });

      const updated: TransactionRecord = { ...tx, amount: newAmount, updatedAt: new Date() };
      this.transactionUpdated.emit({
        transaction: updated as TransactionRecord,
        action: RecordAction.UPDATE,
      });
      this.editMode.set(false);
      this.editAmountValue.set(null);
      this.notifier.success('Amount updated.');
    } catch (e) {
      console.error(e);
      this.notifier.error('Could not update transaction.');
    } finally {
      this.saving.set(false);
    }
  }

  onDeleteRequested(): void {
    this.deletePromptOpen.set(true);
  }

  async onDeleteConfirmed(agreed: boolean): Promise<void> {
    if (!agreed || this.deleting()) return;
    const tx = this.transaction();
    if (!tx) return;

    this.deleting.set(true);
    try {
      if (!(await this.transactionsService.deleteAndRefund(tx))) {
        this.closeAlreadyDeleted();
        return;
      }

      // Remove the deleted transaction's contribution from its month's report
      await this.reportsService.applyTransactionDelta({ kind: 'delete', tx });
      this.transactionUpdated.emit({ transaction: null, action: RecordAction.DELETE });
      this.open.set(false);
      this.notifier.success('Transaction deleted.');
    } catch (e) {
      console.error(e);
      this.notifier.error('Could not delete transaction.');
    } finally {
      this.deletePromptOpen.set(false);
      this.deleting.set(false);
    }
  }

  /** Someone else deleted it first: the balance is already right, just drop it from the page. */
  private closeAlreadyDeleted(): void {
    this.transactionUpdated.emit({ transaction: null, action: RecordAction.DELETE });
    this.open.set(false);
    this.notifier.show('This transaction was already deleted.');
  }

  goToLinkedObject(tx: import('../../models/transaction.model').TransactionRecord): void {
    const linked = tx.linkedObject;
    if (linked) {
      if (linked.type === 'recurring') {
        void this.router.navigateByUrl(`/user/recurring/view/${linked.recordId}`);
      } else if (linked.type === 'group-expense' || linked.type === 'group-settlement') {
        void this.router.navigateByUrl(`/user/groups/${linked.id}`);
      }
      this.open.set(false);
      return;
    }
    // Backward-compat: fallback to recurringTransactionId
    if (tx.linkedObject?.type === 'recurring' || tx.linkedObject?.recordId) {
      void this.router.navigateByUrl(`/user/recurring/view/${tx.linkedObject?.recordId}`);
      this.open.set(false);
    }
  }

  isLinkedToRecurring(tx: import('../../models/transaction.model').TransactionRecord): boolean {
    return !this.isLinkedToGroup(tx) && !!tx.linkedObject?.recordId;
  }

  isLinkedToGroup(tx: import('../../models/transaction.model').TransactionRecord): boolean {
    return tx.linkedObject?.type === 'group-expense' || tx.linkedObject?.type === 'group-settlement';
  }

  linkedGroupLabel(tx: import('../../models/transaction.model').TransactionRecord): string {
    if (tx.linkedObject?.type === 'group-expense') return 'View group expense';
    if (tx.linkedObject?.type === 'group-settlement') return 'View group settlement';
    return '';
  }
}
