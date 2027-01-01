import { Confirm, DraftEntry, EntryKind, RuleContext } from '../models';
import { takeAmount } from '../rules/amount.rule';
import { findCategory } from '../rules/category.rule';
import { takeDate } from '../rules/date.rule';
import { numbersToDigits } from '../rules/number.rule';
import { fittingGroups } from '../rules/people.rule';
import { escapeRegex, nameKey, tidy, words } from '../rules/words';
import { sharesProblem } from './sharing';

/** Follow-ups: one question at a time, only for what the rules couldn't find. */

export type QuestionField = 'amount' | 'unusual' | 'kind' | 'transfer' | 'split' | 'date' | 'group' | 'shares' | 'description' | 'category';

export interface Question {
  field: QuestionField;
  /** Entries the answer applies to; the same name is only asked about once. */
  entryIds: number[];
  text: string;
  options: { label: string; value: string }[];
  /** A typed or spoken answer makes sense. */
  typed: boolean;
}

export const isOpen = (e: DraftEntry) => e.selected && !e.blocked && (e.status === 'open' || e.status === 'failed');

/** What is still missing, in the order it is asked. */
export function missing(e: DraftEntry): QuestionField | null {
  if (e.amount === null || !(e.amount > 0)) return 'amount';
  if (e.confirm.includes('amount')) return 'unusual';
  if (e.kind === null) return 'kind';
  if (e.confirm.includes('transfer')) return 'transfer';
  if (e.confirm.includes('split')) return 'split';
  if (e.confirm.includes('date')) return 'date';
  if (e.kind === 'split' && !e.groupId) return 'group';
  if (e.kind === 'split' && sharesProblem(e)) return 'shares';
  if (!e.description.trim()) return 'description';
  if (!e.category) return 'category';
  return null;
}

export const isReady = (e: DraftEntry) => isOpen(e) && missing(e) === null;

export function nextQuestion(
  entries: DraftEntry[],
  ctx: RuleContext,
  money: (n: number) => string,
): Question | null {
  const entry = entries.find((e) => isOpen(e) && missing(e) !== null);
  const field = entry && missing(entry);
  if (!entry || !field) return null;
  const name = entry.description ? `"${entry.description}"` : '';
  const amount = entry.amount === null ? '' : money(entry.amount);
  const one = { field, entryIds: [entry.id] };

  switch (field) {
    case 'amount':
      return {
        ...one,
        text: entry.amountOptions.length
          ? `Which amount is right${name ? ` for ${name}` : ''}?`
          : `How much was ${name || 'it'}?`,
        options: entry.amountOptions.map((v) => ({ label: money(v), value: String(v) })),
        typed: true,
      };
    case 'kind':
      return {
        ...one,
        text: `Was ${amount} ${name} money in or out?`,
        options: [
          { label: 'Money out', value: 'expense' },
          { label: 'Money in', value: 'income' },
        ],
        typed: false,
      };
    case 'group':
      return {
        ...one,
        text: `Which group is ${[amount, name].filter(Boolean).join(' ')} for?`,
        options: fittingGroups(entry, ctx).map((g) => ({ label: g.name, value: g.id })),
        typed: false,
      };
    case 'unusual':
      return {
        ...one,
        text: `${amount} ${name ? `for ${name} ` : ''}is much more than usual. Is it right?`,
        options: [{ label: `Yes, ${amount}`, value: 'yes' }],
        typed: true,
      };
    case 'transfer': {
      const same = entries.filter(
        (e) => isOpen(e) && missing(e) === 'transfer' && nameKey(e.description) === nameKey(entry.description),
      );
      return {
        field,
        entryIds: same.map((e) => e.id),
        text: `Did ${name || 'this'}${same.length > 1 ? ` (${same.length} entries)` : ''} only move your own money?`,
        options: [
          { label: "Yes, don't add", value: 'yes' },
          { label: 'No, add it', value: 'no' },
        ],
        typed: false,
      };
    }
    case 'split': {
      const group = ctx.groups.find((g) => g.id === entry.groupId);
      const people = entry.sharing?.people?.flatMap(
        (ids) => ctx.groups.flatMap((g) => g.members ?? []).find((m) => ids.includes(m.id))?.name ?? [],
      );
      return {
        ...one,
        text: `Split ${[amount, name].filter(Boolean).join(' ')}${people?.length ? ` with ${people.join(' and ')}` : ''}${group ? ` in ${group.name}` : ''}?`,
        options: [
          { label: 'Yes, split it', value: 'yes' },
          { label: 'No, just mine', value: 'no' },
        ],
        typed: false,
      };
    }
    case 'date':
      return { ...one, text: `Which day was ${name || 'it'}?`, options: [], typed: true };
    case 'shares': {
      const short = sharesProblem(entry) === 'short';
      return {
        ...one,
        text: `The shares come to ${short ? 'less' : 'more'} than ${amount}. How should ${name || 'it'} be split?`,
        options: [
          ...(short ? [{ label: 'The rest is mine', value: 'mine' }] : []),
          { label: 'Equally', value: 'equally' },
        ],
        typed: false,
      };
    }
    case 'description':
      return { ...one, text: `What was ${amount} for?`, options: [], typed: true };
    case 'category': {
      const same = entries.filter(
        (e) =>
          isOpen(e) &&
          missing(e) === 'category' &&
          (e.kind === 'income') === (entry.kind === 'income') &&
          nameKey(e.description) === nameKey(entry.description),
      );
      return {
        field,
        entryIds: same.map((e) => e.id),
        text: `Which category for ${name}${same.length > 1 ? ` (${same.length} entries)` : ''}?`,
        options: ctx.categories.map((c) => ({ label: c.name, value: c.name })),
        typed: false,
      };
    }
  }
}

