import { RuleContext } from '../models';

/** An amount far above anything in that category is often misheard: "fifteen hundred" → 15 100. */

const TIMES = 10;
const AT_LEAST = 5000;
const ENOUGH = 5;

export function isUnusual(amount: number | null, category: string, ctx: RuleContext): boolean {
  if (amount === null || amount < AT_LEAST || !category) return false;
  const before = ctx.history.filter((h) => h.category === category && h.type !== 'income' && h.amount).map((h) => h.amount!);
  return before.length >= ENOUGH && amount > Math.max(...before) * TIMES;
}
