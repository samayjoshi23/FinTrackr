import { words } from './words';

/** Money moved between the user's own accounts. That isn't spending, so the user is asked. */

const PLACE = '(?:savings?|current|salary|other|own|bank|wallet|account|a\\/c|fd|fixed\\s+deposit|paytm|phonepe)';

const CASH_OUT = words('(?:withdrew|withdraw(?:n|al)?|took\\s+out|nikaa?l[ae]?|निकाल[ाे])(?:\\s+cash)?|(?:from\\s+)?(?:an?\\s+|the\\s+)?atm(?:\\s+se)?', 'giu');
const CARD_BILL = words('(?:my\\s+)?(?:credit\\s+)?card\\s+(?:bill|dues?)|credit\\s+card\\s+payment');
const MOVED = words(
  `self\\s+transfer|(?:transfer(?:red)?|moved|sent|deposited|put|added|loaded)\\s[^,]*?(?:my|own)\\s+(?:\\p{L}+\\s+)?${PLACE}` +
    '|(?:wallet|paytm|phonepe)\\s+(?:top\\s?up|recharge)|top(?:ped)?\\s?up\\s+(?:my\\s+)?(?:wallet|paytm|phonepe)',
);

export interface Transfer {
  description: string;
  payment: string | null;
  rest: string;
}

/** Spoken or typed. */
export function takeTransfer(said: string): Transfer | null {
  if (words('withdrew|withdraw(?:n|al)?|atm|took\\s+out\\s+(?:\\S+\\s+){0,3}cash|nikaa?l[ae]|निकाल[ाे]').test(said)) {
    return { description: 'ATM withdrawal', payment: 'Cash', rest: said.replace(CASH_OUT, ' ') };
  }
  if (CARD_BILL.test(said)) return { description: 'Credit card bill', payment: 'Bank', rest: said.replace(CARD_BILL, ' ') };
  return MOVED.test(said) ? { description: 'Transfer to own account', payment: 'Bank', rest: said } : null;
}

const PRINTED =
  /\batm withdrawal\b|\bcred(?:\s*club|\.club)?\b|credit\s*card\s*(?:bill|payment|pymt|pmt)|\bcc\s*(?:payment|pymt|pmt|bill)|\bself\b|\bown\s+a(?:\/c|ccount)|auto\s?sweep|\bsweep\b|\bfd\s+(?:booking|opened|through)|fixed\s+deposit/i;

/** On a bank statement. */
export const isPrintedOwnTransfer = (description: string, narration: string) => PRINTED.test(`${description} ${narration}`);
