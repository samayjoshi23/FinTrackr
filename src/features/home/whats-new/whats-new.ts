import { Component, DestroyRef, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { BiometricLockService } from '../../../core/services/biometric-lock.service';
import { Icon } from '../../../shared/components/icon/icon';
import { Modal } from '../../../shared/components/modal/modal';
import { QuickAddOpener } from '../../quick-add/quick-add-opener.service';

/** Also listed in `KEEP_KEYS` (app-version.service.ts), so it outlives an app reset. */
const STORAGE_KEY = 'fintrackr-whats-new';
/** Change this together with the texts to show the pop-up once more, for the next release. */
const RELEASE = '2027-01';

/** Used as examples in the pop-up; the spec checks that Magic Add understands them. */
export const EXAMPLES = {
  several: '200 for groceries and 50 for tea',
  split: 'Split 900 for dinner with Goa Trip',
};

/** Full-size pop-up with the latest features. Shown once per release, when the app starts. */
@Component({
  selector: 'app-whats-new',
  imports: [NgTemplateOutlet, Icon, Modal],
  templateUrl: './whats-new.html',
})
export class WhatsNew {
  private readonly lock = inject(BiometricLockService);
  private readonly quickAdd = inject(QuickAddOpener);
  private readonly modal = viewChild.required(Modal);

  /** Name on the account chip, to show what to look for. */
  readonly accountName = input('');
  readonly switchAccount = output<void>();

  protected readonly open = signal(false);
  protected readonly ways = [
    { icon: 'microphone', title: 'Say or type it', text: `“${EXAMPLES.several}” adds both. English or Hindi.` },
    { icon: 'camera', title: 'Take a photo', text: 'Of a bill, or pick a payment screenshot.' },
    { icon: 'notes', title: 'Upload a statement', text: 'From your bank, as PDF or CSV.' },
  ];
  protected readonly adds = [
    { icon: 'arrow-right-left', title: 'Expenses and income', text: 'Many at once, with the date and how you paid.' },
    { icon: 'money-split', title: 'Group splits', text: `“${EXAMPLES.split}”. Equal or exact shares.` },
    { icon: 'tags', title: 'Categories', text: 'Picked for you from the ones you already have.' },
  ];

  constructor() {
    let wanted = !wasSeen();
    effect(() => {
      // Pop-ups are drawn above the lock screen, so wait until it is gone.
      if (!wanted || this.lock.locked()) return;
      wanted = false;
      this.open.set(true);
    });
    // Leaving the page counts as closing it. Reloading doesn't: an app update may do that.
    inject(DestroyRef).onDestroy(() => {
      if (this.open()) markSeen();
    });
  }

  protected closed(): void {
    markSeen();
  }

  protected tryMagicAdd(): void {
    this.modal().hide({ onHide: () => this.quickAdd.open.set(true) });
  }

  protected trySwitching(): void {
    this.modal().hide({ onHide: () => this.switchAccount.emit() });
  }
}

function wasSeen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === RELEASE;
  } catch {
    return true; // storage is blocked: better never than on every start
  }
}

function markSeen(): void {
  try {
    localStorage.setItem(STORAGE_KEY, RELEASE);
  } catch {
    // never shown in that case
  }
}
