/**
 * scheduledDailyNotifications — daily 09:00 Asia/Kolkata.
 *
 * 1) Active accounts → recurring schedules with nextPaymentDate falling on today (IST):
 *    - Auto-pay: create transaction, adjust balance, recompute monthly report, notify.
 *    - Manual: notify with MARK_PAID action (deep link to add transaction with recurring prefilled).
 * 2) Last day of month (IST): previous-month summary + trend notification per account recipients.
 * 3) Budget warnings / exceeded (per owner, current IST month).
 * 4) Goals achieved (per owner).
 *
 * Idempotency: `users/{uid}/cron-markers/{markerId}` (one marker per recipient where applicable).
 */

import { onSchedule } from 'firebase-functions/v2/scheduler';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { createNotification } from './notification-trigger';
import {
  RecurringTransactionDocument,
  BudgetDocument,
  GoalDocument,
} from './types';
import {
  istDateKey,
  istDayBoundsUtc,
  istMonthKey,
  istMonthLongName,
  istPreviousMonthKey,
  isLastDayOfMonthIST,
} from './time-ist';
import { formatMoney } from './format-money';
import { recomputeMonthlyReportForAccount } from './monthly-report-sync';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export const scheduledDailyNotifications = onSchedule(
  {
    schedule: '0 9 * * *',
    timeZone: 'Asia/Kolkata',
    timeoutSeconds: 540,
    memory: '512MiB',
  },
  async () => {
    const db = getFirestore();
    const now = new Date();
    const dateKey = istDateKey(now);
    const { endExclusive: istEnd } = istDayBoundsUtc(dateKey);
    const endTs = Timestamp.fromDate(istEnd);

    const usersSnap = await db.collection('users').get();
    const userIds = usersSnap.docs.map((d) => d.id);

    await Promise.allSettled(
      userIds.map((uid) => processBudgetsAndGoalsForOwner(db, uid, now, dateKey)),
    );

    const accountsSnap = await db.collection('accounts').get();
    const accounts = accountsSnap.docs.filter((d) => {
      const a = d.data();
      if (a['isActive'] === false) return false;
      return Boolean(a['ownerId']);
    });

    for (const accDoc of accounts) {
      const accountId = accDoc.id;
      const account = accDoc.data();
      const ownerId = String(account['ownerId'] ?? '');
      if (!ownerId) continue;
      const accountName = String(account['name'] ?? 'your account');
      const recipients = getRecipientUserIds(account, ownerId);

      await isolated(`recurring for account ${accountId}`, () =>
        processRecurringForAccount(db, accountId, accountName, ownerId, recipients, endTs, dateKey),
      );

      if (isLastDayOfMonthIST(now)) {
        await isolated(`month end for account ${accountId}`, () =>
          processMonthEndForAccount(db, accountId, accountName, ownerId, recipients, dateKey),
        );
      }
    }
  },
);

/** Owner + members who have joined. `activeMemberIds` is server-written, unlike `members`. */
function getRecipientUserIds(account: FirebaseFirestore.DocumentData, ownerId: string): string[] {
  const active = account['activeMemberIds'];
  return [...new Set<string>([ownerId, ...(Array.isArray(active) ? active.map(String) : [])])];
}

/** Runs one unit of work so that its failure can't stop the accounts and schedules after it. */
async function isolated(label: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (e) {
    console.error(`scheduledDailyNotifications: ${label} failed`, e);
  }
}

async function markerExists(db: FirebaseFirestore.Firestore, userId: string, markerId: string): Promise<boolean> {
  const snap = await db.doc(`users/${userId}/cron-markers/${markerId}`).get();
  return snap.exists;
}

async function setMarker(db: FirebaseFirestore.Firestore, userId: string, markerId: string): Promise<void> {
  await db.doc(`users/${userId}/cron-markers/${markerId}`).set({ createdAt: FieldValue.serverTimestamp() });
}

