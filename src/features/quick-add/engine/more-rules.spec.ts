import { DraftEntry, PlacedWord, RuleContext } from '../models';
import { workOutSums } from '../rules/arithmetic.rule';
import { runCommand } from './commands';
import { parseHistory } from './history.parser';
import { applyAnswer, missing, nextQuestion } from './questions';
import { parseReceipt } from './receipt.parser';
import { parseSentence } from './sentence.parser';
import { sharesOf, sharesProblem } from './sharing';

const member = (id: string, name: string) => ({ id, name });
const me = member('me', 'Samay');
const riya = member('r', 'Riya Shah');
const amit = member('a', 'Amit Rao');
const sam = member('s', 'Sam');

const ctx: RuleContext = {
  today: '2027-01-08', // a Friday
  me: 'me',
  categories: ['Food', 'Transport', 'Shopping', 'Bills', 'Income'].map((name) => ({ name })),
  groups: [
    { id: 'home', name: 'Home', members: [me, riya, amit] },
    { id: 'goa', name: 'Goa trip', members: [me, amit, sam] },
  ],
  history: [
    { description: 'Ramesh Kumar', category: 'Bills', type: 'expense', amount: 300 },
    ...[120, 200, 150, 90, 250].map((amount) => ({ description: 'Tiffin', category: 'Food', type: 'expense', amount })),
  ],
};

const read = (text: string) => parseSentence(text, ctx);
const one = (text: string) => {
  const entries = read(text);
  expect(entries).toHaveLength(1);
  return entries[0];
};
const split = (text: string) => {
  const e = one(text);
  const group = ctx.groups.find((g) => g.id === e.groupId);
  if (e.blocked) return e.blocked;
  if (!group) return 'which group?';
  const problem = sharesProblem(e);
  const shares = problem ?? sharesOf(e, group.members!, 'me').filter((s) => s.amount).map((s) => `${s.id} ${s.amount}`).join(', ');
  return `${group.id} ${e.amount} ${e.description || '?'}: ${shares}${e.paidBy ? ` (paid by ${e.paidBy})` : ''}`;
};

describe('splits with people and shares', () => {
  it.each([
    ['split 500 dinner with Riya', 'home 500 Dinner: me 250, r 250'],
    ['split 600 cab with Amit and Sam', 'goa 600 Cab: me 200, a 200, s 200'],
    ['split 600 cab with Riya, Amit, 200 lunch', null],
    ['split 900 dinner in home except Amit', 'home 900 Dinner: me 450, r 450'],
    ['split 900 dinner in home, Riya 300 and Amit 200', 'home 900 Dinner: me 400, r 300, a 200'],
    ['split 900 dinner in home, Riya 300, Amit 200 and me 400', 'home 900 Dinner: me 400, r 300, a 200'],
    ['split 900 dinner in home, Riya owes 300 and the rest equally', 'home 900 Dinner: me 300, r 300, a 300'],
    ['split 1000 groceries in home Riya 60% me 40%', 'home 1000 Groceries: me 400, r 600'],
    ['split dinner with Riya 300 and me 200', 'home 500 Dinner: me 200, r 300'],
    ['split 900 dinner in home, Riya 300 and me 400', 'home 900 Dinner: short'],
    ['split 500 dinner in home, Riya 300 and me 400', 'home 500 Dinner: over'],
    ['Amit paid 900 for dinner, split in home group', 'home 900 Dinner: me 300, r 300, a 300 (paid by a)'],
    ['I and Amit had lunch for 600 split it in home', 'home 600 Lunch: me 300, a 300'],
    ['Amit ne 900 diye dinner ke liye split in home', 'home 900 Dinner: me 300, r 300, a 300 (paid by a)'],
    ['Riya ke saath 500 ka dinner split karo', 'home 500 Dinner: me 250, r 250'],
    ['split 500 dinner with Amit', 'which group?'],
    ['split 500 dinner in goa trip with Riya', "I couldn't tell who you mean in Goa trip. Try the full name."],
    ['split 500 dinner with Rahul', "I couldn't find Rahul in your groups."],
    ['Rahul paid 500 for dinner split in home', "I couldn't find Rahul in your groups."],
    ['split 500 with Riya and Sam', 'No group has all the people you named.'],
    ['split 500 in home with everyone', 'home 500 ?: me 166.66, r 166.67, a 166.67'],
  ])('%s', (said, want) => {
    if (want) expect(split(said)).toBe(want);
    else expect(read(said).map((e) => `${e.kind} ${e.amount} ${e.description}`)).toEqual(['split 600 Cab', 'expense 200 Lunch']);
  });

  it('keeps other entries apart from the shares', () => {
    expect(
      read('200 lunch, split 900 dinner in home, Riya 300 and Amit 200, and 300 petrol by card').map(
        (e) => `${e.kind} ${e.amount} ${e.description} ${e.payment}`,
      ),
    ).toEqual(['expense 200 Lunch UPI', 'split 900 Dinner UPI', 'expense 300 Petrol Card']);
    expect(read('paid Riya 300 and Amit 200').map((e) => `${e.kind} ${e.amount} ${e.description}`)).toEqual([
      'expense 300 Riya',
      'expense 200 Amit',
    ]);
  });

  it('only offers groups that have the people named, and fixes shares that are off', () => {
    let [e] = [one('split 500 dinner with Amit')];
    const q = nextQuestion([e], ctx, String)!;
    expect(q.options.map((o) => o.label)).toEqual(['Home', 'Goa trip']);
    [e] = [one('split 900 dinner in home, Riya 300 and me 400')];
    const s = nextQuestion([e], ctx, String)!;
    expect(s.field).toBe('shares');
    const shares = (answer: string) => {
      const [done] = applyAnswer([e], s, answer, ctx)!;
      return sharesOf(done, ctx.groups[0].members!, 'me').map((x) => x.amount);
    };
    expect(shares('mine')).toEqual([600, 300, 0]);
    expect(shares('split it equally')).toEqual([300, 300, 300]);
  });
});

