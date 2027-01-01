import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Firestore, doc, deleteDoc, setDoc, serverTimestamp } from '@angular/fire/firestore';
import { NotifierService } from '../../shared/components/notifier/notifier.service';
import { environment } from '../../environment/environment';
import { safeDeepLink } from './safe-deep-link';

const DEVICE_ID_KEY = 'fintrackr-device-id';
/** Whose push token this browser holds. */
const TOKEN_OWNER_KEY = 'fintrackr-push-owner';
/** Offline, a Firestore delete waits for the network; logging out must not. */
const DEVICE_DELETE_TIMEOUT_MS = 3000;

@Injectable({ providedIn: 'root' })
export class FcmService {
  private readonly firestore = inject(Firestore);
  private readonly notifier = inject(NotifierService);
  private readonly router = inject(Router);

  /** In-flight messaging module, kept so teardown can call `deleteToken`. */
  private messagingLoader:
    | Promise<typeof import('firebase/messaging') | null>
    | null = null;

  /** Unsubscribe for the foreground `onMessage` handler, so re-init/logout never stacks handlers. */
  private stopForegroundListener: (() => void) | null = null;

  /** The user being set up. Auth re-emits the same user on every hourly token refresh. */
  private activeUserId: string | null = null;
  private listeningToWorker = false;

  /**
   * Requests push notification permission, gets the FCM token,
   * registers the device under `users/{userId}/devices/{deviceId}`,
   * and listens for foreground messages.
   *
   * The firebase/messaging module is loaded lazily on first call so it
   * never contributes to the initial bundle.
   */
  async initForUser(userId: string): Promise<void> {
    if (!('Notification' in window)) return;
    if (!environment.firebase.vapidKey) return;
    if (this.activeUserId === userId) return;
    this.activeUserId = userId;

    if (!isPlausibleVapidKey(environment.firebase.vapidKey)) {
      // Fail loud here instead of letting PushManager reject with the opaque
      // "InvalidAccessError: applicationServerKey is not valid" a step later.
      console.warn(
        'FCM init skipped: `environment.firebase.vapidKey` is not a valid Web Push VAPID public key.\n' +
          'Copy it from Firebase Console → Project Settings → Cloud Messaging → Web configuration → Web Push certificates.\n' +
          'It must be a base64url string, ~88 characters long, and start with the letter "B".',
      );
      return;
    }

    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return;

      // Lazy-load the Messaging SDK — keeps it out of the initial chunk
      const mod = await this.loadMessaging();
      if (!mod) throw new Error('firebase/messaging could not be loaded');
      const { getMessaging, getToken, deleteToken, onMessage } = mod;
      const messaging = getMessaging();

      // Register the FCM service worker on its own dedicated sub-scope so it never
      // competes with the Angular service worker (ngsw-worker.js) for scope '/'.
      // If FCM took over '/', it would evict ngsw from control and break offline
      // navigation (it caches nothing), causing "This site can't be reached".
      let swRegistration: ServiceWorkerRegistration | undefined;
      if ('serviceWorker' in navigator) {
        swRegistration = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
          scope: '/firebase-cloud-messaging-push-scope',
        });
        // `register()` resolves as soon as the registration exists — the worker
        // may still be installing/waiting. `getToken` calls PushManager.subscribe,
        // which needs an *active* worker, else it throws
        // `AbortError: ... no active Service Worker`. Wait for activation here.
        // (We can't use `navigator.serviceWorker.ready`: the FCM SW is on a
        // sub-scope that doesn't control the page, and in dev ngsw is disabled,
        // so `.ready` would never resolve.)
        await waitForServiceWorkerActivation(swRegistration);
      }

      // The token belongs to the browser, not to a person. Unless this same user already holds
      // it, replace it: otherwise an old registration (someone who logged out offline, or the
      // same user under a lost device id) would keep receiving pushes here. The server drops
      // registrations whose token no longer exists.
      let ownsToken = localStorage.getItem(TOKEN_OWNER_KEY) === userId;
      if (!ownsToken) ownsToken = await deleteToken(messaging).catch(() => false);

      const token = await getToken(messaging, {
        vapidKey: environment.firebase.vapidKey,
        serviceWorkerRegistration: swRegistration,
      });

      if (token) {
        if (this.activeUserId !== userId) return; // logged out meanwhile
        await this.registerDeviceToken(userId, token);
        if (ownsToken) localStorage.setItem(TOKEN_OWNER_KEY, userId);
        this.stopForegroundListener?.();
        this.stopForegroundListener = onMessage(messaging, (payload) => {
          const title = payload.notification?.title ?? 'New notification';
          const body = payload.notification?.body ?? '';
          this.notifier.show(`${title}: ${body}`);
        });
        this.openLinksFromWorker();
      }
    } catch (e) {
      if (this.activeUserId === userId) this.activeUserId = null; // the next auth event retries
      // Log so silent permission / SW / token failures are diagnosable on-device.
      console.warn('FCM init failed', e);
    }
  }

  /**
   * Logout teardown: delete the FCM token and its `users/{uid}/devices/{deviceId}`
   * doc BEFORE `signOut()` so the outgoing session still has permission to
   * write. Without this, the previous user's device continued to receive
   * pushes intended for them even after another user signed in on the same
   * browser (both share the same origin-scoped FCM token).
   */
  async teardown(userId: string | null): Promise<void> {
    this.stopForegroundListener?.();
    this.stopForegroundListener = null;
    this.activeUserId = null;
    localStorage.removeItem(TOKEN_OWNER_KEY);

    const deviceId =
      typeof localStorage !== 'undefined' ? localStorage.getItem(DEVICE_ID_KEY) : null;

    // Try to delete the client-side FCM token first — best-effort, ignore errors
    // (module may never have loaded on this session).
    try {
      const mod = await this.loadMessaging();
      if (mod) {
        const { getMessaging, deleteToken } = mod;
        await deleteToken(getMessaging()).catch(() => {});
      }
    } catch {
      /* messaging not available — nothing to delete */
    }

    // Then remove the device doc so `onNotificationCreate` stops targeting it.
    if (userId && deviceId) {
      try {
        await Promise.race([
          deleteDoc(doc(this.firestore, `users/${userId}/devices/${deviceId}`)),
          new Promise((resolve) => setTimeout(resolve, DEVICE_DELETE_TIMEOUT_MS)),
        ]);
      } catch {
        /* offline or rules changed mid-flight — non-fatal */
      }
    }

    // Reset the loader so a subsequent user's `initForUser` starts fresh.
    this.messagingLoader = null;
  }

  /** A clicked push asks the open tab to show its page (see firebase-messaging-sw.js). */
  private openLinksFromWorker(): void {
    if (this.listeningToWorker || !('serviceWorker' in navigator)) return;
    this.listeningToWorker = true;
    navigator.serviceWorker.addEventListener('message', ({ data }) => {
      const link = data?.type === 'fintrackr-open-link' ? safeDeepLink(data.link) : null;
      if (link) void this.router.navigateByUrl(link);
    });
  }

  /** Cached lazy import of firebase/messaging (or null if the module can't load). */
  private loadMessaging(): Promise<typeof import('firebase/messaging') | null> {
    this.messagingLoader ??= import('firebase/messaging').catch(() => null);
    return this.messagingLoader;
  }

  /** Stores the device token under `users/{userId}/devices/{deviceId}`. */
  private async registerDeviceToken(userId: string, token: string): Promise<void> {
    const deviceId = this.getOrCreateDeviceId();
    const deviceRef = doc(this.firestore, `users/${userId}/devices/${deviceId}`);
    await setDoc(
      deviceRef,
      {
        token,
        platform: 'web',
        lastActiveAt: serverTimestamp(),
      },
      { merge: true },
    );
  }

  private getOrCreateDeviceId(): string {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = randomUuid();
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  }
}

