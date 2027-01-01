const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { db, reset } = require('./fake-firebase.cjs');
const { recomputeMonthlyReportForAccount } = require('../lib/monthly-report-sync.js');
const { istMonthKey } = require('../lib/time-ist.js');

const NOW = istMonthKey();
const PAST = '2020-01';
const row = (name, amount, budget) => ({ name, amount, budget, used: 0, overspent: false });
const build = async (month = NOW) => {
  await recomputeMonthlyReportForAccount('a', 'u', month);
  return Object.keys(db)
    .filter((p) => p.startsWith('monthlyReports/'))
    .map((p) => db[p])
    .find((r) => r.month === month);
};
const spend = (id, category, amount, month = NOW) =>
  (db[`transactions/${id}`] = {
    accountId: 'a',
    date: `${month}-01`,
    type: 'expense',
    category,
    amount,
  });

beforeEach(() => {
  reset();
  for (const [id, name] of [['food', 'Food'], ['fun', 'Fun'], ['other', 'Other'], ['pay', 'Income']]) {
    db[`categories/${id}`] = { accountId: 'a', ownerId: 'u', name };
  }
});

test('uses the plan, and puts everything unbudgeted into Other', async () => {
  db['budgetPlans/a'] = {
    monthlyBudget: 1000,
    categoryBudgets: { food: 400, gone: 100, pay: 50, other: 70 },
  };
  spend('t1', 'Food', 500);
  spend('t2', 'Fun', 100);
  const r = await build();
  assert.equal(r.totalBudget, 1000);
  assert.equal(r.totalBudgetUsed, 60);
  assert.deepEqual(r.categoryBreakdown.cat_food, {
    name: 'Food',
    amount: 500,
    budget: 400,
    used: 125,
    overspent: true,
  });
  assert.equal(r.categoryBreakdown.cat_fun.budget, null);
  assert.equal(r.categoryBreakdown.cat_gone, undefined);
  assert.equal(r.categoryBreakdown.cat_other.budget, 600);
  assert.equal(r.categoryBreakdown.cat_other.amount, 100);
});

test('the plan wins over old budget documents, which still count without one', async () => {
  db['budgets/b'] = { accountId: 'a', ownerId: 'u', category: 'Food', limit: 250 };
  assert.equal((await build()).totalBudget, 250);
  db['budgetPlans/a'] = { monthlyBudget: 900, categoryBudgets: {} };
  assert.equal((await build()).totalBudget, 900);
});

test('rows that no longer apply disappear from the saved report', async () => {
  db['monthlyReports/r'] = {
    accountId: 'a',
    month: NOW,
    createdAt: 'then',
    categoryBreakdown: { cat_gone: row('Gone', 5, null) },
  };
  const r = await build();
  assert.equal(r.categoryBreakdown.cat_gone, undefined);
  assert.equal(r.createdAt, 'then');
});

test('a past month keeps its limits and the names of deleted categories', async () => {
  db['monthlyReports/r'] = {
    accountId: 'a',
    month: PAST,
    totalBudget: 800,
    categoryBreakdown: { cat_food: row('Food', 0, 300), cat_gone: row('Gone', 0, 200) },
  };
  db['budgetPlans/a'] = { monthlyBudget: 5000, categoryBudgets: { food: 4000 } };
  spend('t1', 'Food', 100, PAST);
  const r = await build(PAST);
  assert.equal(r.totalBudget, 800);
  assert.equal(r.categoryBreakdown.cat_food.budget, 300);
  assert.equal(r.categoryBreakdown.cat_food.amount, 100);
  assert.equal(r.categoryBreakdown.cat_gone.name, 'Gone');
  assert.equal(r.categoryBreakdown.cat_other.budget, 300);
});