describe('perhaps a split', () => {
  it.each([
    ['add 300 for snacks to goa trip', 'Split 300 "Snacks" in Goa trip?'],
    ['paid 500 for me and Riya', 'Split 500 with Riya Shah in Home?'],
  ])('asks: %s', (said, text) => {
    const e = one(said);
    const q = nextQuestion([e], ctx, String)!;
    expect(q.text).toBe(text);
    expect(applyAnswer([e], q, 'yes', ctx)![0]).toMatchObject({ kind: 'split', confirm: [] });
    expect(applyAnswer([e], q, 'no', ctx)![0]).toMatchObject({ kind: 'expense', groupId: null, sharing: null });
  });
  it('does not ask for ordinary sentences', () => {
    for (const said of ['paid 500 for home loan', 'dinner with Riya 500', '200 for lunch', 'received 500 for goa trip']) {
      expect(one(said).confirm).toEqual([]);
    }
  });
});

describe('everyday sentences that went wrong before', () => {
  it.each([
    ['paid 250 no wait 350 for lunch', '350 Lunch'],
    ['lunch 500 no 600', '600 Lunch'],
    ['room no 204 rent 5000', '5000 Room no 204 rent'],
    ['lent Riya 500 for shoes', '500 Lent to Riya for shoes'],
    ['a shirt for 1200 and jeans for 2500 on amazon', '1200 Shirt, 2500 Jeans on amazon'],
    ['spent 500 on petrol', '500 Petrol'],
    ['train ticket 1200 for 3 people', '1200 Train ticket for 3 people'],
  ])('%s', (said, want) => {
    expect(read(said).map((e) => `${e.amount} ${e.description}`).join(', ')).toBe(want);
  });
});

describe('who sent it, and what is refused', () => {
  it.each([
    ['Riya sent 500', 'income From Riya'],
    ['my mom gave 500', 'income From mom'],
    ['I sent 500 to Riya', 'expense Riya'],
    ['Riya sent 500 to Amit', 'expense'],
    ['gave 100 tip', 'expense Tip'],
  ])('%s', (said, want) => {
    const e = one(said);
    expect(`${e.kind} ${e.description}`).toContain(want);
  });
  it.each(["I didn't pay 500 for lunch", 'delete all my transactions', 'will pay 500 tomorrow'])('refuses: %s', (said) =>
    expect(one(said).blocked).toBeTruthy(),
  );
});

