import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { Functions, httpsCallable } from '@angular/fire/functions';
import {
  doc,
  Firestore,
  getDoc,
  getDocs,
  onSnapshot,
  or,
  query,
  collection,
  serverTimestamp,
  setDoc,
  where,
} from '@angular/fire/firestore';
import { UserProfile } from 'firebase/auth';
import {
  Account,
  AccountCreateInput,
  AccountMember,
  AccountType,
  AccountUpdateInput,
  memberFlagsForStatus,
  memberStatusOf,
} from '../../shared/models/account.model';
import { Router } from '@angular/router';
import { NotifierService } from '../../shared/components/notifier/notifier.service';
import { OfflineCrudService } from '../../core/offline/offline-crud.service';
import { IndexedDbCacheService } from '../../core/offline/indexed-db-cache.service';
import { NetworkService } from '../../core/offline/network.service';
import { BALANCE_DELTA_KEY } from '../../core/offline/sync-queue.model';
import { SyncQueueService } from '../../core/offline/sync-queue.service';
import { AccountBalanceRemote } from './account-balance-remote';
import { date, docCalendarDate } from '../../core/date';

const ACCOUNTS_COLLECTION = 'accounts';

function deriveAccountMemberIndexes(members: AccountMember[]): {
  memberIds: string[];
  activeMemberIds: string[];
} {
  // `inactive` members (left / declined / removed) are excluded from memberIds so the
  // `array-contains` listener drops the account for them — they lose access while their
  // row is kept for the owner. `invited` stays in memberIds so they can still accept.
  const memberIds = Array.from(
    new Set(
      members
        .filter((m) => memberStatusOf(m) !== 'inactive')
        .map((m) => m.memberId)
        .filter(Boolean),
    ),
  );
  const activeMemberIds = Array.from(
    new Set(
      members
        .filter((m) => memberStatusOf(m) === 'active')
        .map((m) => m.memberId)
        .filter(Boolean),
    ),
  );
  return { memberIds, activeMemberIds };
}

@Injectable({ providedIn: 'root' })
export class AccountsService {
  private readonly firestore = inject(Firestore);
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly notifier = inject(NotifierService);
  private readonly offlineCrud = inject(OfflineCrudService);
  private readonly cache = inject(IndexedDbCacheService);
  private readonly network = inject(NetworkService);
  private readonly functions = inject(Functions);
  private readonly syncQueue = inject(SyncQueueService);
  private readonly balanceRemote = inject(AccountBalanceRemote);

  /**
   * Reactive source of truth for the current user's accounts. Populated by
   * `refreshMyAccounts()` and auto-refreshed whenever the offline layer signals
   * fresh rows in the `accounts` store. Consumers do `service.myAccounts()` and
   * derive from it via `computed`.
   */
  private readonly _myAccounts = signal<Account[]>([]);
  readonly myAccounts = this._myAccounts.asReadonly();
  readonly selectedAccount = signal<Account | null>(null);

  /** Signed-in uid guard so account priming runs once per session (set from AuthService). */
  private readonly _userId = signal<string | null>(null);

  /** Live accounts listener handle + the uid it is bound to (see {@link startAccountsListener}). */
  private accountsUnsub: (() => void) | null = null;
  private accountsListenerUid: string | null = null;
  public readonly isOwnerOfSelectedAccount = computed(() => {
    const acc = this.selectedAccount();
    const uid = this.auth.currentUser?.uid;
    return !!acc && !!uid && acc.ownerId === uid;
  });

  constructor() {
    // Re-hydrate the visible accounts whenever a network-first read writes fresh
    // Firestore data into the cache (the offline layer bumps `revalidationCounts`
    // after each successful online read).
    effect(() => {
      const _stamp = this.offlineCrud.revalidationCounts()['accounts'] ?? 0;
      untracked(() => {
        if (!this.auth.currentUser?.uid) return;
        void this.hydrateAccountsFromCache();
      });
    });
  }

  /**
   * Prime the accounts list on login (called from AuthService). A network-first
   * read pulls the current set from Firestore; cross-device changes then surface on
   * the next read/navigation. (No live `onSnapshot` — accounts follow the same
   * network-first-online / cache-offline model as every other store.)
   */
  initRealtime(uid: string): void {
    if (this._userId() === uid) return;
    this._userId.set(uid);
    void this.refreshMyAccounts();
    // Live listener so balance changes written by cloud functions (group settlement
    // credit, group / recurring auto-pay) or by another device surface immediately —
    // the account balance card no longer waits for the next navigation. See
    // {@link startAccountsListener} for why this merges rather than replaces.
    this.startAccountsListener(uid);
  }

