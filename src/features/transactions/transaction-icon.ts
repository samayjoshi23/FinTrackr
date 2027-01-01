import { TransactionRecord } from '../../shared/models/transaction.model';
import { DEFAULT_CATEGORIES } from '../categories/types';

/**
 * Icon for a transaction row. Some have none saved, such as the entry the server adds when
 * someone settles up with you, so it then goes by the category name.
 */
export function transactionIcon(t: Pick<TransactionRecord, 'icon' | 'category'>): string {
  const saved = t.icon?.trim();
  if (saved) return saved;
  const c = (t.category ?? '').trim().toLowerCase();
  const known = DEFAULT_CATEGORIES.find((d) => d.name.toLowerCase() === c)?.icon;
  if (known) return known;
  if (c.includes('food') || c.includes('dining')) return 'utensils';
  if (c.includes('transport') || c.includes('travel')) return 'car-side';
  if (c.includes('bill') || c.includes('electric')) return 'notes';
  if (c.includes('entertain') || c.includes('stream')) return 'entertainment';
  return 'wallet';
}
