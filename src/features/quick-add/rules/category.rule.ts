import { RuleContext } from '../models';
import { escapeRegex, nameKey, words } from './words';

/**
 * Picks one of the user's own categories, in this order:
 *   1. what they chose last time for the same name,
 *   2. a category they named,
 *   3. the keyword lists below,
 *   4. what they chose for a name that shares a word with this one ("Ramesh Kumar", "Ramesh").
 * No match returns '' and the user is asked; their answer is then found by step 1 next time.
 */

/** `fits`: names the user's category may have, best first. `says`: words and shops (regex source). */
const KEYWORDS: { fits: string[]; says: string }[] = [
  {
    fits: ['groceries', 'grocery', 'food'],
    says: 'grocer(?:y|ies)|supermarket|vegetables?|veggies|fruits?|milk|bread|eggs?|rice|atta|dal|sabzi|sabji|doodh|kirana|ration|सब्ज़?ी|दूध|किराना|राशन|फल|big\\s?basket|blinkit|zepto|instamart|dmart|d\\s?mart|avenue\\s+supermarts?|jiomart|reliance\\s+(?:fresh|smart|retail)|more\\s+retail|spencers|nature\\s?s\\s+basket',
  },
  {
    fits: ['food', 'dining', 'eating out', 'restaurant', 'restaurants', 'food and drinks'],
    says: 'lunch|dinner|breakfast|brunch|snacks?|coffees?|tea|chai|meals?|tiffin|pizzas?|cokes?|cold\\s?drinks?|pepsi|burgers?|biryani|restaurant|cafe|food|juice|ice\\s?cream|samosas?|vada\\s?pav|dosas?|idlis?|maggi|momos?|popcorn|pani\\s?puri|thali|water(?!\\s+(?:bill|tax|purifier))|लंच|डिनर|समोसा|sweets|khana|nashta|chaay|खाना|नाश्ता|चाय|swiggy|zomato|eternal|dominos?|domino\\s?s|mcdonald\\s?s?|kfc|starbucks|burger\\s+king|subway|pizza\\s+hut|haldiram\\s?s?|barbeque\\s+nation|chaayos|eatclub|dhaba|bakery|hotel\\s+\\p{L}+\\s+veg',
  },
  {
    fits: ['fuel', 'petrol', 'transport', 'travel', 'car'],
    says: 'petrol|diesel|fuel|cng|पेट्रोल|डीज़?ल|indian\\s?oil|iocl|hpcl|bpcl|bharat\\s+petroleum|hindustan\\s+petroleum|shell|petrol\\s+pump',
  },
  {
    fits: ['transport', 'travel', 'commute', 'transportation'],
    says: 'taxi|cabs?|driver|auto|rickshaw|bus|metro|parking|toll|fastag|ride|ऑटो|रिक्शा|बस|मेट्रो|uber|ola(?:\\s?cabs)?|rapido|dmrc|namma\\s+yatri|blusmart',
  },
  {
    fits: ['travel', 'trips', 'transport', 'vacation'],
    says: 'flights?|trains?|hotel|tickets?\\s+to|trip|irctc|indian\\s+railways?|make\\s?my\\s?trip|goibibo|cleartrip|yatra|ixigo|redbus|oyo|airbnb|booking\\s?com|indigo|air\\s+india|akasa|spicejet',
  },
  {
    fits: ['bills', 'utilities', 'bills and utilities', 'phone', 'internet'],
    says: 'electricity|bijli|water\\s+bill|gas\\s+(?:bill|cylinder)|cylinder|recharged?(?:\\s+(?:my\\s+)?(?:phone|mobile))?|broadband|wi\\s?fi|internet|mobile\\s+(?:bill|recharge)|phone\\s+bill|dth|postpaid|prepaid|bills?|बिजली|रिचार्ज|बिल|airtel|jio|vodafone|vi\\s+(?:postpaid|prepaid)|bsnl|act\\s+fibernet|hathway|tata\\s+(?:play|sky|power)|adani\\s+(?:electricity|gas)|bescom|msedcl|mahavitaran|torrent\\s+power|indane|bharat\\s?gas|hp\\s+gas|mahanagar\\s+gas',
  },
  { fits: ['rent', 'housing', 'house', 'home', 'bills'], says: 'rent|kiraya|किराया|maintenance|society|nobroker|nobrokerhood|mygate' },
  {
    fits: ['loans', 'emi', 'loan', 'insurance', 'bills'],
    says: 'emi|loan|insurance|premium|lic|bajaj\\s+fin(?:ance|serv)|policybazaar|hdfc\\s+life',
  },
  {
    fits: ['health', 'medical', 'healthcare', 'medicine', 'fitness'],
    says: 'medicines?|doctor|hospital|clinic|pharmacy|chemist|medical|dentist|lab\\s+test|gym|yoga|dawai?|dawa|दवाई?|डॉक्टर|अस्पताल|apollo|pharmeasy|1mg|tata\\s?1mg|netmeds|medplus|practo|cult\\s?fit|lal\\s?path',
  },
  {
    fits: ['education', 'learning', 'school'],
    says: 'school|college|tuition|books?|course|exam|fees|फीस|स्कूल|किताब|udemy|coursera|byjus?|unacademy|physicswallah',
  },
  {
    fits: ['entertainment', 'subscriptions', 'fun', 'leisure'],
    says: 'movies?|cinema|concert|games?|netflix|prime\\s+video|hotstar|jiohotstar|spotify|youtube|sony\\s?liv|zee5|book\\s?my\\s?show|pvr|inox|steam|playstation|फिल्म',
  },
  {
    fits: ['shopping', 'clothes', 'electronics'],
    says: 'mobile\\s+phone|smart\\s?phone|phone|laptop|headphones?|earphones|charger|clothes|shirts?|jeans|jackets?|t\\s?shirts?|trousers?|sandals?|chappals?|shoes|dress|saree|kurta|watch|bag|furniture|gifts?|kapde|कपड़े|जूते|मोबाइल|फ़?ोन|amazon|flipkart|myntra|ajio|meesho|nykaa|croma|reliance\\s+(?:digital|trends)|trends|zara|h\\s?m|decathlon|ikea|lifestyle|westside|shoppers\\s+stop|tanishq',
  },
  {
    fits: ['personal care', 'beauty', 'grooming', 'self care'],
    says: 'haircut|salon|saloon|parlou?r|barber|spa|facial|waxing|manicure|pedicure|cosmetics|makeup|shaving|naai|urban\\s+company|lakme',
  },
  {
    fits: ['household', 'home', 'home services', 'maintenance', 'repairs'],
    says: 'maid|cook|plumber|electrician|carpenter|repairs?|cleaning|laundry|dry\\s?clean(?:ing|ers)?|dhobi|bai|pest\\s+control|painter|gardener|watchman',
  },
  {
    fits: ['investments', 'investment', 'savings', 'mutual funds', 'stocks'],
    says: 'sip|mutual\\s+funds?|stocks?|shares\\s+of|ppf|nps|gold\\s+bond|groww|zerodha|upstox|indmoney|kuvera|recurring\\s+deposit',
  },
  { fits: ['donations', 'charity', 'donation', 'gifts'], says: 'donat(?:ed|ions?)|charity|temple|mandir|daan|church|masjid|gurudwara|ngo' },
  { fits: ['pets', 'pet'], says: 'pet|dog|cat|vet|dog\\s+food|cat\\s+food|pet\\s+(?:food|shop)' },
  { fits: ['kids', 'children', 'baby', 'family'], says: 'diapers?|toys?|baby|kids|creche|daycare' },
  { fits: ['taxes', 'tax', 'bills'], says: 'income\\s+tax|property\\s+tax|road\\s+tax|gst\\s+payment|challan|traffic\\s+fine' },
  { fits: ['gifts', 'gift', 'shopping'], says: 'birthday\\s+gift|wedding\\s+gift|gift\\s+for|shagun' },
];

