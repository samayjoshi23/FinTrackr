import { Component, effect, inject, signal } from '@angular/core';
import { InstallPromptService } from '../../../core/services/install-prompt.service';
import { Icon } from '../icon/icon';

/** Small card offering to install the app. Renders nothing when there's nothing to offer. */
@Component({
  selector: 'app-install-banner',
  imports: [Icon],
  templateUrl: './install-banner.html',
})
export class InstallBanner {
  protected readonly installPrompt = inject(InstallPromptService);
  protected readonly stepsOpen = signal(false);

  constructor() {
    effect(() => {
      if (this.installPrompt.method()) this.installPrompt.markAsked();
    });
  }

  protected install(): void {
    if (this.installPrompt.method() === 'prompt') void this.installPrompt.install();
    else this.stepsOpen.set(true);
  }
}
