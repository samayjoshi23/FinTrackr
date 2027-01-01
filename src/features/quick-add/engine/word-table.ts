import { PlacedWord } from '../models';
import { readWrittenDate } from '../rules/date.rule';
import { readMoney } from './money';

/**
 * Words on a page (from a photo or a PDF) to statement rows, ready to be written as CSV.
 * A row starts with a date; its amounts go to the column they are printed under.
 */

export const STATEMENT_HEADER = ['Date', 'Description', 'Debit', 'Credit', 'Amount', 'Type', 'Balance'];
type Column = 'debit' | 'credit' | 'amount' | 'balance';
type Anchor = { column: Column; x0: number; x1: number };

const COLUMN_WORDS: [Column, RegExp][] = [
  ['debit', /^(?:debits?|withdrawals?|withdrawn|dr)\b/i],
  ['credit', /^(?:credits?|deposits?|deposited|cr)\b/i],
  ['balance', /^balance/i],
  ['amount', /^(?:amount|amt)/i],
];
const FOOTER =
  /\b(?:page\s+\d|page\s+no|statement\s+(?:of|summary|generated)|this\s+is\s+a|computer\s+generated|closing\s+balance|grand\s+total|end\s+of\s+statement|customer\s+care|registered\s+office|disclaimer)\b/i;

export function groupLines(words: PlacedWord[]): PlacedWord[][] {
  const mid = (w: PlacedWord) => (w.y0 + w.y1) / 2;
  const lines: { y: number; h: number; words: PlacedWord[] }[] = [];
  for (const w of [...words].filter((w) => w.text.trim()).sort((a, b) => mid(a) - mid(b))) {
    const h = w.y1 - w.y0;
    const line = lines.at(-1);
    if (line && Math.abs(mid(w) - line.y) < Math.max(line.h, h) * 0.5) {
      line.words.push(w);
      line.y += (mid(w) - line.y) / line.words.length;
      line.h = Math.max(line.h, h);
    } else {
      lines.push({ y: mid(w), h, words: [w] });
    }
  }
  return lines.map((l) => l.words.sort((a, b) => a.x0 - b.x0));
}

export const lineText = (line: PlacedWord[]) => line.map((w) => w.text).join(' ');

/** Money columns, when this line is a statement's heading. */
function readHeading(line: PlacedWord[]): Anchor[] | null {
  const anchors: Anchor[] = [];
  for (const w of line) {
    const column = COLUMN_WORDS.find(([, re]) => re.test(w.text))?.[0];
    if (!column) continue;
    const last = anchors.at(-1);
    const height = w.y1 - w.y0;
    // "Withdrawal Amt." is one column, and so is "Balance Amount".
    if (column === 'amount' && last && w.x0 - last.x1 < height * 1.5) last.x1 = w.x1;
    else anchors.push({ column, x0: w.x0, x1: w.x1 });
  }
  const columns = new Set(anchors.map((a) => a.column));
  const isHeading = columns.size >= 2 && columns.size === anchors.length && !line.some((w) => readMoney(w.text)?.hasDecimals);
  return isHeading ? anchors : null;
}

function nearest(w: PlacedWord, anchors: Anchor[]): Column {
  const distance = (a: Anchor) =>
    Math.min(Math.abs(a.x1 - w.x1), Math.abs(a.x0 - w.x0), Math.abs((a.x0 + a.x1 - w.x0 - w.x1) / 2));
  return anchors.reduce((best, a) => (distance(a) < distance(best) ? a : best)).column;
}

/** A date at the start of the line, with the words it takes up. */
function leadingDate(line: PlacedWord[]): { date: string; used: number } | null {
  // A serial number may come first.
  for (const from of [0, 1]) {
    if (from === 1 && !/^\d{1,4}\.?$/.test(line[0]?.text ?? '')) break;
    for (let n = 1; n <= 3; n++) {
      const text = lineText(line.slice(from, from + n));
      const found = line.length >= from + n ? readWrittenDate(text) : null;
      if (found && text.indexOf(found.match) === 0) return { date: text.slice(0, found.match.length), used: from + n };
    }
  }
  return null;
}

