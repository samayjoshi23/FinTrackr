import { DraftEntry, RuleContext, SaidShare, Sharing } from '../models';
import { escapeRegex, nameKey, words } from './words';

/** Who shares a split: "with Riya", "except Amit", "Riya 300 and me 200", "Amit paid". */

const ME = 'me|myself|i|mine|my\\s+share|mera|main|mujhe|मैं|मेरा|मुझे';
const AND = '(?:\\s*,\\s*(?:(?:and|aur|और)\\s+)?|\\s+(?:and|aur|और)\\s+|\\s*&\\s*)';

interface People {
  /** Member ids for a name as said ("riya" may fit several people). */
  ids: (said: string) => string[];
  /** Regex source for any known name, or `null` when there are no other members. */
  names: string | null;
}

export function people(ctx: RuleContext): People {
  const byName = new Map<string, Set<string>>();
  for (const g of ctx.groups) {
    for (const m of g.members ?? []) {
      if (m.id === ctx.me) continue;
      const full = nameKey(m.name);
      for (const key of new Set([full, full.split(' ')[0]])) {
        if (key.length < 2) continue;
        byName.set(key, (byName.get(key) ?? new Set()).add(m.id));
      }
    }
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  return {
    ids: (said) => [...(byName.get(nameKey(said)) ?? [])],
    names: names.length ? names.map((n) => escapeRegex(n).replace(/ /g, '\\s+')).join('|') : null,
  };
}

/** "Riya, Amit and Sam" must stay together when the sentence is cut into entries. */
export function joinNames(text: string, ctx: RuleContext): string {
  const { names } = people(ctx);
  if (!names) return text;
  const one = `(?:${names}|${ME})`;
  return text.replace(words(`${one}(?:${AND}${one})+`, 'giu'), (list) =>
    list.replace(/\s*,\s*(?:(?:and|aur|और)\s+)?|\s+(?:and|aur|और)\s+|\s*&\s*/giu, ' & '),
  );
}

/** Takes the exact shares out of a split, so they aren't read as separate entries. */
export function takeShares(
  text: string,
  ctx: RuleContext,
  isSplitWord: RegExp,
  slot: (shares: SaidShare[]) => string,
): string {
  const { names, ids } = people(ctx);
  if (!names) return text;
  const who = `(?:${names}|${ME})`;
  const number = '(?:rs\\s+)?\\d+(?:\\.\\d+)?(?:\\s+rs)?(?:\\s*(?:%|percent))?';
  const nameFirst = `${who}(?:\\s+(?:share|part|ka|ke|hissa))?(?:\\s+(?:is|owes?|pays?|gets?|will\\s+pay))?\\s*[:=-]?\\s*${number}`;
  const numberFirst = `${number}\\s+(?:for|from|by|to)\\s+${who}`;
  const one = `(?:${nameFirst}|${numberFirst})`;
  const list = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}])(?<!(?:paid|gave|sent|to|from|lent)\\s)${one}(?:(?:\\s*[,;&]\\s*|\\s+)(?:(?:and|aur|और)\\s+)?${one})*(?=\\s*(?:$|[,;.।]|(?:and|aur|और|then|rest|remaining|baaki|baki|बाकी)(?![\\p{L}])))`,
    'giu',
  );
  return text.replace(list, (found, ...args) => {
    const before = text.slice(0, args.at(-2) as number);
    const split = [...before.matchAll(new RegExp(isSplitWord.source, 'giu'))].at(-1);
    if (!split) return found;
    const shares: SaidShare[] = [...found.matchAll(new RegExp(one, 'giu'))].map(([s]) => {
      const said = s.match(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${who}(?![\\p{L}\\p{M}])`, 'iu'))![0];
      const known = ids(said);
      return {
        who: known.length ? known : 'me',
        value: Number(s.match(/\d+(?:\.\d+)?/)![0]),
        percent: /%|percent/i.test(s),
      };
    });
    // The total may come before the word "split" too: "900 dinner split in Home, Riya 300".
    const clause = before.slice(Math.max(before.lastIndexOf(';'), before.slice(0, split.index).lastIndexOf(',')) + 1);
    if (/\d/.test(clause)) return ` ${slot(shares)} `;
    // "split with Riya 500": one number without a total is the total.
    if (shares.length < 2 || shares.some((s) => s.percent)) return found;
    return ` ${slot(shares)} rs ${shares.reduce((sum, s) => sum + s.value, 0)} `;
  });
}

