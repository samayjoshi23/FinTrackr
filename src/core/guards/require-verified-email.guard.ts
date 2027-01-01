import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { Auth } from '@angular/fire/auth';
import { AuthService } from '../auth/auth.service';

/**
 * Password-provider users must verify their email before entering `/user/**`,
 * unless verification is switched off globally or for that user — see
 * {@link AuthService.mustVerifyEmail}. Google/SSO users always bypass.
 *
 * Angular runs a route's guards at the same time, so this waits for the saved session itself:
 * on a page refresh `auth.currentUser` is still `null` when the guard starts.
 */
export const requireVerifiedEmailGuard: CanActivateFn = async () => {
  const auth = inject(Auth);
  const router = inject(Router);
  const authService = inject(AuthService);

  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) return router.createUrlTree(['/login']);

  if (await authService.mustVerifyEmail(user)) {
    return router.createUrlTree(['/verify-email']);
  }
  return true;
};