  /** Clear account state on logout (called from AuthService). */
  stopRealtime(): void {
    this.stopAccountsListener();
    this._userId.set(null);
    this._myAccounts.set([]);
    this.clearSessionCache();
  }

  /**
   * Live `onSnapshot` on the user's accounts (owned + shared via `memberIds`).
   *
   * MERGE, not replace: on each snapshot we upsert the returned rows into the cache but
   * never prune. This is deliberate — the OR query below cannot return a *legacy primary*
   * account (doc id == uid, predating both `ownerId` and `memberIds`), so a replace-style
   * reconciliation would wipe it from the cache on every snapshot. Genuine removals (an
   * account deleted, or the user removed from a shared account) are handled by the
   * network-first `refreshMyAccounts()` the membership/delete flows already run, which
   * does prune. A merge-only listener can therefore only *add or update* rows — strictly
   * safer than the previous no-listener behaviour.
   */
  private startAccountsListener(uid: string): void {
    if (this.accountsListenerUid === uid && this.accountsUnsub) return;
    this.stopAccountsListener();
    this.accountsListenerUid = uid;

    const col = collection(this.firestore, ACCOUNTS_COLLECTION);
    const accountsQuery = query(
      col,
      or(where('ownerId', '==', uid), where('memberIds', 'array-contains', uid)),
    );

    this.accountsUnsub = onSnapshot(
      accountsQuery,
      { includeMetadataChanges: false },
      (snap) => {
        void (async () => {
          try {
            // mapAccount stamps `viewerUid` so rows land in the cache index that
            // hydrateAccountsFromCache reads.
            const rows = snap.docs.map((d) => ({
              ...this.mapAccount(d.id, d.data()),
              _pendingSync: false,
            }));
            if (rows.length) await this.cache.putAll('accounts', rows);
            await this.hydrateAccountsFromCache();
          } catch (e) {
            console.warn('AccountsService: accounts listener snapshot handling failed', e);
          }
        })();
      },
      (err) => console.warn('AccountsService: accounts listener error', err),
    );
  }

  private stopAccountsListener(): void {
    if (this.accountsUnsub) {
      try {
        this.accountsUnsub();
      } catch {
        /* ignore */
      }
      this.accountsUnsub = null;
    }
    this.accountsListenerUid = null;
  }

  /**
   * Retained for source-compatibility with the many call sites that used to invalidate
   * the in-memory accounts memo. TTL invalidation now happens centrally in
   * `OfflineCrudService.create/update/remove`, so this is a no-op. The call sites are
   * left in place — deleting them all would be a churny rename with no behavior change.
   */
  clearSessionCache(): void {
    /* no-op — see doc comment */
  }

  /**
   * Per-user "active account" selection.
   *
   * `isSelected`/`isActive` live on the shared account document, so on a
   * multi-user account they reflect the OWNER's choice and are overwritten for
   * members on every background revalidation (a member selecting the shared
   * account would lose that choice, and could even have their own primary
   * de-selected). The device's actual selection is therefore stored locally,
   * keyed by uid, and is the source of truth for which account is active for
   * THIS user. The doc flags remain a best-effort fallback (owner / legacy).
   */
  private selectedIdKey(uid: string): string {
    return `fintrackr-selected-account:${uid}`;
  }

  private readSelectedId(uid: string): string | null {
    try {
      return localStorage.getItem(this.selectedIdKey(uid));
    } catch {
      return null;
    }
  }

  private writeSelectedId(uid: string, accountId: string): void {
    try {
      localStorage.setItem(this.selectedIdKey(uid), accountId);
    } catch {
      /* storage unavailable (private mode / SSR) — fall back to doc flags */
    }
  }

  /** Resolve the active account for `uid`: local selection first, then doc flags, then first. */
  private pickSelected(uid: string, accounts: Account[]): Account | null {
    if (accounts.length === 0) return null;
    const storedId = this.readSelectedId(uid);
    return (
      (storedId ? accounts.find((a) => a.id === storedId) : undefined) ??
      accounts.find((a) => a.isSelected) ??
      accounts[0]
    );
  }

