import { DraftEntry } from '../models';
import { cents } from './money';

/** Turns what was said about a split into exact amounts. */

type Split = Pick<DraftEntry, 'amount' | 'sharing'>;

const shareCents = (value: number, percent: boolean, total: number) =>
  percent ? Math.round((total * value) / 100) : cents(value);

/** What the exact shares leave over, in paise. Rounding of percentages counts as nothing. */
function leftOver({ amount, sharing }: Split): number {
  const total = cents(amount ?? 0);
  const shares = sharing?.shares ?? [];
  const left = total - shares.reduce((sum, s) => sum + shareCents(s.value, s.percent, total), 0);
  return shares.some((s) => s.percent) && Math.abs(left) <= shares.length ? 0 : left;
}

/** `'short'`: money is left that nobody was given. `'over'`: more than the total was given. */
export function sharesProblem(e: Split): 'short' | 'over' | null {
  if (!e.sharing?.shares.length || e.amount === null) return null;
  const left = leftOver(e);
  if (left < 0) return 'over';
  const someoneTakesRest =
    e.sharing.restEqually || !!e.sharing.people?.length || !e.sharing.shares.some((s) => s.who === 'me');
  return left > 0 && !someoneTakesRest ? 'short' : null;
}

/** Everyone's share; people who take no part get 0. The user comes first and takes the rounding. */
export function sharesOf(
  e: Split,
  members: { id: string; name: string }[],
  me: string,
): { id: string; name: string; amount: number }[] {
  const total = cents(e.amount ?? 0);
  const list = [...members].sort((a, b) => Number(b.id === me) - Number(a.id === me));
  const sharing = e.sharing;
  const isOneOf = (id: string, names: string[][]) => names.some((n) => n.includes(id));
  const fixed = new Map<string, number>();
  for (const s of sharing?.shares ?? []) {
    const id = s.who === 'me' ? me : list.find((m) => s.who.includes(m.id))?.id;
    if (id) fixed.set(id, (fixed.get(id) ?? 0) + shareCents(s.value, s.percent, total));
  }

  const takesPart = (id: string) => {
    if (fixed.has(id)) return false;
    if (sharing?.people) return id === me || isOneOf(id, sharing.people);
    if (fixed.size && !sharing?.restEqually) return id === me;
    return !isOneOf(id, sharing?.except ?? []);
  };
  const equal = list.filter((m) => takesPart(m.id));
  const left = total - [...fixed.values()].reduce((a, b) => a + b, 0);
  const each = equal.length ? Math.round(left / equal.length) : 0;
  const amounts = new Map(fixed);
  equal.forEach((m, i) => amounts.set(m.id, i ? each : left - each * (equal.length - 1)));
  // Percentages can leave a paisa over.
  if (!equal.length && left && fixed.size) {
    const first = [...fixed.keys()][0];
    amounts.set(first, fixed.get(first)! + left);
  }
  return list.map((m) => ({ id: m.id, name: m.name, amount: (amounts.get(m.id) ?? 0) / 100 }));
}