async function processRecurringForAccount(
  db: FirebaseFirestore.Firestore,
  accountId: string,
  accountName: string,
  ownerId: string,
  recipients: string[],
  endTs: Timestamp,
  dateKey: string,
): Promise<void> {
  // Process schedules due today OR earlier (overdue). Bounding this to today's
  // window alone meant that any schedule whose due date slipped past a single
  // cron run — a missed day, a backdated schedule — was never processed again
  // and its nextPaymentDate never advanced. Daily idempotency markers below
  // still prevent duplicate processing within a day.
  const recurringSnap = await db
    .collection('recurring-transactions')
    .where('accountId', '==', accountId)
    .where('isActive', '==', true)
    .where('nextPaymentDate', '<', endTs)
    .get();

  if (recurringSnap.empty) return;
  const currency = await getAccountCurrency(db, accountId);

  for (const rdoc of recurringSnap.docs) {
    await isolated(`schedule ${rdoc.id}`, () =>
      (rdoc.data() as RecurringTransactionDocument).isAutoPay
        ? chargeAutoPay(db, rdoc.ref, accountId, accountName, ownerId, recipients, currency, endTs, dateKey)
        : remindDue(db, rdoc, accountId, accountName, recipients, currency, dateKey),
    );
  }
}

/**
 * Records one auto-payment. The transaction, the balance and the schedule's next date commit
 * together, so a later failure (report, notification) can never make tomorrow's run charge again.
 */
