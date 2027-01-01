import { words } from './words';

/** Time words that aren't a date: not paid yet, repeating, or too vague. */

const NOT_YET = words(
  "tomorrow(?:'s)?|next\\s+(?:week|month|year)|(?:will|going\\s+to|have\\s+to|has\\s+to|need\\s+to|want\\s+to|must)\\s+(?:pay|buy|send|give|get|receive)|remind\\s+me|(?:did\\s?n['’]?t|did\\s+not|have\\s?n['’]?t|have\\s+not|never)\\s+(?:pay|paid|buy|bought|spend|spent|get|got|receive|received|give|given)|dena\\s+hai|karna\\s+hai|देना\\s+है|agle\\s+(?:hafte|mahine)|अगले\\s+(?:हफ़?्ते|महीने)",
);
const REPEATS = words(
  '(?:every|each|har|हर)\\s+(?:single\\s+)?(?:day|week|month|year|quarter|din|hafte|mahine|saal|दिन|हफ़?्ते|महीने|साल|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:per|a)\\s+month|repeat(?:s|ing)?|recurring',
);
const VAGUE = words(
  '(?:some\\s*time\\s+)?(?:last|this|past|previous)\\s+(?:week(?:end)?|month)|(?:a\\s+)?(?:few|some|couple\\s+of)\\s+days\\s+(?:ago|back)|the\\s+other\\s+day|recently|(?:pichhl[ae]|pichl[ae]|पिछले)\\s+(?:hafte|mahine|हफ़?्ते|महीने)|(?:kuchh?|कुछ)\\s+(?:din|दिन)\\s+(?:pehle|पहले)',
);

export const isNotYet = (text: string) => NOT_YET.test(text);

/** Takes the phrase out, so it doesn't end up in the name. */
export const takeRepeats = (text: string, leave = ' ') => take(text, REPEATS, leave);
export const takeVagueDate = (text: string) => take(text, VAGUE, ' ');

function take(text: string, re: RegExp, leave: string): { found: boolean; rest: string } {
  const m = text.match(re);
  return { found: !!m, rest: m ? text.replace(m[0], leave) : text };
}
