import { computed, Injectable, signal } from '@angular/core';

/** Chrome's install event; it isn't in TypeScript's DOM types. */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** `prompt`: the browser can show its own install dialog. The others need instructions. */
export type InstallMethod = 'prompt' | 'ios' | 'firefox';

const STORAGE_KEY = 'fintrackr-install-banner';

/**
 * Whether to offer installing the app, and how. Phones and tablets only, and never inside the
 * installed app.
 *
 * Chrome stops sending its install event once the app is installed, so the offer ends by itself.
 * iOS browsers and Firefox can't tell us, so there it ends when the user says it's done.
 *
 * Cancelling hides it until the app is next opened. From the second time on, the user can also
 * choose never to be asked again.
 */
@Injectable({ providedIn: 'root' })
export class InstallPromptService {
  private readonly event = signal<InstallPromptEvent | null>(null);
  private readonly hidden = signal(saved() === 'never');
  /** Asked on an earlier visit, so "Never ask again" is offered too. */
  readonly askedBefore = saved() === 'asked';
  private readonly installed = signal(isStandalone());
  private readonly manualMethod = manualInstallMethod();

  readonly method = computed<InstallMethod | null>(() => {
    if (this.installed() || this.hidden()) return null;
    return this.event() && isMobile() ? 'prompt' : this.manualMethod;
  });

  constructor() {
    // `index.html` keeps the event if it arrives before the app has started.
    const early = (window as { installPromptEvent?: InstallPromptEvent }).installPromptEvent;
    if (early) this.event.set(early);
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.installed.set(isStandalone());
      this.event.set(e as InstallPromptEvent);
    });
    window.addEventListener('appinstalled', () => this.installed.set(true));
  }

  /** Opens the browser's install dialog. Must run directly from a tap. */
  async install(): Promise<void> {
    const event = this.event();
    if (!event) return;
    this.event.set(null); // each event works only once
    await event.prompt();
    if ((await event.userChoice).outcome === 'dismissed') this.cancel();
  }

  /** The user has seen the offer on this visit. */
  markAsked(): void {
    save('asked');
  }

  /** Not now: ask again the next time the app is opened. */
  cancel(): void {
    this.hidden.set(true);
  }

  /** Don't ask again in this browser, because it's installed or the user doesn't want it. */
  neverAsk(): void {
    this.hidden.set(true);
    save('never');
  }
}

function saved(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function save(value: 'asked' | 'never'): void {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // storage is blocked: every visit counts as the first
  }
}

function isStandalone(): boolean {
  return (
    (navigator as { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  );
}

/** iPads introduce themselves as Macs, but no Mac has a touch screen. */
function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function isMobile(): boolean {
  return /Android/.test(navigator.userAgent) || isIos();
}

function manualInstallMethod(): InstallMethod | null {
  const ua = navigator.userAgent;
  // Browsers inside other iOS apps, such as Instagram's, leave out "Safari/" and can't install.
  if (isIos()) return /Safari\//.test(ua) ? 'ios' : null;
  return /Android/.test(ua) && /Firefox\//.test(ua) ? 'firefox' : null;
}
