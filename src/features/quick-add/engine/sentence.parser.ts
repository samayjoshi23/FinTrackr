import { DraftEntry, newDraft, RuleContext, SaidShare } from '../models';
import { amountPositions, takeAmount } from '../rules/amount.rule';
import { workOutSums } from '../rules/arithmetic.rule';
import { findCategory, usedBefore } from '../rules/category.rule';
import { takeDate } from '../rules/date.rule';
import { describe, nameLeft } from '../rules/description.rule';
import { findMaybeSplit, SPLIT_WORD, takeGroup } from '../rules/group.rule';
import { findKind } from '../rules/kind.rule';
import { takeLoan } from '../rules/loan.rule';
import { numbersToDigits } from '../rules/number.rule';
import { DEFAULT_PAYMENT, takePayment } from '../rules/payment.rule';
import { fittingGroups, joinNames, takeShares } from '../rules/people.rule';
import { isNotYet, takeRepeats, takeVagueDate } from '../rules/timing.rule';
import { takeTransfer } from '../rules/transfer.rule';
import { isUnusual } from '../rules/unusual.rule';
import { words } from '../rules/words';

/** Spoken or typed text to entries. Each rule takes its part out of the sentence. */

const JOINER = words('(?:and\\s+)?after\\s+(?:that|this)|and\\s+then|and\\s+also|uske\\s+baad|उसके\\s+बाद|and|then|also|plus|aur|phir|और|फिर|तथा', 'giu');

/** Cut where a new entry starts. Every entry has its own amount, so "bread and butter 100" is one. */
export function splitEntries(text: string): string[] {
  const pieces: { text: string; joinedBefore: boolean }[] = [];
  for (const part of text.split(/[,;।\n]+/)) {
    part.split(JOINER).forEach((t, i) => {
      if (t.trim()) pieces.push({ text: t.trim(), joinedBefore: i > 0 });
    });
  }

  const hasAmount = (s: string) => amountPositions(s).length > 0;
  const out: string[] = [];
  let carry = '';
  pieces.forEach((p, i) => {
    const text = carry ? `${carry} and ${p.text}` : p.text;
    if (hasAmount(p.text)) {
      out.push(text);
      carry = '';
      return;
    }
    const nextJoined = pieces[i + 1]?.joinedBefore ?? false;
    const goesForward = pieces.slice(i + 1).some((n) => hasAmount(n.text)) && (nextJoined || !out.length);
    // "dinner 900 and bought milk": bought for an amount of its own, which is asked for.
    if (!carry && !goesForward && BOUGHT.test(p.text) && hasThing(out.at(-1)?.replace(/\d+/g, '') ?? '')) {
      out.push(p.text);
      return;
    }
    if (carry || (goesForward && !p.joinedBefore) || !out.length) carry = text;
    else out[out.length - 1] += `${p.joinedBefore ? ' and' : ' ;'} ${p.text}`;
  });
  if (carry) {
    if (out.length) out[out.length - 1] += ` and ${carry}`;
    else out.push(carry);
  }
  return out.flatMap(cutBetweenAmounts);
}

const NOT_A_THING = words(
  'rs|for|worth|the|and|rupees?|paid|spent|cost|costs|got|total|का|की|के|को|में|पर|से|ने|है|दिया|दिए|रुपये|रुपए|रूपये',
  'giu',
);
const hasThing = (s: string) =>
  /\p{L}{3}|\p{Script=Devanagari}{2}/u.test(takePayment(s).rest.replace(NOT_A_THING, ''));
const BOUGHT = /^(?:(?:i|we)\s+)?(?:bought|ordered|purchased)\s+\p{L}/iu;
/** How the entry before was paid: "lunch 200 by card | petrol 300". */
const PAID_WITH = words(
  '(?:(?:by|via|with|in|using|through)\\s+)?(?:my\\s+)?(?:(?:credit|debit)\\s+)?(?:card|cash|upi|g\\s?pay|google\\s?pay|phone\\s?pe|paytm|कार्ड|कैश|नकद)(?:\\s+(?:se|से))?',
);
/** A new sentence: "200 on cab | today I paid 150 for breakfast". */
const NEW_START = words('(?:i|we|maine|मैंने)\\s+(?:also\\s+|then\\s+)?(?:paid|spent|bought|got|received|gave|ordered)|(?:paid|spent|bought|received)');

