import { DraftEntry, newDraft, PlacedWord, RuleContext } from '../models';
import { findCategory } from '../rules/category.rule';
import { takeDate } from '../rules/date.rule';
import { tidy } from '../rules/words';
import { readMoney } from './money';
import { lineText } from './word-table';

/**
 * Screenshots of a payment app's history (GPay, PhonePe, Paytm). Every payment is a small block:
 * two or three lines of text on the left and the amount on the right, often halfway between those
 * lines. The blocks are found by the larger gaps between them. There is no running balance, so
 * doubtful amounts are asked about.
 */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_HEADING = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(\d{4})$/i;
const NOT_DONE = /\b(?:failed|declined|unsuccessful|cancelled|pending|processing)\b/i;
const IN = /^(?:(?:money\s+)?received|credited|refund|cashback|payment\s+from|added)\b/i;
const OUT = /^(?:paid|sent|money\s+sent|debited|transfer(?:red)?|payment\s+to|bill\s+paid|recharged?)\b/i;
const LABEL =
  /^(?:(?:money\s+)?received\s+from|(?:money\s+)?sent\s+to|paid\s+to|paid|payment\s+(?:to|from)|transfer(?:red)?\s+to|credited\s+to|debited\s+from|refund\s+from|bill\s+paid(?:\s+for)?)\b[:\s]*/i;
const NOT_A_NAME = /^(?:debit(?:ed)?|credit(?:ed)?|upi|completed|success(?:ful)?|a\/c|xx+\d*)\b/i;
const RECEIPT = /\b(?:sub\s*total|grand\s+total|invoice|cgst|sgst|gstin|bill\s+no)\b/i;

const mid = (w: { y0: number; y1: number }) => (w.y0 + w.y1) / 2;
const digits = (s: string) => s.replace(/\D/g, '');
const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)] ?? 0;

interface Line {
  words: PlacedWord[];
  text: string;
  y: number;
}

interface Amount {
  word: PlacedWord;
  y: number;
  /** From a printed + or -; `null` when there is none. */
  income: boolean | null;
}

/** "3450" → 3450, "21.200" → 21200 (a comma read as a point), "₹450" → 450. */
function amountText(raw: string): string {
  return raw
    .replace(/^[^\d]+/, '')
    .replace(/[^\d]+$/, '')
    .replace(/\.(?=\d{3}(?:\D|$))/g, ',');
}
const valueOf = (raw: string) => readMoney(amountText(raw))?.value ?? 0;

interface Layout {
  amounts: Amount[];
  lines: Line[];
  headings: { y: number; month: number; year: number }[];
}

function groupByHeight(words: PlacedWord[]): Line[] {
  const lines: { words: PlacedWord[]; y: number; h: number }[] = [];
  for (const w of [...words].sort((a, b) => mid(a) - mid(b))) {
    const h = w.y1 - w.y0;
    const line = lines.at(-1);
    if (line && mid(w) - line.y < Math.min(line.h, h) * 0.6) {
      line.words.push(w);
      line.h = Math.min(line.h, h);
    } else {
      lines.push({ words: [w], y: mid(w), h });
    }
  }
  return lines.map((l) => {
    const sorted = l.words.sort((a, b) => a.x0 - b.x0);
    return { words: sorted, text: lineText(sorted), y: l.y };
  });
}

