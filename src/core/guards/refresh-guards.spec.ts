import { TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { provideRouter, UrlTree } from '@angular/router';
import { AuthService } from '../auth/auth.service';
import { onboardingGuard } from './onboarding.guard';
import { requireVerifiedEmailGuard } from './require-verified-email.guard';

describe('guards on a page refresh', () => {
  let auth: { currentUser: { uid: string } | null; authStateReady: () => Promise<void> };
  let mustVerify: boolean;
  const run = (guard: typeof onboardingGuard) =>
    TestBed.runInInjectionContext(() => guard(null as never, null as never));

  beforeEach(() => {
    mustVerify = false;
    auth = { currentUser: null, authStateReady: async () => {} };
    // The saved session appears only once Firebase has restored it.
    auth.authStateReady = async () => void (auth.currentUser = { uid: 'u1' });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: Auth, useValue: auth },
        { provide: AuthService, useValue: { mustVerifyEmail: async () => mustVerify } },
      ],
    });
  });
  afterEach(() => localStorage.removeItem('userProfile'));

  it('lets a signed-in user stay on the page', async () => {
    expect(await run(requireVerifiedEmailGuard)).toBe(true);
  });

  it('still sends unverified and signed-out users away', async () => {
    mustVerify = true;
    expect(String((await run(requireVerifiedEmailGuard)) as UrlTree)).toBe('/verify-email');
    auth.authStateReady = async () => {};
    auth.currentUser = null;
    expect(String((await run(requireVerifiedEmailGuard)) as UrlTree)).toBe('/login');
  });

  it('keeps an onboarded user out of onboarding', async () => {
    localStorage.setItem('userProfile', JSON.stringify({ uid: 'u1', isOnboarded: true }));
    expect(String((await run(onboardingGuard)) as UrlTree)).toBe('/user/dashboard');
  });
});
