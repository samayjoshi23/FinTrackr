import { tidy } from './words';

/**
 * Bank statement text to a readable name:
 *   "UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment" → "Swiggy", UPI
 *   "POS 4160XXXXXX1234 AMAZON RETAIL MUMBAI"            → "Amazon Retail Mumbai", Card
 */

const PAYMENT: { name: string; re: RegExp }[] = [
  { name: 'UPI', re: /\bupi\b|@[a-z]{2,}/i },
  { name: 'Card', re: /\b(?:pos|ecom|visa|mastercard|debit card|credit card|card)\b/i },
  { name: 'Cash', re: /\b(?:cash|atm|atw|nwd|awb|eaw)\b/i },
];

/** Parts that say how the money moved, not who it went to. */
const NOISE =
  /^(?:upi|upiout|upiin|upiar|upiab|dr|cr|to|by|from|trf|tfr|transfer|payment|payments?\s+(?:from|to|fr)(?:\s+ph(?:one)?)?|pay(?:\s+to)?|paid(?:\s+via.*)?|sent(?:\s+(?:using|from).*)?|p2a|p2m|p2v|p2p|neft|imps|rtgs|nach|ach|ach\s?d|ecs|mmt|inb|ib|mb|bil|bill\s?pay|onl|pos|ecom|pur|purchase|ref(?:\s*no)?|txn|na|null|no\s+remarks?|collect|request|intent|qr|mandate|si|debit|credit|card|visa|deb|mob|net|payment\s+for.*|upi\s*(?:payment|intent|mandate|transaction)|using.*|gpay|google\s?pay|phonepe|paytm(?:\s?qr)?|bhim)$/i;
const BANK =
  /^(?:sbi[np]?|hdfc?|icici?|icic|uti[b]?|axis?|yesb?|yes|kkbk|kotak|punb|pnb|barb|bob|cnrb|canara|ubin|idib|idfb|idfc|indb|ioba|airp|pytm|ratn|fdrl|utbi|bkid|cbin|mahb|jaka|karb|sibl|aubl|jiop|nspb|esfb|ybl|okaxis|oksbi|okhdfcbank|okicici|axl|ibl|apl|ptys|ptaxis|ptsbi|paytm)(?:\s+bank)?(?:\s+ltd)?$/i;
const CODE = /\d{4,}|x{3,}|\*{2,}|^[a-z]{4}0[a-z0-9]{6}$|^[a-z]?\d+$/i;

const title = (s: string) =>
  /[a-z]/.test(s) ? s : s.toLowerCase().replace(/(?<!\p{L})\p{L}/gu, (c) => c.toUpperCase());

export function readNarration(raw: string): { description: string; payment: string } {
  const text = tidy(raw);
  const payment = PAYMENT.find((p) => p.re.test(text))?.name ?? 'Bank';
  if (/\b(?:atm|atw|nwd|eaw)\b/i.test(text) && !/@/.test(text)) return { description: 'ATM withdrawal', payment: 'Cash' };

  const parts = text
    .split(/\s*[/|:_]\s*|\s*-\s*/)
    .map((p) =>
      tidy(
        p
          .split(' ')
          .filter((w) => !CODE.test(w))
          .join(' '),
      ),
    )
    // "TO TRANSFER UPI", "NEFT CR", "POS": drop leading transport words.
    .map((p) => p.replace(/^(?:(?:to|by|upi|neft|imps|rtgs|pos|ecom|ach|nach|dr|cr|trf|tfr|transfer|ref|txn|pur)\s+)+/i, ''))
    .filter((p) => p && !NOISE.test(p) && !BANK.test(p));

  const name = parts.find((p) => !p.includes('@') && /\p{L}{3}/u.test(p)) ?? parts.find((p) => !p.includes('@') && /\p{L}{2}/u.test(p));
  // "ramesh.k21@ybl" reads as a name, "q12345678@ybl" doesn't: keep that one whole, so
  // different payees stay different.
  const handle = text.match(/([a-z0-9][a-z0-9._-]{2,})@[a-z]{2,}/i);
  const handleName = tidy(handle?.[1].replace(/[._\d-]+/g, ' ') ?? '');
  const description = name ?? (/[a-z]{3}/i.test(handleName) ? title(handleName.toUpperCase()) : handle?.[0]) ?? '';
  return { description: title(tidy(description || text)).slice(0, 200), payment };
}