// Some Android WebView / non-secure contexts expose `crypto` without
// `randomUUID`. Without this fallback, the throw is swallowed by the FCM init
// try/catch and the device is never registered — no push notifications reach
// the phone (the in-app notification doc is still created).
/**
 * Cheap format check for a Web Push VAPID public key.
 *   - 65-byte uncompressed P-256 point → 88 base64url chars, no padding.
 *   - First byte is 0x04, which encodes to a leading "B" in base64url.
 * Not a full parse — just enough to reject the obvious mispastes (an admin key,
 * a truncated string, a private-half key) before PushManager rejects them with
 * an opaque `InvalidAccessError`.
 */
function isPlausibleVapidKey(key: string): boolean {
  const trimmed = key.trim();
  return trimmed.length === 87 && /^[A-Za-z0-9_-]+$/.test(trimmed) && trimmed.startsWith('B');
}

/**
 * Resolves once the registration has an *active* service worker.
 *
 * A freshly registered SW is `installing`/`waiting` before it becomes
 * `activated`; PushManager.subscribe (invoked inside FCM `getToken`) rejects
 * with `AbortError: ... no active Service Worker` until then. The firebase
 * messaging SW has no install/activate handlers, so activation is near-instant,
 * but we still race a timeout so a stuck SW can never hang `initForUser`.
 */
function waitForServiceWorkerActivation(reg: ServiceWorkerRegistration): Promise<void> {
  if (reg.active) return Promise.resolve();

  const sw = reg.installing ?? reg.waiting;
  if (!sw) return Promise.resolve();

  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      sw.removeEventListener('statechange', onChange);
      resolve(); // best-effort: let getToken try (and surface its own error) rather than hang
    }, 5000);

    function onChange(): void {
      if (sw!.state === 'activated') {
        clearTimeout(timer);
        sw!.removeEventListener('statechange', onChange);
        resolve();
      }
    }

    sw.addEventListener('statechange', onChange);
  });
}

function randomUuid(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();

  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // v4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return `${h.slice(0, 4).join('')}-${h.slice(4, 6).join('')}-${h.slice(6, 8).join('')}-${h.slice(8, 10).join('')}-${h.slice(10, 16).join('')}`;
}