/** `null` when the page isn't a statement (fewer than two dated rows with amounts). */
export function wordsToStatement(words: PlacedWord[]): string[][] | null {
  const rows: string[][] = [];
  const descriptions: PlacedWord[][][] = []; // the printed lines of each row's description
  let anchors: Anchor[] | null = null;
  let lastBottom = 0;
  let open = false; // the last row may still get more description lines

  for (const line of groupLines(words)) {
    const text = lineText(line);
    const top = Math.min(...line.map((w) => w.y0));
    const bottom = Math.max(...line.map((w) => w.y1));
    const height = bottom - top;

    const heading = readHeading(line);
    if (heading) {
      anchors = heading;
      open = false;
      continue;
    }

    const date = leadingDate(line);
    let rest = line.slice(date?.used ?? 0);
    // A second date is the value date.
    for (let n = 3; date && n >= 1; n--) {
      const second = rest.length >= n ? readWrittenDate(lineText(rest.slice(0, n))) : null;
      if (second && second.match.length >= lineText(rest.slice(0, n)).length - 1) {
        rest = rest.slice(n);
        break;
      }
    }

    const cells: Partial<Record<Column, string>> = {};
    let type = '';
    const isMoney = (w: PlacedWord) => {
      const m = readMoney(w.text);
      if (!m) return false;
      if (m.hasDecimals || w.text.includes(',')) return true;
      return !!anchors?.some((a) => w.x1 > a.x0 - height && w.x0 < a.x1 + height) && m.value < 1e7;
    };
    const money = rest.filter(isMoney);
    if (anchors) {
      for (const w of money) cells[nearest(w, anchors)] ??= w.text;
    } else if (money.length) {
      cells.amount = money[0].text;
      if (money.length > 1) cells.balance = money.at(-1)!.text;
    }
    const tag = rest.find((w, i) => /^(?:cr|dr)\.?$/i.test(w.text) && i > 0 && isMoney(rest[i - 1]) && rest[i - 1] === money[0]);
    if (tag) type = tag.text.replace('.', '');

    const description = rest.filter((w) => !money.includes(w) && w !== tag && !/^[-–—|₹]+$/.test(w.text));
    const moved = cells.debit || cells.credit || cells.amount;

    if (date && (moved || cells.balance)) {
      rows.push([
        date.date, '', cells.debit ?? '', cells.credit ?? '', cells.amount ?? '', type, cells.balance ?? '',
      ]);
      descriptions.push([description]);
      open = true;
    } else if (!date && !money.length && open && !FOOTER.test(text) && top - lastBottom < height * 1.6) {
      descriptions.at(-1)!.push(line);
    } else {
      open = false;
    }
    lastBottom = bottom;
  }

  if (rows.length < 2) return null;
  joinDescriptions(descriptions).forEach((text, i) => (rows[i][1] = text));
  return [STATEMENT_HEADER, ...rows];
}

/** Some banks break long descriptions in the middle of a word ("RAMESH KUMA" / "R"). */
function joinDescriptions(all: PlacedWord[][][]): string[] {
  const wrapped = all.flatMap((lines) => lines.slice(0, -1)).filter((l) => l.length);
  const edge = Math.max(0, ...all.flat(2).map((w) => w.x1));
  const isFull = (line: PlacedWord[]) => {
    const last = line.at(-1);
    return !!last && edge - last.x1 < ((last.x1 - last.x0) / last.text.length) * 1.3;
  };
  // Lines that only break between words rarely end right at the edge. One line proves nothing:
  // it can be the edge itself.
  const cutsWords = wrapped.length > 1 && wrapped.filter(isFull).length >= wrapped.length * 0.6;
  return all.map((lines) =>
    lines.reduce((text, line, i) => {
      if (!line.length) return text;
      const glue = !text || (cutsWords && isFull(lines[i - 1])) ? '' : ' ';
      return text + glue + lineText(line);
    }, ''),
  );
}
