import { words } from './words';

/** Which number in a sentence is the money. Expects digits (see number.rule). */

/** Stands where the amount was, so the description rule can use its position. */
export const AMOUNT_MARK = '§';

const CURRENCY = '(?:rs|inr|rupees?|rupaye|rupay|rupaiye|rupya|bucks|रुपये|रुपए|रुपया|रूपये)';
/** Numbers counting something other than money. */
const UNIT =
  /^\s*(?:kgs?|g|gms?|grams?|ml|l|lit(?:er|re)s?|kms?|pm|am|o'?clock|%|percent|x|people|persons?|pcs|pieces?|items?|days?|weeks?|nights?|months?|years?|hours?|minutes?|logo|किलो|लीटर|लोग)(?![\p{L}\p{M}])/iu;

/** "room no 204", "flight 302": a number that is a name. */
const LABELLED =
  /(?<!\p{L})(?:(?:room|flat|gate|bus|train|flight|order|invoice|bill|table|seat|plot|sector|route|platform|phase|shop|house|cabin|coach|ward)\s+(?:no\.?|number|num)|room|flat|gate|flight|table|seat|plot|sector|platform)\s*$/iu;

interface Found {
  value: number;
  start: number;
  end: number;
  marked: boolean;
}

function findNumbers(text: string): Found[] {
  const found: Found[] = [];
  for (const m of text.matchAll(/(?<![\p{L}\p{N}.])\d+(?:\.\d+)?(?![\p{L}\p{N}])/gu)) {
    const start = m.index;
    const end = start + m[0].length;
    if (UNIT.test(text.slice(end)) || LABELLED.test(text.slice(0, start))) continue;
    const before = text.slice(0, start).match(new RegExp(`(?<![\\p{L}\\p{M}])${CURRENCY}\\s*$`, 'iu'));
    const after = text.slice(end).match(new RegExp(`^\\s*${CURRENCY}(?![\\p{L}\\p{M}])`, 'iu'));
    found.push({
      value: Number(m[0]),
      start: before ? start - before[0].length : start,
      end: after ? end + after[0].length : end,
      marked: !!(before || after),
    });
  }
  return found.filter((f) => f.value > 0);
}

/** "2 coffees": a small number in front of a plural. */
const isQuantity = (text: string, f: Found) =>
  f.value <= 20 && /^\s+\p{L}+s(?![\p{L}])/iu.test(text.slice(f.end));
const afterPrice = (text: string, f: Found) =>
  /(?:worth|for|cost|costs|costing|paid|spent|total)\s*$/i.test(text.slice(0, f.start));

export function takeAmount(text: string): { amount: number | null; options: number[]; rest: string } {
  const all = findNumbers(text);
  const pick = (list: Found[]) => (list.length === 1 ? list[0] : null);
  const notCounts = all.filter((f) => !isQuantity(text, f));
  const chosen =
    pick(all.filter((f) => f.marked)) ??
    pick(all) ??
    pick(notCounts) ??
    pick(notCounts.filter((f) => afterPrice(text, f)));
  if (!chosen) {
    const marked = all.filter((f) => f.marked);
    const options = marked.length > 1 ? marked : notCounts.length ? notCounts : all;
    return { amount: null, options: [...new Set(options.map((f) => f.value))], rest: text };
  }
  const rest = `${text.slice(0, chosen.start)} ${AMOUNT_MARK} ${text.slice(chosen.end)}`;
  return { amount: chosen.value, options: [], rest: rest.replace(words(CURRENCY, 'giu'), ' ') };
}

/** Where each amount sits; used to cut "lunch 200 petrol 300" into two entries. */
export function amountPositions(text: string): { start: number; end: number }[] {
  const all = findNumbers(text);
  const list = all.filter((f) => !isQuantity(text, f));
  return (list.length ? list : all).map(({ start, end }) => ({ start, end }));
}