  private async hydrateAccountsFromCache(): Promise<void> {
    const uid = this.auth.currentUser?.uid;
    if (!uid) return;
    // Single index read returns every account the user can see (owned + member),
    // because each row is stamped with `viewerUid = uid` when cached.
    const rows = await this.cache.getAllByIndex<Account>('accounts', 'viewerUid', uid);
    this._myAccounts.set(rows);
    const sel = this.pickSelected(uid, rows);
    if (sel) this.selectedAccount.set(sel);
  }

  /** Explicit refresh: seed from cache, then re-fetch via the offline layer. */
  async refreshMyAccounts(): Promise<Account[]> {
    try {
      const list = await this.getAccounts();
      this._myAccounts.set(list);
      const uid = this.auth.currentUser?.uid;
      const sel = uid ? this.pickSelected(uid, list) : (list[0] ?? null);
      if (sel) this.selectedAccount.set(sel);
    } catch (e) {
      console.warn('refreshMyAccounts failed', e);
    }
    return this._myAccounts();
  }

  private accountDocRef(userId: string) {
    return doc(this.firestore, `${ACCOUNTS_COLLECTION}/${userId}`);
  }

  /**
   * Creates the user's primary account (document id defaults to the owner's uid).
   * For additional accounts use {@link createAdditionalAccount}.
   */
  async createAccount(data: AccountCreateInput, userId?: string): Promise<Account> {
    const ownerUid = userId ?? this.requireUid();
    return this.createAccountInternal(data, { fixedDocId: ownerUid });
  }

  /** Creates an account with a new Firestore document id (multiple accounts per owner). */
  async createAdditionalAccount(data: AccountCreateInput): Promise<Account> {
    this.requireUid();
    return this.createAccountInternal(data, { useAutoId: true });
  }

  private async createAccountInternal(
    data: AccountCreateInput,
    opts: { fixedDocId: string } | { useAutoId: true },
  ): Promise<Account> {
    const day = date().format('YYYY-MM-DD');
    const accountType: AccountType = data.accountType ?? 'single-user';
    const members = serializeMembersForWrite(data.members);
    const memberIndex = deriveAccountMemberIndexes(data.members);

    this.clearSessionCache();
    return this.offlineCrud.create<Account>(
      'accounts',
      'id',
      async (assignedId: string) => {
        const ref = this.accountDocRef(assignedId);
        // Preflight read tells us whether to stamp `createdAt`/`date`/`initialBalance`
        // (fresh doc) vs. preserve them (re-run of the primary-account flow).
        // For auto-id docs the read rule denies (accountId ≠ auth.uid and the doc
        // doesn't exist yet for `canAccessExistingAccount` to inspect) — treat any
        // failure here as "doc is fresh" and proceed.
        const existing = await getDoc(ref).catch(() => null);
        const isFreshDoc = !existing || !existing.exists();
        const payload: Record<string, unknown> = {
          uid: assignedId,
          name: data.name.trim(),
          balance: Number(data.balance),
          currency: data.currency,
          isSelected: data.isSelected,
          isActive: data.isActive,
          members,
          memberIds: memberIndex.memberIds,
          activeMemberIds: memberIndex.activeMemberIds,
          accountType,
          ownerId: data.ownerId,
          updatedAt: serverTimestamp(),
        };
        if (isFreshDoc) {
          payload['createdAt'] = serverTimestamp();
          payload['date'] = day;
          payload['initialBalance'] = Number(data.balance);
        }
        await setDoc(ref, payload, { merge: true });
        const account = await this.getAccountDirect(assignedId);
        if (!account) {
          throw new Error('Failed to read account after creation.');
        }
        return account;
      },
      {
        name: data.name.trim(),
        balance: Number(data.balance),
        initialBalance: Number(data.balance),
        currency: data.currency,
        isSelected: data.isSelected,
        isActive: data.isActive,
        members,
        memberIds: memberIndex.memberIds,
        activeMemberIds: memberIndex.activeMemberIds,
        accountType,
        ownerId: data.ownerId,
        date: day,
        // Local-only; keeps the optimistic row in the `viewerUid` cache index.
        viewerUid: this.auth.currentUser?.uid ?? data.ownerId,
      },
      {
        ...('fixedDocId' in opts ? { fixedDocId: opts.fixedDocId } : {}),
        // Block until Firestore commits: `selectAccount`, budget-plan/goals/
        // monthly-report creates that fire right after all reference this doc's
        // id through `canAccessAccount(accountId)`, and their rules `get()`
        // won't see an uncommitted optimistic write.
        awaitRemote: true,
      },
    );
  }

