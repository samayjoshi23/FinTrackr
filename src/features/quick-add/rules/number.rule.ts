import { words } from './words';

/**
 * Turns spoken numbers into digits: "five hundred and fifty", "1.5k", "2 lakh", "dhai sau".
 * Runs first, so every other rule only has to deal with digits.
 */

const ENGLISH: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40,
  fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** Hindi has its own word for every number up to 99. Index = value. */
const HINDI_SCRIPT = (
  'शून्य एक दो तीन चार पांच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस ' +
  'बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस ' +
  'चालीस इकतालीस बयालीस तैंतालीस चौवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ ' +
  'साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी ' +
  'अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे'
).split(' ');

const HINDI_LATIN = (
  'shunya ek do teen chaar paanch chhah saat aath nau das gyarah barah terah chaudah pandrah solah satrah atharah unnis ' +
  'bees ikkis bais teis chaubis pachchis chhabbis sattais atthais untis tees ikattis battis taintis chauntis paintis chhattis saintis adtis untalis ' +
  'chalis iktalis bayalis taintalis chauvalis paintalis chhiyalis saintalis adtalis unchas pachaas ikyavan bavan tirpan chauvan pachpan chhappan sattavan atthavan unsath ' +
  'saath iksath basath tirsath chaunsath painsath chhiyasath sadsath adsath unhattar sattar ikhattar bahattar tihattar chauhattar pachhattar chhihattar satahattar athhattar unasi ' +
  'assi ikyasi bayasi tirasi chaurasi pachasi chhiyasi sattasi atthasi navasi nabbe ikyanve banve tiranve chauranve pachanve chhiyanve sattanve atthanve ninyanve'
).split(' ');

/** Other common spellings. */
const HINDI_MORE: Record<string, number> = {
  पाँच: 5, छः: 6, छे: 6, पन्द्रह: 15, char: 4, panch: 5, paach: 5, chhe: 6, chah: 6, che: 6, aat: 8,
  dus: 10, gyara: 11, bara: 12, pandra: 15, pandhra: 15, bis: 20, pachis: 25, pachees: 25, pacchis: 25,
  tis: 30, chaalis: 40, chalees: 40, pachas: 50, pachhas: 50, sath: 60, pachattar: 75, asi: 80, nabe: 90,
};

const SCALES: Record<string, number> = {
  hundred: 100, hundreds: 100, sau: 100, सौ: 100,
  k: 1000, thousand: 1000, thousands: 1000, hazaar: 1000, hazar: 1000, hajar: 1000, hajaar: 1000, हज़ार: 1000, हजार: 1000,
  lakh: 100_000, lakhs: 100_000, lac: 100_000, lacs: 100_000, लाख: 100_000,
  crore: 10_000_000, crores: 10_000_000, cr: 10_000_000, करोड़: 10_000_000,
};

/** "dhai sau" = 250, "dedh hazaar" = 1500. */
const FRACTIONS: Record<string, number> = { dhai: 2.5, dhaai: 2.5, ढाई: 2.5, dedh: 1.5, डेढ़: 1.5 };
/** "saadhe teen sau" = 350, "sava do sau" = 225, "paune do sau" = 175. */
const SHIFTS: Record<string, number> = {
  saadhe: 0.5, sadhe: 0.5, साढ़े: 0.5, sava: 0.25, sawa: 0.25, सवा: 0.25, paune: -0.25, पौने: -0.25,
};

const VALUES = new Map<string, number>([
  ...HINDI_LATIN.map((w, i) => [w, i] as [string, number]),
  ...HINDI_SCRIPT.map((w, i) => [w, i] as [string, number]),
  ...Object.entries(HINDI_MORE),
  ...Object.entries(ENGLISH),
]);
const lookup = (rec: Record<string, number>, w: string | undefined) =>
  w !== undefined && Object.prototype.hasOwnProperty.call(rec, w) ? rec[w] : undefined;

const CURRENCY = /^(?:rs|inr|rupees?|rupaye|rupay|rupaiye|rupya|रुपये|रुपए|रुपया|रूपये)$/;
/** A lone "hundred" is only a number after these; after an unknown word it may be a misheard one. */
const BEFORE_LONE_SCALE =
  /^(?:a|an|paid|pay|spent|spend|add|got|received|gave|split|for|of|worth|rs|inr|maine|ne|मैंने|ने)$/;

/** Number words that are more often something else ("dost ke saath" = with a friend). */
const OFTEN_A_WORD = new Set(['saath', 'sath', 'bis', 'tis', 'bara', 'asi', 'das']);

interface Token {
  text: string;
  low: string;
  digits: number | null;
}

