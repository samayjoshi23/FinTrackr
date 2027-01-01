import { PlacedWord, RuleContext } from '../models';
import { readNarration } from '../rules/narration.rule';
import { parseCsv, toCsv } from './csv';
import { markDuplicates } from './duplicates';
import { applyAnswer, isReady, nextQuestion } from './questions';
import { parseReceipt } from './receipt.parser';
import { parseStatement } from './statement.parser';
import { wordsToStatement } from './word-table';

const ctx: RuleContext = {
  today: '2027-01-08',
  categories: ['Food', 'Transport', 'Shopping', 'Bills', 'Income'].map((name) => ({ name })),
  groups: [],
  history: [],
};
const read = (csv: string) => parseStatement(parseCsv(csv), ctx);
const short = (csv: string) =>
  read(csv).entries.map((e) =>
    [e.date, e.kind, e.amount ?? `?${e.amountOptions.join('/')}`, e.description, e.category, e.payment].join(' | '),
  );

const HDFC = `Statement of account,,,,,,
Name: Someone,,,,,,

Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
01/01/27,UPI-SWIGGY-SWIGGY@YBL-YESB0000001-612345678901-PAYMENT,0000612345,01/01/27,450.00,,"9,550.00"
02/01/27,"NEFT CR-CITI0000001-ACME CORP-SALARY JAN, 2027",N123,02/01/27,,"50,000.00","59,550.00"
03/01/27,POS 416021XXXXXX1234 AMAZON RETAIL,000,03/01/27,"1,299.00",,"58,251.00"
04/01/27,UPI-RAMESH KUMAR-9876543210@AIRTEL-AIRP0000001-612345678902-UPI,000,04/01/27,200.00,,"58,051.00"
`;

/** Lays cells out like a page: `x` is where each cell starts. */
function page(lines: [number, string][][], height = 10): PlacedWord[] {
  return lines.flatMap((cells, row) =>
    cells.flatMap(([x, text]) => {
      let at = x;
      return text.split(' ').map((t) => {
        const w = { text: t, x0: at, x1: at + t.length * 6, y0: row * 14, y1: row * 14 + height };
        at = w.x1 + 4;
        return w;
      });
    }),
  );
}

