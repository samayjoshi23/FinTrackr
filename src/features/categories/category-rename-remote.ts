import { Injectable, inject } from '@angular/core';
import {
  collection,
  doc,
  DocumentReference,
  Firestore,
  getDocs,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from '@angular/fire/firestore';

/** Firestore allows 500 writes per batch; leaves room for the category itself. */
const BATCH_SIZE = 450;

/**
 * Renames a category on the server together with everything that stores its NAME:
 * transactions and recurring schedules. Kept apart from `CategoriesService` so the rename
 * rules can be unit-tested with a fake.
 */
@Injectable({ providedIn: 'root' })
export class CategoryRenameRemote {
  private readonly firestore = inject(Firestore);

  /**
   * The category document is written in the LAST batch. If an earlier batch fails, the
   * category still has its old name, so saving again picks up the remaining documents.
   */
  async rename(
    accountId: string,
    categoryId: string,
    oldName: string,
    categoryPatch: Record<string, unknown> & { name: string },
  ): Promise<void> {
    const refs = (
      await Promise.all(
        ['transactions', 'recurring-transactions'].map((c) =>
          this.withCategory(c, accountId, oldName),
        ),
      )
    ).flat();

    for (let i = 0; i === 0 || i < refs.length; i += BATCH_SIZE) {
      const batch = writeBatch(this.firestore);
      for (const ref of refs.slice(i, i + BATCH_SIZE)) {
        batch.update(ref, { category: categoryPatch.name, updatedAt: serverTimestamp() });
      }
      if (i + BATCH_SIZE >= refs.length) {
        batch.update(doc(this.firestore, `categories/${categoryId}`), {
          ...categoryPatch,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  }

  private async withCategory(
    collectionName: string,
    accountId: string,
    name: string,
  ): Promise<DocumentReference[]> {
    const snap = await getDocs(
      query(
        collection(this.firestore, collectionName),
        where('accountId', '==', accountId),
        where('category', '==', name),
      ),
    );
    return snap.docs.map((d) => d.ref);
  }
}
