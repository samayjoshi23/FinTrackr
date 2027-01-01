import { RuleContext } from '../models';
import { numbersToDigits } from '../rules/number.rule';
import { parseSentence } from './sentence.parser';

const ctx: RuleContext = {
  today: '2027-01-08', // a Friday
  categories: ['Food', 'Transport', 'Entertainment', 'Shopping', 'Bills', 'Health', 'Income'].map((name) => ({ name })),
  groups: [
    { id: 'g1', name: 'Home' },
    { id: 'g2', name: 'Goa trip' },
  ],
  history: [{ description: 'Ramesh', category: 'Bills', type: 'expense' }],
};

/** kind | amount | description | category | payment */
const short = (text: string, c = ctx) =>
  parseSentence(text, c).map((e) =>
    [e.kind, e.amount ?? `?${e.amountOptions.join('/')}`, e.description, e.category, e.payment].join(' | '),
  );

describe('numbers to digits', () => {
  it.each([
    ['five hundred', '500'],
    ['five hundred and fifty', '550'],
    ['five hundred fifty five', '555'],
    ['one thousand two hundred', '1200'],
    ['two hundred thousand', '200000'],
    ['two fifty', '250'],
    ['one twenty five', '125'],
    ['twenty five', '25'],
    ['1,00,000', '100000'],
    ['₹1,500.50', 'rs 1500.50'],
    ['1.5k', '1500'],
    ['2 lakh fifty thousand', '250000'],
    ['paid a hundred', 'paid a 100'],
    ['dhai sau', '250'],
    ['dedh hazaar', '1500'],
    ['saadhe teen sau', '350'],
    ['sava do sau', '225'],
    ['paune do sau', '175'],
    ['paanch sau pachaas', '550'],
    ['पाँच सौ', '500'],
    ['ढाई सौ', '250'],
    ['५०० रुपये', '500 रुपये'],
    ['200 300', '200 300'],
  ])('%s → %s', (said, digits) => {
    expect(numbersToDigits(said).trim()).toBe(digits.replace('1500.50', '1500.5'));
  });

  it('does not guess when part of a number was not understood', () => {
    expect(numbersToDigits('lunch pachpann sau')).toBe('lunch pachpann sau');
  });

  it('leaves small words that are not numbers', () => {
    expect(numbersToDigits('do this one')).toBe('do this one');
    expect(numbersToDigits('dost ke saath')).toBe('dost ke saath');
  });
});

