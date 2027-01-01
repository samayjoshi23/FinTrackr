import { CommonModule } from '@angular/common';
import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Auth } from '@angular/fire/auth';
import { Icon } from '../../../../shared/components/icon/icon';
import { UsersSearchFilterPipe } from '../../../../shared/pipes/users-search-filter.pipe';
import { SafePhotoUrlPipe } from '../../../../shared/pipes/safe-photo-url.pipe';
import { AccountsService } from '../../../accounts/accounts.service';
import { QuickAddEvents } from '../../../quick-add/quick-add-events.service';
import { GroupsService } from '../../groups.service';
import { GroupExpensesService } from '../../group-expenses.service';
import { GroupSettlementsService } from '../../group-settlements.service';
import { GroupInviteService } from '../../group-invite.service';
import { NetworkService } from '../../../../core/offline/network.service';
import { NotifierService } from '../../../../shared/components/notifier/notifier.service';
import { UsersLookupService, UserLookupHit } from '../../../../services/users-lookup.service';
import {
  activeMemberCount,
  computeBalances,
  memberAvatarClass,
  memberInitials,
  totalNetBalance,
} from '../../group-balance.utils';
import { Group } from '../../../../shared/models/group.model';
import { PrivacyPreferencesService } from '../../../../core/services/privacy-preferences.service';

interface GroupListItem {
  group: Group;
  netBalance: number;
  memberCount: number;
}

@Component({
  selector: 'app-groups-list',
  imports: [CommonModule, FormsModule, Icon, UsersSearchFilterPipe, SafePhotoUrlPipe],
  templateUrl: './groups-list.html',
  styleUrl: './groups-list.css',
})
export class GroupsList implements OnInit {
  private readonly router = inject(Router);
  private readonly auth = inject(Auth);
  private readonly accountsService = inject(AccountsService);
  private readonly groupsService = inject(GroupsService);
  private readonly expensesService = inject(GroupExpensesService);
  private readonly settlementsService = inject(GroupSettlementsService);
  private readonly inviteService = inject(GroupInviteService);
  private readonly network = inject(NetworkService);
  private readonly notifier = inject(NotifierService);
  readonly usersLookup = inject(UsersLookupService);
  readonly privacyPrefs = inject(PrivacyPreferencesService);

  /**
   * True when the currently-selected account is a multi-user (shared) account.
   * Groups are single-account-scoped — they don't make sense on top of a shared
   * account (which already handles collaboration). We keep the route reachable
   * but gate the UI so users can't create groups from here.
   */
  readonly selectedAccountIsMultiUser = computed(
    () => this.accountsService.selectedAccount()?.accountType === 'multi-user',
  );

  loading = signal(true);
  currentUserId = signal('');

  /**
   * View model derived from the three group signals. Any refresh (initial load,
   * offline-layer background revalidation, or a follow-up call to any service's
   * `refresh*` method) mutates the underlying signals, and this computed re-runs
   * so the template updates automatically — no manual re-read required.
   */
  readonly groupItems = computed<GroupListItem[]>(() => {
    const uid = this.currentUserId();
    const groups = this.groupsService.myGroups();
    return groups.map((group) => {
      const expenses = this.expensesService.expensesForGroup(group.id)();
      const settlements = this.settlementsService.settlementsForGroup(group.id)();
      const balances = computeBalances(expenses, settlements, group.members, uid);
      return {
        group,
        netBalance: totalNetBalance(balances),
        memberCount: activeMemberCount(group),
      };
    });
  });

  createExpanded = signal(false);
  newGroupName = '';
  memberSearchQuery = '';
  invitedMembers = signal<UserLookupHit[]>([]);
  creating = signal(false);

  private ownerUid = '';

  readonly memberSearchExcludeUids = computed(() => [
    this.currentUserId(),
    ...this.invitedMembers().map((m) => m.uid),
  ]);

  readonly totalOwed = computed(() =>
    this.groupItems()
      .filter((g) => g.netBalance > 0)
      .reduce((s, g) => s + g.netBalance, 0),
  );

  /** Positive total of what the user owes across groups. */
  readonly totalOwing = computed(() =>
    this.groupItems()
      .filter((g) => g.netBalance < 0)
      .reduce((s, g) => s - g.netBalance, 0),
  );

  constructor() {
    inject(QuickAddEvents)
      .saved$.pipe(takeUntilDestroyed())
      .subscribe(() => void this.ngOnInit());
  }

