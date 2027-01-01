import { inject, Injectable } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import {
  collection,
  deleteDoc,
  doc,
  Firestore,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from '@angular/fire/firestore';
import {
  Category,
  CategoryCreateInput,
  CategoryUpdateInput,
} from './types';
import { OfflineCrudService } from '../../core/offline/offline-crud.service';
import { IndexedDbCacheService } from '../../core/offline/indexed-db-cache.service';
import { NetworkService } from '../../core/offline/network.service';
import { SyncQueueService } from '../../core/offline/sync-queue.service';
import { CategoryRenameRemote } from './category-rename-remote';
import { AccountsService } from '../accounts/accounts.service';
import { BudgetsService } from '../budgets/budgets.service';
import { date, docCalendarDate } from '../../core/date';

const CATEGORIES_COLLECTION = 'categories';

@Injectable({ providedIn: 'root' })
export class CategoriesService {
  private readonly firestore = inject(Firestore);
  private readonly auth = inject(Auth);
  private readonly offlineCrud = inject(OfflineCrudService);
  private readonly idbCache = inject(IndexedDbCacheService);
  private readonly network = inject(NetworkService);
  private readonly syncQueue = inject(SyncQueueService);
  private readonly accountsService = inject(AccountsService);
  private readonly budgetsService = inject(BudgetsService);
  private readonly renameRemote = inject(CategoryRenameRemote);

  /**
   * Retained for source-compatibility with the many call sites that used to invalidate
   * the in-memory categories memo. TTL invalidation now happens centrally in
   * `OfflineCrudService.create/update/remove`, so this is a no-op. Call sites are left
   * in place — deleting them all would be a churny rename with no behavior change.
   */
  clearSessionCache(): void {
    /* no-op — see doc comment */
  }

  private async selectedAccountKey(): Promise<string | null> {
    const a = await this.accountsService.getSelectedAccount();
    return a?.uid ?? a?.id ?? null;
  }

  private async requireSelectedAccountKey(): Promise<string> {
    const id = await this.selectedAccountKey();
    if (!id) throw new Error('No account selected.');
    return id;
  }

  async getCategories(): Promise<Category[]> {
    this.requireUid(); // auth guard
    const accountId = await this.selectedAccountKey();
    if (!accountId) return [];

    // Categories are near-static; TTL default (5m) collapses the 13+ per-render call
    // sites into a single Firestore read per account per window. The synthetic "Other"
    // row is appended per call, never cached, so category deletes don't ghost it.
    const rows = await this.offlineCrud.fetchAll<Category>(
      'categories',
      async () => {
        const base = collection(this.firestore, CATEGORIES_COLLECTION);
        // Scope by ACCOUNT only, never by ownerId — categories belong to the account and
        // every active member must see them (rules keep creation owner-only, so all rows
        // for an account share one ownerId). See the same note in budgets.getBudgets.
        const snap = await getDocs(query(base, where('accountId', '==', accountId)));
        return snap.docs.map((d) => this.mapCategory(d.id, d.data()));
      },
      { indexName: 'accountId', value: accountId },
    );
    const hasOther = rows.some((c) => c.name.trim().toLowerCase() === 'other');
    return hasOther ? rows : [...rows, this.syntheticOtherCategory(accountId)];
  }

  /** Fallback bucket for uncategorized transactions — appended per call, never cached. */
  private syntheticOtherCategory(accountId: string): Category {
    return {
      uid: 'default',
      name: 'Other',
      description: 'Uncategorized transactions',
      icon: 'other',
      accountId,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  async getCategory(categoryId: string): Promise<Category | null> {
    return this.offlineCrud.fetchOne<Category>('categories', categoryId, async () => {
      this.requireUid(); // auth guard
      const snap = await getDoc(doc(this.firestore, `${CATEGORIES_COLLECTION}/${categoryId}`));
      if (!snap.exists()) return null;
      // Account-scoped, not user-scoped: active members read the account's categories.
      // Rules enforce access via `canAccessAccount(resource.data.accountId)`.
      return this.mapCategory(snap.id, snap.data());
    });
  }

  async createCategory(data: CategoryCreateInput, userId?: string): Promise<Category> {
    const uid = userId ?? this.requireUid();
    const accountId = data.accountId ?? (await this.requireSelectedAccountKey());
    const day = date().format('YYYY-MM-DD');
    this.clearSessionCache();
    return this.offlineCrud.create<Category>(
      'categories',
      'uid',
      async (assignedId: string) => {
        const ref = doc(this.firestore, CATEGORIES_COLLECTION, assignedId);
        await setDoc(ref, {
          ownerId: uid,
          accountId,
          name: data.name.trim(),
          description: (data.description ?? '').trim(),
          icon: (data.icon ?? 'tags').trim() || 'tags',
          date: day,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        const category = await this.getCategoryDirect(assignedId, uid);
        if (!category) {
          throw new Error('Failed to read category after creation.');
        }
        return category;
      },
      {
        ownerId: uid,
        accountId,
        name: data.name.trim(),
        description: (data.description ?? '').trim(),
        icon: (data.icon ?? 'tags').trim() || 'tags',
        date: day,
      },
    );
  }

  async applyPendingCategoryCreate(docId: string, data: CategoryCreateInput): Promise<void> {
    const uid = this.requireUid();
    const accountId = data.accountId ?? (await this.requireSelectedAccountKey());
    const day = date().format('YYYY-MM-DD');
    const ref = doc(this.firestore, CATEGORIES_COLLECTION, docId);
    await setDoc(ref, {
      ownerId: uid,
      accountId,
      name: data.name.trim(),
      description: (data.description ?? '').trim(),
      icon: (data.icon ?? 'tags').trim() || 'tags',
      date: day,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const category = await this.getCategoryDirect(docId, uid);
    if (!category) throw new Error('Failed to read category after pending create sync.');
    await this.idbCache.put('categories', { ...category, _pendingSync: false });
    this.clearSessionCache();
  }

  async updateCategory(categoryId: string, patch: CategoryUpdateInput): Promise<void> {
    const uid = this.requireUid();
    const cached = await this.offlineCrud.fetchOne<Category>('categories', categoryId, async () => {
      const snap = await getDoc(doc(this.firestore, `${CATEGORIES_COLLECTION}/${categoryId}`));
      if (!snap.exists()) return null;
      return this.mapCategory(snap.id, snap.data());
    });

    if (!cached) {
      throw new Error('Category not found or access denied.');
    }

    const patchRecord: Record<string, unknown> = {};
    if (patch.name !== undefined) patchRecord['name'] = patch.name.trim();
    if (patch.description !== undefined)
      patchRecord['description'] = (patch.description ?? '').trim();
    if (patch.icon !== undefined) patchRecord['icon'] = (patch.icon ?? 'tags').trim() || 'tags';

    const newName = patchRecord['name'] as string | undefined;
    if (newName && newName !== cached.name) {
      await this.renameCategory(cached, { ...patchRecord, name: newName });
      return;
    }

    await this.offlineCrud.update<Category>(
      'categories',
      categoryId,
      async () => {
        const categoryRef = doc(this.firestore, `${CATEGORIES_COLLECTION}/${categoryId}`);
        const existing = await getDoc(categoryRef);
        if (!existing.exists() || existing.data()['ownerId'] !== uid) {
          throw new Error('Category not found or access denied.');
        }
        const updates: Record<string, unknown> = {
          updatedAt: serverTimestamp(),
          ...patchRecord,
        };
        await updateDoc(categoryRef, updates);
      },
      patchRecord,
      cached as unknown as Record<string, unknown>,
    );
    this.clearSessionCache();
  }

  /**
   * Transactions and schedules store the category's NAME, so a rename has to move them too.
   * That needs the server (older history isn't on this device) and no unsent changes, which
   * could still carry the old name.
   */
  canRenameNow(): boolean {
    return this.network.isOnline() && this.network.pendingSyncCount() === 0;
  }

  private async renameCategory(
    category: Category,
    patch: Record<string, unknown> & { name: string },
  ): Promise<void> {
    if (!this.canRenameNow()) throw new Error('Renaming a category needs a connection.');
    const { accountId, uid, name: oldName } = category;
    await this.renameRemote.rename(accountId, uid, oldName, patch);

    for (const store of ['transactions', 'recurring-transactions']) {
      const rows = await this.idbCache.getAllByIndex<{ category?: string }>(
        store,
        'accountId',
        accountId,
      );
      await this.idbCache.putAll(
        store,
        rows
          .filter((r) => r.category === oldName)
          .map((r) => ({ ...r, category: patch.name })),
      );
    }
    await this.offlineCrud.patchLocalRow<Category>('categories', uid, () => patch);
  }

  async deleteCategory(categoryId: string): Promise<void> {
    await this.offlineCrud.remove('categories', categoryId, async () => {
      await this.applyPendingCategoryDelete(categoryId);
    });
    this.clearSessionCache();
    // Strip any budget line still pointing at this categoryId so the current
    // (and future) plan doesn't render a phantom "Category" card. Past-month
    // reports keep the entry — the freeze rule protects historical accuracy.
    await this.budgetsService.removeCategoryFromPlan(categoryId).catch((e) => {
      console.warn('Failed to clean deleted category out of the budget plan', e);
    });
  }

  /**
   * The server side of a delete; also run by the sync worker for one made offline.
   * No pre-read: the rules enforce access, and refuse reading one that is already gone.
   */
  async applyPendingCategoryDelete(categoryId: string): Promise<void> {
    await deleteDoc(doc(this.firestore, `${CATEGORIES_COLLECTION}/${categoryId}`));
  }

  /** Direct Firestore read bypassing offline layer (used internally after create). */
  private async getCategoryDirect(categoryId: string, uid: string): Promise<Category | null> {
    const snap = await getDoc(doc(this.firestore, `${CATEGORIES_COLLECTION}/${categoryId}`));
    if (!snap.exists()) return null;
    const data = snap.data();
    if (data['ownerId'] !== uid) return null;
    return this.mapCategory(snap.id, data);
  }

  private requireUid(): string {
    const uid = this.auth.currentUser?.uid;
    if (!uid) throw new Error('You must be signed in to manage categories.');
    return uid;
  }

  private mapCategory(id: string, data: Record<string, unknown>): Category {
    const createdAt = data['createdAt'] as Timestamp | null | undefined;
    const updatedAt = data['updatedAt'] as Timestamp | null | undefined;
    const created = createdAt?.toDate?.() ?? null;
    return {
      uid: id,
      name: (data['name'] as string) ?? '',
      description: (data['description'] as string) ?? '',
      icon: (data['icon'] as string) ?? 'tags',
      accountId: (data['accountId'] as string) ?? '',
      createdAt: createdAt ?? Timestamp.now(),
      updatedAt: updatedAt ?? createdAt ?? Timestamp.now(),
      date: docCalendarDate(data, created),
    };
  }

  /**
   * Seeds many categories with ONE batched Firestore commit instead of a
   * `setDoc` + read-back per category (used by onboarding). When offline or if
   * the commit fails, each category is queued as a standard pending create —
   * the same shape `OfflineCrudService.create` enqueues — so the sync worker
   * replays them unchanged. Returns the created rows (optimistic when queued).
   */
  async seedDefaultCategoriesBatch(
    inputs: CategoryCreateInput[],
    userId?: string,
  ): Promise<Category[]> {
    if (inputs.length === 0) return [];
    const uid = userId ?? this.requireUid();
    const day = date().format('YYYY-MM-DD');
    const now = Timestamp.now();

    const prepared = inputs.map((input) => {
      const id = doc(collection(this.firestore, CATEGORIES_COLLECTION)).id;
      const payload = {
        ownerId: uid,
        accountId: input.accountId,
        name: input.name.trim(),
        description: (input.description ?? '').trim(),
        icon: (input.icon ?? 'tags').trim() || 'tags',
        date: day,
      };
      const row: Category = {
        uid: id,
        name: payload.name,
        description: payload.description,
        icon: payload.icon,
        accountId: payload.accountId,
        date: day,
        // Client timestamps; the next background revalidation replaces them
        // with the canonical serverTimestamp values.
        createdAt: now,
        updatedAt: now,
      };
      return { id, payload, row };
    });

    if (this.network.isOnline()) {
      try {
        const batch = writeBatch(this.firestore);
        for (const { id, payload } of prepared) {
          batch.set(doc(this.firestore, CATEGORIES_COLLECTION, id), {
            ...payload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
        const rows = prepared.map((p) => ({ ...p.row, _pendingSync: false }));
        await this.idbCache.putAll('categories', rows);
        this.clearSessionCache();
        return rows;
      } catch {
        /* fall through to the queued-create path */
      }
    }

    // Offline / commit failed: queue standard pending creates for the sync worker.
    for (const { id, payload } of prepared) {
      await this.syncQueue.enqueue({
        storeName: 'categories',
        operation: 'create',
        payload: { ...payload, _syncPreassignedId: id },
        tempLocalId: id,
        timestamp: Date.now(),
      });
    }
    const rows = prepared.map((p) => ({ ...p.row, _pendingSync: true }));
    await this.idbCache.putAll('categories', rows);
    this.clearSessionCache();
    return rows;
  }

}
