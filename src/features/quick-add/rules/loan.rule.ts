import { words } from './words';

/**
 * Money lent, borrowed and paid back. FinTrackr has no loans, so these are kept as money that
 * went out or came in, with a name that says what it was.
 */

export interface Loan {
  /** `null`: it can't be told who gave it to whom. */
  kind: 'expense' | 'income' | null;
  /** Put before the other person's name. */
  label: string;
  /** Nothing has been paid yet. */
  onlyOwed: boolean;
  rest: string;
}

const CREDIT = '(?:udhaar|udhar|उधार)';
const LOANS: { re: RegExp; kind: Loan['kind']; label: string; onlyOwed?: boolean }[] = [
  { re: words('owes?(?:\\s+me)?|i\\s+owe'), kind: null, label: '', onlyOwed: true },
  // Came back to me: "Amit returned 500", "got back 500 from Amit", "Amit ne 500 wapas kiye".
  {
    re: words(
      '(?:got|received|took)\\s+back|(?:returned|repaid|paid\\s+back|gave\\s+back)\\s+(?:it\\s+)?(?:to\\s+)?me' +
        '|(?<=\\s(?:ne|ने)\\s.*)(?:wapas|vapas|वापस)(?:\\s+(?:kiy[ae]|diy[ae]|kar\\s+diy[ae]|किए|किया|दिए|दिया))?' +
        '|(?<=^(?!\\s*(?:i|we)\\s).*\\p{L}\\s)returned(?=\\s+(?:rs\\s+)?\\d)(?!.*\\sto\\s)',
    ),
    kind: 'income',
    label: 'Paid back by',
  },
  {
    re: words('(?:paid|gave|given)\\s+back|repaid|returned(?=\\s.*\\sto\\s)|(?:wapas|vapas|वापस)\\s+(?:kiy[ae]|diy[ae]|किए|किया|दिए|दिया)'),
    kind: 'expense',
    label: 'Paid back',
  },
  {
    re: words(`borrow(?:ed|ing)?|(?:took|taken|got)\\s+(?:an?\\s+)?loan(?:\\s+of)?|${CREDIT}\\s+(?:liy[ae]|lie|लिय[ाे]|लिए)`),
    kind: 'income',
    label: 'Borrowed from',
  },
  {
    re: words(`lent|lend|lending|loaned|gave\\s+(?:an?\\s+)?loan(?:\\s+of)?|${CREDIT}\\s+(?:diy[ae]|दिय[ाे]|दिए)`),
    kind: 'expense',
    label: 'Lent to',
  },
  { re: words(CREDIT), kind: null, label: 'Loan:' },
];

export function takeLoan(text: string): Loan | null {
  for (const { re, kind, label, onlyOwed } of LOANS) {
    if (!re.test(text)) continue;
    return { kind, label, onlyOwed: !!onlyOwed, rest: text.replace(re, ' ') };
  }
  return null;
}