describe('sentences', () => {
  it.each([
    // The three examples this was designed around.
    ['I have purchased a mobile phone worth 500, add it in expense.', ['expense | 500 | Mobile phone | Shopping | UPI']],
    ['Add 1000 as an income my friend gave me through UPI.', ['income | 1000 | From friend | Income | UPI']],
    ['Split 500 in my home group with everyone.', ['split | 500 |  |  | UPI']],

    ['450 lunch', ['expense | 450 | Lunch | Food | UPI']],
    ['Paid 1200 for electricity by card', ['expense | 1200 | Electricity | Bills | Card']],
    ['Spent rs. 300 on petrol yesterday', ['expense | 300 | Petrol | Transport | UPI']],
    ['Received 50,000 salary in bank', ['income | 50000 | Salary | Income | Bank']],
    ['Got 200 cashback', ['income | 200 | Cashback | Income | UPI']],
    ['got a haircut for 300 in cash', ['expense | 300 | Haircut |  | Cash']],
    ['Split 900 dinner in Goa trip group', ['split | 900 | Dinner | Food | UPI']],
    ['Add 600 groceries to Home group, split equally', ['split | 600 | Groceries | Food | UPI']],
    ['mobile recharge 299', ['expense | 299 | Mobile recharge | Bills | UPI']],
    ['2 coffees 300 cash', ['expense | 300 | 2 coffees | Food | Cash']],
    ['paid Ramesh 1200', ['expense | 1200 | Ramesh | Bills | UPI']],
    ['paid Suresh 1200', ['expense | 1200 | Suresh |  | UPI']],
    ['bought shoes 300 500', ['expense | ?300/500 | Shoes 300 500 | Shopping | UPI']],
    ['bread and butter 100', ['expense | 100 | Bread and butter | Food | UPI']],
    ['five hundred and fifty for lunch', ['expense | 550 | Lunch | Food | UPI']],
  ])('%s', (said, want) => {
    expect(short(said)).toEqual(want);
  });

  it.each([
    ['Maine dhai sau ki sabzi li', 'expense | 250 | Sabzi | Food | UPI'],
    ['Kal dost ne hazaar rupaye diye', 'income | 1000 | From dost | Income | UPI'],
    ['मैंने पाँच सौ का पेट्रोल लिया', 'expense | 500 | पेट्रोल | Transport | UPI'],
    ['Ghar wale group mein paanch sau baant do', 'split | 500 |  |  | UPI'],
  ])('Hindi: %s', (said, want) => {
    expect(short(said)).toEqual([want]);
  });

  it('reads several entries from one recording', () => {
    expect(
      short(
        'Paid 200 for lunch, 1,500 for electricity by card, got 1,000 from my friend, and split 900 dinner in Goa trip group',
      ),
    ).toEqual([
      'expense | 200 | Lunch | Food | UPI',
      'expense | 1500 | Electricity | Bills | Card',
      'income | 1000 | From friend | Income | UPI',
      'split | 900 | Dinner | Food | UPI',
    ]);
  });

  it.each([
    ['lunch 200 petrol 300', ['Lunch', 'Petrol']],
    ['paid 200 for lunch 300 for petrol', ['Lunch', 'Petrol']],
    ['bread 40 and butter 60', ['Bread', 'Butter']],
    ['I bought bread, butter and milk for 300', ['Bread and butter and milk']],
  ])('separates without commas: %s', (said, names) => {
    expect(parseSentence(said, ctx).map((e) => e.description)).toEqual(names);
  });

  it('understands dates and never takes them for amounts', () => {
    const date = (t: string) => parseSentence(t, ctx).map((e) => `${e.date} ${e.amount}`);
    expect(date('lunch 200 yesterday')).toEqual(['2027-01-07 200']);
    expect(date('on 5 January paid 300 for petrol')).toEqual(['2027-01-05 300']);
    expect(date('petrol 300 on december 25th')).toEqual(['2026-12-25 300']);
    expect(date('rent 9000 last monday')).toEqual(['2027-01-04 9000']);
    expect(date('lunch 200')).toEqual(['2027-01-08 200']);
    expect(date('yesterday paid 200 for lunch and 300 for petrol')).toEqual(['2027-01-07 200', '2027-01-07 300']);
  });

  it('finds the group, and leaves it open when unsure', () => {
    const group = (t: string, c = ctx) => parseSentence(t, c)[0].groupId;
    expect(group('split 500 in my home group with everyone')).toBe('g1');
    expect(group('ghar wale group mein 500 baant do')).toBe('g1');
    expect(group('split 500 cab')).toBeNull();
    const two = { ...ctx, groups: [...ctx.groups, { id: 'g3', name: 'Goa friends' }] };
    expect(group('split 500 cab in goa group', two)).toBeNull();
  });

  it('refuses what it cannot do instead of guessing', () => {
    const blocked = (t: string, c = ctx) => parseSentence(t, c)[0].blocked;
    expect(blocked('split 500 dinner with Riya')).toMatch(/couldn't find Riya/);
    expect(blocked('Amit owes me 500')).toMatch(/No money has moved/);
    expect(blocked('have to pay 500 rent tomorrow')).toMatch(/already happened/);
    expect(blocked('split 500 dinner in home group', { ...ctx, groups: [] })).toMatch(/any groups/);
    expect(blocked('home loan emi 20000')).toBeNull();
  });

  it('prefers the category used last time and only uses categories that exist', () => {
    const own = {
      ...ctx,
      categories: [{ name: 'Food' }, { name: 'Office lunches' }],
      history: [{ description: 'lunch', category: 'Office lunches', type: 'expense' }],
    };
    expect(parseSentence('lunch 200', own)[0].category).toBe('Office lunches');
    expect(parseSentence('petrol 200', own)[0].category).toBe('');
    expect(parseSentence('got 500 from mom', own)[0].category).toBe('');
  });

  it('returns nothing for empty talk', () => {
    expect(parseSentence('  ', ctx)).toEqual([]);
    expect(parseSentence('please add', ctx)).toEqual([]);
  });
});
