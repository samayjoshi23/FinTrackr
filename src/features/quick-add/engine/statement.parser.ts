import { DraftEntry, newDraft, QuickAddError, RuleContext } from '../models';
import { findCategory } from '../rules/category.rule';
import { readWrittenDate } from '../rules/date.rule';
import { readNarration } from '../rules/narration.rule';
import { isPrintedOwnTransfer } from '../rules/transfer.rule';
import { cents, readMoney } from './money';

/** Statement rows (from CSV) to entries, checked against the running balance. */

type Field = 'date' | 'description' | 'debit' | 'credit' | 'amount' | 'type' | 'balance';

interface Row {
  date: string;
  text: string;
  amount: number;
  kind: 'expense' | 'income' | null;
  balance: number | null;
  options: number[];
}

export interface StatementResult {
  entries: DraftEntry[];
  /** Running balance after each entry, to spot the same row in two screenshots. */
  balances: Map<number, number | null>;
  /** Rows with a date that couldn't be read. */
  unread: number;
  /** Whether the running balance confirmed the amounts. */
  verified: boolean;
}

const HEADINGS: [Field, RegExp][] = [
  ['type', /^(?:(?:transaction|txn)\s+)?type$|^(?:dr|debit)\s*(?:\/|or|-)?\s*(?:cr|credit)$|^(?:cr|credit)\s*\/?\s*(?:dr|debit)$/],
  ['debit', /debit|withdraw|paid out|money out|^dr\b/],
  ['credit', /credit|deposit|paid in|money in|^cr\b/],
  ['balance', /balance/],
  ['date', /date|^time$/],
  ['description', /narration|description|particular|detail|remark|payee|merchant|^name$|^to$/],
  ['amount', /amount|^amt|^value$/],
];

function readHeadings(row: string[]): Map<Field, number> {
  const at = new Map<Field, number>();
  row.forEach((cell, i) => {
    const text = cell.toLowerCase().replace(/[^a-z/]+/g, ' ').trim();
    const field = HEADINGS.find(([, re]) => re.test(text))?.[0];
    if (!field) return;
    // The value date only counts when there is no other date.
    const weak = field === 'date' && /value/.test(text);
    const weakBefore = field === 'date' && at.has('date') && /value/i.test(row[at.get('date')!]);
    if (!at.has(field) || (weakBefore && !weak)) at.set(field, i);
  });
  return at;
}

const isHeading = (h: Map<Field, number>) =>
  h.has('date') && (h.has('amount') || h.has('debit') || h.has('credit'));