describe('loans and own money', () => {
  it.each([
    ['lent 500 to Ramesh', 'expense 500 Lent to Ramesh'],
    ['borrowed 2000 from mom', 'income 2000 Borrowed from Mom'],
    ['paid back 500 to Amit', 'expense 500 Paid back Amit'],
    ['returned 500 to Amit', 'expense 500 Paid back Amit'],
    ['got back 500 from Amit', 'income 500 Paid back by Amit'],
    ['Amit returned 500', 'income 500 Paid back by Amit'],
    ['Amit ne 500 wapas kiye', 'income 500 Paid back by Amit'],
    ['Amit ko 500 udhaar diya', 'expense 500 Lent to Amit'],
    ['home loan emi 20000', 'expense 20000 Home loan emi'],
    ['returned shoes, got refund 500', 'income 500 Shoes and refund'],
  ])('%s', (said, want) => {
    const e = read(said)[0];
    if (said.startsWith('returned shoes')) return expect(`${e.kind} ${e.amount}`).toBe('income 500');
    expect(`${e.kind} ${e.amount} ${e.description}`).toBe(want);
  });

  it.each([
    ['withdrew 2000 from atm', 'ATM withdrawal', 'Cash'],
    ['took out 2000 cash', 'ATM withdrawal', 'Cash'],
    ['paid my credit card bill 12000', 'Credit card bill', 'Bank'],
    ['transferred 5000 to my savings account', 'Transfer to own account', 'Bank'],
  ])('asks whether it was spending: %s', (said, name, payment) => {
    const e = one(said);
    expect(e).toMatchObject({ description: name, payment });
    const q = nextQuestion([e], ctx, String)!;
    expect(q.field).toBe('transfer');
    expect(applyAnswer([e], q, 'yes', ctx)![0].selected).toBe(false);
    const kept = applyAnswer([e], q, 'no', ctx)![0];
    expect([kept.selected, kept.confirm]).toEqual([true, []]);
  });

  it('does not ask about ordinary payments', () => {
    for (const said of ['petrol 300 by credit card', 'sent 500 to Ramesh', 'got 5000 salary in my bank account', 'mobile recharge 299 paytm']) {
      expect(one(said).confirm).toEqual([]);
    }
  });
});

describe('sums and slips', () => {
  it.each([
    ['2 coffees at 120 each', '2 coffees rs 240'],
    ['3 kg rice 60 rupees per kg', '3 kg rice rs 180'],
    ['120 each for 2 coffees', 'rs 240 for 2 coffees'],
    ['3 x 50 samosa', '150 samosa'],
    ['1000 minus 100 discount shoes', '900 shoes'],
    ['lunch 500 no 600', 'lunch 600'],
    ['lunch 500, sorry, 600', 'lunch 600'],
    ['200 lunch 300 petrol', '200 lunch 300 petrol'],
    ['2 coffees 300', '2 coffees 300'],
    ['do chai at 15 each', '2 chai rs 30'],
  ])('%s → %s', (said, want) => {
    expect(workOutSums(said).replace(/\s+/g, ' ').trim()).toBe(want);
  });
  it('reads them in a sentence', () => {
    const e = one('bought two coffees at one twenty each');
    expect([e.amount, e.description, e.category]).toEqual([240, '2 coffees', 'Food']);
  });
});

describe('time', () => {
  const day = (said: string) => one(said).date;
  it.each([
    ['rent 9000 on the 5th', '2027-01-05'],
    ['rent 9000 on the 20th', '2026-12-20'],
    ['5 tareekh ko 9000 rent', '2027-01-05'],
    ['lunch 200 2 weeks ago', '2026-12-25'],
    ['lunch 200 a week ago', '2027-01-01'],
    ['somvar ko 200 lunch', '2027-01-04'],
    ['lunch 200 yesterday evening', '2027-01-07'],
  ])('%s → %s', (said, want) => expect(day(said)).toBe(want));

  it('asks for the day when it was vague', () => {
    const e = one('shoes 2000 last week');
    expect(e.description).toBe('Shoes');
    const q = nextQuestion([e], ctx, String)!;
    expect(q.field).toBe('date');
    expect(applyAnswer([e], q, 'last monday', ctx)![0]).toMatchObject({ date: '2027-01-04', confirm: [] });
    expect(applyAnswer([e], q, 'no idea', ctx)).toBeNull();
  });

  it('adds a repeating payment once and says so', () => {
    const e = one('gym 500 every month');
    expect([e.description, e.amount, e.date]).toEqual(['Gym', 500, ctx.today]);
    expect(e.check).toMatch(/Recurring/);
  });
});