/** Entries with the answer filled in, or `null` if the answer can't be understood. */
export function applyAnswer(
  entries: DraftEntry[],
  question: Question,
  answer: string,
  ctx: RuleContext,
): DraftEntry[] | null {
  const read = readAnswer(question, answer, ctx);
  if (!read) return null;
  return entries.map((e) => {
    if (!question.entryIds.includes(e.id)) return e;
    const next = { ...e, ...(typeof read === 'function' ? read(e) : read) };
    // A new name or direction may settle the category too.
    if (!next.category && next.kind && next.description) {
      next.category = findCategory(next.description, '', next.kind, ctx);
    }
    return next;
  });
}

type Patch = Partial<DraftEntry> | ((e: DraftEntry) => Partial<DraftEntry>);

const without = (e: DraftEntry, done: Confirm) => e.confirm.filter((c) => c !== done);

function readAnswer(question: Question, answer: string, ctx: RuleContext): Patch | null {
  const text = tidy(answer);
  if (!text) return null;
  switch (question.field) {
    case 'amount': {
      const { amount } = takeAmount(numbersToDigits(text));
      return amount ? { amount, amountOptions: [] } : null;
    }
    case 'unusual': {
      const { amount } = takeAmount(numbersToDigits(text));
      if (amount) return (e) => ({ amount, amountOptions: [], confirm: without(e, 'amount') });
      return yesOrNo(text) === true ? (e) => ({ confirm: without(e, 'amount') }) : null;
    }
    case 'transfer': {
      const moved = yesOrNo(text);
      if (moved === null) return null;
      return (e) => ({ confirm: without(e, 'transfer'), selected: !moved });
    }
    case 'split': {
      const isSplit = words('split|share').test(text) || yesOrNo(text);
      if (isSplit === null) return null;
      return (e) => ({
        confirm: without(e, 'split'),
        ...(isSplit && yesOrNo(text) !== false ? { kind: 'split' } : { groupId: null, sharing: null, paidBy: null }),
      });
    }
    case 'date': {
      const { date } = takeDate(numbersToDigits(text), ctx.today);
      return date ? (e) => ({ date, confirm: without(e, 'date') }) : null;
    }
    case 'shares': {
      if (words('equal(?:ly)?|even(?:ly)?|barabar').test(text)) {
        return (e) => ({ sharing: e.sharing && { ...e.sharing, shares: [] } });
      }
      if (sharesMine.test(text)) return giveMeTheRest;
      return null;
    }
    case 'kind': {
      const kind = chosen(question, text) ?? spokenKind(text);
      return kind ? { kind: kind as EntryKind } : null;
    }
    case 'group': {
      const groupId = chosen(question, text);
      return groupId ? { groupId } : null;
    }
    case 'description': {
      const said = tidy(text.replace(words('^(?:it\\s+was\\s+)?(?:for\\s+)?', 'iu'), '').replace(/[.;]+$/, ''));
      return /\p{L}/u.test(said) ? { description: (said.charAt(0).toUpperCase() + said.slice(1)).slice(0, 200) } : null;
    }
    case 'category': {
      // "food", "put it in food", or a word the rules know: "groceries".
      const category = chosen(question, text) ?? findCategory(text, '', null, ctx);
      return category ? { category } : null;
    }
  }
}

export function yesOrNo(text: string): boolean | null {
  if (words("no|nope|nahi|nahin|नहीं|don'?t|not").test(text)) return false;
  return words('yes|yeah|yep|yup|right|correct|sure|ok|okay|haan?|ji|sahi|हाँ|हां|सही').test(text) ? true : null;
}

const sharesMine = words('mine|me|my|mera|मेरा');

function giveMeTheRest(e: DraftEntry): Partial<DraftEntry> {
  if (!e.sharing) return {};
  // Without a fixed share of their own, the user gets whatever is left.
  return { sharing: { ...e.sharing, shares: e.sharing.shares.filter((s) => s.who !== 'me') } };
}

/** The option that was tapped, or named in a spoken answer. */
function chosen({ options }: Question, text: string): string | null {
  const tapped = options.find((o) => o.value === text);
  if (tapped) return tapped.value;
  const said = nameKey(text);
  const named = options.filter((o) => nameKey(o.label) && words(escapeRegex(nameKey(o.label))).test(said));
  const longest = named.sort((a, b) => b.label.length - a.label.length)[0];
  return longest?.value ?? null;
}

const spokenKind = (text: string) =>
  words('out|spent|paid|gave|expense|kharch\\p{L}*').test(text)
    ? 'expense'
    : words('in|got|received|income|mil[aie]').test(text)
      ? 'income'
      : null;
