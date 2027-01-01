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
import { SpeechReader } from '../readers/speech.reader';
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
    await popup.send();
    expect(popup.entries()).toMatchObject([{ amount: 200, date: '2026-07-20' }]);

    await popup.save();
    await vi.waitFor(() => expect(popup.open()).toBe(false), { timeout: 2000 });
    expect(popup.step()).toBe('ready');
    expect(popup.entries()).toEqual([]);

    vi.setSystemTime(new Date(2026, 6, 21, 8));
    getSelectedAccount.mockResolvedValue({ id: 'a2', uid: 'a2', currency: 'INR' });
    fixture.componentRef.setInput('open', true);
    popup.text.set('chai 20');
    await popup.send();
    expect(popup.entries()).toMatchObject([{ amount: 20, date: '2026-07-21' }]);
    await popup.save();
    expect(saveAll.mock.calls[1][1].account.id).toBe('a2');
  });

  it('tells open pages once entries are saved', async () => {
    const saved = vi.fn();
    TestBed.inject(QuickAddEvents).saved$.subscribe(() => saved(saveAll.mock.calls.length));
    const popup = (await open()).componentInstance;
    popup.text.set('lunch 200');
    await popup.send();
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
    await popup.send();
    await popup.save();
    await new Promise((r) => setTimeout(r, 750));
    expect(popup.open()).toBe(true);
    expect(popup.entries()).toHaveLength(1);
    expect(popup.error()).toContain('1 not added');
    expect(saved).not.toHaveBeenCalled();
  });

  /** Holds the mic, says something and lets go. */
  async function say(popup: QuickAdd, words: string) {
    const hold = vi.spyOn(popup.speech, 'hold').mockImplementation((_lang, done) => done(words));
    popup.holdMic();
    await vi.waitFor(() => expect(popup.busy()).toBe(false));
    hold.mockRestore();
  }
  const rows = (popup: QuickAdd) =>
    popup.entries().map((e) => `${e.selected ? '' : 'off '}${e.amount ?? '?'} ${e.description} ${e.category} ${e.payment}`);

  it('adds every recording below the rows that are there', async () => {
    const popup = (await open()).componentInstance;
    expect(popup.speech).toBeInstanceOf(SpeechReader);
    await say(popup, 'lunch 200 petrol 300 by card');
    await say(popup, 'chai 20 and samosa 30');
    await say(popup, 'bought milk');
    expect(popup.question()?.text).toBe('How much was "Milk"?');
    await say(popup, 'dinner 500 and cab 120');
    await say(popup, '60 rupees');
    expect(rows(popup)).toEqual([
      '200 Lunch Food UPI',
      '300 Petrol Transport Card',
      '20 Chai Food UPI',
      '30 Samosa Food UPI',
      '60 Milk Food UPI',
      '500 Dinner Food UPI',
      '120 Cab Transport UPI',
    ]);
    expect(popup.text()).toBe('');
    expect(popup.said()).toBe('60 rupees');
  });

  it('follows several requests in one recording', async () => {
    const popup = (await open()).componentInstance;
    await say(popup, 'lunch 200 dinner 300 petrol 400 belt 90');
    expect(popup.question()?.field).toBe('category');
    await say(popup, 'make lunch 250 and dinner 350');
    await say(popup, 'remove petrol and add chai 20');
    await say(popup, 'auto 40 and movie 200');
    await say(popup, 'shopping');
    await say(popup, 'change lunch to bread and butter');
    expect(rows(popup)).toEqual([
      '250 Bread and butter Food UPI',
      '350 Dinner Food UPI',
      'off 400 Petrol Transport UPI',
      '90 Belt Shopping UPI',
      '20 Chai Food UPI',
      '40 Auto Transport UPI',
      '200 Movie Entertainment UPI',
    ]);
    await say(popup, 'save');
    await vi.waitFor(() => expect(saveAll).toHaveBeenCalledTimes(1));
  });

  it('keeps text that was not understood, and replaces it with the next recording', async () => {
    const popup = (await open()).componentInstance;
    await say(popup, 'lunch 200 dinner 300');
    await say(popup, 'remove the thing');
    expect(popup.error()).toContain('Which one?');
    expect(popup.text()).toBe('remove the thing');
    await say(popup, 'remove dinner');
    expect(rows(popup)).toEqual(['200 Lunch Food UPI', 'off 300 Dinner Food UPI']);
    expect(popup.error()).toBe('');
  });

  it('deletes single rows, and resets everything', async () => {
    const popup = (await open()).componentInstance;
    await say(popup, 'lunch 200 dinner 300');
    popup.remove(popup.entries()[0].id);
    expect(rows(popup)).toEqual(['300 Dinner Food UPI']);
    expect(popup.canReset()).toBe(true);
    popup.reset();
    expect(popup.entries()).toEqual([]);
    expect(popup.said()).toBe('');
    expect(popup.canReset()).toBe(false);
  });

  it('asks about the balance only while a statement is in the list, and passes the answer on', async () => {
    const popup = (await open()).componentInstance;
    await say(popup, 'lunch 200');
    const csv = 'Date,Description,Debit,Credit,Balance\n01/07/2026,Swiggy,450,,1550\n02/07/2026,Uber,50,,1500\n';
    const files = { files: [new File([csv], 's.csv', { type: 'text/csv' })], value: '' } as unknown as HTMLInputElement;
    await popup.onFiles(files);
    expect(popup.entries()).toHaveLength(3);
    expect(popup.needsBalanceAnswer()).toBe(true);
    await popup.onFiles(files);
    expect(popup.entries()).toHaveLength(3);
    expect(popup.error()).toContain('already in the list');
    await say(popup, 'yes');
    expect(popup.needsBalanceAnswer()).toBe(false);
    await popup.save();
    expect(saveAll.mock.calls[0][1].statementInBalance).toBe(true);
  });

  describe('buttons', () => {
    const panel = () => document.querySelector('.modal-panel')!;
    const button = (name: RegExp) =>
      [...panel().querySelectorAll('button')].find((b) => name.test(b.getAttribute('aria-label') ?? b.textContent!.trim()));
    const bottom = () => [...panel().querySelectorAll('button')].at(-1)!;
    const label = () => bottom().textContent!.replace(/\s+/g, ' ').trim();

    beforeEach(() => vi.stubGlobal('SpeechRecognition', class {}));
    afterEach(() => vi.unstubAllGlobals());

    it('turns the mic into Add while typing, and back once the text is in the list', async () => {
      const fixture = await open();
      const popup = fixture.componentInstance;
      expect(label()).toBe('Create transactions');
      expect(bottom().disabled).toBe(true);
      await say(popup, 'lunch 200');
      await fixture.whenStable();
      expect(label()).toBe('Create 1 transaction');

      for (const count of [2, 3]) {
        expect(button(/^Hold to speak/)).toBeTruthy();
        expect(button(/^Add$/)).toBeUndefined();
        popup.text.set('chai 20');
        await fixture.whenStable();
        expect(button(/^Hold to speak/)).toBeUndefined();
        button(/^Add$/)!.click();
        await fixture.whenStable();
        expect(label()).toBe(`Create ${count} transactions`);
      }
      expect(popup.text()).toBe('');
      expect(button(/^Hold to speak/)).toBeTruthy();
    });

    it('keeps the mic after a recording that was not understood, until the words are changed', async () => {
      const fixture = await open();
      const popup = fixture.componentInstance;
      await say(popup, 'lunch 200 dinner 300');
      await say(popup, 'remove the thing');
      await fixture.whenStable();
      expect(popup.text()).toBe('remove the thing');
      expect(button(/^Hold to speak/)).toBeTruthy();
      popup.text.set('remove the dinner');
      await fixture.whenStable();
      expect(button(/^Add$/)).toBeTruthy();
    });

    it('does not create while typed text is not in the list yet, nor on Enter in the empty box', async () => {
      const fixture = await open();
      const popup = fixture.componentInstance;
      await say(popup, 'lunch 200');
      popup.text.set('chai 20');
      await fixture.whenStable();
      bottom().click();
      expect(popup.error()).toContain('Tap Add');
      await popup.send();
      await popup.send();
      expect(popup.error()).toBe('');
      expect(saveAll).not.toHaveBeenCalled();
      popup.create();
      await vi.waitFor(() => expect(saveAll).toHaveBeenCalledTimes(1));
      expect(saveAll.mock.calls[0][0]).toHaveLength(2);
    });

    it('hides the other buttons while speaking', async () => {
      const fixture = await open();
      const popup = fixture.componentInstance;
      popup.speech.state.set('listening');
      await fixture.whenStable();
      expect(button(/^Start again/)).toBeUndefined();
      expect(panel().querySelector('select')).toBeNull();
      expect(panel().querySelector('input[type=file]')).toBeNull();
      expect(panel().querySelector('app-recording-bar')).not.toBeNull();
      expect(button(/^Let go to stop/)).toBeTruthy();
    });
  });
});