  async applyPendingAccountCreate(docId: string, data: AccountCreateInput): Promise<void> {
    const day = date().format('YYYY-MM-DD');
    const ref = this.accountDocRef(docId);
    // Same rationale as `createAccountInternal` above — the read rule denies
    // for auto-id docs whose creator isn't yet a member. Treat any failure as
    // "doc is fresh" so a sync-queue retry can succeed.
    const existing = await getDoc(ref).catch(() => null);
    const isFreshDoc = !existing || !existing.exists();
    const accountType: AccountType = data.accountType ?? 'single-user';
    const members = serializeMembersForWrite(data.members);
    const memberIndex = deriveAccountMemberIndexes(data.members);
    const payload: Record<string, unknown> = {
      uid: docId,
      name: data.name.trim(),
      balance: Number(data.balance),
      currency: data.currency,
      isSelected: data.isSelected,
      isActive: data.isActive,
      members,
      memberIds: memberIndex.memberIds,
      activeMemberIds: memberIndex.activeMemberIds,
      accountType,
      ownerId: data.ownerId,
      updatedAt: serverTimestamp(),
    };
    if (isFreshDoc) {
      payload['createdAt'] = serverTimestamp();
      payload['date'] = day;
    }
    await setDoc(ref, payload, { merge: true });
    const account = await this.getAccountDirect(docId);
    if (!account) throw new Error('Failed to read account after pending create sync.');
    await this.cache.put('accounts', {
      ...account,
      viewerUid: this.auth.currentUser?.uid ?? account.ownerId,
      _pendingSync: false,
    });
    this.clearSessionCache();
  }

  /**
   * Adds a posted transaction to `accounts/{accountDocId}.balance` (income up, expense down).
   * For NEW transactions; deleting or editing one goes through `TransactionsService`, which
   * moves the balance in the same step. Updates the cached row immediately, then the server. Callers must not adjust the cached balance themselves.
   * Changes made offline (or refused by the server) go to the sync queue as a delta.
   */
  async adjustBalanceForTransaction(
    accountDocId: string,
    amount: number,
    type: 'income' | 'expense',
  ): Promise<void> {
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new Error('Invalid transaction amount.');
    }
    const delta = type === 'income' ? amt : -amt;
    const online = this.network.isOnline();

    await this.changeCachedBalance(accountDocId, (a) => ({
      balance: (Number(a.balance) || 0) + delta,
      updatedAt: new Date(),
      // Keeps network reads from replacing the row until the queued delta is applied.
      ...(online ? {} : { _pendingSync: true }),
    }));