/** Too common in names to say anything. */
const COMMON = new Set(
  'kumar singh sharma india store stores shop mart services service private limited payment paid lent back from with bank transfer enterprises traders'.split(' '),
);

const INCOME_FITS = ['income', 'salary', 'earnings'];

const sameName = (a: string, b: string) => nameKey(a).replace(/s$/, '') === nameKey(b).replace(/s$/, '');

/** The user's first category whose name is one of `fits`, also as part of "Food & Dining". */
function firstFit(fits: string[], ctx: RuleContext): string {
  for (const fit of fits) {
    const exact = ctx.categories.find((c) => sameName(c.name, fit));
    if (exact) return exact.name;
  }
  for (const fit of fits) {
    const part = ctx.categories.find((c) => words(`${escapeRegex(fit)}s?`).test(nameKey(c.name)));
    if (part) return part.name;
  }
  return '';
}

/** The category given last time to exactly this name. */
export function usedBefore(description: string, income: boolean, ctx: RuleContext): string {
  const key = nameKey(description);
  const known = new Set(ctx.categories.map((c) => c.name));
  const before = ctx.history.find(
    (h) => (h.type === 'income') === income && known.has(h.category) && nameKey(h.description) === key,
  );
  return (key && before?.category) || '';
}

export function findCategory(
  description: string,
  text: string,
  kind: 'expense' | 'income' | 'split' | null,
  ctx: RuleContext,
): string {
  const income = kind === 'income';
  const key = nameKey(description);
  const known = new Set(ctx.categories.map((c) => c.name));
  const before = usedBefore(description, income, ctx);
  if (before) return before;

  const haystack = nameKey(`${description} ${text}`);
  if (income) {
    if (words('salary|wages|तनख्वाह|वेतन').test(haystack)) return firstFit(['salary', ...INCOME_FITS], ctx);
    return firstFit(INCOME_FITS, ctx);
  }

  const spending = ctx.categories.filter((c) => !INCOME_FITS.some((f) => sameName(f, c.name)));
  const named = spending
    .filter((c) => nameKey(c.name) && words(`${escapeRegex(nameKey(c.name).replace(/s$/, ''))}s?`).test(haystack))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (named) return named.name;

  // The longest match says most: "mobile recharge" over "mobile phone" over "phone".
  let best = { length: 0, fits: [] as string[] };
  for (const { says, fits } of KEYWORDS) {
    for (const m of haystack.matchAll(words(says, 'giu'))) {
      if (m[0].length > best.length) best = { length: m[0].length, fits };
    }
  }
  const fit = best.length ? firstFit(best.fits, { ...ctx, categories: spending }) : '';
  return fit || fromSimilarName(key, known, ctx);
}

/** Only when every earlier transaction sharing a word was given the same category. */
function fromSimilarName(key: string, known: Set<string>, ctx: RuleContext): string {
  const parts = key.split(' ').filter((w) => w.length >= 4 && !COMMON.has(w));
  if (!parts.length) return '';
  const found = new Set<string>();
  for (const h of ctx.history) {
    if (h.type === 'income' || !known.has(h.category)) continue;
    const other = nameKey(h.description).split(' ');
    if (parts.some((p) => other.includes(p))) found.add(h.category);
  }
  return found.size === 1 ? [...found][0] : '';
}
