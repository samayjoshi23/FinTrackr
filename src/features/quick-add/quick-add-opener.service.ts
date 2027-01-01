import { computed, Injectable, signal } from '@angular/core';

/** Also listed in `KEEP_KEYS` (app-version.service.ts), so it outlives an app reset. */
const STORAGE_KEY = 'fintrackr-quick-add-used';

/**
 * Opens quick add from anywhere, and decides whether to still introduce it.
 *
 * The introduction is for people who have never opened quick add: opening it, from the
 * introduction or from the floating button, ends it for good in this browser. "Try later" hides
 * it until the app is next opened.
 */
@Injectable({ providedIn: 'root' })
export class QuickAddOpener {
  readonly open = signal(false);
  private readonly used = signal(wasUsed());
  private readonly later = signal(false);
  readonly introduce = computed(() => !this.used() && !this.later());

  show(): void {
    this.open.set(true);
    this.used.set(true);
    try {
      localStorage.setItem(STORAGE_KEY, 'true');
    } catch {
      // storage is blocked: it is introduced again on the next visit
    }
  }

  tryLater(): void {
    this.later.set(true);
  }
}

function wasUsed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}
