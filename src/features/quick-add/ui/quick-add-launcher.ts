import { Component, DestroyRef, DOCUMENT, inject, NgZone, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map, tap } from 'rxjs/operators';
import { Icon } from '../../../shared/components/icon/icon';
import { QuickAddOpener } from '../quick-add-opener.service';
import { QuickAdd } from './quick-add';

/** Overview pages only: on forms the button would sit on top of their own save button. */
const SHOW_ON = /^\/user\/(?:dashboard|transactions\/list|groups|budgets|goals|recurring|reports|categories)\/?(?:[?#]|$)/;
/** This page ends in a line with the totals, which the button must stay above. */
const TOTALS_ON = /^\/user\/transactions\/list/;
/** Smaller movements are a resting finger. */
const MIN_SCROLL = 6;

/**
 * A round button that opens quick add, and the pop-up itself. It slides
 * away while scrolling down, so it doesn't cover the amounts. `fab-room` on a page leaves space
 * for it at the end.
 *
 * Place it right before the bottom menu: it takes no height itself, and the button is measured
 * from it. (Not `fixed`: the page-enter animation would change what that is measured from.)
 */
@Component({
  selector: 'app-quick-add-launcher',
  imports: [Icon, QuickAdd],
  host: { class: 'relative z-10 block shrink-0' },
  template: `
    @if (visible()) {
      <button
        type="button"
        class="absolute {{ aboveTotals() ? 'bottom-12' : 'bottom-3' }} right-4 z-10 h-12 w-12 rounded-full button-primary shadow-[0_8px_20px_rgb(0_0_0/0.35),0_2px_6px_rgb(0_0_0/0.25)] transition-[translate,opacity,transform]! duration-200 focus-visible:translate-y-0 focus-visible:opacity-100 motion-reduce:transition-none! {{
          away() ? 'translate-y-28 opacity-0 pointer-events-none' : ''
        }}"
        aria-label="Magic Add: by voice, photo or file"
        (click)="opener.show()"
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
  protected readonly opener = inject(QuickAddOpener);
  protected readonly open = this.opener.open;
  /** Slid out of sight while scrolling down. */
  readonly away = signal(false);
  readonly visible = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      tap(() => this.away.set(false)),
      map(() => SHOW_ON.test(this.router.url)),
    ),
    { initialValue: SHOW_ON.test(this.router.url) },
  );
  readonly aboveTotals = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => TOTALS_ON.test(this.router.url)),
    ),
    { initialValue: TOTALS_ON.test(this.router.url) },
  );
  private scroller: Element | null = null;
  private lastTop = 0;

  constructor() {
    const doc = inject(DOCUMENT);
    const onScroll = (e: Event) => this.onScroll(e.target);
    // Every page scrolls its own element, and scroll events don't bubble: listen on the way down.
    inject(NgZone).runOutsideAngular(() =>
      doc.addEventListener('scroll', onScroll, { capture: true, passive: true }),
    );
    inject(DestroyRef).onDestroy(() => doc.removeEventListener('scroll', onScroll, { capture: true }));
  }

  private onScroll(target: EventTarget | null): void {
    if (!(target instanceof Element) || target.closest('.cdk-overlay-container')) return;
    if (target !== this.scroller) {
      this.scroller = target;
      this.lastTop = 0;
    }
    const top = target.scrollTop;
    const moved = top - this.lastTop;
    if (Math.abs(moved) < MIN_SCROLL) return;
    this.lastTop = top;
    const atEnd = top + target.clientHeight >= target.scrollHeight - MIN_SCROLL;
    this.away.set(moved > 0 && top > 0 && !atEnd);
  }
}
