import { Component, inject, OnInit, signal } from '@angular/core';
import { ScrollingModule } from '@angular/cdk/scrolling';
import { Router } from '@angular/router';
import { Auth } from '@angular/fire/auth';
import { Icon } from '../../../../shared/components/icon/icon';
import { NotificationService } from '../../notification.service';
import { safeDeepLink } from '../../safe-deep-link';
import { AccountsService } from '../../../accounts/accounts.service';
import { Account } from '../../../../shared/models/account.model';
import { AppNotification, NotificationAction, NotificationType } from '../../../../shared/models/notification.model';
import { AccountInviteService } from '../../../accounts/account-invite.service';
import { GroupInviteService } from '../../../groups/group-invite.service';
import { NotifierService } from '../../../../shared/components/notifier/notifier.service';

/** The server's ways of saying an invite can no longer be answered. */
const CLOSED_INVITE_CODES = new Set([
  'functions/not-found',
  'functions/permission-denied',
  'functions/failed-precondition',
]);

@Component({
  selector: 'app-notification-list',
  imports: [Icon, ScrollingModule],
  templateUrl: './notification-list.html',
  styleUrl: './notification-list.css',
})
export class NotificationList implements OnInit {
  private readonly router = inject(Router);
  private readonly auth = inject(Auth);
  readonly notifService = inject(NotificationService);
  private readonly accountsService = inject(AccountsService);
  private readonly accountInvite = inject(AccountInviteService);
  private readonly groupInvite = inject(GroupInviteService);
  private readonly notifier = inject(NotifierService);

  readonly accounts = signal<Account[]>([]);
  readonly userId = signal<string>('');
  /** Invites whose answer is on its way to the server. */
  readonly answering = signal<ReadonlySet<string>>(new Set());

  /** trackBy for *cdkVirtualFor. */
  readonly trackById = (_: number, n: AppNotification) => n.id;

  async ngOnInit(): Promise<void> {
    // Notification listener is started globally by AuthService — no need to
    // bootstrap it here. Just record the current user ID for local UI use
    // and load account names for the filter chips.
    this.userId.set(this.auth.currentUser?.uid ?? '');
    const accs = await this.accountsService.getAccounts();
    this.accounts.set(accs);
  }

  // ─── Computed helpers (delegate to service signals) ───────────────────────

  get items() { return this.notifService.filteredNotifications; }
  get unreadCount() { return this.notifService.unreadCount; }
  get loading() { return this.notifService.loading; }
  get hasMore() { return this.notifService.hasMore; }
  get activeFilter() { return this.notifService.activeFilter; }

  // ─── Actions ──────────────────────────────────────────────────────────────

  onBack(): void {
    void this.router.navigateByUrl('/user/dashboard');
  }

  markAllRead(): void {
    void this.notifService.markAllAsRead();
  }

  setFilter(filter: 'all' | string): void {
    this.notifService.setFilter(filter);
  }

  loadMore(): void {
    this.notifService.loadMore();
  }

  onNotificationClick(n: AppNotification): void {
    if (n.status === 'UNREAD') {
      void this.notifService.markAsRead(n.id);
    }
    // A group can't be opened before joining; the card's own buttons answer the invite.
    if (n.type === 'GROUP_INVITE') return;
    const target = safeDeepLink(n.actionData?.deepLink);
    if (target) {
      void this.router.navigateByUrl(target);
    }
  }

  onAction(event: Event, n: AppNotification, action: NotificationAction): void {
    event.stopPropagation();
    // An invite stays open until the server has taken the answer.
    if (action !== 'ACCEPT' && action !== 'REJECT') void this.notifService.markAsActionTaken(n.id);

    switch (action) {
      case 'PAY': {
        const link = safeDeepLink(n.actionData?.deepLink);
        if (link) void this.router.navigateByUrl(link);
        break;
      }
      case 'MARK_PAID': {
        const link = safeDeepLink(n.actionData?.deepLink);
        if (link) void this.router.navigateByUrl(link);
        break;
      }
      case 'ACCEPT':
      case 'REJECT':
        void this.answerInvite(n, action === 'ACCEPT');
        break;
      case 'REMIND':
        break;
    }
  }

