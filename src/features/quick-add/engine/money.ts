/** Amounts as printed: "1,23,456.78", "₹500", "500.00 Dr", "(500.00)", "-500". */

const PRINTED =
  /^([-+(]?)\s*(?:₹|rs\.?|inr)?\s*([-+]?)\s*(\d{1,3}(?:,\d{2,3})+|\d+)(\.\d{1,2})?\s*\)?\s*([-+]?)\s*(cr|dr)?\.?$/i;

export interface Money {
  /** Always positive. */
  value: number;
  /** -1 out, 1 in, 0 not shown. */
  sign: -1 | 0 | 1;
  hasDecimals: boolean;
}

export function readMoney(raw: string): Money | null {
  const m = raw.trim().match(PRINTED);
  if (!m) return null;
  const value = Number(m[3].replace(/,/g, '') + (m[4] ?? ''));
  if (!Number.isFinite(value)) return null;
  const marks = `${m[1]}${m[2]}${m[5]}`;
  const tag = m[6]?.toLowerCase();
  const sign = tag === 'dr' || /[-(]/.test(marks) ? -1 : tag === 'cr' || marks.includes('+') ? 1 : 0;
  return { value, sign, hasDecimals: !!m[4] };
}

export const cents = (n: number) => Math.round(n * 100);
