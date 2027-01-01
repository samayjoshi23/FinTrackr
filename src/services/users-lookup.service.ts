import { inject, Injectable, signal } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { Functions, httpsCallable } from '@angular/fire/functions';

export interface UserLookupHit {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string | null;
}

const SEARCH_PAUSE_MS = 300;

/**
 * Resolves emails → user profiles for the invite flow through the `findUserByEmail`
 * callable. The server matches the address against Firebase Auth and only returns users who
 * verified it, so nobody can receive someone else's invites by editing their profile.
 *
 * Search UX: users type a full email address; on match a single hit populates
 * `directoryUsers` for the existing template markup. Substring/name search
 * over the whole user base is deliberately removed — it required exposing PII
 * and had no privacy story.
 */
@Injectable({ providedIn: 'root' })
export class UsersLookupService {
  private readonly functions = inject(Functions);
  private readonly auth = inject(Auth);

  private latestSearch = 0;

  /** Latest search results (0 or 1 hits — the shape existing templates render). */
  readonly directoryUsers = signal<UserLookupHit[]>([]);
  readonly directoryLoaded = signal(false);
  readonly directoryLoading = signal(false);

  /**
   * Look a user up by email — expects a fully-formed address. Updates
   * `directoryUsers` with 0 or 1 hits so existing typeahead markup keeps
   * rendering.
   */
  async searchByEmail(rawQuery: string): Promise<void> {
    const search = ++this.latestSearch;
    const email = (rawQuery ?? '').trim().toLowerCase();
    if (!email || !looksLikeEmail(email)) {
      this.directoryUsers.set([]);
      this.directoryLoaded.set(false);
      this.directoryLoading.set(false);
      return;
    }

    this.directoryLoading.set(true);
    // Called on every keystroke: wait for a pause, and let only the latest search answer.
    await new Promise((resolve) => setTimeout(resolve, SEARCH_PAUSE_MS));
    if (search !== this.latestSearch) return;
    try {
      const hit = await this.findByEmail(email);
      if (search !== this.latestSearch) return;
      const myUid = this.auth.currentUser?.uid ?? '';
      const list = hit && hit.uid !== myUid ? [hit] : [];
      this.directoryUsers.set(list);
      this.directoryLoaded.set(true);
    } catch (e) {
      if (search !== this.latestSearch) return;
      console.error('Directory lookup failed', e);
      this.directoryUsers.set([]);
      this.directoryLoaded.set(false);
    } finally {
      if (search === this.latestSearch) this.directoryLoading.set(false);
    }
  }

  /** Clears the current results (called on focus-out / account-type switch). */
  resetDirectory(): void {
    this.latestSearch++;
    this.directoryLoading.set(false);
    this.directoryUsers.set([]);
    this.directoryLoaded.set(false);
  }

  /**
   * Resolves a registered user by their exact email address. Returns null if
   * no match, the address isn't verified, or it is not a valid address.
   */
  async findByEmail(rawEmail: string): Promise<UserLookupHit | null> {
    const email = (rawEmail ?? '').trim().toLowerCase();
    if (!email || !looksLikeEmail(email)) return null;

    const find = httpsCallable<{ email: string }, { user: Omit<UserLookupHit, 'email'> | null }>(
      this.functions,
      'findUserByEmail',
    );
    const { user } = (await find({ email })).data;
    return user && { ...user, email };
  }
}

function looksLikeEmail(s: string): boolean {
  const i = s.indexOf('@');
  return i > 0 && i < s.length - 1 && s.indexOf('.', i + 1) > i + 1;
}
