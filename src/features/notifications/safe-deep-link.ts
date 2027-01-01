/**
 * Validate a notification's deep link before routing. Notification docs are
 * written by Cloud Functions today, but rules could not-yet-detect a malformed
 * or malicious value — enforce that any target starts with `/user/` (an
 * absolute in-app path). Returns null when the link should be ignored.
 */
export function safeDeepLink(link: unknown): string | null {
  if (typeof link !== 'string') return null;
  const trimmed = link.trim();
  return trimmed.startsWith('/user/') ? trimmed : null;
}
