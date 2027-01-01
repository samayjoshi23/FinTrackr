import { transactionIcon } from './transaction-icon';

describe('transactionIcon', () => {
  const icon = (category: string, saved: string | null = null) =>
    transactionIcon({ icon: saved, category });

  it('uses the saved icon', () => expect(icon('Dining', 'coffee')).toBe('coffee'));

  it('always has an icon when none was saved', () => {
    expect(icon('Dining')).toBe('utensils');
    expect(icon('shopping', '')).toBe('shopping-bag');
    expect(icon('Something else')).toBe('wallet');
    expect(icon('')).toBe('wallet');
  });
});
