import { Component, inject } from '@angular/core';
import { Icon } from '../../../shared/components/icon/icon';
import { QuickAddOpener } from '../quick-add-opener.service';

/** Card that introduces Magic Add. Renders nothing once it has been used, or put off for now. */
@Component({
  selector: 'app-quick-add-intro',
  imports: [Icon],
  template: `
    @if (quickAdd.introduce()) {
      <section class="card rounded-2xl p-4 flex flex-col gap-3" aria-label="Meet Magic Add">
        <div class="flex items-center gap-3">
          <div class="h-10 w-10 rounded-xl shrink-0 button-primary">
            <ico name="ai-sparkles" size="md"></ico>
          </div>
          <div class="min-w-0">
            <p class="text-sm font-medium title-font">Meet Magic Add</p>
            <p class="text-xs text-secondary">Add many transactions at once, without filling in forms.</p>
          </div>
        </div>

        <ul class="flex flex-col gap-2 text-sm">
          @for (way of ways; track way.icon) {
            <li class="flex items-start gap-2.5">
              <ico [name]="way.icon" size="sm" class="text-primary shrink-0 mt-0.5"></ico>
              <span>{{ way.text }}</span>
            </li>
          }
        </ul>
        <p class="text-xs text-secondary">
          You check the list before anything is saved. Find it any time at the green button with the stars.
        </p>

        <div class="flex gap-2">
          <button
            type="button"
            class="bg-secondary-light text-[var(--color-text)]! rounded-xl h-11 flex-1 font-medium"
            (click)="quickAdd.tryLater()"
          >
            Try later
          </button>
          <button
            type="button"
            class="button-primary rounded-xl h-11 flex-1 font-medium"
            (click)="quickAdd.show()"
          >
            Try now
          </button>
        </div>
      </section>
    }
  `,
})
export class QuickAddIntro {
  protected readonly quickAdd = inject(QuickAddOpener);
  protected readonly ways = [
    { icon: 'microphone', text: 'Say or type it: “200 for groceries and 50 for tea”' },
    { icon: 'camera', text: 'Add a photo of a bill or a payment screenshot' },
    { icon: 'notes', text: 'Upload a bank statement as PDF or CSV' },
  ];
}
