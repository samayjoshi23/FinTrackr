import { CommonModule } from '@angular/common';
import { Component, computed, inject, input, model, output } from '@angular/core';
import { Modal } from '../../../../shared/components/modal/modal';
import { Icon } from '../../../../shared/components/icon/icon';
import { GroupExpense, GroupSettlement } from '../../../../shared/models/group.model';
import { memberAvatarClass, memberInitials } from '../../group-balance.utils';
import {
  computeExpenseMemberStatuses,
  MemberSplitStatus,
} from '../../group-settlement-allocation.utils';
import { PrivacyPreferencesService } from '../../../../core/services/privacy-preferences.service';
import { formatMoney } from '../../../../shared/utils/format-money';

@Component({
  selector: 'app-expense-detail-modal',
  imports: [CommonModule, Modal, Icon],
  templateUrl: './expense-detail-modal.html',
})
export class ExpenseDetailModal {
  private readonly privacyPrefs = inject(PrivacyPreferencesService);
  open = model(false);
  expense = input<GroupExpense | null>(null);
  allExpenses = input<GroupExpense[]>([]);
  settlements = input<GroupSettlement[]>([]);
  currentUserId = input.required<string>();
  groupCreatorId = input<string>();

  editRequested = output<GroupExpense>();
  deleteRequested = output<GroupExpense>();

  /** Same as the security rules: whoever added the expense, or the group's creator. */
  readonly canModify = computed(() => {
    const e = this.expense();
    const uid = this.currentUserId();
    return !!e && !!uid && (e.createdBy === uid || this.groupCreatorId() === uid);
  });

  readonly memberStatuses = computed<MemberSplitStatus[]>(() => {
    const e = this.expense();
    if (!e) return [];
    return computeExpenseMemberStatuses(e, this.allExpenses(), this.settlements());
  });

  initials(name: string): string {
    return memberInitials(name);
  }

  avatarClass(id: string): string {
    return memberAvatarClass(id);
  }

  formatCurrency(amount: number, currency: string): string {
    if (this.privacyPrefs.hideBalances()) return '••••';
    return formatMoney(amount, currency);
  }

  onEdit(): void {
    const e = this.expense();
    if (e) this.editRequested.emit(e);
  }

  onDelete(): void {
    const e = this.expense();
    if (e) this.deleteRequested.emit(e);
  }

  payerSplitAmount(expense: GroupExpense): number {
    return expense.splits.find((s) => s.memberId === expense.paidById)?.amount ?? 0;
  }

  close(): void {
    this.open.set(false);
  }
}
