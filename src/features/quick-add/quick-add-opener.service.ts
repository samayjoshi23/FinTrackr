import { Injectable, signal } from '@angular/core';

/** Opens quick add from anywhere. The pop-up itself lives in `QuickAddLauncher`. */
@Injectable({ providedIn: 'root' })
export class QuickAddOpener {
  readonly open = signal(false);
}
