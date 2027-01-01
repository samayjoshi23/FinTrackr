import { TestBed } from '@angular/core/testing';
import { QuickAddOpener } from '../quick-add-opener.service';
import { QuickAddIntro } from './quick-add-intro';

describe('Magic Add introduction', () => {
  beforeEach(() => localStorage.removeItem('fintrackr-quick-add-used'));
  afterEach(() => localStorage.removeItem('fintrackr-quick-add-used'));

  /** The app is opened (again): everything but the saved choice starts over. */
  async function openApp() {
    TestBed.resetTestingModule();
    const fixture = TestBed.createComponent(QuickAddIntro);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    return {
      opener: TestBed.inject(QuickAddOpener),
      shown: () => !!el.querySelector('section'),
      press: async (label: string) => {
        [...el.querySelectorAll('button')].find((b) => b.textContent!.trim() === label)!.click();
        await fixture.whenStable();
      },
      settle: () => fixture.whenStable(),
    };
  }

  it('"Try now" opens Magic Add, and the introduction never returns', async () => {
    const app = await openApp();
    expect(app.shown()).toBe(true);
    await app.press('Try now');
    expect(app.opener.open()).toBe(true);
    expect(app.shown()).toBe(false);
    expect((await openApp()).shown()).toBe(false);
  });

  it('"Try later" hides it until the app is next opened', async () => {
    const app = await openApp();
    await app.press('Try later');
    expect(app.opener.open()).toBe(false);
    expect(app.shown()).toBe(false);
    expect((await openApp()).shown()).toBe(true);
  });

  it('is gone for good once Magic Add was opened with the floating button', async () => {
    const app = await openApp();
    app.opener.show();
    await app.settle();
    expect(app.shown()).toBe(false);
    expect((await openApp()).shown()).toBe(false);
  });
});