export interface PeopleResult {
  sharing: Partial<Sharing>;
  paidBy: string[] | null;
  blocked: string | null;
  rest: string;
}

/** Everybody named in one split. The names are taken out of the text. */
export function takePeople(text: string, ctx: RuleContext): PeopleResult {
  const { names, ids } = people(ctx);
  const known = names ?? '(?!)';
  const someone = `(?:${known}|${ME})`;
  const listOf = `(${someone}(?:${AND}${someone})*)`;
  const idsIn = (list: string) =>
    [...list.matchAll(words(known, 'giu'))].map(([n]) => ids(n)).filter((i) => i.length);
  let rest = text;
  let paidBy: string[] | null = null;
  const unknown = (name: string) => `I couldn't find ${name.charAt(0).toUpperCase() + name.slice(1)} in your groups.`;
  let blocked: string | null = null;

  const payer =
    rest.match(words(`(${known})\\s+(?:has\\s+|had\\s+)?(?:paid|spent|gave|ne\\s+(?:diy[ae]|pay\\s+kiy[ae]|kharch\\s+kiy[ae]))`)) ??
    rest.match(words(`paid\\s+by\\s+(${known})`)) ??
    rest.match(words(`(${known})\\s+(?:ne|ने)`));
  if (payer) {
    paidBy = ids(payer[1]);
    rest = rest.replace(payer[0], ' ');
  } else {
    const other = rest.match(/^\s*(\p{L}{2,})\s+(?:has\s+|had\s+)?paid\s/iu) ?? rest.match(words('paid\\s+by\\s+(\\p{L}{2,})'));
    if (other && !words(`${ME}|we|have|had|just|had|and|already|also|then|upi|card|cash|bank`).test(other[1])) {
      blocked = unknown(other[1]);
    }
  }

  const sharing: Partial<Sharing> = {};
  const except = rest.match(words(`(?:except|excluding|without|but\\s+not|not\\s+including)\\s+(?:for\\s+)?${listOf}`));
  if (except) {
    sharing.except = idsIn(except[1]);
    rest = rest.replace(except[0], ' ');
  } else {
    const other = rest.match(words('(?:except|excluding|but\\s+not)\\s+(?:for\\s+)?(\\p{L}+)'));
    if (other) blocked ??= unknown(other[1]);
  }
  const withThem =
    rest.match(words(`(?:only\\s+|just\\s+)?(?:with|between|among|amongst)\\s+(?:only\\s+|just\\s+)?${listOf}(?:\\s+only)?`)) ??
    rest.match(words(`(?:only|just)\\s+${listOf}`)) ??
    rest.match(words(`(${someone}(?:${AND}${someone})+)(?=\\s+(?:had|have|went|ate|shared|split|took|bought|were))`)) ??
    rest.match(words(`${listOf}\\s+(?:ke|के)\\s+(?:saath|sath|beech|साथ|बीच)`));
  if (withThem) {
    const list = idsIn(withThem[1]);
    if (list.length) sharing.people = list;
    rest = rest.replace(withThem[0], ' ');
  }
  return { sharing, paidBy, blocked, rest };
}

/** Groups in which everybody named can be found, without mixing up two people. */
export function fittingGroups(
  entry: Pick<DraftEntry, 'sharing' | 'paidBy'>,
  ctx: RuleContext,
): RuleContext['groups'] {
  const { sharing, paidBy } = entry;
  const needed = [
    ...(sharing?.people ?? []),
    ...(sharing?.except ?? []),
    ...(sharing?.shares ?? []).flatMap((s) => (s.who === 'me' ? [] : [s.who])),
    ...(paidBy ? [paidBy] : []),
  ];
  return ctx.groups.filter((g) => needed.every((n) => (g.members ?? []).filter((m) => n.includes(m.id)).length === 1));
}
