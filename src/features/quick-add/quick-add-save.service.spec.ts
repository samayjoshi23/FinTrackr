import { TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { NetworkService } from '../../core/offline/network.service';
import { Account } from '../../shared/models/account.model';
import { Group } from '../../shared/models/group.model';
import { AccountsService } from '../accounts/accounts.service';
import { GroupCloudFunctionsService } from '../groups/group-cloud-functions.service';
import { GroupExpensesService } from '../groups/group-expenses.service';
import { ReportsService } from '../reports/reports.service';
import { TransactionsService } from '../transactions/transactions.service';
import { sharesOf } from './engine/sharing';
import { DraftEntry, newDraft } from './models';
import { QuickAddSaveService, SaveOptions } from './quick-add-save.service';
import { addMissed } from './readers/image.reader';
import { joinResults } from './readers/speech.reader';

const draft = (patch: Partial<DraftEntry>) =>
  newDraft('speech', '2027-01-05', {
    kind: 'expense',
    amount: 100,
    description: 'Lunch',
    category: 'Food',
    payment: 'UPI',
    ...patch,
  });

describe('saving quick-add entries', () => {
  let log: string[];
  let created: Record<string, unknown>[];
  let expenses: { amount: number; splits: unknown[] }[];
  let failOn: string;
  let online: boolean;
  let entries: DraftEntry[];
  let options: SaveOptions;

  const save = () => TestBed.inject(QuickAddSaveService).saveAll(entries, options);
  const settle = () => new Promise((r) => setTimeout(r));

  beforeEach(() => {
    log = [];
    created = [];
    expenses = [];
    failOn = '';
    online = true;
    TestBed.configureTestingModule({
      providers: [
        { provide: Auth, useValue: { currentUser: { uid: 'me', displayName: 'Me' } } },
        { provide: NetworkService, useValue: { isOnline: () => online } },
        {
          provide: AccountsService,
          useValue: {
            adjustBalanceForTransaction: async (_: string, n: number, t: string) => void log.push(`balance ${t} ${n}`),
          },
        },
        {
          provide: TransactionsService,
          useValue: {
            createTransaction: async (tx: Record<string, unknown>) => {
              if (tx['description'] === failOn) throw new Error('nope');
              log.push(`tx ${tx['description']}`);
              created.push(tx);
              return tx;
            },
          },
        },
        {
          provide: ReportsService,
          useValue: { applyTransactionDelta: async (d: { tx: { date: string } }) => void log.push(`report ${d.tx.date}`) },
        },
        {
          provide: GroupExpensesService,
          useValue: {
            addExpense: async (input: { amount: number; splits: unknown[] }) => {
              expenses.push(input);
              return { ...input, id: 'e1' };
            },
          },
        },
        { provide: GroupCloudFunctionsService, useValue: {} },
      ],
    });
    options = {
      account: { id: 'a1', uid: 'a1', accountType: 'single-user' } as Account,
      categories: [{ name: 'Food', icon: 'food' }] as SaveOptions['categories'],
      groups: [
        {
          id: 'g1',
          name: 'Home',
          currency: 'INR',
          members: [
            { memberId: 'x', memberDisplayName: 'X', isActive: true },
            { memberId: 'me', memberDisplayName: 'Me', isActive: true },
            { memberId: 'gone', memberDisplayName: 'Gone', isActive: false },
          ],
        } as unknown as Group,
      ],
      statementInBalance: false,
      onChange: (id, patch) => (entries = entries.map((e) => (e.id === id ? { ...e, ...patch } : e))),
    };
  });

  it('saves one after another, moves the balance, and sums each month once', async () => {
    entries = [draft({ description: 'A' }), draft({ description: 'B', kind: 'income', amount: 5 })];
    expect(await save()).toEqual({ saved: 2, failed: 0 });
    await settle();
    expect(log).toEqual(['tx A', 'balance expense 100', 'tx B', 'balance income 5', 'report 2027-01-05']);
    expect(created[0]).toMatchObject({ accountId: 'a1', icon: 'food', source: 'UPI', date: '2027-01-05', type: 'expense' });
    expect(created[0]).not.toHaveProperty('paidBy');
  });

  it('updates the reports for every entry while offline', async () => {
    online = false;
    entries = [draft({ description: 'A' }), draft({ description: 'B' })];
    await save();
    await settle();
    expect(log.filter((l) => l.startsWith('report'))).toHaveLength(2);
  });

  it('leaves the balance alone for statement entries it already includes, and only those', async () => {
    entries = [draft({ origin: 'statement' }), draft({ origin: 'speech', amount: 7 })];
    options.statementInBalance = true;
    await save();
    expect(log.filter((l) => l.startsWith('balance'))).toEqual(['balance expense 7']);
  });

  it('carries on after a failure and saves only the failed one on retry', async () => {
    entries = [draft({ description: 'A' }), draft({ description: 'B' }), draft({ description: 'C' })];
    failOn = 'B';
    expect(await save()).toEqual({ saved: 2, failed: 1 });
    expect(entries.map((e) => e.status)).toEqual(['saved', 'failed', 'saved']);
    failOn = '';
    expect(await save()).toEqual({ saved: 1, failed: 0 });
    expect(created.map((t) => t['description'])).toEqual(['A', 'C', 'B']);
  });

  it('skips unticked, unfinished and refused entries', async () => {
    entries = [draft({ selected: false }), draft({ amount: null }), draft({ blocked: 'Loans' }), draft({ category: '' })];
    expect(await save()).toEqual({ saved: 0, failed: 0 });
    expect(created).toEqual([]);
  });

  it('splits with active members only, and a retry does not add the group expense twice', async () => {
    entries = [draft({ kind: 'split', groupId: 'g1', amount: 501 })];
    failOn = 'Lunch';
    expect((await save()).failed).toBe(1);
    failOn = '';
    expect((await save()).saved).toBe(1);
    expect(expenses).toHaveLength(1);
    expect(expenses[0].splits).toEqual([
      { memberId: 'me', memberName: 'Me', amount: 250.5, isPaid: true },
      { memberId: 'x', memberName: 'X', amount: 250.5, isPaid: false },
    ]);
    expect(created[0]).toMatchObject({
      type: 'expense',
      paidBy: 'me',
      linkedObject: { type: 'group-expense', id: 'g1', recordId: 'e1' },
    });
  });

  it('only adds to the group when somebody else paid', async () => {
    entries = [draft({ kind: 'split', groupId: 'g1', amount: 500, paidBy: ['x'] })];
    expect(await save()).toEqual({ saved: 1, failed: 0 });
    await settle();
    expect(expenses[0]).toMatchObject({ paidById: 'x', paidByName: 'X', paidByIds: ['x'] });
    expect(expenses[0].splits).toEqual([
      { memberId: 'me', memberName: 'Me', amount: 250, isPaid: false },
      { memberId: 'x', memberName: 'X', amount: 250, isPaid: true },
    ]);
    expect(log).toEqual([]); // no transaction, no balance, no report
  });

  it('saves exact shares', async () => {
    const sharing = { people: null, except: [], restEqually: false, shares: [{ who: ['x'], value: 120, percent: false }] };
    entries = [draft({ kind: 'split', groupId: 'g1', amount: 500, sharing })];
    await save();
    expect((expenses[0].splits as { amount: number }[]).map((s) => s.amount)).toEqual([380, 120]);
  });
});

describe('sharing', () => {
  const members = ['a', 'b', 'c'].map((id) => ({ id, name: id }));
  const none = { people: null, except: [] as string[][], shares: [], restEqually: false };
  const amounts = (amount: number, sharing: Partial<DraftEntry['sharing']> = {}) =>
    sharesOf({ amount, sharing: { ...none, ...sharing } }, members, 'a').map((s) => s.amount);
  const share = (who: 'me' | string[], value: number, percent = false) => ({ who, value, percent });

  it.each([
    ['equally, with the rounding on the user', amounts(100), [33.34, 33.33, 33.33]],
    ['only some people', amounts(100, { people: [['b']] }), [50, 50, 0]],
    ['everyone but one', amounts(100, { except: [['c']] }), [50, 50, 0]],
    ['the rest is the users', amounts(100, { shares: [share(['b'], 30)] }), [70, 30, 0]],
    ['the rest equally', amounts(100, { shares: [share(['b'], 30)], restEqually: true }), [35, 30, 35]],
    ['all exact', amounts(100, { shares: [share('me', 20), share(['b'], 30), share(['c'], 50)] }), [20, 30, 50]],
    ['percent', amounts(99.99, { shares: [share('me', 50, true), share(['b'], 50, true)] }), [49.99, 50, 0]],
  ])('%s', (_, got, want) => {
    expect(got).toEqual(want);
    expect(Math.round(got.reduce((a, b) => a + b, 0) * 100)).toBe(Math.round(want.reduce((a, b) => a + b, 0) * 100));
  });
});

describe('joining what was read or heard', () => {
  const heard = (...t: string[]) => joinResults(t.map((transcript) => ({ isFinal: true, 0: { transcript } })));

  it('drops the repeats Chrome on Android sends', () => {
    expect(heard('paid', 'paid 200', 'paid 200 for lunch')).toBe('paid 200 for lunch');
    expect(heard('200 lunch', ' 300 petrol')).toBe('200 lunch 300 petrol');
  });

  it('adds only words from places not read before', () => {
    const at = (text: string, x0: number, y0: number) => ({ text, x0, x1: x0 + 50, y0, y1: y0 + 20 });
    const rows = [at('551.25', 100, 0)];
    expect(addMissed(rows, [at('551', 100, 2), at('500', 100, 60)]).map((w) => w.text)).toEqual(['551.25', '500']);
  });
});
