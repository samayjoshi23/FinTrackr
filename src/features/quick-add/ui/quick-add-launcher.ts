import { Component, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs/operators';
import { Icon } from '../../../shared/components/icon/icon';
import { QuickAdd } from './quick-add';

/** Overview pages only: on forms the button would sit on top of their own save button. */
const SHOW_ON = /^\/user\/(?:dashboard|transactions\/list|groups|budgets|goals|recurring|reports|categories)\/?(?:[?#]|$)/;

/** The one part the rest of the app knows about: a round button that opens quick add. */
@Component({
  selector: 'app-quick-add-launcher',
  imports: [Icon, QuickAdd],
  template: `
    @if (visible()) {
      <button
        type="button"
        class="fixed bottom-20 right-4 z-10 h-12 w-12 rounded-full button-primary shadow-lg"
        aria-label="Magic Add: by voice, photo or file"
        (click)="open.set(true)"
      >
        <ico name="ai-sparkles" size="md"></ico>
      </button>
    }
    @defer (when open()) {
      <app-quick-add [(open)]="open" />
    }
  `,
})
export class QuickAddLauncher {
  private readonly router = inject(Router);
  readonly open = signal(false);
  readonly visible = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => SHOW_ON.test(this.router.url)),
    ),
    { initialValue: SHOW_ON.test(this.router.url) },
  );
}