async function chargeAutoPay(
  db: FirebaseFirestore.Firestore,
  ref: FirebaseFirestore.DocumentReference,
  accountId: string,
  accountName: string,
  ownerId: string,
  recipients: string[],
  currency: string,
  endTs: Timestamp,
  dateKey: string,
): Promise<void> {
  const txRef = db.collection('transactions').doc();
  const paidAt = new Date(`${dateKey}T12:00:00+05:30`);

  const rec = await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() as RecurringTransactionDocument | undefined;
    const due = current?.nextPaymentDate as Timestamp | null | undefined;
    // Paid, paused or deleted since the query ran.
    if (!current?.isActive || !due || due.toMillis() >= endTs.toMillis()) return null;

    const amount = Number(current.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('invalid amount');
    const type = String(current.type ?? 'expense');

    tx.set(txRef, {
      accountId,
      amount,
      description: String(current.description ?? ''),
      category: String(current.category ?? ''),
      icon: current.icon ?? null,
      type,
      source: current.source ?? 'Recurring',
      isRecurring: true,
      recurringFrequency: current.recurringFrequency ?? null,
      recurringTransactionId: ref.id,
      // The client links transactions to their source entity via `linkedObject`
      // (recurring symbol on the card, "linked transactions" on the schedule page
      // all key off this). Write it so auto-generated transactions are recognized.
      linkedObject: { type: 'recurring', id: ref.id, recordId: ref.id },
      date: dateKey,
      paidBy: 'Auto-pay',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(db.doc(`accounts/${accountId}`), {
      balance: FieldValue.increment(type === 'income' ? amount : -amount),
      updatedAt: FieldValue.serverTimestamp(),
    });
    // Advance to the first occurrence strictly on/after tomorrow. For an
    // overdue schedule this realigns it to the future in a single run (one
    // transaction recorded, not one per missed period per day).
    tx.update(ref, {
      lastPaymentDate: Timestamp.fromDate(paidAt),
      nextPaymentDate: Timestamp.fromDate(
        computeNextPaymentDate(due.toDate(), current.recurringFrequency ?? null, endTs.toDate()),
      ),
      transactionId: txRef.id,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return current;
  });
  if (!rec) return;

  await isolated(`report for account ${accountId}`, () =>
    recomputeMonthlyReportForAccount(accountId, ownerId, istMonthKey(paidAt)),
  );

  const amount = Number(rec.amount);
  for (const uid of recipients) {
    await isolated(`auto-pay notice for schedule ${ref.id}`, () =>
      createNotification(uid, {
        type: 'RECURRING_AUTOPAID',
        title: 'Payment processed',
        body: `${formatMoney(amount, currency, 0)} was deducted from ${accountName} for ${rec.description || 'a recurring payment'}.`,
        senderId: null,
        receiverId: uid,
        accountId,
        entityType: 'transaction',
        entityId: txRef.id,
        actionData: {
          amount,
          deepLink: `/user/transactions/list`,
          accountName,
        },
        category: 'recurring',
        subtitle: 'Auto-pay',
        source: 'scheduled',
        priority: 'normal',
      }),
    );
  }
}

async function remindDue(
  db: FirebaseFirestore.Firestore,
  rdoc: FirebaseFirestore.QueryDocumentSnapshot,
  accountId: string,
  accountName: string,
  recipients: string[],
  currency: string,
  dateKey: string,
): Promise<void> {
  const rec = rdoc.data() as RecurringTransactionDocument;
  const recurringId = rdoc.id;
  const amtLabel = formatMoney(Number(rec.amount ?? 0), currency, 0);

  for (const uid of recipients) {
    const markerId = `${dateKey}-REC_DUE-${recurringId}-recv-${uid}`;
    if (await markerExists(db, uid, markerId)) continue;
    await setMarker(db, uid, markerId);

    await createNotification(uid, {
      type: 'RECURRING_DUE',
      title: 'Payment due today',
      body: `${amtLabel} is due today for ${rec.description || 'a recurring payment'} on ${accountName}.`,
      senderId: null,
      receiverId: uid,
      accountId,
      entityType: 'recurring-transaction',
      entityId: recurringId,
      actionData: {
        amount: rec.amount,
        deepLink: `/user/transactions/add?recurringId=${encodeURIComponent(recurringId)}`,
        actions: ['MARK_PAID'],
        recurringId,
        accountName,
      },
      category: 'recurring',
      subtitle: 'Tap Mark paid when you have paid',
      source: 'scheduled',
      priority: 'high',
    });
  }
}

async function processMonthEndForAccount(
  db: FirebaseFirestore.Firestore,
  accountId: string,
  accountName: string,
  ownerId: string,
  recipients: string[],
  dateKey: string,
): Promise<void> {
  const prevMonth = istPreviousMonthKey(new Date(`${dateKey}T12:00:00+05:30`));
  const markerBase = `${dateKey}-MONTH_END-${accountId}`;
  if (await markerExists(db, ownerId, markerBase)) return;
  await setMarker(db, ownerId, markerBase);

  await recomputeMonthlyReportForAccount(accountId, ownerId, prevMonth);

  const reportSnap = await db
    .collection('monthlyReports')
    .where('accountId', '==', accountId)
    .where('month', '==', prevMonth)
    .limit(1)
    .get();

  let savings = 0;
  let expense = 0;
  let income = 0;
  if (!reportSnap.empty) {
    const r = reportSnap.docs[0].data();
    savings = Number(r['savings'] ?? 0);
    expense = Number(r['totalExpense'] ?? 0);
    income = Number(r['totalIncome'] ?? 0);
  }

  const { title, body, trendLabel } = buildMonthEndCopy(savings, expense, income, prevMonth);

  for (const uid of recipients) {
    await createNotification(uid, {
      type: 'MONTH_END_SUMMARY',
      title,
      body,
      senderId: null,
      receiverId: uid,
      accountId,
      entityType: 'account',
      entityId: accountId,
      actionData: {
        deepLink: `/user/reports`,
        trendLabel,
        accountName,
      },
      category: 'month_summary',
      subtitle: `${prevMonth} · ${accountName}`,
      source: 'scheduled',
      priority: 'normal',
    });
  }
}

function buildMonthEndCopy(
  savings: number,
  expense: number,
  income: number,
  prevMonth: string,
): { title: string; body: string; trendLabel: 'great' | 'good' | 'watch' | 'concerning' } {
  // prevMonth is 'YYYY-MM'; people read "August 2026", not "2026-08".
  const label = new Date(`${prevMonth}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  let trendLabel: 'great' | 'good' | 'watch' | 'concerning' = 'good';
  let title = `Month in review · ${label}`;
  let body = '';

  if (income <= 0 && expense <= 0) {
    trendLabel = 'watch';
    body = `No income or spending was recorded for ${label}. Add transactions to see trends next month.`;
  } else if (savings >= income * 0.2 && income > 0) {
    trendLabel = 'great';
    body = `Great job — you saved about ${Math.round((savings / income) * 100)}% of income in ${label}. Keep the momentum!`;
  } else if (savings > 0) {
    trendLabel = 'good';
    body = `You ended ${label} in the green with savings on track. Review reports to fine-tune categories.`;
  } else if (savings > -income * 0.1) {
    trendLabel = 'watch';
    body = `Spending edged past income in ${label}. A quick budget check can help next month.`;
  } else {
    trendLabel = 'concerning';
    body = `Expenses were higher than income in ${label}. Consider adjusting budgets or recurring bills.`;
  }

  return { title, body, trendLabel };
}

async function processBudgetsAndGoalsForOwner(
  db: FirebaseFirestore.Firestore,
  userId: string,
  today: Date,
  dateKey: string,
): Promise<void> {
  await Promise.allSettled([checkBudgets(db, userId, today, dateKey), checkGoals(db, userId, dateKey)]);
}

async function checkBudgets(
  db: FirebaseFirestore.Firestore,
  userId: string,
  today: Date,
  dateKey: string,
): Promise<void> {
  const monthKey = istMonthKey(today);
  const monthLong = istMonthLongName(today);

  const budgetsSnap = await db.collection('budgets').where('ownerId', '==', userId).get();

  for (const bdoc of budgetsSnap.docs) {
    const budget = bdoc.data() as BudgetDocument;
    const bm = String(budget.month ?? '').trim();
    if (bm && bm !== monthKey && bm.toLowerCase() !== monthLong.toLowerCase()) continue;

    const limit = Number(budget.limit ?? budget.amount ?? 0);
    if (!limit || limit <= 0) continue;

    const spent = await sumTransactionsForBudget(db, budget.accountId, budget.category, monthKey);
    const usageRatio = spent / limit;

    let notifType: 'BUDGET_WARNING' | 'BUDGET_EXCEEDED' | null = null;
    let markerSuffix = '';

    if (usageRatio >= 1.0) {
      notifType = 'BUDGET_EXCEEDED';
      markerSuffix = 'exceeded';
    } else if (usageRatio >= 0.8) {
      notifType = 'BUDGET_WARNING';
      markerSuffix = 'warning';
    }

    if (!notifType) continue;

    const markerId = `${dateKey}-${markerSuffix}-${bdoc.id}`;
    if (await markerExists(db, userId, markerId)) continue;
    await setMarker(db, userId, markerId);

    const percent = Math.round(usageRatio * 100);
    const isExceeded = notifType === 'BUDGET_EXCEEDED';
    const currency = await getAccountCurrency(db, budget.accountId);

    await createNotification(userId, {
      type: notifType,
      title: isExceeded ? `Budget exceeded: ${budget.category}` : `Budget warning: ${budget.category}`,
      body: isExceeded
        ? `You have spent ${formatMoney(spent, currency, 0)} — ${percent - 100}% over your ${formatMoney(limit, currency, 0)} ${budget.category} budget.`
        : `You have used ${percent}% of your ${formatMoney(limit, currency, 0)} ${budget.category} budget.`,
      senderId: null,
      receiverId: userId,
      accountId: budget.accountId,
      entityType: 'budget',
      entityId: bdoc.id,
      actionData: {
        amount: spent,
        deepLink: `/user/budgets`,
      },
      category: 'budget',
      source: 'scheduled',
      priority: isExceeded ? 'high' : 'normal',
    });
  }
}

async function sumTransactionsForBudget(
  db: FirebaseFirestore.Firestore,
  accountId: string,
  category: string,
  month: string,
): Promise<number> {
  const [year, mon] = month.split('-').map(Number);
  const dateStart = `${month}-01`;
  const dateEnd = new Date(year, mon, 0);
  const dateEndStr = `${month}-${String(dateEnd.getDate()).padStart(2, '0')}`;

  const snap = await db
    .collection('transactions')
    .where('accountId', '==', accountId)
    .where('category', '==', category)
    .where('type', '==', 'expense')
    .where('date', '>=', dateStart)
    .where('date', '<=', dateEndStr)
    .get();

  return snap.docs
    .filter((d) => d.data()['deletedAt'] == null) // skip soft-deleted tombstones
    .reduce((sum, d) => sum + Number((d.data() as { amount?: number }).amount ?? 0), 0);
}

async function checkGoals(db: FirebaseFirestore.Firestore, userId: string, dateKey: string): Promise<void> {
  const goalsSnap = await db.collection('goals').where('ownerId', '==', userId).get();

  for (const gdoc of goalsSnap.docs) {
    const goal = gdoc.data() as GoalDocument;
    const target = Number(goal.target ?? goal.targetAmount ?? 0);
    if (!target || goal.currentAmount < target) continue;
    if (goal.isCompleted) continue;

    const markerId = `${dateKey}-GOAL_ACHIEVED-${gdoc.id}`;
    if (await markerExists(db, userId, markerId)) continue;
    await setMarker(db, userId, markerId);

    const currency = goal.accountId ? await getAccountCurrency(db, goal.accountId) : 'INR';

    await createNotification(userId, {
      type: 'GOAL_ACHIEVED',
      title: 'Goal achieved!',
      body: `You've reached your goal "${goal.name}" of ${formatMoney(target, currency, 0)}. Congratulations!`,
      senderId: null,
      receiverId: userId,
      accountId: goal.accountId ?? null,
      entityType: 'goal',
      entityId: gdoc.id,
      actionData: {
        amount: target,
        deepLink: `/user/goals`,
      },
      category: 'goal',
      source: 'scheduled',
      priority: 'normal',
    });

    await gdoc.ref.update({ isCompleted: true });
  }
}

async function getAccountCurrency(db: FirebaseFirestore.Firestore, accountId: string): Promise<string> {
  const snap = await db.doc(`accounts/${accountId}`).get();
  const c = snap.data()?.['currency'];
  return typeof c === 'string' && c ? c : 'INR';
}

function advanceOnce(d: Date, frequency: string | null): Date {
  const f = (frequency ?? 'monthly').toLowerCase().trim();
  const next = new Date(d.getTime());
  switch (f) {
    case 'daily':
      next.setDate(next.getDate() + 1);
      break;
    case 'weekly':
      next.setDate(next.getDate() + 7);
      break;
    case 'bi-weekly':
      next.setDate(next.getDate() + 14);
      break;
    case 'yearly':
    case 'annual':
    case 'annually':
      next.setFullYear(next.getFullYear() + 1);
      break;
    case 'monthly':
    default:
      next.setMonth(next.getMonth() + 1);
      break;
  }
  return next;
}

/**
 * Next payment date after `prev`. When `notBefore` is given, roll forward by
 * whole periods until the result is on/after it — so a schedule that fell
 * several periods behind realigns to the future in one step instead of
 * re-triggering on every subsequent cron run.
 */
function computeNextPaymentDate(prev: Date, frequency: string | null, notBefore?: Date): Date {
  let d = advanceOnce(prev, frequency);
  if (notBefore) {
    // Guard against a zero-advance frequency to avoid an infinite loop.
    let guard = 0;
    while (d.getTime() < notBefore.getTime() && guard < 1200) {
      d = advanceOnce(d, frequency);
      guard++;
    }
  }
  return d;
}