/** Speech has no commas: "lunch 200 petrol 300" and "200 for lunch 300 for petrol". */
function cutBetweenAmounts(text: string): string[] {
  const at = amountPositions(text);
  if (at.length < 2) return [text];
  const gaps = at.slice(1).map((a, i) => text.slice(at[i].end, a.start));
  if (!gaps.every(hasThing)) return [text];

  const thingsAfter = hasThing(text.slice(at[at.length - 1].end));
  const thingsBefore = hasThing(text.slice(0, at[0].start));
  if (thingsAfter && !thingsBefore) {
    const cuts = gaps.map((gap, i) => {
      const start = gap.search(new RegExp(`(?:${DATE_SLOT}.\\s*)?${NEW_START.source}`, 'iu'));
      return start > 0 ? at[i].end + start : at[i + 1].start;
    });
    return at.map((_, i) => text.slice(i ? cuts[i - 1] : 0, cuts[i] ?? text.length).trim());
  }
  if (thingsBefore && !thingsAfter) {
    const cuts = gaps.map((gap, i) => {
      const paid = gap.match(new RegExp(`^\\s*${PAID_WITH.source}`, 'iu'));
      return at[i].end + (paid?.[0].length ?? 0);
    });
    return at.map((_, i) => text.slice(i ? cuts[i - 1] : 0, cuts[i] ?? text.length).trim());
  }
  return [text];
}

/** Marks left in the text while it is cut into entries; none of them is a letter or a digit. */
const DATE_SLOT = '\uE000';
const SHARES_SLOT = '\uE001';
const REPEATS = '\uE002';
const slot = (mark: string, i: number) => `${mark}${String.fromCharCode(0xe100 + i)}`;

export function parseSentence(input: string, ctx: RuleContext): DraftEntry[] {
  const shares: SaidShare[][] = [];
  let text = joinNames(workOutSums(numbersToDigits(input)), ctx);
  text = takeShares(text, ctx, SPLIT_WORD, (said) => slot(SHARES_SLOT, shares.push(said) - 1));
  for (let i = 0; i < 20; i++) {
    const repeats = takeRepeats(text, ` ${REPEATS} `);
    if (!repeats.found) break;
    text = repeats.rest;
  }

  const entries: DraftEntry[] = [];
  let lastDate: string | null = null;
  let lastKind: string | null = null;
  for (const chunk of takeDatesApart(text, ctx.today)) {
    const said = [...chunk.text.matchAll(new RegExp(`${SHARES_SLOT}(.)`, 'g'))].flatMap(
      (m) => shares[m[1].charCodeAt(0) - 0xe100] ?? [],
    );
    const clean = chunk.text.replace(new RegExp(`${SHARES_SLOT}.|${REPEATS}`, 'g'), ' ').replace(/\s+/g, ' ').trim();
    const entry = readEntry(clean, said, lastKind, ctx);
    if (chunk.date) {
      lastDate = chunk.date;
      entry.confirm = entry.confirm.filter((c) => c !== 'date');
    }
    entry.date = lastDate ?? ctx.today;
    if (chunk.text.includes(REPEATS)) entry.check = 'Added once. Use Recurring if it should repeat.';
    lastKind = entry.kind;
    entries.push(entry);
  }

  // "split 900 dinner and 300 cab in Goa group": the group was only said once.
  const named = entries.filter((e) => e.kind === 'split' && e.groupId);
  if (named.length === 1) {
    for (const e of entries) {
      if (e.kind === 'split' && !e.groupId && fittingGroups(e, ctx).some((g) => g.id === named[0].groupId)) {
        e.groupId = named[0].groupId;
      }
    }
  }
  return entries.filter((e) => e.amount !== null || e.amountOptions.length || e.description);
}

