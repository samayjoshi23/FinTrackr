/**
 * Recomputes and writes `monthlyReports/{docId}` for one account + month from Firestore data.
 * Mirrors `ReportsService.buildMonthlyReportPayload` in the app, which must give the same numbers.
 */

import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { istDateKey, istMonthKey } from './time-ist';

export interface CategoryBreakdownEntry {
  name: string;
  amount: number;
  budget: number | null;
  used: number;
  overspent: boolean;
}

function catKey(id: string): string {
  return id.startsWith('cat_') ? id : `cat_${id}`;
}

function monthLongFromKey(monthKey: string): string {
  const [ys, ms] = monthKey.split('-');
  const y = Number(ys);
  const m = Number(ms);
  if (!y || !m) return '';
  return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long' });
}

function stableNameHash(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (Math.imul(31, h) + name.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
}

function resolveExpenseCategory(
  categoryName: string,
  byLowerName: Map<string, { uid: string; name: string }>,
): { id: string; displayName: string } {
  const raw = (categoryName ?? '').trim();
  const lower = raw.toLowerCase();
  if (!lower || lower === 'other' || lower === 'uncategorized') {
    return { id: 'other', displayName: raw || 'Other' };
  }
  const cat = byLowerName.get(lower);
  if (cat) return { id: cat.uid, displayName: cat.name };
  return { id: `unmapped_${stableNameHash(lower)}`, displayName: raw };
}

function filterBudgetsForMonth(
  monthKey: string,
  budgets: FirebaseFirestore.DocumentData[],
): FirebaseFirestore.DocumentData[] {
  const longName = monthLongFromKey(monthKey);
  return budgets.filter((b) => {
    const bm = String(b['month'] ?? '').trim();
    if (!bm) return true;
    const bml = bm.toLowerCase();
    return bml === longName.toLowerCase() || bm === monthKey || bm.startsWith(`${monthKey}-`);
  });
}

interface MonthBudget {
  /** Limit per category id. */
  limits: Map<string, number>;
  monthlyBudget: number;
}

const isOther = (name?: string) => name?.trim().toLowerCase() === 'other';

/** The account's current plan. Limits of deleted categories and Income fall into "Other". */
function planBudget(
  plan: FirebaseFirestore.DocumentData,
  categories: { uid: string; name: string }[],
): MonthBudget {
  const limits = new Map<string, number>();
  for (const { uid, name } of categories) {
    const limit = Number(plan['categoryBudgets']?.[uid] ?? 0);
    if (limit > 0 && !isOther(name) && name.trim().toLowerCase() !== 'income') limits.set(uid, limit);
  }
  return { limits, monthlyBudget: Number(plan['monthlyBudget'] ?? 0) || 0 };
}

/** A past month keeps the limits it had at the time, whatever the plan says now. */
function frozenBudget(report: FirebaseFirestore.DocumentData): MonthBudget {
  const rows = Object.entries(
    (report['categoryBreakdown'] ?? {}) as Record<string, CategoryBreakdownEntry>,
  ).filter(([, row]) => Number(row.budget) > 0);
  const limits = new Map(
    rows
      .filter(([key]) => key !== catKey('other'))
      .map(([key, row]) => [key.replace(/^cat_/, ''), Number(row.budget)]),
  );
  const saved = Number(report['totalBudget'] ?? 0);
  return {
    limits,
    monthlyBudget: saved > 0 ? saved : rows.reduce((sum, [, row]) => sum + Number(row.budget), 0),
  };
}

/** One document per budget: accounts not opened since plans replaced these. */
function legacyBudget(
  budgets: FirebaseFirestore.DocumentData[],
  byLowerName: Map<string, { uid: string; name: string }>,
): MonthBudget {
  const limits = new Map<string, number>();
  let monthlyBudget = 0;
  for (const b of budgets) {
    const limit = Number(b['limit'] ?? b['amount'] ?? 0);
    if (!(limit > 0)) continue;
    monthlyBudget += limit;
    const id =
      String(b['categoryId'] ?? '').trim() ||
      resolveExpenseCategory(String(b['category'] ?? ''), byLowerName).id;
    if (id !== 'other') limits.set(id, (limits.get(id) ?? 0) + limit);
  }
  return { limits, monthlyBudget };
}

export async function recomputeMonthlyReportForAccount(
  accountId: string,
  ownerId: string,
  monthKey: string,
): Promise<void> {
  const db = getFirestore();
  const [y, mo] = monthKey.split('-').map(Number);
  const dateStart = `${monthKey}-01`;
  const dateEnd = new Date(y, mo, 0);
  const dateEndStr = `${monthKey}-${String(dateEnd.getDate()).padStart(2, '0')}`;

  const [txSnap, planSnap, budgetsSnap, catSnap, reportSnap] = await Promise.all([
    db
      .collection('transactions')
      .where('accountId', '==', accountId)
      .where('date', '>=', dateStart)
      .where('date', '<=', dateEndStr)
      .get(),
    db.doc(`budgetPlans/${accountId}`).get(),
    db.collection('budgets').where('accountId', '==', accountId).where('ownerId', '==', ownerId).get(),
    db.collection('categories').where('accountId', '==', accountId).where('ownerId', '==', ownerId).get(),
    db
      .collection('monthlyReports')
      .where('accountId', '==', accountId)
      .where('month', '==', monthKey)
      .limit(1)
      .get(),
  ]);

  const categories = catSnap.docs.map((d) => ({
    uid: d.id,
    name: String(d.data()['name'] ?? ''),
  }));
  const byLowerName = new Map<string, { uid: string; name: string }>();
  for (const c of categories) {
    const k = c.name.trim().toLowerCase();
    if (k) byLowerName.set(k, c);
  }

  let totalIncome = 0;
  let totalExpense = 0;
  const expenseByCategory = new Map<string, { amount: number; displayName: string }>();

  for (const d of txSnap.docs) {
    const t = d.data();
    if (t['deletedAt'] != null) continue; // soft-deleted tombstone
    const amt = Number(t['amount'] ?? 0);
    const typ = String(t['type'] ?? 'expense');
    if (typ === 'income') totalIncome += amt;
    else {
      totalExpense += amt;
      const { id, displayName } = resolveExpenseCategory(String(t['category'] ?? ''), byLowerName);
      const prev = expenseByCategory.get(id);
      expenseByCategory.set(id, {
        amount: (prev?.amount ?? 0) + amt,
        displayName: prev ? prev.displayName : displayName,
      });
    }
  }

  const existing = reportSnap.docs[0]?.data();
  const frozen = monthKey < istMonthKey() ? existing : undefined;
  const { limits, monthlyBudget } = frozen
    ? frozenBudget(frozen)
    : planSnap.exists
      ? planBudget(planSnap.data()!, categories)
      : legacyBudget(
          filterBudgetsForMonth(monthKey, budgetsSnap.docs.map((d) => d.data())),
          byLowerName,
        );
  const totalBudgetUsed =
    monthlyBudget > 0 ? Math.round((totalExpense / monthlyBudget) * 100) : 0;

  const byId = new Map(categories.map((c) => [c.uid, c]));
  const ids = new Set([...expenseByCategory.keys(), ...limits.keys(), ...byId.keys()]);

  const categoryBreakdown: Record<string, CategoryBreakdownEntry> = {};
  const addRow = (id: string, name: string, amount: number, budget: number | null) => {
    categoryBreakdown[catKey(id)] = {
      name,
      amount,
      budget,
      used: budget ? Math.round((amount / budget) * 100) : 0,
      overspent: !!budget && amount > budget,
    };
  };
  let limitTotal = 0;
  let limitedSpend = 0;
  for (const id of ids) {
    if (id === 'other' || isOther(byId.get(id)?.name)) continue; // the derived row below
    const exp = expenseByCategory.get(id);
    const amount = exp?.amount ?? 0;
    const budget = limits.get(id) ?? null;
    if (budget) {
      limitTotal += budget;
      limitedSpend += amount;
    }
    const savedName = existing?.['categoryBreakdown']?.[catKey(id)]?.name;
    addRow(id, byId.get(id)?.name ?? exp?.displayName ?? savedName ?? 'Other', amount, budget);
  }

  // "Other": the leftover allowance, and all spend outside a budgeted category.
  const otherLimit = Math.max(0, monthlyBudget - limitTotal);
  const otherAmount = Math.max(0, totalExpense - limitedSpend);
  if (otherLimit > 0 || otherAmount > 0) addRow('other', 'Other', otherAmount, otherLimit || null);

  const savings = totalIncome - totalExpense;
  const now = FieldValue.serverTimestamp();
  const day = istDateKey(new Date());

  const payload = {
    month: monthKey,
    accountId,
    totalIncome,
    totalExpense,
    savings,
    totalBudgetUsed,
    totalBudget: monthlyBudget,
    categoryBreakdown,
    updatedAt: now,
    date: day,
  };

  if (existing) {
    // `update` replaces categoryBreakdown whole; a merge would keep rows that no longer exist.
    await reportSnap.docs[0].ref.update({
      ...payload,
      recurrings: existing['recurrings'] ?? { totalIncome: 0, totalExpense: 0, spentOn: [] },
      isFinalized: existing['isFinalized'] ?? false,
      createdAt: existing['createdAt'] ?? now,
    });
  } else {
    const ref = db.collection('monthlyReports').doc();
    await ref.set({
      uid: ref.id,
      ...payload,
      recurrings: { totalIncome: 0, totalExpense: 0, spentOn: [] },
      isFinalized: false,
      createdAt: now,
    });
  }
}