    if (online) {
      try {
        await this.balanceRemote.add(accountDocId, delta);
        await this.settleCachedBalance(accountDocId, await this.balanceRemote.read(accountDocId));
        return;
      } catch (e) {
        console.warn('Balance update refused, queued for retry', e);
        await this.changeCachedBalance(accountDocId, () => ({ _pendingSync: true }));
      }
    }
    await this.syncQueue.enqueue({
      storeName: 'accounts',
      operation: 'update',
      docId: accountDocId,
      payload: { [BALANCE_DELTA_KEY]: delta },
      timestamp: Date.now(),
    });
  }

  /** Show the balance the server reported after changing it itself. */
  async adoptServerBalance(accountDocId: string, balance: number): Promise<void> {
    await this.settleCachedBalance(accountDocId, balance);
  }

  /**
   * Show a balance change that the sync worker will make together with its transaction. The
   * queued zero delta changes nothing; it makes the worker re-read the balance. Changes that
   * sync after it bring the new balance themselves.
   */
  async previewQueuedBalance(accountDocId: string, delta: number): Promise<void> {
    await this.changeCachedBalance(accountDocId, (a) => ({
      balance: (Number(a.balance) || 0) + delta,
      updatedAt: new Date(),
      _pendingSync: true,
    }));
    await this.syncQueue.enqueue({
      storeName: 'accounts',
      operation: 'update',
      docId: accountDocId,
      payload: { [BALANCE_DELTA_KEY]: 0 },
      timestamp: Date.now(),
    });
  }

  /** Sync worker: apply balance changes that were queued offline. */
  async applyPendingBalanceDelta(accountDocId: string, delta: number): Promise<void> {
    const balance = await this.balanceRemote.addOnServer(accountDocId, delta);
    // Entries being processed are `in-progress`; `pending` ones are still to come.
    const waiting = (await this.syncQueue.getAllPending()).some(
      (e) => e.storeName === 'accounts' && e.docId === accountDocId && e.status === 'pending',
    );
    if (!waiting) await this.changeCachedBalance(accountDocId, () => ({ balance, _pendingSync: false }));
  }

  /** Adopt the server balance unless the row still has queued offline changes on top. */
  private async settleCachedBalance(accountDocId: string, balance: number | null): Promise<void> {
    if (balance === null) return;
    await this.changeCachedBalance(accountDocId, (a) => (a._pendingSync ? {} : { balance }));
  }

  /** One cached-balance change at a time, so two quick transactions can't drop one another. */
  private balanceChanges: Promise<unknown> = Promise.resolve();
  private changeCachedBalance(
    accountDocId: string,
    patch: (a: Account) => Partial<Account>,
  ): Promise<unknown> {
    this.balanceChanges = this.balanceChanges.then(() =>
      this.offlineCrud.patchLocalRow<Account>('accounts', accountDocId, patch),
    );
    return this.balanceChanges;
  }

  /** Patch fields on `accounts/{accountId}` (only keys present in `patch` are written). */
  async updateAccount(accountId: string, patch: AccountUpdateInput): Promise<void> {
    const cached = await this.cache.getByKey<Account>('accounts', accountId);

    const patchRecord: Record<string, unknown> = {};
    if (patch.name !== undefined) patchRecord['name'] = patch.name.trim();
    if (patch.balance !== undefined) patchRecord['balance'] = Number(patch.balance);
    if (patch.currency !== undefined) patchRecord['currency'] = patch.currency;
    if (patch.isSelected !== undefined) patchRecord['isSelected'] = patch.isSelected;
    if (patch.isActive !== undefined) patchRecord['isActive'] = patch.isActive;
    if (patch.accountType !== undefined) patchRecord['accountType'] = patch.accountType;

    await this.offlineCrud.update<Account>(
      'accounts',
      accountId,
      async () => {
        const ref = this.accountDocRef(accountId);
        const updates: Record<string, unknown> = {
          updatedAt: serverTimestamp(),
          ...patchRecord,
        };
        await setDoc(ref, updates, { merge: true });
      },
      patchRecord,
      (cached ?? {
        id: accountId,
        viewerUid: this.auth.currentUser?.uid,
      }) as unknown as Record<string, unknown>,
    );
    this.clearSessionCache();
  }

  /**
   * Active account from IndexedDB: `isSelected === true`, else first account for the user.
   */
  async getSelectedAccount(): Promise<Account | null> {
    const uid = this.auth.currentUser?.uid;
    if (!uid) return null;
    const accounts = await this.getAccounts(uid);
    if (accounts.length === 0) return null;
    return this.pickSelected(uid, accounts);
  }

  /** Get the account doc by user id (defaults to current user). */
  async getAccount(userId?: string): Promise<Account | null> {
    const uid = userId ?? this.requireUid();
    return this.offlineCrud.fetchOne<Account>('accounts', uid, async () =>
      this.getAccountDirect(uid),
    );
  }

  /**
   * Returns all accounts the user owns **and** accounts they've been invited to /
   * joined, through a single cache-first + background-revalidation pipeline.
   *
   * One `fetchAll` keyed by the synthetic `viewerUid` index drives the whole
   * visible set: it returns the cached slice instantly, then revalidates from
   * Firestore in the background, writes fresh rows back to the cache, and bumps
   * `revalidationCounts['accounts']` — which the constructor effect observes to
   * re-hydrate `myAccounts`, so every subscriber updates automatically. This is
   * the same pattern the `groups` feature uses.
   */
  async getAccounts(userId?: string): Promise<Account[]> {
    const uid = userId ?? this.requireUid();
    // Repeat calls in the TTL window (~60s) are served from IndexedDB with no
    // Firestore round-trip — dedup handled by CachePolicyService (per-viewer index key).
    return this.offlineCrud.fetchAll<Account>(
      'accounts',
      () => this.fetchMyAccountsFromFirestore(uid),
      { indexName: 'viewerUid', value: uid },
    );
  }

  /**
   * Firestore read for the full visible set. Merges three sources and de-dupes by
   * id, then stamps `viewerUid` so the rows land in the local cache index:
   *   1. `ownerId == uid`               — accounts owned via the current schema.
   *   2. `accounts/{uid}` direct read   — the legacy primary account, whose doc id
   *      is the owner's uid and which may predate the `ownerId` field. Including it
   *      guarantees the primary is always listed even without a data migration.
   *   3. `memberIds array-contains uid` — shared accounts the user was invited to
   *      or has joined (pending members are in `memberIds`; active ones also in
   *      `activeMemberIds`).
   */
  private async fetchMyAccountsFromFirestore(uid: string): Promise<Account[]> {
    const col = collection(this.firestore, ACCOUNTS_COLLECTION);

    const seen = new Set<string>();
    const out: Account[] = [];
    const push = (id: string, data: unknown) => {
      if (seen.has(id)) return;
      seen.add(id);
      // mapAccount stamps viewerUid = current uid, so rows land in the cache index.
      out.push(this.mapAccount(id, data));
    };

    // Single OR query replaces the previous three parallel getDocs. Firestore v9+
    // executes this server-side, cutting reads to 1 per revalidation (from 3) and
    // halving the client work per SWR cycle. On failure we still attempt the direct
    // primary-doc read below so a modern user isn't completely blanked by one hiccup.
    let orQueryOk = false;
    try {
      const snap = await getDocs(
        query(
          col,
          or(where('ownerId', '==', uid), where('memberIds', 'array-contains', uid)),
        ),
      );
      for (const d of snap.docs) push(d.id, d.data());
      orQueryOk = true;
    } catch (e) {
      console.warn(
        'AccountsService: combined accounts query failed — falling back to primary-doc read',
        e,
      );
    }

    // Legacy safety net: the primary account's doc id equals the owner's uid and may
    // predate BOTH the `ownerId` field AND `memberIds` — the OR query above wouldn't
    // return it in that case. One extra `getDoc` (cheap; served from SDK cache on
    // repeat calls now that persistentLocalCache is on) keeps those users visible.
    let primaryQueryOk = false;
    if (!seen.has(uid)) {
      try {
        const primary = await getDoc(this.accountDocRef(uid));
        if (primary.exists()) push(primary.id, primary.data());
        primaryQueryOk = true;
      } catch (e) {
        console.warn('AccountsService: primary-doc fallback read failed', e);
      }
    } else {
      primaryQueryOk = true; // OR query already surfaced the primary — no need to hit again
    }

    // If EVERY source failed, propagate — offline-crud degrades to the cached slice
    // instead of pruning it (a partial failure must never wipe visible accounts).
    // If any source succeeded (even with zero results — e.g. brand-new user), return
    // what we have.
    if (!orQueryOk && !primaryQueryOk) {
      throw new Error('AccountsService: all account queries failed');
    }
    return out;
  }

  /**
   * Marks one account selected in Firestore (`isSelected`) and IndexedDB.
   * Pass `accountId` as the Firestore document id (`Account.id`). Omit to resolve from flags/first.
   */
  async selectAccount(accountId?: string | null): Promise<Account | null> {
    const accounts = await this.getAccounts();
    if (accounts.length === 0) {
      this.notifier.error('No accounts found. Please setup your accounts first');
      await this.router.navigateByUrl('/onboarding');
      return null;
    }

    let selected: Account | undefined;
    if (accountId) {
      selected = accounts.find((a) => a.id === accountId || a.uid === accountId);
      if (!selected) {
        this.notifier.error('Account not found.');
        return null;
      }
    } else {
      selected = accounts.find((a) => a.isSelected) ?? accounts[0];
    }

    const selectedDocId = selected.id;
    const uid = this.requireUid();

    // Durable, per-user selection (survives revalidation clobbering doc flags).
    this.writeSelectedId(uid, selectedDocId);

    // Update Firestore only for owned accounts — members can't write to the account doc
    const ownedAccounts = accounts.filter((a) => a.ownerId === uid);
    await Promise.all(
      ownedAccounts.map((account) =>
        this.updateAccount(account.id, {
          isSelected: account.id === selectedDocId,
          isActive: account.id === selectedDocId,
        }),
      ),
    );

    // Update IDB cache for member accounts (local-only selection state)
    const memberAccounts = accounts.filter((a) => a.ownerId !== uid);
    for (const account of memberAccounts) {
      const updated: Account = {
        ...account,
        isSelected: account.id === selectedDocId,
        isActive: account.id === selectedDocId,
      };
      await this.cache.put('accounts', updated);
    }

    this.clearSessionCache();

    const refreshed = await this.getAccount(selectedDocId);
    if (!refreshed) {
      this.notifier.error('Could not load the selected account.');
      return null;
    }

    refreshed.isSelected = true;
    refreshed.isActive = true;
    return refreshed;
  }

  /**
   * Delete an owned account and every doc that references its id — transactions,
   * recurring, monthlyReports, budgets, budgetPlan, goals, categories — and notify
   * any active member of the account that it's been removed.
   *
   * Server-side (`deleteAccountCascade` callable) does the cascade with Admin SDK
   * so nothing gets orphaned by Firestore rules that check `canAccessAccount`.
   * Only the account's owner may invoke this — members can leave or decline invites
   * but can never delete a shared account.
   *
   * Fully requires network: the cascade is not offline-safe. If offline, throws
   * so the caller can surface a "reconnect and retry" message.
   */
  async deleteAccount(accountDocId: string): Promise<void> {
    this.requireUid();

    const all = await this.getAccounts();
    if (all.length <= 1) {
      throw new Error('You must keep at least one account.');
    }
    if (!this.network.isOnline()) {
      throw new Error('You must be online to delete an account.');
    }

    const call = httpsCallable<
      { accountId: string },
      { ok: boolean; notified: number }
    >(this.functions, 'deleteAccountCascade');
    await call({ accountId: accountDocId });

    // The cascade already deleted the Firestore doc, so a network-first refresh below
    // returns the account-free list. Drop the local row + optimistically remove it from
    // the signal for an instant UI update; refreshMyAccounts then confirms from Firestore.
    this._myAccounts.update((list) => list.filter((a) => a.id !== accountDocId));
    await this.cache.delete('accounts', accountDocId).catch(() => {});
    this.clearSessionCache();
    await this.refreshMyAccounts();
    await this.selectAccount(null);
  }

  /** Accept the invite and become an active member of a shared account. */
  async joinAccount(accountId: string): Promise<void> {
    const fn = httpsCallable<{ accountId: string; accept: boolean }, { ok: boolean }>(
      this.functions,
      'respondAccountInvite',
    );
    await fn({ accountId, accept: true });
    this.clearSessionCache();
    await this.refreshMyAccounts();
  }

  /** Leave a shared account (removes the current user from the members list). */
  async leaveAccount(accountId: string): Promise<void> {
    const fn = httpsCallable<{ accountId: string; accept: boolean }, { ok: boolean }>(
      this.functions,
      'respondAccountInvite',
    );
    await fn({ accountId, accept: false });
    // Leaving makes us `inactive` server-side (dropped from memberIds), so a
    // network-first refresh no longer returns it. Optimistically remove for instant UI.
    this._myAccounts.update((list) => list.filter((a) => a.id !== accountId));
    await this.cache.delete('accounts', accountId).catch(() => {});
    this.clearSessionCache();
    await this.refreshMyAccounts();
    await this.selectAccount(null);
  }

  // ─── Owner-side member management (all Admin-SDK callables) ──────────────────
  // Rules forbid the client from changing `memberIds`/`activeMemberIds` directly,
  // so add/remove/resend go through Cloud Functions, like `respondAccountInvite`.

  /**
   * Owner: invite a user to this shared account (or re-invite a previously-inactive
   * one). The member lands in `invited` status; the `onAccountUpdated` trigger fires
   * the ACCOUNT_INVITE notification.
   */
  async addMember(
    accountId: string,
    member: { memberId: string; memberDisplayName: string },
  ): Promise<void> {
    const fn = httpsCallable<
      { accountId: string; memberId: string; memberDisplayName: string },
      { ok: boolean }
    >(this.functions, 'addAccountMember');
    await fn({
      accountId,
      memberId: member.memberId,
      memberDisplayName: member.memberDisplayName,
    });
    this.clearSessionCache();
    await this.refreshMyAccounts();
  }

  /**
   * Owner: remove a member. `permanent: false` (default) sets them `inactive` — kept
   * as a record, but dropped from `memberIds` so they lose access. `permanent: true`
   * deletes the row entirely. The removed member is notified server-side.
   */
  async removeMember(accountId: string, memberId: string, permanent = false): Promise<void> {
    const fn = httpsCallable<
      { accountId: string; memberId: string; permanent: boolean },
      { ok: boolean }
    >(this.functions, 'removeAccountMember');
    await fn({ accountId, memberId, permanent });
    this.clearSessionCache();
    await this.refreshMyAccounts();
  }

  /** Owner: re-send the ACCOUNT_INVITE notification to a still-pending (`invited`) member. */
  async resendInvite(accountId: string, memberId: string): Promise<void> {
    const fn = httpsCallable<{ accountId: string; memberId: string }, { ok: boolean }>(
      this.functions,
      'resendAccountInvite',
    );
    await fn({ accountId, memberId });
  }

  // --- User profile (existing helper; kept for onboarding) ---

  async updateUserProfile(userId: string, userProfile: UserProfile) {
    const userProfileRef = doc(this.firestore, `users/${userId}`);
    await setDoc(
      userProfileRef,
      {
        ...userProfile,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  }

  /** Direct Firestore read bypassing offline layer (used internally after create). */
  private async getAccountDirect(userId: string): Promise<Account | null> {
    const snap = await getDoc(this.accountDocRef(userId));
    if (!snap.exists()) return null;
    return this.mapAccount(userId, snap.data());
  }

  private requireUid(): string {
    // Resolve from Firebase Auth (authoritative, in-memory, survives cleared
    // localStorage/IndexedDB caches) — consistent with every other feature service.
    const uid = this.auth.currentUser?.uid;
    if (!uid) {
      throw new Error('You must be signed in to manage accounts.');
    }
    return uid;
  }

  private mapAccount(id: string, data: unknown): Account {
    const d = data as Record<string, unknown>;
    const createdAt = d['createdAt'] as { toDate?: () => Date } | null | undefined;
    const updatedAt = d['updatedAt'] as { toDate?: () => Date } | null | undefined;
    const created = createdAt?.toDate?.() ?? null;
    const rawType = d['accountType'] as AccountType | undefined;
    const accountType: AccountType =
      rawType === 'multi-user' || rawType === 'single-user' ? rawType : 'single-user';
    return {
      id,
      uid: (d['uid'] as string) ?? id,
      name: (d['name'] as string) ?? '',
      balance: Number(d['balance'] ?? 0),
      initialBalance: typeof d['initialBalance'] === 'number' ? d['initialBalance'] : undefined,
      currency: (d['currency'] as string) ?? '',
      isSelected: d['isSelected'] as boolean | undefined,
      isActive: d['isActive'] as boolean | undefined,
      members: normalizeMembersFromFirestore(d['members']),
      ownerId: (d['ownerId'] as string | undefined) ?? undefined,
      accountType,
      createdAt: created,
      updatedAt: updatedAt?.toDate?.() ?? null,
      date: docCalendarDate(d, created),
      // Stamp the local viewer so EVERY cache write (getAccount/fetchOne/
      // revalidateOne, not just the list fetch) lands in the `viewerUid` index.
      // Without this, viewing an account's details (getAccount → revalidateOne)
      // would overwrite its stamped row with an unstamped one and drop it from
      // the accounts list. Always the current user — accounts are only ever
      // read/cached in that user's own session.
      viewerUid: this.auth.currentUser?.uid,
    };
  }
}

function serializeMembersForWrite(members: AccountMember[]): Record<string, unknown>[] {
  return members.map((m) => {
    const status = memberStatusOf(m);
    const flags = memberFlagsForStatus(status);
    return {
      memberId: m.memberId.trim(),
      memberDisplayName: (m.memberDisplayName ?? '').trim(),
      status,
      isJoined: flags.isJoined,
      isActive: flags.isActive,
    };
  });
}

function normalizeMembersFromFirestore(raw: unknown): AccountMember[] | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw)) return undefined;
  if (raw.length === 0) return [];
  if (typeof raw[0] === 'string') {
    return (raw as string[]).map((memberId) => ({
      memberId: memberId,
      memberDisplayName: '',
      status: 'invited' as const,
      isJoined: false,
      isActive: false,
    }));
  }
  return (raw as Record<string, unknown>[]).map((row) => {
    const isJoined = Boolean(row['isJoined']);
    const isActive = Boolean(row['isActive']);
    const status = memberStatusOf({ status: row['status'], isJoined, isActive });
    return {
      memberId: String(row['memberId'] ?? ''),
      memberDisplayName: String(row['memberDisplayName'] ?? ''),
      status,
      isJoined,
      isActive,
    };
  });
}
