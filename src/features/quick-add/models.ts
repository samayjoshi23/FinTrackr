/** Shared shapes for the quick-add module. */

export type EntryKind = 'expense' | 'income' | 'split';
export type EntryOrigin = 'speech' | 'receipt' | 'statement';
export type EntryStatus = 'open' | 'saving' | 'saved' | 'failed';

/** Something the user has to confirm before the entry can be saved. */
export type Confirm = 'amount' | 'transfer' | 'split' | 'date';

/** One exact share as it was said. A name can fit several people until the group is known. */
export interface SaidShare {
  who: 'me' | string[];
  value: number;
  percent: boolean;
}

/** How a split is shared. Everything empty: equally between everyone in the group. */
export interface Sharing {
  /** Only these people (and the user); each is a list of member ids the name fits. */
  people: string[][] | null;
  except: string[][];
  shares: SaidShare[];
  /** What the exact shares leave over goes to everyone else equally, not to the user. */
  restEqually: boolean;
}

/** One transaction the rules understood, before it is saved. */
export interface DraftEntry {
  id: number;
  origin: EntryOrigin;
  /** `null`: the rules could not tell, so the user is asked. */
  kind: EntryKind | null;
  amount: number | null;
  /** Possible amounts when more than one could be right. */
  amountOptions: number[];
  description: string;
  /** Category name, '' when unknown. */
  category: string;
  /** One of the app's payment sources. */
  payment: string;
  /** 'YYYY-MM-DD' */
  date: string;
  groupId: string | null;
  sharing: Sharing | null;
  /** Member ids of the person who paid a split; `null`: the user did. */
  paidBy: string[] | null;
  confirm: Confirm[];
  /** Looks like a transaction that is already in the account. */
  duplicate: boolean;
  /** Why quick add can't do this one at all. */
  blocked: string | null;
  /** Something the user should look at before saving. */
  check: string | null;
  selected: boolean;
  status: EntryStatus;
  /** Set once the group half of a split is saved, so a retry doesn't add it twice. */
  savedExpenseId: string | null;
}

/** What the rules may look at. Plain data, so they run without Angular or the network. */
export interface RuleContext {
  /** 'YYYY-MM-DD' */
  today: string;
  categories: { name: string }[];
  groups: { id: string; name: string; members?: { id: string; name: string }[] }[];
  /** The user's own member id. */
  me?: string;
  /** Earlier transactions, newest first. Their categories are reused for the same name. */
  history: { description: string; category: string; type: string; amount?: number | null }[];
}

/** A word and where it sits on the page (image or PDF), y growing downwards. */
export interface PlacedWord {
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** An amount read again with its first sign (₹) cut off. */
  withoutFirst?: string;
}

/** A problem to show to the user as it is. */
export class QuickAddError extends Error {}

let nextId = 1;

export function newDraft(origin: EntryOrigin, today: string, patch: Partial<DraftEntry> = {}): DraftEntry {
  return {
    id: nextId++,
    origin,
    kind: null,
    amount: null,
    amountOptions: [],
    description: '',
    category: '',
    payment: 'UPI',
    date: today,
    groupId: null,
    sharing: null,
    paidBy: null,
    confirm: [],
    duplicate: false,
    blocked: null,
    check: null,
    selected: true,
    status: 'open',
    savedExpenseId: null,
    ...patch,
  };
}
