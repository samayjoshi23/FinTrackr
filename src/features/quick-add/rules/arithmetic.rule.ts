/** Small sums and slips of the tongue, worked out before amounts are looked for. Expects digits. */

const NUMBER = '(\\d+(?:\\.\\d+)?)';
/** Small counts are left as words by the number rule. */
const COUNTS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  do: 2, teen: 3, chaar: 4, char: 4, paanch: 5, दो: 2, तीन: 3, चार: 4, पाँच: 5, पांच: 5,
};
const COUNT = `(\\d+(?:\\.\\d+)?|${Object.keys(COUNTS).join('|')})`;
const count = (said: string) => COUNTS[said.toLowerCase()] ?? Number(said);
const RS = '(?:\\s*(?:rs|inr|rupees?|rupaye|रुपये|रुपए))?';
const PRE = '(?:(?:rs|inr)\\s+)?';
const EACH = '(?:each|a\\s+piece|apiece|per\\s+(?:piece|person|head|plate|ticket|kg|kilo|lit(?:er|re)|one)|ek\\s+ka|har\\s+ek)(?![\\p{L}])';
const GAP = '(?<![\\p{L}\\p{N}.])';

const round = (n: number) => String(Math.round(n * 100) / 100);
const re = (source: string) => new RegExp(GAP + source, 'giu');

export function workOutSums(text: string): string {
  return (
    text
      // "500, no, 600" and "500 sorry 600": the last one counts.
      .replace(
        re(
          `${PRE}${NUMBER}${RS}[\\s,]+(?:(?:oh\\s+)?no(?:\\s+(?:no|wait|sorry))?|sorry|i\\s+mean|i\\s+meant|actually|rather|make\\s+(?:it|that)|nahi|nahin|नहीं)[\\s,]+(?:(?:it\\s+was|it's|its|make\\s+it|i\\s+mean)\\s+)?${PRE}${NUMBER}`,
        ),
        (_, _wrong, right) => right,
      )
      // "2 coffees at 120 each", "3 kg rice 60 rupees per kg"
      .replace(
        re(`${COUNT}\\s+((?:\\p{L}+\\s+){1,4}?)(?:(?:at|for|of|@)\\s+)?${PRE}${NUMBER}${RS}\\s+${EACH}`),
        (_, n, what, price) => `${count(n)} ${what}rs ${round(count(n) * price)}`,
      )
      // "120 each for 2 coffees"
      .replace(
        re(`${PRE}${NUMBER}${RS}\\s+${EACH}\\s+(?:for\\s+)?${COUNT}\\s+`),
        (_, price, n) => `rs ${round(count(n) * price)} for ${count(n)} `,
      )
      .replace(re(`${NUMBER}\\s*(?:x|×|\\*|into|times)\\s*${PRE}${NUMBER}(?![\\p{L}\\p{N}.])`), (_, a, b) => round(a * b))
      .replace(re(`${NUMBER}${RS}\\s+(?:minus|less)\\s+${PRE}${NUMBER}(?![\\p{L}\\p{N}.])(?:\\s+discount)?`), (all, a, b) =>
        Number(a) > Number(b) ? round(a - b) : all,
      )
  );
}
