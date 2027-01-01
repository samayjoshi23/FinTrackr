import { DraftEntry } from '../models';
import { nameKey } from '../rules/words';
import { cents } from './money';

const keyOf = (date: string | undefined, amount: number | null, income: boolean) =>
  `${date}|${cents(Number(amount))}|${income}`;

/**
 * Marks and unticks entries the account already has (same day, amount and direction).
 * Two equal teas on one day need two existing rows before both are marked.
 */
export function markDuplicates(
  entries: DraftEntry[],
  existing: { date?: string; createdAt?: Date | null; amount: number | null; type: string }[],
): void {
  const counts = new Map<string, number>();
  for (const t of existing) {
    const key = keyOf(t.date, t.amount, t.type === 'income');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const e of entries) {
    if (e.amount === null || e.kind === null) continue;
    const key = keyOf(e.date, e.amount, e.kind === 'income');
    const left = counts.get(key) ?? 0;
    if (left === 0) continue;
    counts.set(key, left - 1);
    e.duplicate = true;
    e.selected = false;
  }
}

/** Spoken entries are meant, so they stay ticked; the user is only told about a likely repeat. */
export function noteRepeats(
  entries: DraftEntry[],
  existing: { date?: string; amount: number | null; type: string; description: string }[],
): void {
  for (const e of entries) {
    if (e.amount === null || e.check || !e.description) continue;
    const income = e.kind === 'income';
    const key = keyOf(e.date, e.amount, income);
    const isThere = existing.some(
      (t) => keyOf(t.date, t.amount, t.type === 'income') === key && nameKey(t.description) === nameKey(e.description),
    );
    if (isThere) e.check = 'You already have one like this on that day.';
  }
}
