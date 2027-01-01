import { Timestamp } from '@angular/fire/firestore';
import { toExpense } from './group-expenses.service';
import { toSettlement } from './group-settlements.service';

describe('group rows', () => {
  const now = new Date(2027, 0, 1, 12);

  it.each([now, Timestamp.fromDate(now)])('accepts a plain date or a server timestamp', (d) => {
    expect(toExpense('e1', { createdAt: d, updatedAt: d } as never).createdAt).toEqual(now);
    expect(toSettlement('s1', { createdAt: d, settledAt: d } as never).settledAt).toEqual(now);
  });

  it('accepts a timestamp the server has not filled in yet', () => {
    expect(toExpense('e1', { createdAt: null } as never).createdAt).toBeNull();
  });
});