  private async answerInvite(n: AppNotification, accept: boolean): Promise<void> {
    const isGroup = n.type === 'GROUP_INVITE';
    if (!isGroup && n.type !== 'ACCOUNT_INVITE') return;
    const id = isGroup
      ? (n.actionData?.groupId ?? n.entityId)
      : (n.accountId ?? n.actionData?.accountId ?? n.entityId);
    if (!id) {
      this.notifier.error(`Missing ${isGroup ? 'group' : 'account'} for this invite.`);
      return;
    }
    if (this.answering().has(n.id)) return;
    this.answering.update((ids) => new Set(ids).add(n.id));
    try {
      await (isGroup ? this.groupInvite : this.accountInvite).respond(id, accept);
      void this.notifService.markAsActionTaken(n.id);
      if (isGroup) {
        this.notifier.success(accept ? 'You joined the group.' : 'Group invite declined.');
        if (accept) void this.router.navigateByUrl(`/user/groups/${id}`);
      } else {
        this.notifier.success(accept ? 'You joined the account.' : 'Invite declined.');
      }
    } catch (e) {
      console.error(e);
      const code = (e as { code?: string }).code ?? '';
      if (CLOSED_INVITE_CODES.has(code)) {
        // Withdrawn, deleted or already answered: trying again can't work.
        void this.notifService.markAsActionTaken(n.id);
        this.notifier.error((e as Error).message);
      } else {
        this.notifier.error('Could not update the invite. Please try again.');
      }
    } finally {
      this.answering.update((ids) => new Set([...ids].filter((other) => other !== n.id)));
    }
  }

  // ─── UI helpers ───────────────────────────────────────────────────────────

  iconFor(type: NotificationType): string {
    switch (type) {
      case 'PAYMENT_SENT':
      case 'PAYMENT_REQUEST':
      case 'PAYMENT_REMINDER':
      case 'SETTLEMENT_DONE':
        return 'credit-card';
      case 'GROUP_INVITE':
      case 'ACCOUNT_INVITE':
        return 'user-group';
      case 'RECURRING_DUE':
      case 'RECURRING_AUTOPAID':
        return 'arrow-refresh';
      case 'BUDGET_EXCEEDED':
      case 'BUDGET_WARNING':
        return 'bullseye';
      case 'GOAL_ACHIEVED':
        return 'stock-up';
      case 'MONTH_END_SUMMARY':
        return 'bar-graph';
      case 'ACCOUNT_INVITE_ACCEPTED':
      case 'ACCOUNT_INVITE_DECLINED':
      case 'ACCOUNT_MEMBER_REMOVED':
      case 'ACCOUNT_DELETED':
        return 'user-group';
      default:
        return 'bell';
    }
  }

  toneClass(type: NotificationType): string {
    switch (type) {
      case 'PAYMENT_SENT':
      case 'GOAL_ACHIEVED':
      case 'SETTLEMENT_DONE':
        return 'notif-tonic--income';
      case 'BUDGET_EXCEEDED':
      case 'PAYMENT_REQUEST':
      case 'PAYMENT_REMINDER':
        return 'notif-tonic--expense';
      case 'BUDGET_WARNING':
      case 'RECURRING_DUE':
        return 'notif-tonic--warn';
      case 'GROUP_INVITE':
      case 'ACCOUNT_INVITE':
      case 'ACCOUNT_INVITE_ACCEPTED':
      case 'ACCOUNT_INVITE_DECLINED':
      case 'ACCOUNT_MEMBER_REMOVED':
      case 'ACCOUNT_DELETED':
        return 'notif-tonic--group';
      case 'MONTH_END_SUMMARY':
        return 'notif-tonic--income';
      default:
        return 'notif-tonic--neutral';
    }
  }

  actionLabel(action: NotificationAction): string {
    switch (action) {
      case 'ACCEPT': return 'Accept';
      case 'REJECT': return 'Decline';
      case 'PAY':    return 'Pay';
      case 'REMIND': return 'Remind';
      case 'MARK_PAID': return 'Mark paid';
    }
  }

  actionTone(action: NotificationAction): string {
    switch (action) {
      case 'ACCEPT': return 'action-btn--accept';
      case 'PAY': return 'action-btn--accept';
      case 'MARK_PAID': return 'action-btn--accept';
      case 'REJECT': return 'action-btn--reject';
      case 'REMIND': return 'action-btn--neutral';
    }
  }

  accountName(accountId: string | null): string {
    if (!accountId) return '';
    return this.accounts().find((a) => a.id === accountId)?.name ?? '';
  }

  relativeTime(date: Date | null): string {
    if (!date) return '';
    const s = Math.floor((Date.now() - date.getTime()) / 1000);
    if (s < 60) return 'Just now';
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  }
}