function readLayout(page: PlacedWord[]): Layout | null {
  if (page.length < 6) return null;
  const left = Math.min(...page.map((w) => w.x0));
  const right = Math.max(...page.map((w) => w.x1));
  const middle = (left + right) / 2;
  const height = median(page.map((w) => w.y1 - w.y0));

  const isAmount = (w: PlacedWord) =>
    w.x0 > middle && /^[^\p{L}\d]*(?:rs\.?|[a-z%₹])?\s*\d[\d.,]*$/iu.test(w.text) && valueOf(w.text) > 0 && valueOf(w.text) < 1e7;
  const found = page.filter(isAmount);
  let rest = page.filter((w) => !found.includes(w));

  const amounts = found.map((word): Amount => {
    // The sign may stand apart: "+ ₹750".
    const sign = rest.find(
      (w) => /^[-+–—]$/.test(w.text) && w.x1 <= word.x0 && word.x0 - w.x1 < height * 1.5 && Math.abs(mid(w) - mid(word)) < height * 0.6,
    );
    if (sign) rest = rest.filter((w) => w !== sign);
    const mark = sign?.text ?? word.text.match(/^[-+–—]/)?.[0];
    return { word, y: mid(word), income: mark === '+' ? true : mark ? false : null };
  });

  // Round pictures stand to the left of the text, and the text starts at the same place everywhere.
  const starts = rest.filter((w) => /[\p{L}\d]{2}/u.test(w.text)).map((w) => w.x0);
  const near = (x: number) => starts.filter((s) => Math.abs(s - x) < height * 0.4).length;
  const column = starts.reduce((best, x) => (near(x) > near(best) ? x : best), starts[0] ?? left);
  const lines = groupByHeight(rest.filter((w) => w.x1 > column));
  const headings = groupByHeight(rest).flatMap((l) => {
    const m = l.text.match(MONTH_HEADING);
    return m ? [{ y: l.y, month: MONTHS.indexOf(m[1].toLowerCase()) + 1, year: Number(m[2]) }] : [];
  });
  const isHeading = (y: number) => headings.some((h) => Math.abs(h.y - y) < height);

  return {
    amounts: amounts.filter((a) => !isHeading(a.y)).sort((a, b) => a.y - b.y),
    lines: lines.filter((l) => !isHeading(l.y)),
    headings,
  };
}

/** The amounts of a payment list, so the image reader can read them again without their ₹. */
export function historyAmounts(page: PlacedWord[]): PlacedWord[] {
  const amounts = readLayout(page)?.amounts ?? [];
  return amounts.length >= 2 ? amounts.map((a) => a.word) : [];
}

/** Lines with only small gaps between them belong to one payment. */
function findBlocks({ lines, amounts }: Layout): Line[][] {
  const widest: number[] = [];
  for (let i = 1; i < amounts.length; i++) {
    const from = lines.filter((l) => l.y <= amounts[i - 1].y).length - 1;
    const to = lines.findIndex((l) => l.y >= amounts[i].y);
    const range = lines.slice(Math.max(from, 0), to < 0 ? undefined : to + 1);
    const gaps = range.slice(1).map((l, n) => l.y - range[n].y);
    if (gaps.length) widest.push(Math.max(...gaps));
  }
  const limit = median(widest) * 0.75;
  const blocks: Line[][] = [];
  lines.forEach((l, i) => {
    if (i && l.y - lines[i - 1].y < limit) blocks.at(-1)!.push(l);
    else blocks.push([l]);
  });
  return blocks;
}