function toTokens(text: string): Token[] {
  return text
    .split(/(\s+|[,;।\n])/)
    .filter((t) => t !== '' && !/^[^\S\n]+$/.test(t))
    .map((t) => ({
      text: t,
      low: t.toLowerCase().normalize('NFC'),
      digits: /^\d+(?:\.\d+)?$/.test(t) ? Number(t) : null,
    }));
}

/** Read one number starting at `i`. `null` when there isn't a clear one. */
function readNumber(t: Token[], i: number): { value: number; next: number } | null {
  let total = 0;
  let current: number | null = null;
  let shift = 0;
  // Parts get smaller: lakh, thousand, hundred, units.
  let limit = Infinity;
  let bigLimit = Infinity;
  let afterScale = false;
  let p = i;
  let end = i;

  for (; p < t.length; p++) {
    const { low, digits } = t[p];
    const scale = lookup(SCALES, low);
    if (scale !== undefined) {
      if (current === null && end > i && shift === 0) break;
      if (current === null && shift === 0) {
        if (p > 0 && !BEFORE_LONE_SCALE.test(t[p - 1].low)) return null;
      }
      const base: number = (current ?? 1) + (current === null ? shift : 0);
      shift = 0;
      if (scale === 100) {
        if (limit <= 100) break;
        current = base * 100;
      } else {
        if (scale >= bigLimit) break;
        total += base * scale;
        current = null;
        bigLimit = scale;
      }
      limit = scale;
      afterScale = true;
      end = p + 1;
      continue;
    }
    const fraction = lookup(FRACTIONS, low);
    if (fraction !== undefined && current === null && !afterScale) {
      current = fraction;
      end = p + 1;
      continue;
    }
    const moved = lookup(SHIFTS, low);
    if (moved !== undefined && current === null && !afterScale) {
      shift = moved;
      continue;
    }
    // "five hundred and fifty"
    if (low === 'and' && afterScale && t[p + 1] && t[p + 1].digits === null) {
      const n = VALUES.get(t[p + 1].low);
      if (n !== undefined && n < limit && countsAlone(t, p + 1, true)) continue;
      break;
    }
    const n = digits ?? VALUES.get(low);
    if (n === undefined) break;
    if (digits === null && !afterScale && current === null && !countsAlone(t, p, shift !== 0)) break;
    if (current === null) {
      if (n >= limit) break;
      current = n + shift;
      shift = 0;
    } else if (digits !== null) {
      if (!afterScale || n >= limit) break;
      current += n;
    } else if (afterScale && current >= 100 && n < 100) {
      current += n; // hundred + rest
      limit = 10;
    } else if (current >= 20 && current % 10 === 0 && n < 10) {
      current += n; // twenty five
    } else if (current < 100 && n >= 10 && t[p - 1].digits === null) {
      current = current * 100 + n; // "two fifty"
    } else {
      break;
    }
    end = p + 1;
  }
  if (end === i) return null;
  return { value: Math.round((total + (current ?? 0)) * 100) / 100, next: end };
}

/** Small number words are often just words ("this one", "do"), unless more of a number follows. */
function countsAlone(t: Token[], i: number, sure: boolean): boolean {
  const n = VALUES.get(t[i].low) ?? 0;
  if (sure || (n >= 10 && !OFTEN_A_WORD.has(t[i].low))) return true;
  const after = t[i + 1]?.low;
  if (after === undefined) return false;
  return CURRENCY.test(after) || lookup(SCALES, after) !== undefined || (VALUES.get(after) ?? 0) >= 10;
}

export function numbersToDigits(input: string): string {
  const text = input
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/₹/g, ' rs ')
    .replace(words('rs\\.?(?=\\s*\\d)|inr', 'giu'), ' rs ')
    .replace(/\brs\.\s*/gi, 'rs ')
    .replace(/\/-/g, ' ')
    // 1,00,000 and 1,000
    .replace(/\d{1,3}(?:,\d{2,3})*,\d{3}(?!\d)/g, (m) => m.replace(/,/g, ''))
    // 1.5k, 2lakh
    .replace(/(\d)(k|lakhs?|lacs?|crores?|cr|hazaar|hazar|thousand|hundred|rs|rupees?)(?![\p{L}\p{N}])/giu, '$1 $2')
    // Sentence marks stand on their own; the dot in 12.50 stays.
    .replace(/\.(?=\s|$)/g, ' ; ')
    .replace(/[!?]/g, ' ');

  const tokens = toTokens(text);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    const n = readNumber(tokens, i);
    if (n) {
      out.push(String(n.value));
      i = n.next;
    } else {
      out.push(tokens[i].text);
      i++;
    }
  }
  return out.join(' ');
}
