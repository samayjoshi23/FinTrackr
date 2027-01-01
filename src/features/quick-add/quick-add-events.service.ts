import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

/**
 * Quick add opens on top of a page, so the page isn't loaded again afterwards. Pages that read
 * their numbers once, when they open, listen here.
 */
@Injectable({ providedIn: 'root' })
export class QuickAddEvents {
  /** After the entries, the balance and the monthly reports are all written. */
  readonly saved$ = new Subject<void>();
}