/** `null` when this isn't a list of payments. */
export function parseHistory(page: PlacedWord[], ctx: RuleContext): { entries: DraftEntry[]; skipped: number } | null {
  const layout = readLayout(page);
  if (!layout || layout.amounts.length < 2 || layout.lines.some((l) => RECEIPT.test(l.text))) return null;
  const { amounts, headings } = layout;
  const blocks = findBlocks(layout);

  const dateIn = (block: Line[]): string | null => {
    for (const l of block) {
      const text = l.text.replace(/(?<!\d)\d{1,2}[:.]\d{2}\s*(?:[ap]\.?m\.?)?/gi, ' ');
      const { date } = takeDate(text, ctx.today);
      if (!date) continue;
      // "30 December" under "December 2025".
      const heading = headings.filter((h) => h.y < l.y).at(-1);
      const sameMonth = heading && Number(date.slice(5, 7)) === heading.month && !/\d{4}/.test(l.text);
      const full = sameMonth ? `${heading.year}${date.slice(4)}` : date;
      if (full <= ctx.today) return full;
    }
    return null;
  };

  const rows = amounts.map((amount) => {
    const distance = (b: Line[]) => Math.max(b[0].y - amount.y, amount.y - b.at(-1)!.y, 0);
    return { amount, block: blocks.reduce((best, b) => (distance(b) < distance(best) ? b : best)) };
  });
  if (new Set(rows.map((r) => r.block)).size < rows.length) return null;

  const dates = rows.map((r) => dateIn(r.block));
  const used = new Set(rows.map((r) => r.block));
  const others = blocks.filter((b) => !used.has(b));
  if (dates.filter(Boolean).length < rows.length * 0.6) {
    // Otherwise a date stands above a group of payments; one date alone could be any page.
    const above = others.flatMap((b) => (dateIn(b) ? [{ y: b[0].y, date: dateIn(b)! }] : []));
    if (above.length < 2) return null;
    rows.forEach((r, i) => (dates[i] ??= above.filter((a) => a.y < r.amount.y).at(-1)?.date ?? null));
  }

  const values = readAmounts(amounts);
  const anySign = amounts.some((a) => a.income !== null);
  // A name and a date without an amount: that amount couldn't be read.
  let skipped = others.filter((b) => b.length > 1 && dateIn(b) && findName(b)).length;
  const entries: DraftEntry[] = [];
  rows.forEach(({ amount, block }, i) => {
    const date = dates[i];
    if (!date || block.some((l) => NOT_DONE.test(l.text))) {
      skipped++;
      return;
    }
    const parts = block.flatMap((l) => columnsOf(l));
    const income =
      amount.income ?? (parts.some((t) => IN.test(t)) ? true : parts.some((t) => OUT.test(t)) ? false : null);
    const kind = income ? 'income' : 'expense';
    const name = findName(block);
    const options = values[i];
    entries.push(
      newDraft('statement', ctx.today, {
        kind,
        amount: options.length === 1 ? options[0] : null,
        amountOptions: options.length === 1 ? [] : options,
        description: name,
        category: findCategory(name, block.map((l) => l.text).join(' '), kind, ctx),
        date,
        check: income === null && !anySign ? 'Taken as money out. Check it.' : null,
      }),
    );
  });
  return entries.length ? { entries, skipped } : null;
}

/**
 * Payment apps print ₹ in front, which is often read as a 2, 3 or 7. `withoutFirst` is the same
 * picture read again with its first sign cut off. More than one value: the user has to choose.
 */
function readAmounts(amounts: Amount[]): number[][] {
  const first = amounts.map(({ word }) => amountText(word.text));
  const second = amounts.map(({ word }) => (word.withoutFirst ? amountText(word.withoutFirst) : ''));
  const prefix = first.map((a, i) =>
    second[i] && digits(a).endsWith(digits(second[i])) ? digits(a).slice(0, digits(a).length - digits(second[i]).length) : null,
  );
  // A list without ₹ loses real digits this way: 450 → 50. Those would be any digit, not 2, 3 or 7.
  const hasRupee = prefix.filter((p) => p && !/^[237]$/.test(p)).length * 3 < amounts.length;

  return amounts.map(({ word }, i) => {
    const a = valueOf(first[i]);
    const b = second[i] ? valueOf(second[i]) : 0;
    const sawRupee = /₹|rs/i.test(word.text);
    if (b && hasRupee) return prefix[i] !== null && prefix[i]!.length <= 1 ? [b] : [...new Set([b, a])];
    if (sawRupee || !/^[237][1-9]\d/.test(digits(first[i]))) return [a];
    return [a, valueOf(first[i].slice(1))].filter((v) => v > 0);
  });
}

/** "30 Dec 2026        Debited from" is two texts on one line. */
function columnsOf(line: Line): string[] {
  const parts: PlacedWord[][] = [];
  line.words.forEach((w, i) => {
    const before = line.words[i - 1];
    if (before && w.x0 - before.x1 < (w.y1 - w.y0) * 2.5) parts.at(-1)!.push(w);
    else parts.push([w]);
  });
  return parts.map(lineText);
}

function findName(block: Line[]): string {
  for (const line of block) {
    const [text] = columnsOf(line);
    const name = tidy(
      text
        .replace(LABEL, '')
        .replace(/[^\p{L}\p{M}\p{N}&'. -]+/gu, ' ')
        .replace(/^[\s.-]+|[\s.-]+$/g, ''),
    );
    if (/\p{L}{2}/u.test(name) && !NOT_A_NAME.test(name) && !NOT_DONE.test(name) && !takeDate(name, '2100-01-01').date) {
      return name.slice(0, 80);
    }
  }
  return '';
}
