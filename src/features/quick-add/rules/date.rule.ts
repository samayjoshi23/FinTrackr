import { words } from './words';

/** Dates, always in the past: a transaction has already happened. */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
/** Hindi day names, in the same order as DAYS. */
const HINDI_DAYS = [
  'ravivaa?r|itwaa?r|रविवार|इतवार',
  'somvaa?r|somwaa?r|सोमवार',
  'mangalvaa?r|mangalwaa?r|मंगलवार',
  'budhvaa?r|budhwaa?r|बुधवार',
  'guruvaa?r|guruwaa?r|brihaspativaa?r|गुरुवार|बृहस्पतिवार',
  'shukravaa?r|shukrawaa?r|शुक्रवार',
  'shanivaa?r|shaniwaa?r|शनिवार',
];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function iso(y: number, m: number, d: number): string | null {
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function daysBefore(today: string, n: number): string {
  const [y, m, d] = today.split('-').map(Number);
  const dt = new Date(y, m - 1, d - n);
  return iso(dt.getFullYear(), dt.getMonth() + 1, dt.getDate())!;
}

/** A day without a year is the last time that day came round. */
function withoutYear(m: number, d: number, today: string): string | null {
  const year = Number(today.slice(0, 4));
  const thisYear = iso(year, m, d);
  return thisYear && thisYear <= today ? thisYear : iso(year - 1, m, d);
}

const dayIndex = (name: string) =>
  DAYS.findIndex((d, i) => d === name.toLowerCase() || new RegExp(`^(?:${HINDI_DAYS[i]})$`, 'iu').test(name));

/** "on the 5th": the last 5th that has passed. */
function lastDayOfMonth(d: number, today: string): string | null {
  const [y, m] = today.split('-').map(Number);
  for (let back = 0; back < 12; back++) {
    const first = new Date(y, m - 1 - back, 1);
    const date = iso(first.getFullYear(), first.getMonth() + 1, d);
    if (date && date <= today) return date;
  }
  return null;
}

const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
const monthNo = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

/**
 * Written dates on statements and receipts: 05/01/2027, 5-Jan-27, 05 Jan 2027, 2027-01-05.
 * `monthFirst` is for files that turn out to use 01/25/2027.
 */
const WRITTEN: { re: RegExp; read: (m: RegExpMatchArray, monthFirst: boolean) => string | null }[] = [
  {
    re: /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/,
    read: (m) => iso(+m[1], +m[2], +m[3]),
  },
  {
    re: /(?<!\d)(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/,
    read: (m, mf) => (mf ? iso(fullYear(m[3]), +m[1], +m[2]) : iso(fullYear(m[3]), +m[2], +m[1])),
  },
  {
    re: new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[-/ ,]*${MONTH}[-/ ,.']*(\\d{4}|\\d{2})(?!\\d|[:.,]\\d)`, 'i'),
    read: (m) => iso(fullYear(m[3]), monthNo(m[2]), +m[1]),
  },
  {
    re: new RegExp(`(?<![a-z])${MONTH}[-/ .]*(\\d{1,2})(?:st|nd|rd|th)?[-/ ,]+(\\d{4})(?!\\d)`, 'i'),
    read: (m) => iso(+m[3], monthNo(m[1]), +m[2]),
  },
];

export function readWrittenDate(text: string, monthFirst = false): { date: string; match: string } | null {
  for (const { re, read } of WRITTEN) {
    const m = text.match(re);
    const date = m && read(m, monthFirst);
    if (m && date) return { date, match: m[0] };
  }
  return null;
}

/** Spoken dates. Returns the text without the date, so "5 Jan" isn't taken for an amount. */
export function takeDate(text: string, today: string): { date: string | null; rest: string } {
  const take = (m: RegExpMatchArray | null, date: string | null) =>
    m && date ? { date, rest: text.replace(m[0], ' ') } : null;

  const written = readWrittenDate(text);
  if (written) return { date: written.date, rest: text.replace(written.match, ' ') };

  const dayFirst = text.match(
    words(`(?:on\\s+)?(?:the\\s+)?(\\d{1,2})\\s*(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}`),
  );
  const monthFirst = text.match(words(`(?:on\\s+)?${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?`));
  const ago = text.match(words('(\\d{1,2})\\s+(?:days?\\s+ago|din\\s+pehle|दिन\\s+पहले)'));
  const weeksAgo = text.match(words('(\\d{1,2}|an?|one|last)\\s+weeks?\\s+(?:ago|back)'));
  const weekday = text.match(
    words(`(?:on\\s+|last\\s+|pichhl[ae]\\s+|pichl[ae]\\s+|पिछले\\s+)?(${[...DAYS, ...HINDI_DAYS].join('|')})(?:\\s+(?:ko|को))?`),
  );
  const dayOnly = text.match(words('on\\s+(?:the\\s+)?(\\d{1,2})\\s*(?:st|nd|rd|th)|(\\d{1,2})\\s+(?:tareekh|tarikh|तारीख)(?:\\s+(?:ko|को))?'));
  const two = text.match(words('day\\s+before\\s+yesterday|parso|parson|परसों'));
  const one = text.match(words("yesterday(?:'s)?(?:\\s+(?:morning|afternoon|evening|night))?|last\\s+(?:night|evening)|kal|कल"));
  const now = text.match(words("today(?:'s)?|tonight|aaj|आज|this\\s+(?:morning|afternoon|evening)|just\\s+now|abhi"));

  let weekdayDate: string | null = null;
  if (weekday) {
    const [y, m, d] = today.split('-').map(Number);
    const back = (new Date(y, m - 1, d).getDay() - dayIndex(weekday[1]) + 7) % 7;
    weekdayDate = daysBefore(today, back);
  }

  return (
    take(dayFirst, dayFirst && withoutYear(monthNo(dayFirst[2]), +dayFirst[1], today)) ??
    take(monthFirst, monthFirst && withoutYear(monthNo(monthFirst[1]), +monthFirst[2], today)) ??
    take(ago, ago && daysBefore(today, +ago[1])) ??
    take(weeksAgo, weeksAgo && daysBefore(today, 7 * (Number(weeksAgo[1]) || 1))) ??
    take(dayOnly, dayOnly && lastDayOfMonth(Number(dayOnly[1] ?? dayOnly[2]), today)) ??
    take(two, daysBefore(today, 2)) ??
    take(one, daysBefore(today, 1)) ??
    take(now, today) ??
    take(weekday, weekdayDate) ?? { date: null, rest: text }
  );
}
