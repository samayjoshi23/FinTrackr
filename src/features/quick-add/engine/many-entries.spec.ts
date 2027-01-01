import { DEFAULT_CATEGORIES } from '../../categories/types';
import { RuleContext } from '../models';
import { parseSentence } from './sentence.parser';

/** Several entries in one recording, as speech recognition writes them: no commas, few capitals. */
const ctx: RuleContext = {
  today: '2027-01-01', // a Friday
  me: 'me',
  categories: DEFAULT_CATEGORIES,
  history: [],
  groups: [
    { id: 'flat', name: 'Flat', members: [{ id: 'me', name: 'Me' }, { id: 'r', name: 'Riya Shah' }] },
    { id: 'goa', name: 'Goa Trip', members: [{ id: 'me', name: 'Me' }, { id: 'k', name: 'Karan' }] },
  ],
};

const read = (text: string) =>
  parseSentence(text, ctx).map((e) =>
    [
      e.kind === 'income' ? '+' : e.kind === 'split' ? `${e.groupId}:` : '',
      `${e.amount} ${e.description}`,
      e.payment === 'UPI' ? '' : ` ${e.payment}`,
      e.date === ctx.today ? '' : ` ${e.date.slice(5)}`,
    ].join(''),
  );

describe('several entries in one recording', () => {
  it.each([
    ['lunch 200 petrol 300 by card and got 5000 salary', ['200 Lunch', '300 Petrol Card', '+5000 Salary']],
    ['lunch 200 by card petrol 300 cash chai 20', ['200 Lunch Card', '300 Petrol Cash', '20 Chai']],
    ['dinner 400 with card cab 200 upi', ['400 Dinner Card', '200 Cab']],
    ['paid 450 for lunch 300 for petrol and 1200 for electricity', ['450 Lunch', '300 Petrol', '1200 Electricity']],
    [
      'I spent 200 rupees on lunch then 300 rupees on petrol by card and after that bought milk for 60',
      ['200 Lunch', '300 Petrol Card', '60 Milk'],
    ],
    ['received salary 50000 paid rent 15000 paid electricity bill 1200 by card', ['+50000 Salary', '15000 Rent', '1200 Electricity bill Card']],
    ['swiggy ₹450 uber ₹230 amazon ₹1,299 by card', ['450 Swiggy', '230 Uber', '1299 Amazon Card']],
    ['lunch two hundred petrol three hundred fifty and rent fifteen thousand', ['200 Lunch', '350 Petrol', '15000 Rent']],
    ['200 lunch 300 petrol 50 chai', ['200 Lunch', '300 Petrol', '50 Chai']],
    ['lunch 200 and then um petrol 300 uh and chai 20', ['200 Lunch', '300 Petrol', '20 Chai']],
    ['yesterday dinner 800 today breakfast 120 and chai 20', ['800 Dinner 12-31', '120 Breakfast', '20 Chai']],
    [
      'yesterday I spent 800 on dinner and 200 on cab today I paid 150 for breakfast',
      ['800 Dinner 12-31', '200 Cab 12-31', '150 Breakfast'],
    ],
    ['monday lunch 200 tuesday dinner 300 wednesday cab 150', ['200 Lunch 12-28', '300 Dinner 12-29', '150 Cab 12-30']],
    ['split 900 for dinner in flat and bought milk', ['flat:900 Dinner', 'null Milk']],
    ['paid 200 and bought milk', ['200 Milk']],
    ['room no 204 for 1500 and dinner 300', ['1500 Room no 204', '300 Dinner']],
    ['lunch 200 in goa trip split and cab 400 split in flat', ['goa:200 Lunch', 'flat:400 Cab']],
    ['split 900 for dinner in flat and paid 300 for cab', ['flat:900 Dinner', '300 Cab']],
    ['aaj lunch pe 200 kharch kiye aur petrol 500 ka dalwaya aur salary 40000 aayi', ['200 Lunch', '500 Petrol', '+40000 Salary']],
    ['लंच 200 पेट्रोल 300 और चाय 20', ['200 लंच', '300 पेट्रोल', '20 चाय']],
    ['दूध 60 सब्जी 120 और ऑटो 80', ['60 दूध', '120 सब्जी', '80 ऑटो']],
    [
      'chai 20 samosa 30 auto 50 cash movie 400 card popcorn 250 dinner 900 upi parking 40 petrol 500 milk 60 medicine 150',
      ['20 Chai', '30 Samosa', '50 Auto Cash', '400 Movie Card', '250 Popcorn', '900 Dinner', '40 Parking', '500 Petrol', '60 Milk', '150 Medicine'],
    ],
  ])('%s', (said, rows) => expect(read(said)).toEqual(rows));

  it('asks before splitting what somebody else paid', () => {
    const [e] = parseSentence('Riya paid 600 for groceries in flat', ctx);
    expect(e).toMatchObject({ amount: 600, description: 'Groceries', groupId: 'flat', paidBy: ['r'], confirm: ['split'] });
  });
});
