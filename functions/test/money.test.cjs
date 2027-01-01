const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp, db, reset, call, notificationsFor } = require('./fake-firebase.cjs');
const fns = require('../lib/index.js');

const DAY = 24 * 60 * 60 * 1000;
const transactions = () => Object.keys(db).filter((p) => p.startsWith('transactions/'));
beforeEach(reset);

describe('settling up in a group', () => {
  const SETTLEMENT = 'groups/g/settlements/s';
  const settle = (extra = {}) =>
    call(fns.recordGroupSettlement, 'debtor', {
      groupId: 'g',
      settlementId: 's',
      creditorId: 'creditor',
      debtorId: 'debtor',
      debtorName: 'Dee',
      amount: 50,
      currency: 'INR',
      ...extra,
    });

  beforeEach(() => {
    db['groups/g'] = { creatorId: 'debtor', activeMemberIds: ['debtor', 'creditor'] };
    db[SETTLEMENT] = { fromId: 'debtor', toId: 'creditor', amount: 50 };
    db['accounts/creditor'] = { ownerId: 'creditor', balance: 100 };
  });

  test('credits once, however often or quickly it is sent', async () => {
    await Promise.all([settle(), settle()]);
    await settle();
    assert.equal(db['accounts/creditor'].balance, 150);
    assert.equal(transactions().length, 1);
    assert.deepEqual(notificationsFor('creditor'), ['SETTLEMENT_DONE']);
  });

  test('does not credit again when the creditor deletes the transaction', async () => {
    await settle();
    delete db[transactions()[0]];
    await settle();
    assert.equal(db['accounts/creditor'].balance, 150);
  });

  test('recognises settlements credited before this fix', async () => {
    db['transactions/old'] = { accountId: 'creditor', amount: 50, linkedObject: { recordId: 's' } };
    await settle();
    assert.equal(db['accounts/creditor'].balance, 100);
  });

  test('notifies despite a malformed currency', async () => {
    await settle({ currency: 'not a code' });
    assert.deepEqual(notificationsFor('creditor'), ['SETTLEMENT_DONE']);
  });

  test('rejects an amount that differs from the record', async () => {
    await assert.rejects(settle({ amount: 500 }), { code: 'invalid-argument' });
    assert.equal(db['accounts/creditor'].balance, 100);
  });
});

describe('daily job', () => {
  const run = () => fns.scheduledDailyNotifications.run({});
  const account = (id, extra = {}) => {
    db[`accounts/${id}`] = { ownerId: id, name: id, balance: 1000, currency: 'INR', ...extra };
  };
  const schedule = (id, accountId, extra = {}) => {
    db[`recurring-transactions/${id}`] = {
      accountId,
      amount: 100,
      type: 'expense',
      isAutoPay: true,
      isActive: true,
      recurringFrequency: 'monthly',
      nextPaymentDate: Timestamp.fromMillis(Date.now() - DAY),
      ...extra,
    };
  };

  test('a malformed currency neither stops other accounts nor repeats the charge', async () => {
    account('bad', { currency: 'not a code' });
    account('good');
    schedule('r1', 'bad');
    schedule('r2', 'good');
    await run();
    await run();
    assert.equal(db['accounts/bad'].balance, 900);
    assert.equal(db['accounts/good'].balance, 900);
    assert.equal(transactions().length, 2);
    assert.deepEqual(notificationsFor('bad'), ['RECURRING_AUTOPAID']);
    assert.ok(db['recurring-transactions/r1'].nextPaymentDate.toMillis() > Date.now());
  });

  test('one broken schedule does not stop the next, and moves no money', async (t) => {
    t.mock.method(console, 'error', () => {});
    account('a');
    schedule('broken', 'a', { amount: 'lots' });
    schedule('fine', 'a');
    await run();
    assert.equal(db['accounts/a'].balance, 900);
    assert.equal(transactions().length, 1);
  });

  test('reminds about manual payments once a day', async () => {
    account('a');
    schedule('manual', 'a', { isAutoPay: false });
    await run();
    await run();
    assert.equal(db['accounts/a'].balance, 1000);
    assert.deepEqual(notificationsFor('a'), ['RECURRING_DUE']);
  });

  test('only notifies members who really joined', async () => {
    account('a', {
      members: [{ memberId: 'stranger', status: 'active' }],
      activeMemberIds: ['friend'],
    });
    schedule('manual', 'a', { isAutoPay: false });
    await run();
    assert.deepEqual(notificationsFor('friend'), ['RECURRING_DUE']);
    assert.deepEqual(notificationsFor('stranger'), []);
  });
});
