import { DraftEntry, newDraft, PlacedWord, QuickAddError, RuleContext } from '../models';
import { findCategory } from '../rules/category.rule';
import { readWrittenDate } from '../rules/date.rule';
import { takePayment, DEFAULT_PAYMENT } from '../rules/payment.rule';
import { isUnusual } from '../rules/unusual.rule';
import { tidy } from '../rules/words';
import { readMoney } from './money';
import { groupLines, lineText } from './word-table';

/** A shop receipt or a payment screenshot to one entry with the total. */

/** Best label first. */
const TOTALS = [
  /grand\s*total|net\s*(?:amount|payable|total)|(?:amount|total)\s*(?:payable|paid|due)|bill\s*(?:amount|total)|total\s*(?:amount|amt|bill)/i,
  /\btotal\b(?!\s*(?:items?|qty|quantity|savings?|discount|tax|gst|no))/i,
  /\b(?:paid|amount|received)\b/i,
];
const NOT_TOTAL = /sub\s*-?\s*total|discount|saved|savings|change|tendered|round|cgst|sgst|igst|balance/i;
const NOT_A_SHOP =
  /invoice|receipt|^bill|cash\s+memo|gst|fssai|welcome|^date|^time|phone|^tel|^mob|www|http|@|order\s*(?:no|id)|payment|successful|completed|transaction|^paid$|^to$|^from$/i;

const NOT_PAID =
  /(?:payment|transaction|transfer|txn)\s+(?:has\s+|was\s+|is\s+)?(?:failed|declined|unsuccessful|cancelled|pending|processing|in\s+process)|^(?:failed|declined|pending|processing)$/im;

/** On nearly every receipt, so they say nothing about the category. */
const PRINTED_LABELS = /\b(?:bills?|phone|mobile|mob|tel|auto|fees?|charges?)\b/gi;

interface Seen {
  value: number;
  height: number;
  hasDecimals: boolean;
  /** The ₹ sign was read. Without it, it may have been taken for a digit. */
  hasSign: boolean;
}

function moneyIn(line: PlacedWord[]): Seen[] {
  const seen: Seen[] = [];
  line.forEach((w, i) => {
    const m = readMoney(w.text.replace(/^[^\d₹(+-]+(?=\d)/, '').replace(/[^\d)]+$/, ''));
    if (!m?.value || (!m.hasDecimals && /^0/.test(w.text))) return;
    const hasSign = /^(?:₹|rs\.?|inr)/i.test(w.text) || /^(?:₹|rs\.?|inr)$/i.test(line[i - 1]?.text ?? '');
    seen.push({ value: m.value, height: w.y1 - w.y0, hasDecimals: m.hasDecimals, hasSign });
  });
  return seen;
}

function findTotal(lines: PlacedWord[][]): { amount: number | null; options: number[] } {
  const isDateLine = (t: string) => !!readWrittenDate(t);
  for (const label of TOTALS) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const text = lineText(lines[i]);
      if (!label.test(text) || NOT_TOTAL.test(text) || isDateLine(text)) continue;
      const money = moneyIn(lines[i]);
      const beside = money.at(-1) ?? (lines[i + 1] && !isDateLine(lineText(lines[i + 1])) ? moneyIn(lines[i + 1]).at(-1) : undefined);
      if (beside) return beside.hasDecimals ? { amount: beside.value, options: [] } : withMisreadSign(beside);
    }
  }
  // Payment apps print the amount larger than anything else.
  const all = lines.filter((l) => !isDateLine(lineText(l)) && l.length <= 3).flatMap(moneyIn);
  const marked = all.filter((m) => m.hasSign);
  const pool = (marked.length ? marked : all).filter((m) => m.value < 1e7);
  if (!pool.length) return { amount: null, options: [] };
  return withMisreadSign(pool.reduce((a, b) => (b.height > a.height ? b : a)));
}

/** ₹500 is sometimes read as 2500, 7500 or 3500: then offer both. */
function withMisreadSign(m: Seen): { amount: number | null; options: number[] } {
  const digits = String(m.value);
  const without = Number(digits.slice(1));
  if (!m.hasSign && /^[237]\d{2,}/.test(digits) && !/^0/.test(digits.slice(1)) && without > 0) {
    return { amount: null, options: [m.value, without] };
  }
  return { amount: m.value, options: [] };
}

export function parseReceipt(words: PlacedWord[], ctx: RuleContext): DraftEntry[] {
  const lines = groupLines(words);
  const texts = lines.map(lineText);
  const whole = texts.join('\n');
  const undone = whole.match(NOT_PAID);
  if (undone) {
    throw new QuickAddError(`Not added: this payment ${/pending|process/i.test(undone[0]) ? 'is still pending' : "didn't go through"}.`);
  }
  const { amount, options } = findTotal(lines);
  if (amount === null && !options.length) return [];

  const income = /received\s+from|credited\s+to\s+your|money\s+received|you\s+received/i.test(whole);
  const person = (re: RegExp): string => {
    for (let i = 0; i < texts.length; i++) {
      const m = texts[i].match(re);
      if (!m) continue;
      const name = cleanName(m[1]) || cleanName(texts[i + 1] ?? '');
      if (name) return name;
    }
    return '';
  };
  const named = income
    ? person(/(?:received\s+from|^from)\b[:\s]*(.*)$/i)
    : person(/(?:paid\s+to|payment\s+to|sent\s+to|^to)\b[:\s]*(.*)$/i);
  const shop = texts.map(cleanName).find((t) => /\p{L}{3}/u.test(t) && !NOT_A_SHOP.test(t)) ?? '';
  const who = named || shop;
  const description = income && who ? `From ${who}` : who;

  const date = readWrittenDate(whole)?.date;
  const kind = income ? 'income' : 'expense';
  const category =
    findCategory(description, '', kind, ctx) || findCategory('', whole.replace(PRINTED_LABELS, ' '), kind, ctx);
  return [
    newDraft('receipt', ctx.today, {
      kind,
      amount,
      amountOptions: options,
      description,
      category,
      payment: takePayment(whole.replace(/\n/g, ' ')).payment ?? DEFAULT_PAYMENT,
      date: date && date <= ctx.today ? date : ctx.today,
      confirm: !income && isUnusual(amount, category, ctx) ? ['amount'] : [],
      check: 'Read from a photo. Check the amount.',
    }),
  ];
}

function cleanName(s: string): string {
  return tidy(
    s
      .replace(/(?:₹|rs\.?|inr)?\s*[\d,]+(?:\.\d+)?\s*$/i, '')
      .replace(/[^\p{L}\p{M}\p{N}&'. -]+/gu, ' ')
      .replace(/^[^\p{L}]+/u, ''),
  ).slice(0, 80);
}
