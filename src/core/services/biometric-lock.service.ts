import { Injectable, signal } from '@angular/core';

const PRIVACY_KEY = 'fintrackr-privacy-prefs';
const CREDENTIAL_KEY = 'fintrackr-biometric-credential';
const UNLOCK_SESSION_KEY = 'fintrackr-biometric-unlocked';

/**
 * Locks the app behind this device's fingerprint / face check, using a passkey created when
 * the user turns the lock on. Without that passkey there is nothing to check against, so the
 * lock counts as off.
 */
@Injectable({ providedIn: 'root' })
export class BiometricLockService {
  /** True while the biometric lock overlay should be visible. */
  readonly locked = signal(false);

  isBiometricEnabled(): boolean {
    try {
      const prefs = JSON.parse(localStorage.getItem(PRIVACY_KEY) ?? 'null') as {
        biometricLock?: boolean;
      } | null;
      return prefs?.biometricLock === true && !!localStorage.getItem(CREDENTIAL_KEY);
    } catch {
      return false;
    }
  }

  /** Whether this device can verify its user. */
  async isAvailable(): Promise<boolean> {
    try {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch {
      return false;
    }
  }

  /** Creates this device's passkey. Returns false if the user cancels or the device refuses. */
  async enroll(userName: string): Promise<boolean> {
    try {
      const credential = (await navigator.credentials.create({
        publicKey: {
          challenge: randomBytes(32),
          rp: { name: 'FinTrackr', id: location.hostname },
          // A random handle: this passkey only unlocks the app here, it is not a sign-in.
          user: { id: randomBytes(16), name: userName, displayName: userName },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
          },
          timeout: 60000,
        },
      })) as PublicKeyCredential | null;
      if (!credential) return false;
      localStorage.setItem(
        CREDENTIAL_KEY,
        btoa(String.fromCharCode(...new Uint8Array(credential.rawId))),
      );
      this.unlock();
      return true;
    } catch {
      return false;
    }
  }

  /** Forgets this device's passkey, which turns the lock off. */
  forget(): void {
    localStorage.removeItem(CREDENTIAL_KEY);
    sessionStorage.removeItem(UNLOCK_SESSION_KEY);
    this.locked.set(false);
  }

  /** Call on app startup; shows lock screen if biometric is enabled and not yet unlocked. */
  checkStartupLock(): void {
    if (!this.isBiometricEnabled()) return;

    // Already unlocked in this session (e.g. page reload within same tab)
    if (sessionStorage.getItem(UNLOCK_SESSION_KEY) === '1') return;

    this.locked.set(true);
  }

  /** Attempt biometric verification. Anything but a successful check returns false. */
  async requestBiometric(): Promise<boolean> {
    try {
      const id = Uint8Array.from(atob(localStorage.getItem(CREDENTIAL_KEY) ?? ''), (c) =>
        c.charCodeAt(0),
      );
      if (!id.length) return false;
      const credential = await navigator.credentials.get({
        publicKey: {
          challenge: randomBytes(32),
          timeout: 60000,
          userVerification: 'required',
          rpId: location.hostname,
          allowCredentials: [{ type: 'public-key', id, transports: ['internal'] }],
        },
      });
      return credential !== null;
    } catch {
      // User cancelled or error
      return false;
    }
  }

  /** Mark the app as unlocked for this session. */
  unlock(): void {
    sessionStorage.setItem(UNLOCK_SESSION_KEY, '1');
    this.locked.set(false);
  }
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length));
}
