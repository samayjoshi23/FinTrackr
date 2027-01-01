import { DraftEntry, RuleContext } from '../models';
import { takeAmount } from '../rules/amount.rule';
import { takeDate } from '../rules/date.rule';
import { numbersToDigits } from '../rules/number.rule';
import { takePayment } from '../rules/payment.rule';
import { escapeRegex, nameKey, tidy, words } from '../rules/words';
import { isOpen } from './questions';
import { parseSentence } from './sentence.parser';

/** What can be said or typed while looking at the list: "make lunch 250", "remove petrol", "save". */

export type CommandResult =
  | { do: 'save' }
  | { do: 'change'; entries: DraftEntry[] }
  | { do: 'add'; added: DraftEntry[] }
  /** Understood, but not which entry it is about. */
  | { do: 'ask' };

const SAVE =
  /^(?:(?:ok(?:ay)?|yes|haan?|हाँ|हां)[\s,]*)?(?:save|done|confirm|yes|haan?|हाँ|हां|theek\s+hai|ठीक\s+है|ho\s+gaya|हो\s+गया)?(?:\s+(?:it|all|them|everything|kar\s+do|करो|कर\s+दो))*[.!]?$/iu;
const REMOVE = words("remove|delete|drop|skip|cancel|don'?t\\s+add|do\\s+not\\s+add|hatao|hata\\s+do|mat\\s+(?:add|daalo)|हटाओ|हटा\\s+दो");
const CHANGE = words('change|make|set|update|correct|edit|rename|should\\s+be|badlo|badal\\s+do|बदलो|बदल\\s+दो');
const ALL = words('all|everything|sab|सब');
const ORDER: [RegExp, (n: number) => number][] = [
  [words('first|1st|pehl[aei]|पहल[ाेी]'), () => 0],
  [words('second|2nd|doosr[aei]|dusr[aei]|दूसर[ाेी]'), () => 1],
  [words('third|3rd|teesr[aei]|तीसर[ाेी]'), () => 2],
  [words('last|aakhri|आखिरी|आख़िरी'), (n) => n - 1],
];

/** `null` when it isn't a command and there is nothing to add in it. */
export function runCommand(entries: DraftEntry[], input: string, ctx: RuleContext): CommandResult | null {
  const text = tidy(numbersToDigits(tidy(input)));
  if (!text) return null;
  if (SAVE.test(text)) return { do: 'save' };

  const removes = REMOVE.test(text);
  const changes = CHANGE.test(text);
  if (!removes && !changes) {
    const added = parseSentence(input, ctx).filter((e) => e.amount !== null || e.amountOptions.length);
    if (added.length) return { do: 'add', added };
  }

  const open = entries.filter((e) => isOpen(e));
  const withIds = (ids: number[], patch: (e: DraftEntry) => Partial<DraftEntry>) => ({
    do: 'change' as const,
    entries: entries.map((e) => (ids.includes(e.id) ? { ...e, ...patch(e) } : e)),
  });

  if (removes && ALL.test(text)) return withIds(open.map((e) => e.id), () => ({ selected: false }));

  const target = findTarget(open, text);
  if (removes) return target ? withIds([target.entry.id], () => ({ selected: false })) : { do: 'ask' };
  if (!target) return changes ? { do: 'ask' } : null;

  const patch = readChange(text, target, changes, ctx);
  return patch ? withIds([target.entry.id], () => patch) : null;
}

interface Target {
  entry: DraftEntry;
  /** Words that named it; they aren't part of the new value. */
  said: RegExp | null;
}

function findTarget(open: DraftEntry[], text: string): Target | null {
  // "change dinner to lunch": only what stands before "to" names the entry.
  const head = text.split(words('to|as|into'))[0];
  const scored = open
    .map((entry) => {
      const parts = nameKey(entry.description).split(' ').filter((w) => w.length >= 3);
      return { entry, hits: parts.filter((p) => words(escapeRegex(p)).test(head)) };
    })
    .filter((s) => s.hits.length)
    .sort((a, b) => b.hits.length - a.hits.length);
  if (scored.length && scored[0].hits.length > (scored[1]?.hits.length ?? 0)) {
    return { entry: scored[0].entry, said: words(scored[0].hits.map(escapeRegex).join('|'), 'giu') };
  }
  if (scored.length) return null;
  for (const [re, at] of ORDER) {
    const entry = re.test(head) ? open[at(open.length)] : undefined;
    if (entry) return { entry, said: null };
  }
  return open.length === 1 ? { entry: open[0], said: null } : null;
}

function readChange(text: string, { said }: Target, isChange: boolean, ctx: RuleContext): Partial<DraftEntry> | null {
  const patch: Partial<DraftEntry> = {};
  let rest = said ? text.replace(said, ' ') : text;
  rest = rest.replace(words('from\\s+\\S+(?=\\s+to\\s)'), ' '); // "from 200 to 250"

  const day = takeDate(rest, ctx.today);
  if (day.date) patch.date = day.date;
  const paid = takePayment(day.rest);
  if (paid.payment) patch.payment = paid.payment;
  const money = takeAmount(paid.rest);
  if (money.amount) Object.assign(patch, { amount: money.amount, amountOptions: [] });

  const category = ctx.categories
    .filter((c) => nameKey(c.name) && words(escapeRegex(nameKey(c.name))).test(nameKey(money.rest)))
    .sort((a, b) => b.name.length - a.name.length)[0];
  const direction = money.rest.match(words('(?:as|an?|to)\\s+(?:an?\\s+)?(income|expense)'))?.[1].toLowerCase();
  if (direction) patch.kind = direction as 'income' | 'expense';
  if (category) patch.category = category.name;

  if (Object.keys(patch).length) return patch;
  const name = isChange && tidy(money.rest.match(words('(?:to|as|into)\\s+(.+)'))?.[1] ?? '').replace(/[.!]+$/, '');
  return name ? { description: name.charAt(0).toUpperCase() + name.slice(1) } : null;
}
