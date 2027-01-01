import { RuleContext, Sharing } from '../models';
import { fittingGroups, takePeople } from './people.rule';
import { escapeRegex, nameKey, words } from './words';

/** Group splits: "split 500 in my home group with everyone", "split 300 cab with Riya". */

const SPLIT = 'split(?:ting)?|divided?|baa?nt(?:o|\\s+do|\\s+lo)?|baa?t\\s+do|बाँट(?:ो|\\s+दो)?|बांट(?:ो|\\s+दो)?';
const REST = '(?:rest|remaining|baaki|baki|बाकी)';
const GROUP = 'groups?|ग्रुप';
const EVERYONE =
  '(?:(?:equally|evenly)\\s+)?(?:(?:with|among|amongst|between|for)\\s+)?(?:all\\s+(?:of\\s+us|members|the\\s+members)|everyone|everybody|all|sab(?:ke|ko|mein)?(?:\\s+(?:saath|beech))?|सब(?:के|को|में)?(?:\\s+(?:साथ|बीच))?)(?:\\s+(?:equally|evenly))?|equally|evenly|barabar';
/** Hindi words people use for groups they named in English. */
const ALIASES: Record<string, string> = { home: 'ghar(?:\\s+wal[ae])?|घर(?:\\s+वाल[ाे])?', office: 'daftar|दफ़?्तर', friends: 'dost(?:on)?|दोस्त(?:ों)?' };

export const SPLIT_WORD = words(SPLIT);

export interface GroupResult {
  isSplit: boolean;
  groupId: string | null;
  sharing: Partial<Sharing>;
  paidBy: string[] | null;
  blocked: string | null;
  rest: string;
}

const NOT_A_SPLIT = { isSplit: false, groupId: null, sharing: {}, paidBy: null, blocked: null };

/** `shares`: exact shares already taken out of this text. */
export function takeGroup(text: string, ctx: RuleContext, shares: Sharing['shares'] = []): GroupResult {
  const saysSplit = SPLIT_WORD.test(text);
  const saysGroup = words(GROUP).test(text);
  if (!saysSplit && !saysGroup) return { ...NOT_A_SPLIT, rest: text };
  if (ctx.groups.length === 0) {
    return { ...NOT_A_SPLIT, isSplit: true, blocked: "You don't have any groups to split with yet.", rest: text };
  }

  // Longest name first, so "Goa trip 2" wins over "Goa trip".
  const byLength = [...ctx.groups].sort((a, b) => b.name.length - a.name.length);
  const hits = byLength
    .map((g) => {
      const key = nameKey(g.name).replace(words(GROUP, 'giu'), '').trim();
      if (!key) return null;
      const parts = [escapeRegex(key).replace(/ /g, '\\s+')];
      if (ALIASES[key]) parts.push(ALIASES[key]);
      const re = words(
        `(?:(?:in|into|to|for|with|on)\\s+)?(?:(?:my|our|the)\\s+)?(?:${parts.join('|')})(?:\\s+(?:${GROUP}))?(?:\\s+(?:me|mein|में)(?![\\p{L}\\p{M}]))?`,
      );
      return re.test(text) ? { id: g.id, key, re } : null;
    })
    .filter((h) => h !== null);
  const best = hits.filter((h) => !hits.some((o) => o !== h && o.key !== h.key && o.key.includes(h.key)));
  const hit = best.length === 1 ? best[0] : null;

  let rest = text;
  if (hit) rest = rest.replace(hit.re, ' ');
  rest = rest.replace(words(EVERYONE, 'giu'), ' ').replace(words(SPLIT, 'giu'), ' ');

  const restEqually = words(`${REST}\\s+(?:is\\s+)?(?:split\\s+)?(?:equally|evenly|everyone|others)`).test(text);
  rest = rest.replace(words(`(?:the\\s+)?${REST}(?:\\s+(?:is|for|to|by|me|mine|i|others|mera|main))*`, 'giu'), ' ');
  const named = takePeople(rest, ctx);
  rest = named.rest;
  const sharing: Partial<Sharing> = { ...named.sharing, shares, restEqually };

  let blocked = named.blocked;
  const stranger = rest.match(words('(?:with|between|among)\\s+(?:my\\s+)?(?!rs\\s)(\\p{L}{2,})'));
  if (!blocked && words('unequal(?:ly)?|percent').test(rest) && !shares.length) {
    blocked = 'Say each share, for example "split 900 dinner in Home, Riya 300 and me 600".';
  } else if (!blocked && saysSplit && stranger && !words(GROUP).test(stranger[0])) {
    blocked = `I couldn't find ${stranger[1].charAt(0).toUpperCase() + stranger[1].slice(1)} in your groups.`;
  }

  const fitting = fittingGroups({ sharing: { people: null, except: [], ...sharing } as Sharing, paidBy: named.paidBy }, ctx);
  let groupId = hit?.id ?? null;
  if (!blocked && groupId && !fitting.some((g) => g.id === groupId)) {
    blocked = `I couldn't tell who you mean in ${ctx.groups.find((g) => g.id === groupId)?.name}. Try the full name.`;
  } else if (!blocked && !groupId && !fitting.length) {
    blocked = 'No group has all the people you named.';
  }
  // Only one group is possible. Several names that were close don't count as one.
  if (!groupId && best.length === 0 && fitting.length === 1) groupId = fitting[0].id;
  rest = rest.replace(words(`(?:(?:in|into|to|for|with)\\s+)?(?:(?:my|our|the|a)\\s+)?(?:\\p{L}+\\s+)?(?:${GROUP})`, 'giu'), ' ');
  return { isSplit: true, groupId, sharing, paidBy: named.paidBy, blocked, rest };
}

/** "snacks 300 to Goa trip", "500 for me and Riya", "Riya paid 600 for snacks": perhaps a split, so the user is asked. */
export function findMaybeSplit(text: string, ctx: RuleContext): Pick<GroupResult, 'groupId' | 'sharing' | 'paidBy' | 'rest'> | null {
  const named = ctx.groups.filter((g) => {
    const key = nameKey(g.name);
    if (!key) return false;
    const name = escapeRegex(key).replace(/ /g, '\\s+');
    // A single word like "Home" needs more than "for home".
    const lead = key.includes(' ') ? '(?:in|into|to|for|on)' : '(?:add|put)\\s.*\\s(?:in|into|to)';
    return words(`${lead}\\s+(?:my\\s+|our\\s+|the\\s+)?${name}`).test(text);
  });
  const both = text.match(words('for\\s+(?:both\\s+)?(?:me|us)\\s*(?:&|and|aur)\\s*(\\p{L}{2,})'));
  const somebodyPaid = !!takePeople(text, ctx).paidBy;
  if (named.length !== 1 && !both && !somebodyPaid) return null;
  const result = takeGroup(`split ${both ? text.replace(words('for(?=\\s+(?:both\\s+)?(?:me|us)\\s*(?:&|and|aur))'), 'with') : text}`, ctx);
  if (result.blocked || (both && !result.sharing.people)) return null;
  return { groupId: result.groupId, sharing: result.sharing, paidBy: result.paidBy, rest: result.rest };
}
