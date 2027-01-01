import { AMOUNT_MARK } from './amount.rule';
import { tidy, words } from './words';

/** What is left once the amount, date, payment and group are taken out. */

const PHRASES = words(
  '(?:please\\s+)?(?:add|put|record|save|note)\\s+(?:it|this|that)(?:\\s+(?:in|to|as|under)\\s+(?:an?\\s+|my\\s+)?(?:expenses?|income))?' +
    '|(?:in|to|as|under)\\s+(?:an?\\s+|my\\s+)?(?:expenses?|income)' +
    '|(?:an?\\s+)?expense\\s+(?:of|for)|ended\\s+up|worth(?:\\s+of)?',
  'giu',
);
const FILLER = words(
  'i|we|have|had|has|just|was|were|am|so|please|hey|okay|ok|um|uh|also|then|add|added|record|save|enter|note|' +
    'paid|pay|paying|spent|spend|spending|bought|buy|purchased?|ordered|got|received|recieved|earned|gave|sent|transferred|credited|lost|sold|won|booked|invested|' +
    'around|about|approximately|roughly|total|cost|costs|costing|amount|' +
    'maine|main|ne|hai|hain|tha|the|thi|ka|ki|ke|ko|liya|liye|li|le|diya|diye|di|kiya|kiye|kharida|kharidi|khareeda|kharcha?|hua|hue|mila|mile|mili|bheje|bheja|aaya|aaye|aayi|gaya|gaye|gayi|lage|laga|lagi|dalwaya|dalwayi|bharwaya|karo|kar|do|' +
    'मैंने|ने|है|हैं|था|थे|थी|का|की|के|को|लिया|लिए|लिये|ली|दिया|दिए|दिये|दी|किया|किए|खरीदा|खरीदी|खर्चा?|हुआ|हुए|मिला|मिले|मिली|भेजे|भेजा|आया|आए|आयी|आई|गया|गए|गई|लगे|लगा|डलवाया|भरवाया|करो|कर|दो',
  'giu',
);
const EDGE_WORDS = '(?:for|on|of|at|in|to|by|with|from|and|a|an|the|my|our|some|me|is|it|se|mein|pe|से|में|पर|और|aur)';

function clean(s: string): string {
  let out = tidy(
    s
      .replaceAll(AMOUNT_MARK, ' ')
      .replace(/[;,|]+/g, ' ')
      .replace(PHRASES, ' ')
      .replace(FILLER, ' '),
  );
  const start = new RegExp(`^${EDGE_WORDS}(?:\\s+|$)`, 'iu');
  const end = new RegExp(`(?:^|\\s+)${EDGE_WORDS}$`, 'iu');
  for (let before = ''; before !== out; ) {
    before = out;
    out = out.replace(start, '').replace(end, '').trim();
  }
  out = out.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N})]+$/gu, '');
  return /\p{L}{2}/u.test(out) || /\p{L}\p{M}/u.test(out) ? out : '';
}

/** Everything that is left, wherever the amount was. */
export const nameLeft = (text: string) => capital(clean(text)).slice(0, 150);

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function describe(said: string, kind: 'expense' | 'income' | 'split'): string {
  // "jeans for 2500 on amazon"
  const text = said.replace(new RegExp(`\\s(?:for|of|at|worth)\\s*${AMOUNT_MARK}`, 'iu'), ` ${AMOUNT_MARK}`);
  if (kind === 'income') {
    const giver =
      text.match(/(?:^|\s)from\s+(.+)$/iu)?.[1] ??
      text.match(/^(.*?)\s(?:gave|sent|paid|transferred|returned)\s+(?:it\s+)?(?:to\s+)?me(?:\s|$)/iu)?.[1] ??
      text.match(new RegExp(`^(.*?)\\s(?:gave|sent|transferred)\\s+${AMOUNT_MARK}`, 'iu'))?.[1] ??
      text.match(/^(.*?)\s(?:ne|ने)\s/iu)?.[1];
    const name = giver && clean(giver);
    if (name) return `From ${name}`;
  }
  // "200 for lunch", "500 ki sabzi": the thing comes straight after the amount.
  // "jeans for 2500 on amazon" has it before, and "on" only adds the place.
  const before = clean(text.split(AMOUNT_MARK)[0]);
  const after = text.match(
    new RegExp(`${AMOUNT_MARK}\\s*(?:for|${before ? '' : 'on|'}towards|ka|ki|ke|का|की|के)\\s+(.+)$`, 'iu'),
  )?.[1];
  const thing = after && clean(after);
  // "train ticket 1200 for 3 people" is about the ticket.
  const isCount = !!thing && !!before && /^\d+\s+(?:people|persons?|of\s+us|days?|nights?|months?|years?|log)(?!\p{L})/iu.test(thing);
  const result = (!isCount && thing) || clean(text);
  return result ? capital(result).slice(0, 200) : '';
}