describe('csv', () => {
  it('reads quotes, line breaks in cells and other separators', () => {
    expect(parseCsv('\uFEFFa,"b, ""c""",d\r\n1,"two\nlines",3\r\n')).toEqual([
      ['a', 'b, "c"', 'd'],
      ['1', 'two\nlines', '3'],
    ]);
    expect(parseCsv('a;b;c\n1;2,5;3')).toEqual([['a', 'b', 'c'], ['1', '2,5', '3']]);
  });

  it('writes what it can read back', () => {
    const rows = [['a', 'b, "c"'], ['', 'x\ny']];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
});

describe('statements', () => {
  it('reads a bank CSV with lines above the heading', () => {
    expect(short(HDFC)).toEqual([
      '2027-01-01 | expense | 450 | Swiggy | Food | UPI',
      '2027-01-02 | income | 50000 | Acme Corp | Income | Bank',
      '2027-01-03 | expense | 1299 | Amazon Retail | Shopping | Card',
      '2027-01-04 | expense | 200 | Ramesh Kumar |  | UPI',
    ]);
    expect(read(HDFC).verified).toBe(true);
  });

  it('takes the direction from a Dr/Cr column, a sign or the balance', () => {
    expect(short('Date,Details,Amount,Type\n01/01/2027,UPI/DR/123456/ZOMATO,100,DR\n02/01/2027,Refund,40,CR')).toEqual([
      '2027-01-01 | expense | 100 | Zomato | Food | UPI',
      '2027-01-02 | income | 40 | Refund | Income | Bank',
    ]);
    expect(read('Date,Details,Amount\n01/01/2027,Uber,-100\n02/01/2027,Refund,+40').entries.map((e) => e.kind)).toEqual(['expense', 'income']);
    const byBalance = read(
      'Date,Details,Amount,Balance\n,Opening Balance,,1000\n01/01/2027,Uber,100,900\n02/01/2027,Refund,40,940\n03/01/2027,Tea,40,900',
    );
    expect(byBalance.entries.map((e) => e.kind)).toEqual(['expense', 'income', 'expense']);
  });

  it('asks for the direction when nothing shows it', () => {
    const { entries, verified } = read('Date,Details,Amount\n01/01/2027,Uber,100');
    expect(entries[0].kind).toBeNull();
    expect(verified).toBe(false);
    const q = nextQuestion(entries, ctx, String)!;
    expect(q.field).toBe('kind');
    const done = applyAnswer(entries, q, 'expense', ctx)!;
    expect(done[0]).toMatchObject({ kind: 'expense', category: 'Transport' });
    expect(isReady(done[0])).toBe(true);
  });

  it('works with the newest row first', () => {
    const r = read('Date,Details,Debit,Credit,Balance\n03/01/2027,Tea,20,,880\n02/01/2027,Cab,100,,900\n01/01/2027,Gift,,500,1000');
    expect(r.verified).toBe(true);
    expect(r.entries.every((e) => e.amount !== null)).toBe(true);
  });

  it('offers both amounts when one does not match the balance', () => {
    const misread = HDFC.replace('"1,299.00"', '"1,799.00"');
    const e = read(misread).entries[2];
    expect([e.amount, e.amountOptions]).toEqual([null, [1799, 1299]]);
  });

  it('does not ask when only a balance was misread', () => {
    const misread = HDFC.replace('"59,550.00"', '"59,560.00"');
    expect(read(misread).entries.every((e) => e.amount !== null)).toBe(true);
  });

  it('puts an amount in the right direction if the columns were mixed up', () => {
    const swapped = HDFC.replace('"1,299.00",,', ',"1,299.00",');
    expect(read(swapped).entries[2].kind).toBe('expense');
  });

  it('skips totals, future dates and unreadable rows', () => {
    const r = read('Date,Details,Debit,Credit\n01/01/2027,Tea,20,\n01/01/2030,Odd,20,\n02/01/2027,Nothing,,\nTotal,Total,40,');
    expect(r.entries).toHaveLength(1);
    expect(r.unread).toBe(2);
  });

  it('notices month-first dates', () => {
    expect(read('Date,Details,Debit\n01/05/2027,Tea,20\n12/25/2026,Cab,30').entries.map((e) => e.date)).toEqual([
      '2027-01-05',
      '2026-12-25',
    ]);
  });

  it('explains when a file has no usable columns', () => {
    expect(() => read('Name,Age\nA,3')).toThrow(/date and amount columns/);
  });
});

describe('narrations', () => {
  it.each([
    ['UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment', 'Swiggy', 'UPI'],
    ['TO TRANSFER-UPI/DR/412345678901/RAMESH K/SBIN/ramesh@oksbi/rent', 'Ramesh K', 'UPI'],
    ['UPI/412345678901/Payment from Ph/q12345678@ybl/YES BANK LTD', 'q12345678@ybl', 'UPI'],
    ['UPI/412345678901/Payment from Ph/sunita.k21@ybl/YES BANK LTD', 'Sunita K', 'UPI'],
    ['IMPS/P2A/412345678901/SUNITA SHARMA/HDFC/', 'Sunita Sharma', 'Bank'],
    ['ATM WDL 1234 ANDHERI', 'ATM withdrawal', 'Cash'],
    ['VISA-POS/NETFLIX COM/MUMBAI', 'Netflix Com', 'Card'],
  ])('%s', (raw, description, payment) => {
    expect(readNarration(raw)).toEqual({ description, payment });
  });
});

describe('pages to rows', () => {
  const statement = page([
    [[0, 'Date'], [80, 'Description'], [300, 'Debit'], [380, 'Credit'], [460, 'Balance']],
    [[0, '01/01/2027'], [80, 'UPI/DR/412345678901/SWIGGY'], [300, '450.00'], [450, '9,550.00']],
    [[80, 'YESB/Payment']],
    [[0, '02 Jan 2027'], [80, 'Refund from store'], [375, '1,000.00'], [450, '10,550.00']],
    [[0, 'Page 1 of 1']],
  ]);

  it('rebuilds the columns and joins wrapped descriptions', () => {
    const rows = wordsToStatement(statement)!;
    expect(rows.slice(1)).toEqual([
      ['01/01/2027', 'UPI/DR/412345678901/SWIGGY YESB/Payment', '450.00', '', '', '', '9,550.00'],
      ['02 Jan 2027', 'Refund from store', '', '1,000.00', '', '', '10,550.00'],
    ]);
    const { entries } = parseStatement(parseCsv(toCsv(rows)), ctx);
    expect(entries.map((e) => [e.kind, e.amount, e.category])).toEqual([
      ['expense', 450, 'Food'],
      ['income', 1000, 'Income'],
    ]);
  });

  it('joins words that the bank cut at the edge of the column', () => {
    const rows = wordsToStatement(
      page([
        [[0, '01/01/2027'], [80, 'UPI/RAMESH KUMA'], [300, '20.00'], [450, '980.00']],
        [[80, 'R/SBIN']],
        [[0, '02/01/2027'], [80, 'UPI/SUNITA SHAR'], [300, '100.00'], [450, '880.00']],
        [[80, 'MA/ICIC']],
      ]),
    )!;
    expect(rows.slice(1).map((r) => r[1])).toEqual(['UPI/RAMESH KUMAR/SBIN', 'UPI/SUNITA SHARMA/ICIC']);
  });

  it('uses the balance when the heading was cut off', () => {
    const rows = wordsToStatement(
      page([
        [[0, '01/01/2027'], [80, 'Tea'], [300, '20.00'], [450, '980.00']],
        [[0, '02/01/2027'], [80, 'Cab'], [300, '100.00'], [450, '880.00']],
        [[0, '03/01/2027'], [80, 'Refund'], [300, '50.00'], [450, '930.00']],
      ]),
    )!;
    expect(parseStatement(parseCsv(toCsv(rows)), ctx).entries.map((e) => e.kind)).toEqual([null, 'expense', 'income']);
  });

  it('does not take a receipt for a statement', () => {
    expect(wordsToStatement(page([[[0, 'Fresh Mart']], [[0, '05/01/2027']], [[0, 'Total'], [100, '250.00']]]))).toBeNull();
  });
});

describe('receipts', () => {
  it('saves one entry with the total, not the sub total', () => {
    const [e] = parseReceipt(
      page([
        [[0, 'FRESH MART SUPERMARKET']],
        [[0, 'Tax Invoice']],
        [[0, 'Date: 05/01/2027 18:20']],
        [[0, 'Milk'], [200, '60.00']],
        [[0, 'Sub Total'], [200, '310.00']],
        [[0, 'GST'], [200, '15.50']],
        [[0, 'Grand Total'], [200, '325.50']],
        [[0, 'Cash'], [200, '500.00']],
        [[0, 'Change'], [200, '174.50']],
      ]),
      ctx,
    );
    expect(e).toMatchObject({ kind: 'expense', amount: 325.5, date: '2027-01-05', category: 'Food', payment: 'Cash' });
    expect(e.description).toBe('FRESH MART SUPERMARKET');
  });

  it('asks when the rupee sign may have been read as a digit', () => {
    const [e] = parseReceipt(page([[[0, 'Paid to Ramesh']], [[0, '2500']], [[0, '5 Jan 2027, 6:20 pm']]]), ctx);
    expect(e).toMatchObject({ amount: null, amountOptions: [2500, 500], description: 'Ramesh', date: '2027-01-05' });
  });

  it('returns nothing when there is no amount', () => {
    expect(parseReceipt(page([[[0, 'Hello there']]]), ctx)).toEqual([]);
  });
});

describe('duplicates and questions', () => {
  it('unticks only as many rows as already exist', () => {
    const { entries } = read('Date,Details,Debit\n01/01/2027,Tea,20\n01/01/2027,Tea,20\n02/01/2027,Cab,20');
    markDuplicates(entries, [{ date: '2027-01-01', amount: 20, type: 'expense' }]);
    expect(entries.map((e) => e.selected)).toEqual([false, true, true]);
  });

  it('asks once for every row with the same name', () => {
    const { entries } = read('Date,Details,Debit\n01/01/2027,Ramesh,20\n02/01/2027,RAMESH,30\n03/01/2027,Suresh,20');
    const q = nextQuestion(entries, ctx, String)!;
    expect(q.entryIds).toHaveLength(2);
    const done = applyAnswer(entries, q, 'Food', ctx)!;
    expect(done.map((e) => e.category)).toEqual(['Food', 'Food', '']);
  });

  it('takes a spoken choice as well as a tapped one', () => {
    const { entries } = read('Date,Details,Debit\n01/01/2027,Ramesh,20');
    const q = nextQuestion(entries, ctx, String)!;
    const category = (said: string) => applyAnswer(entries, q, said, ctx)?.[0].category;
    expect(category('put it in transport please')).toBe('Transport');
    expect(category('groceries')).toBe('Food');
    expect(category('umm')).toBeUndefined();
    const kind = { ...q, field: 'kind' as const, options: [{ label: 'Money out', value: 'expense' }, { label: 'Money in', value: 'income' }] };
    expect(applyAnswer(entries, kind, 'I paid it', ctx)![0].kind).toBe('expense');
    expect(applyAnswer(entries, kind, 'money in', ctx)![0].kind).toBe('income');
  });

  it('reads spoken amounts and rejects nonsense', () => {
    const { entries } = read('Date,Details,Debit\n01/01/2027,Tea,20');
    const q = { field: 'amount' as const, entryIds: [entries[0].id], text: '', options: [], typed: true };
    expect(applyAnswer(entries, q, 'four hundred fifty', ctx)![0].amount).toBe(450);
    expect(applyAnswer(entries, q, 'umm', ctx)).toBeNull();
  });
});
