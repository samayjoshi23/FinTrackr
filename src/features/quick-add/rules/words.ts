/** Word matching that also works for Hindi script, where `\b` does not. */

const EDGE = '[\\p{L}\\p{M}\\p{N}]';

/** Matches any of `parts` (regex source) as whole words. */
export function words(parts: string, flags = 'iu'): RegExp {
  return new RegExp(`(?<!${EDGE})(?:${parts})(?!${EDGE})`, flags);
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function tidy(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** For comparing names: lower case, letters and digits only. */
export function nameKey(s: string): string {
  return tidy(s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' '));
}