export function parseStatement(grid: string[][], ctx: RuleContext): StatementResult {
  const start = grid.findIndex((r) => isHeading(readHeadings(r)));
  if (start < 0) {
    throw new QuickAddError("I couldn't find the date and amount columns in this file.");
  }
  const at = readHeadings(grid[start]);
  const body = grid.slice(start + 1);
  const cell = (r: string[], f: Field) => (at.has(f) ? (r[at.get(f)!] ?? '').trim() : '');

  // 01/25/2027 can only be month first, and then the whole file is.
  const monthFirst = body.some((r) => /^0?\d{1,2}[-/.](?:1[3-9]|2\d|3[01])[-/.]\d{2,4}/.test(cell(r, 'date')));

  const rows: Row[] = [];
  let opening: number | null = null;
  let unread = 0;
  for (const r of body) {
    const text = cell(r, 'description');
    const balanceCell = readMoney(cell(r, 'balance'));
    const balance = balanceCell ? balanceCell.value * (balanceCell.sign < 0 ? -1 : 1) : null;
    if (/\b(?:opening\s+bal|b\/f|brought\s+forward)/i.test(r.join(' '))) {
      opening ??= balance;
      continue;
    }
    if (/^(?:grand\s+)?total\b|closing\s+bal|\bc\/f\b|carried\s+forward/i.test(text)) continue;

    const date = readWrittenDate(cell(r, 'date'), monthFirst)?.date;
    if (!date) {
      // Long descriptions may run on into the next line.
      const onlyText = text && r.every((c, i) => i === at.get('description') || c === '');
      if (onlyText && rows.length) rows.at(-1)!.text += ` ${text}`;
      continue;
    }

    const debit = readMoney(cell(r, 'debit'));
    const credit = readMoney(cell(r, 'credit'));
    const amount = readMoney(cell(r, 'amount'));
    const type = cell(r, 'type').toLowerCase();
    let kind: Row['kind'] = null;
    let value = 0;
    if (debit?.value) [kind, value] = ['expense', debit.value];
    else if (credit?.value) [kind, value] = ['income', credit.value];
    else if (amount?.value) {
      value = amount.value;
      if (/^(?:dr|d$|debit|paid|sent|withdraw)/.test(type) || amount.sign < 0) kind = 'expense';
      else if (/^(?:cr|c$|credit|received|deposit)/.test(type) || amount.sign > 0) kind = 'income';
    }
    if (!value || date > ctx.today) {
      unread++;
      continue;
    }
    rows.push({ date, text, amount: value, kind, balance, options: [] });
  }

  const verified = checkBalances(rows, opening);
  const balances = new Map<number, number | null>();
  const entries = rows.map((r) => {
    const { description, payment } = readNarration(r.text);
    const entry = newDraft('statement', ctx.today, {
      kind: r.kind,
      amount: r.options.length ? null : r.amount,
      amountOptions: r.options,
      description,
      category: r.kind ? findCategory(description, r.text.replace(/@\S+/g, ' '), r.kind, ctx) : '',
      payment,
      date: r.date,
      confirm: isPrintedOwnTransfer(description, r.text) ? ['transfer'] : [],
    });
    balances.set(entry.id, r.balance);
    return entry;
  });
  return { entries, balances, unread, verified };
}

/**
 * Previous balance ± amount must equal the next balance. Fills in missing directions, fixes an
 * amount read into the wrong column, and offers a choice when an amount was misread.
 * Returns whether the balances could be relied on.
 */
function checkBalances(rows: Row[], opening: number | null): boolean {
  const signed = (r: Row) => cents(r.amount) * (r.kind === 'income' ? 1 : -1);
  const step = (list: Row[], i: number): number | null => {
    const before = i > 0 ? list[i - 1].balance : list === rows ? opening : null;
    const now = list[i].balance;
    return before === null || now === null ? null : cents(now) - cents(before);
  };
  const fits = (list: Row[]) => list.filter((r, i) => Math.abs(step(list, i) ?? NaN) === cents(r.amount)).length;

  // Some banks print the newest row first.
  const reversed = [...rows].reverse();
  const list = fits(reversed) > fits(rows) ? reversed : rows;
  const known = list.filter((_, i) => step(list, i) !== null).length;
  if (known === 0 || fits(list) < known * 0.5) return false;

  list.forEach((r, i) => {
    const moved = step(list, i);
    if (moved === null || moved === 0) return;
    if (Math.abs(moved) === cents(r.amount)) {
      r.kind = moved > 0 ? 'income' : 'expense';
      return;
    }
    // A misread balance breaks two steps in a row, but the two amounts together still add up.
    const next = list[i + 1];
    const before = i > 0 ? list[i - 1].balance : opening;
    const two = list[i - 2];
    if (r.kind && next?.kind && next.balance !== null && before !== null) {
      if (cents(before) + signed(r) + signed(next) === cents(next.balance)) return;
    }
    if (r.kind && i > 1 && list[i - 1].kind && two.balance !== null) {
      if (cents(two.balance) + signed(list[i - 1]) + signed(r) === cents(r.balance!)) return;
    }
    r.kind ??= moved > 0 ? 'income' : 'expense';
    r.options = [r.amount, Math.abs(moved) / 100];
  });
  return true;
}