/** One entry, its date aside. */
function readEntry(text: string, shares: SaidShare[], lastKind: string | null, ctx: RuleContext): DraftEntry {
  const vague = takeVagueDate(text);
  const entry = newDraft('speech', ctx.today, { confirm: vague.found ? ['date'] : [] });
  if (isNotYet(text)) entry.blocked = 'Quick add is for payments that have already happened.';

  if (/^(?:please\s+)?(?:delete|remove|clear|erase)\s/i.test(text)) {
    entry.blocked = 'Quick add only adds. Delete from the Transactions page.';
  }

  const loan = SPLIT_WORD.test(vague.rest) ? null : takeLoan(vague.rest);
  const transfer = loan ? null : takeTransfer(vague.rest);
  const paid = takePayment(transfer?.rest ?? loan?.rest ?? vague.rest);
  const group = loan || transfer ? null : takeGroup(paid.rest, ctx, shares);
  const maybeSplit = group && !group.isSplit && findKind(text) !== 'income' ? findMaybeSplit(paid.rest, ctx) : null;
  const money = takeAmount(maybeSplit?.rest ?? group?.rest ?? paid.rest);
  entry.amount = money.amount;
  entry.amountOptions = money.options;
  entry.payment = paid.payment ?? DEFAULT_PAYMENT;

  if (loan) {
    entry.kind = loan.kind;
    const who = nameLeft(money.rest);
    entry.description = who ? `${loan.label} ${who}`.trim() : '';
    entry.category = loan.kind ? usedBefore(entry.description, loan.kind === 'income', ctx) : '';
    if (loan.kind === 'income') entry.category ||= findCategory('', '', 'income', ctx);
    entry.check = "FinTrackr doesn't track loans, so this only records the money moving.";
    if (loan.onlyOwed) entry.blocked ??= 'No money has moved yet. Add it once it is paid.';
    return entry;
  }

  if (transfer) {
    entry.kind = 'expense';
    entry.description = transfer.description;
    entry.payment = paid.payment ?? transfer.payment ?? DEFAULT_PAYMENT;
    entry.category = usedBefore(entry.description, false, ctx);
    entry.confirm.unshift('transfer');
    return entry;
  }

  let kind = findKind(text);
  if (!kind) kind = lastKind === 'income' && /(?:^|\s)from\s/i.test(text) ? 'income' : 'expense';
  entry.kind = group!.isSplit ? 'split' : kind;
  entry.description = describe(money.rest, entry.kind);
  entry.category = findCategory(entry.description, money.rest, entry.kind, ctx);
  if (group!.isSplit) {
    entry.groupId = group!.groupId;
    entry.paidBy = group!.paidBy;
    entry.sharing = { people: null, except: [], shares: [], restEqually: false, ...group!.sharing };
    entry.blocked ??= group!.blocked;
  }
  if (maybeSplit) {
    entry.groupId = maybeSplit.groupId;
    entry.paidBy = maybeSplit.paidBy;
    entry.sharing = { people: null, except: [], shares: [], restEqually: false, ...maybeSplit.sharing };
    entry.confirm.unshift('split');
  }
  if (kind !== 'income' && isUnusual(entry.amount, entry.category, ctx)) entry.confirm.unshift('amount');
  return entry;
}

/** Dates hold numbers too ("5 January"), so they go before the sentence is cut at its amounts. */
function takeDatesApart(text: string, today: string): { text: string; date: string | null }[] {
  const dates: string[] = [];
  let rest = text;
  for (let i = 0; i < 50; i++) {
    const found = takeDate(rest, today);
    if (!found.date) break;
    // Find where the date was by comparing both texts.
    let at = 0;
    while (at < rest.length && rest[at] === found.rest[at]) at++;
    dates.push(found.date);
    rest = `${found.rest.slice(0, at)} ${slot(DATE_SLOT, dates.length - 1)} ${found.rest.slice(at)}`;
  }
  const mark = new RegExp(`${DATE_SLOT}([\uE100-\uE1FF])`, 'g');
  return splitEntries(rest).map((chunk) => {
    const first = [...chunk.matchAll(mark)][0];
    return {
      text: chunk.replace(mark, ' ').replace(/\s+/g, ' ').trim(),
      date: first ? dates[first[1].charCodeAt(0) - 0xe100] : null,
    };
  });
}
