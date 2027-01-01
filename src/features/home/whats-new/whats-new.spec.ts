import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BiometricLockService } from '../../../core/services/biometric-lock.service';
import { parseSentence } from '../../quick-add/engine/sentence.parser';
import { RuleContext } from '../../quick-add/models';
import { QuickAddOpener } from '../../quick-add/quick-add-opener.service';
import { EXAMPLES, WhatsNew } from './whats-new';

describe("what's new", () => {
  const locked = signal(false);
  const clear = () => localStorage.removeItem('fintrackr-whats-new');
  beforeEach(() => {
    clear();
    locked.set(false);
  });
  afterEach(clear);

  /** The app is started (again): everything but the saved choice starts over. */
  async function startApp() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: BiometricLockService, useValue: { locked } }] });
    const fixture = TestBed.createComponent(WhatsNew);
    await fixture.whenStable();
    return fixture;
  }
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const press = (label: string) => dialog()!.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click();
  const gone = () => vi.waitFor(() => expect(dialog()).toBeNull(), 2000);

  it('shows once: after closing it never comes back', async () => {
    await startApp();
    expect(dialog()!.textContent).toContain('Magic Add');
    press('Close');
    await gone();
    await startApp();
    expect(dialog()).toBeNull();
  });

  it('opens Magic Add from "Try now", after closing itself', async () => {
    await startApp();
    const { open } = TestBed.inject(QuickAddOpener);
    press('Try Magic Add now');
    expect(open()).toBe(false);
    await vi.waitFor(() => expect(open()).toBe(true), 2000);
    await gone();
    await startApp();
    expect(dialog()).toBeNull();
  });

  it('waits until the app is unlocked', async () => {
    locked.set(true);
    const fixture = await startApp();
    expect(dialog()).toBeNull();
    locked.set(false);
    await fixture.whenStable();
    expect(dialog()).not.toBeNull();
  });

  it('only gives examples that Magic Add understands', () => {
    const ctx: RuleContext = {
      today: '2027-01-01',
      categories: [{ name: 'Groceries' }, { name: 'Food' }],
      groups: [{ id: 'goa', name: 'Goa Trip' }],
      history: [],
    };
    const read = (text: string) => parseSentence(text, ctx).map((e) => [e.kind, e.amount, e.category, e.groupId, e.confirm]);
    expect(read(EXAMPLES.several)).toEqual([
      ['expense', 200, 'Groceries', null, []],
      ['expense', 50, 'Food', null, []],
    ]);
    expect(read(EXAMPLES.split)).toEqual([['split', 900, 'Food', 'goa', []]]);
  });
});
