import { TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { NetworkService } from '../../../core/offline/network.service';
import { AccountsService } from '../../accounts/accounts.service';
import { CategoriesService } from '../../categories/categories.service';
import { DEFAULT_CATEGORIES } from '../../categories/types';
import { GroupsService } from '../../groups/groups.service';
import { TransactionsService } from '../../transactions/transactions.service';
import { QuickAddEvents } from '../quick-add-events.service';
import { QuickAddSaveService } from '../quick-add-save.service';
import { QuickAdd } from './quick-add';

describe('quick add pop-up', () => {
  const saveAll = vi.fn();
  const getSelectedAccount = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 6, 20, 23, 50) });
    saveAll.mockReset().mockImplementation(async (entries, options) => {
      for (const e of entries) options.onChange(e.id, { status: 'saved' });
      return { saved: entries.length, failed: 0 };
    });
    getSelectedAccount.mockReset().mockResolvedValue({ id: 'a1', uid: 'a1', currency: 'INR' });
    TestBed.configureTestingModule({
      providers: [
        { provide: Auth, useValue: { currentUser: { uid: 'me' } } },
        { provide: NetworkService, useValue: { isOnline: () => true } },
        { provide: AccountsService, useValue: { getSelectedAccount } },
        { provide: CategoriesService, useValue: { getCategories: async () => DEFAULT_CATEGORIES } },
        { provide: GroupsService, useValue: { getMyGroups: async () => [] } },
        { provide: TransactionsService, useValue: { getTransactions: async () => [], ensureHistorySince: async () => true } },
        { provide: QuickAddSaveService, useValue: { saveAll } },
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  async function open() {
    const fixture = TestBed.createComponent(QuickAdd);
    fixture.componentRef.setInput('open', true);
    await fixture.whenStable();
    return fixture;
  }

  it('starts empty after saving, with the account and the day read again', async () => {
    const fixture = await open();
    const popup = fixture.componentInstance;
    popup.text.set('lunch 200');
    await popup.readText();
    expect(popup.entries()).toMatchObject([{ amount: 200, date: '2026-07-20' }]);

    await popup.save();
    await vi.waitFor(() => expect(popup.open()).toBe(false), { timeout: 2000 });
    expect(popup.step()).toBe('input');
    expect(popup.entries()).toEqual([]);

    vi.setSystemTime(new Date(2026, 6, 21, 8));
    getSelectedAccount.mockResolvedValue({ id: 'a2', uid: 'a2', currency: 'INR' });
    fixture.componentRef.setInput('open', true);
    popup.text.set('chai 20');
    await popup.readText();
    expect(popup.entries()).toMatchObject([{ amount: 20, date: '2026-07-21' }]);
    await popup.save();
    expect(saveAll.mock.calls[1][1].account.id).toBe('a2');
  });

  it('tells open pages once entries are saved', async () => {
    const saved = vi.fn();
    TestBed.inject(QuickAddEvents).saved$.subscribe(() => saved(saveAll.mock.calls.length));
    const popup = (await open()).componentInstance;
    popup.text.set('lunch 200');
    await popup.readText();
    expect(saved).not.toHaveBeenCalled();
    await popup.save();
    expect(saved.mock.calls).toEqual([[1]]);
  });

  it('stays open when something failed', async () => {
    saveAll.mockResolvedValue({ saved: 0, failed: 1 });
    const saved = vi.fn();
    TestBed.inject(QuickAddEvents).saved$.subscribe(saved);
    const popup = (await open()).componentInstance;
    popup.text.set('lunch 200');
    await popup.readText();
    await popup.save();
    await new Promise((r) => setTimeout(r, 750));
    expect(popup.open()).toBe(true);
    expect(popup.entries()).toHaveLength(1);
    expect(popup.error()).toContain('1 not added');
    expect(saved).not.toHaveBeenCalled();
  });
});
