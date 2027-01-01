import { inject, Injectable } from '@angular/core';
import { clearIndexedDbPersistence, Firestore, terminate } from '@angular/fire/firestore';

const CLEAR_TIMEOUT_MS = 5000;

/** Firestore's own offline copy of the user's data, separate from the app's IndexedDB stores. */
@Injectable({ providedIn: 'root' })
export class FirestoreCacheService {
  private readonly firestore = inject(Firestore);

  /**
   * Deletes the cache from this device. Firestore is shut down by this, so the page must be
   * reloaded afterwards (see {@link restartAt}). Never rejects and never hangs sign-out.
   */
  async clear(): Promise<void> {
    const work = async () => {
      await terminate(this.firestore);
      await clearIndexedDbPersistence(this.firestore);
    };
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('timed out')), CLEAR_TIMEOUT_MS),
    );
    try {
      await Promise.race([work(), timeout]);
    } catch (e) {
      console.error('Could not delete the Firestore offline cache', e);
    }
  }

  restartAt(path: string): void {
    location.replace(path);
  }
}
