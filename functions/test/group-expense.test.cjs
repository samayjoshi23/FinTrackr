const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { db, reset, snap } = require('./fake-firebase.cjs');
const fns = require('../lib/index.js');

const EXPENSE = 'groups/g/expenses/e';
const TX = 'transactions/t';

/** Runs the trigger for a change that has already been saved, like the real one. */
const fire = (before) =>
  fns.onGroupExpenseWritten.run({
    params: { groupId: 'g', expenseId: 'e' },
    data: { before: { data: () => before }, after: snap(EXPENSE) },
  });
const change = (patch) => {
  const before = { ...db[EXPENSE] };
  if (patch) Object.assign(db[EXPENSE], patch);
  else delete db[EXPENSE];
  return () => fire(before);
};
const balance = () => db['accounts/a'].balance;

describe("the payer's own entry follows the group expense", () => {
  beforeEach(() => {
    reset();
    db['groups/g'] = { creatorId: 'bob', activeMemberIds: ['ann', 'bob'] };
    db[EXPENSE] = { amount: 60, paidById: 'ann', paidByIds: ['ann'], createdBy: 'ann' };
    db['accounts/a'] = { ownerId: 'ann', balance: 940 }; // 1000 minus the 60
    db[TX] = {
      accountId: 'a',
      amount: 60,
      type: 'expense',
      paidBy: 'ann',
      date: '2027-01-01',
      category: 'Dining',
      linkedObject: { type: 'group-expense', id: 'g', recordId: 'e' },
    };
  });

  test('deleting the expense refunds the payer once, however often the event arrives', async () => {
    const event = change(null);
    await Promise.all([event(), event()]);
    await event();
    assert.equal(balance(), 1000);
    assert.ok(db[TX].deletedAt);
    assert.ok(db[TX].purgeAt.toMillis() > Date.now());
    const report = Object.entries(db).find(([p]) => p.startsWith('monthlyReports/'))[1];
    assert.equal(report.totalExpense, 0);
  });

  test('a new amount moves the balance by the difference', async () => {
    await change({ amount: 100 })();
    assert.equal(db[TX].amount, 100);
    assert.equal(balance(), 900);
  });

  test('sharing the payment leaves the payer with their part', async () => {
    await change({ paidByIds: ['ann', 'bob'] })();
    assert.equal(db[TX].amount, 30);
    assert.equal(balance(), 970);
  });

  test('changing the payer and back again ends where it started', async () => {
    await change({ paidById: 'bob', paidByIds: ['bob'] })();
    assert.equal(balance(), 1000);
    await change({ paidById: 'ann', paidByIds: ['ann'] })();
    assert.equal(balance(), 940);
    assert.equal('deletedAt' in db[TX], false);
  });

  test('an older event arriving late uses what is saved now', async () => {
    const first = change({ amount: 80 });
    const second = change({ amount: 100 });
    await second();
    await first();
    assert.equal(db[TX].amount, 100);
    assert.equal(balance(), 900);
  });

  test('other edits, new expenses and nonsense amounts change nothing', async () => {
    await change({ description: 'x', paidByNames: ['Deleted User'] })();
    await fire(undefined);
    for (const amount of [-5, 0, NaN, '70', 1e12]) await change({ amount })();
    assert.equal(balance(), 940);
    assert.equal(db[TX].amount, 60);
  });

  test('an entry of another group, or a settlement, is left alone', async () => {
    db[TX].linkedObject.id = 'other';
    db['transactions/s'] = {
      ...db[TX],
      linkedObject: { type: 'group-settlement', id: 'g', recordId: 'e' },
    };
    await change(null)();
    assert.equal(balance(), 940);
  });

  test('removing the whole group does not refund what was spent in it', async () => {
    db['groups/g'].deleting = true;
    await change(null)();
    delete db['groups/g'];
    await fire({ amount: 60, paidByIds: ['ann'] });
    assert.equal(balance(), 940);
  });

  test('a payer whose account is gone does not stop anyone else', async () => {
    db['transactions/gone'] = { ...db[TX], accountId: 'missing' };
    await change(null)();
    assert.equal(balance(), 1000);
  });
});