  async ngOnInit(): Promise<void> {
    const uid = this.auth.currentUser?.uid ?? '';
    this.currentUserId.set(uid);
    this.ownerUid = uid;
    try {
      // Populate `selectedAccount` so the multi-user gate has a value to read.
      // Cheap when the accounts cache is warm — no extra Firestore roundtrip.
      await this.accountsService.refreshMyAccounts();
      if (this.selectedAccountIsMultiUser()) {
        // Skip the (potentially expensive) group fanout — the UI won't display it.
        return;
      }
      const groups = await this.groupsService.refreshMyGroups();
      await Promise.all(
        groups.map((g) =>
          Promise.all([
            this.expensesService.refreshExpenses(g.id),
            this.settlementsService.refreshSettlements(g.id),
          ]),
        ),
      );
    } finally {
      this.loading.set(false);
    }
  }

  openGroup(groupId: string): void {
    void this.router.navigateByUrl(`/user/groups/${groupId}`);
  }

  toggleCreatePanel(): void {
    const next = !this.createExpanded();
    this.createExpanded.set(next);
    if (!next) this.usersLookup.resetDirectory();
  }

  openCreatePanel(): void {
    this.createExpanded.set(true);
  }

  onMemberSearchChange(): void {
    const q = this.memberSearchQuery.trim();
    void this.usersLookup.searchByEmail(q);
  }

  pickMember(hit: UserLookupHit, ev: Event): void {
    ev.preventDefault();
    ev.stopPropagation();
    if (hit.uid === this.ownerUid) {
      this.notifier.error("You can't add yourself.");
      return;
    }
    if (this.invitedMembers().some((m) => m.uid === hit.uid)) {
      this.notifier.show('This person is already added.');
      return;
    }
    this.invitedMembers.update((list) => [...list, hit]);
    this.memberSearchQuery = '';
  }

  removeInvited(uid: string): void {
    this.invitedMembers.update((list) => list.filter((m) => m.uid !== uid));
  }

  async submitNewGroup(): Promise<void> {
    const name = this.newGroupName.trim();
    if (!name) {
      this.notifier.error('Enter a group name.');
      return;
    }
    if (this.creating()) return;
    const invitees = this.invitedMembers();
    if (invitees.length && !this.network.isOnline()) {
      this.notifier.error('Connect to the internet to invite people to a group.');
      return;
    }
    this.creating.set(true);
    try {
      // Seed with the creator so invitees can render the creator's name (otherwise
      // they'd see "Unknown" until an expense / settlement adds it via denormalized fields).
      // Invited members are added later by `sendGroupInvite` so invite notifications still fire.
      const creator = this.auth.currentUser;
      const creatorMember = {
        memberId: this.ownerUid,
        memberDisplayName: creator?.displayName ?? creator?.email ?? 'Owner',
        memberEmail: creator?.email ?? undefined,
        isActive: true,
        joinedAt: null,
      };
      let group: Group;
      try {
        group = await this.groupsService.createGroup(
          {
            name,
            currency: 'INR',
            creatorId: this.ownerUid,
            members: [creatorMember],
          },
          { awaitRemote: invitees.length > 0 },
        );
      } catch (e) {
        if (!invitees.length) throw e;
        // The group is queued and will still be created, so close the form: trying again
        // would make a second one.
        console.error('Group not confirmed by the server', e);
        this.notifier.error(
          'Slow connection: the group is saved and will sync, but nobody was invited.',
        );
        this.resetNewGroupForm();
        return;
      }

      const notInvited: string[] = [];
      for (const m of invitees) {
        try {
          await this.inviteService.sendInvite(group.id, m.email);
        } catch (e) {
          console.error('Failed to send group invite', e);
          notInvited.push(m.displayName || m.email);
        }
      }

      if (notInvited.length) {
        this.notifier.error(`Group created, but these invites failed: ${notInvited.join(', ')}.`);
      } else {
        this.notifier.success('Group created!');
      }
      this.resetNewGroupForm();
      await this.router.navigateByUrl(`/user/groups/${group.id}`, { replaceUrl: true });
    } catch (e) {
      console.error(e);
      this.notifier.error('Could not create group.');
    } finally {
      this.creating.set(false);
    }
  }

  private resetNewGroupForm(): void {
    this.newGroupName = '';
    this.memberSearchQuery = '';
    this.invitedMembers.set([]);
    this.createExpanded.set(false);
  }

  initials(name: string): string {
    return memberInitials(name);
  }

  avatarClass(id: string): string {
    return memberAvatarClass(id);
  }

  onBack(): void {
    void this.router.navigateByUrl('/user/dashboard');
  }
}
