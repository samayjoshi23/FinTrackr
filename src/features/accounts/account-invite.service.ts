import { Injectable, inject } from '@angular/core';
import { Functions, httpsCallable } from '@angular/fire/functions';

@Injectable({ providedIn: 'root' })
export class AccountInviteService {
  private readonly functions = inject(Functions);

  /** Answers an invite. `inviteOnly` stops an old invite's Decline from leaving a joined account. */
  async respond(accountId: string, accept: boolean): Promise<void> {
    const fn = httpsCallable<{ accountId: string; accept: boolean; inviteOnly: true }, { ok: boolean }>(
      this.functions,
      'respondAccountInvite',
    );
    await fn({ accountId, accept, inviteOnly: true });
  }
}
