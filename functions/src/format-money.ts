/**
 * Formats an amount in the `en-IN` locale. Currency codes come from user-written documents and
 * `Intl` throws on a malformed one, so a bad code falls back to the plain number.
 */
export function formatMoney(amount: number, currency: unknown, maximumFractionDigits = 2): string {
  const code = typeof currency === 'string' && currency ? currency : 'INR';
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: code,
      maximumFractionDigits,
    }).format(amount);
  } catch {
    return new Intl.NumberFormat('en-IN', { maximumFractionDigits }).format(amount);
  }
}