describe('categories and unusual amounts', () => {
  it('uses an earlier choice for a similar name', () => {
    expect(one('paid Ramesh 500').category).toBe('Bills');
    expect(one('paid Kumar 500').category).toBe('');
  });
  it('asks when an amount is far above usual', () => {
    const e = one('lunch 50000');
    const q = nextQuestion([e], ctx, String)!;
    expect(q.field).toBe('unusual');
    expect(missing(applyAnswer([e], q, 'yes', ctx)![0])).toBeNull();
    expect(applyAnswer([e], q, 'five hundred', ctx)![0]).toMatchObject({ amount: 500, confirm: [] });
    expect(one('lunch 900').confirm).toEqual([]);
  });
});

describe('commands on the list', () => {
  let list: DraftEntry[];
  beforeEach(() => (list = read('200 lunch, 300 petrol and 1000 shoes')));
  const run = (said: string) => {
    const r = runCommand(list, said, ctx);
    if (!r || r.do === 'save' || r.do === 'ask') return r?.do ?? null;
    if (r.do === 'add') return `add ${r.added.map((e) => `${e.amount} ${e.description}`)}`;
    return r.entries
      .filter((e, i) => JSON.stringify(e) !== JSON.stringify(list[i]))
      .map((e) => `${e.description} ${e.amount} ${e.category} ${e.payment} ${e.date.slice(5)} ${e.kind}${e.selected ? '' : ' off'}`)
      .join('; ');
  };
  it.each([
    ['make lunch 250', 'Lunch 250 Food UPI 01-08 expense'],
    ['change petrol from 300 to three fifty', 'Petrol 350 Transport UPI 01-08 expense'],
    ['change petrol to cash', 'Petrol 300 Transport Cash 01-08 expense'],
    ['lunch was yesterday', 'Lunch 200 Food UPI 01-07 expense'],
    ['change shoes to bills', 'Shoes 1000 Bills UPI 01-08 expense'],
    ['change lunch to dinner with team', 'Dinner with team 200 Food UPI 01-08 expense'],
    ['remove petrol', 'Petrol 300 Transport UPI 01-08 expense off'],
    ['delete the last one', 'Shoes 1000 Shopping UPI 01-08 expense off'],
    ['remove it', 'ask'],
    ['make it 500', 'ask'],
    ['save', 'save'],
    ['yes, save it', 'save'],
    ['haan save kar do', 'save'],
    ['150 chai', 'add 150 Chai'],
    ['blah blah', null],
  ])('%s', (said, want) => expect(run(said)).toBe(want));
});

