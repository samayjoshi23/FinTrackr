import { words } from './words';

/** How it was paid. Names match `paymentSourceOptions`; nothing said means UPI. */

export const DEFAULT_PAYMENT = 'UPI';

const PAYMENTS: { name: string; parts: string }[] = [
  {
    name: 'UPI',
    parts:
      'upi|यूपीआई|g\\s?pay|google\\s?pay|(?<!mobile\\s)phone\\s?pe|paytm|bhim(?:\\s+app)?|amazon\\s+pay|qr(?:\\s+code)?',
  },
  {
    name: 'Card',
    parts: '(?:credit\\s+|debit\\s+|atm\\s+)?(?:card|कार्ड)|visa|master\\s?card|rupay\\s+card|pos',
  },
  {
    name: 'Bank',
    parts:
      '(?:net|internet|mobile)\\s?banking|bank\\s+(?:transfer|account)|neft|imps|rtgs|nach|ach|cheque|check\\s+no|bank|बैंक',
  },
  { name: 'Cash', parts: 'cash\\s+on\\s+delivery|cod|(?:in\\s+|hard\\s+)?(?:cash(?!\\s+(?:memo|back))|nakad|नकद|कैश)' },
];

const BEFORE = '(?:(?:by|via|through|thru|using|with|in|into|on|from|my|the|a)\\s+){0,3}';
const AFTER = '(?:\\s+(?:se|me|mein|से|में)(?![\\p{L}\\p{M}]))?';

export function takePayment(text: string): { payment: string | null; rest: string } {
  for (const { name, parts } of PAYMENTS) {
    const re = words(`${BEFORE}(?:${parts})${AFTER}`);
    if (re.test(text)) return { payment: name, rest: text.replace(re, ' ') };
  }
  return { payment: null, rest: text };
}
