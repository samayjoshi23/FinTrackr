import { EntryKind } from '../models';
import { words } from './words';

/** Money in or money out. First match wins. */

const KINDS: { kind: Exclude<EntryKind, 'split'>; re: RegExp }[] = [
  // Said outright.
  { kind: 'income', re: words('(?:as|in|to|an?)\\s+(?:an?\\s+)?(?:income|earnings?)|आमदनी') },
  { kind: 'expense', re: words('(?:as|in|to|an?)\\s+(?:an?\\s+)?expenses?|kharcha?|खर्चा?') },
  // Somebody gave it to me.
  { kind: 'income', re: words('(?:gave|sent|paid|transferred|returned)\\s+(?:it\\s+)?(?:to\\s+)?me|mujhe|mujhko|मुझे') },
  { kind: 'expense', re: words('maine|main\\s+ne|hamne|humne|मैंने|हमने') },
  { kind: 'income', re: /(?:^|\s)(?:ne|ने)\s.*(?:diye|diya|di|bheje|bheja|दिए|दिये|दिया|दी|भेजे|भेजा)(?:\s|$)/iu },
  // "Riya sent 500", but not "I sent 500" or "Riya sent 500 to Amit".
  {
    kind: 'income',
    re: /^(?!(?:i|we|have|had|just|also|then|already|main|please|so|ok|okay|and)\s)(?:my\s+)?\p{L}+\s+(?:gave|sent|transferred)\s+(?:rs\s+)?\d[\d.]*(?!.*\sto\s)/iu,
  },
  // I did something with it.
  { kind: 'expense', re: words('paid|pay|spent|spend|spending|bought|buy|purchased?|ordered|gave|sent|donated|tipped|lost|fined?|subscribed|renewed|booked|recharged|kharida|kharidi|khareeda|ख़?रीदा|ख़?रीदी') },
  { kind: 'income', re: words(`(?:received|recieved|earned|credited|salary|refund(?:ed)?|reimbursed?|reimbursement|cashback|income|bonus|dividend|interest|sold|won|prize|milaa?|mile|mili|तनख्वाह|वेतन|मिला|मिले|मिली)`) },
  { kind: 'income', re: words('got\\s+(?:back\\s+)?(?:rs\\s+)?\\d[\\d.]*(?:\\s+rs)?\\s+(?:\\p{L}+\\s+)?(?:from|as|cashback|back)|got\\s+(?:back\\s+)?(?:rs\\s+)?\\d[\\d.]*$') },
];

export function findKind(text: string): 'expense' | 'income' | null {
  return KINDS.find((k) => k.re.test(text))?.kind ?? null;
}