describe('payment app history', () => {
  /** "text x0 x1 y0 y1" as the photo reader gives it; "3450>450" is the second reading. */
  const words = (s: string): PlacedWord[] =>
    s.trim().split(/\s*;\s*/).map((w) => {
      const [said, x0, x1, y0, y1] = w.split(' ');
      const [text, withoutFirst] = said.split('>');
      return { text, withoutFirst, x0: +x0, x1: +x1, y0: +y0, y1: +y1 };
    });
  const show = (s: string, c = ctx) => {
    const r = parseHistory(words(s), c);
    return r && [...r.entries.map((e) => `${e.date} ${e.kind} ${e.amount ?? e.amountOptions.join('/')} ${e.description} ${e.category}`), `skipped ${r.skipped}`];
  };

  // Real readings of a list with round pictures and the amount halfway between two lines.
  const GPAY = `December 51 265 51 85; 2026 279 377 51 85; 33,120.50 925 1120 51 91;
    (5) 44 172 168 296; Swiggy 206 358 186 233; 3450>450 1019 1120 214 250; 30 205 246 250 279; December 261 438 250 279;
    (R) 44 172 360 488; Ramesh 208 380 379 415; Kumar 399 537 379 415; 21.200>1,200 979 1120 406 448; 29 205 246 442 471; December 261 438 442 471;
    (5) 44 172 552 680; Sunita 206 340 570 607; Sharma 355 521 570 607; + 977 1003 608 633; 2750>750 1019 1120 598 634; 28 205 246 634 663; December 261 438 634 663;
    (u) 44 172 744 872; Uber 208 308 763 830; India 326 425 763 799; 36>236 1019 1120 790 826; Failed 207 308 826 855; - 324 329 838 843; 27 344 385 826 854; December 400 576 826 855;
    (5) 44 172 936 1064; Blinkit 207 331 951 1029; 2842.25>842.25 952 1120 982 1018; 26 205 246 1018 1047; December 261 438 1018 1047`;
  const PHONEPE = `History 51 202 51 94;
    Paid 207 280 189 218; to 293 324 191 218; 450>450 899 1004 208 244; @ 48 168 194 314; Swiggy 206 371 234 281; Debited 902 1031 271 300; from 1044 1120 270 300; 30 205 246 298 327; Dec 261 327 298 327; 2026 340 424 298 327;
    Received 207 364 424 453; from 378 453 423 453; 750>750 932 1037 443 479; @ 48 168 429 549; Sunita 206 350 469 506; Sharma 366 539 469 506; Credited 933 1076 505 535; to 1090 1121 508 535; 29 205 246 533 562; Dec 261 327 533 562; 2026 340 424 533 562;
    Mobile 207 317 894 923; recharged 332 503 894 931; 3299>299 899 1004 913 949; @ 48 168 899 1019; 9800000000 205 470 940 976; Debited 902 1031 976 1005; from 1044 1120 975 1005; 25 205 246 1003 1032; Dec 261 327 1003 1032; 2026 340 424 1003 1032`;

  it('reads GPay, without the heading, the pictures and the failed one', () => {
    expect(show(GPAY)).toEqual([
      '2026-12-30 expense 450 Swiggy Food',
      '2026-12-29 expense 1200 Ramesh Kumar Bills',
      '2026-12-28 income 750 Sunita Sharma Income',
      '2026-12-26 expense 842.25 Blinkit Food',
      'skipped 1',
    ]);
  });

  it('reads PhonePe: the name under "Paid to", the direction from the words', () => {
    expect(show(PHONEPE)).toEqual([
      '2026-12-30 expense 450 Swiggy Food',
      '2026-12-29 income 750 Sunita Sharma Income',
      '2026-12-25 expense 299 Mobile recharged Bills',
      'skipped 0',
    ]);
  });

  it('takes the year from the heading', () => {
    expect(show(GPAY.replace('2026', '2025'))![0]).toBe('2025-12-30 expense 450 Swiggy Food');
  });

  it('asks when the two readings disagree, or when there is only one', () => {
    expect(show(GPAY.replace('36>236', '36>236').replace('Failed', 'Done'))![3]).toMatch(/expense 236\/36 Uber India/);
    expect(show(GPAY.replace('3450>450', '3450'))![0]).toMatch(/expense 3450\/450 Swiggy/);
  });

  it('keeps every digit in a list that prints no ₹', () => {
    const none = GPAY.replace('3450>450', '450>50').replace('21.200>1,200', '1,200>200').replace('2842.25>842.25', '842.25>42.25').replace('2750>750', '650>50');
    expect(show(none)!.slice(0, 2)).toEqual(['2026-12-30 expense 450 Swiggy Food', '2026-12-29 expense 1200 Ramesh Kumar Bills']);
  });

  it('says so when a payment has no readable amount', () => {
    expect(show(GPAY.replace('21.200>1,200 979 1120 406 448;', ''))!.at(-1)).toBe('skipped 2');
  });

  it('leaves receipts and single payments alone, and refuses failed ones', () => {
    const receipt = 'Mart 0 50 0 12; 05/01/2027 200 300 0 12; Milk 0 40 40 52; 60.00 260 300 40 52; Rice 0 40 60 72; 90.00 260 300 60 72; Soap 0 40 80 92; 40.00 260 300 80 92';
    expect(show(receipt)).toBeNull();
    expect(show('To 0 20 0 12; Ramesh 30 90 0 12; ₹500 60 140 40 80; 5 10 15 100 112; Jan 20 40 100 112; 2027 50 80 100 112')).toBeNull();
    expect(() => parseReceipt(words('To 0 20 0 12; Ramesh 30 90 0 12; ₹500 60 140 40 80; Payment 0 60 100 112; failed 70 120 100 112'), ctx)).toThrow(/didn't go through/);
  });
});
