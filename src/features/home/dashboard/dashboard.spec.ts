import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { provideRouter, Router } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { PrivacyPreferencesService } from '../../../core/services/privacy-preferences.service';
import { InstallPromptService } from '../../../core/services/install-prompt.service';
import { AccountsService } from '../../accounts/accounts.service';
import { NotificationService } from '../../notifications/notification.service';
import { ReportsService } from '../../reports/reports.service';
import { TransactionsService } from '../../transactions/transactions.service';
import { Dashboard } from './dashboard';

describe('dashboard account switcher', () => {
  const accounts = [
    { id: 'a', uid: 'a', name: 'Personal', currency: 'INR', balance: 1 },
    { id: 'b', uid: 'b', name: 'Home', currency: 'INR', balance: 2 },
  ];
  const selectAccount = vi.fn();
  let selected = accounts[0];

  beforeEach(() => {
    localStorage.setItem('fintrackr-whats-new', '2027-01');
    selected = accounts[0];
    selectAccount.mockReset().mockImplementation(async (id: string) => (selected = accounts.find((a) => a.id === id)!));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: Auth, useValue: { currentUser: { uid: 'me' } } },
        { provide: AccountsService, useValue: { getSelectedAccount: async () => selected, selectAccount, getAccounts: async () => accounts } },
        { provide: TransactionsService, useValue: { getTransactionsPage: async () => ({ items: [] }) } },
        { provide: ReportsService, useValue: { dashboardMonthReport: signal(null), ensureCurrentMonthReport: async () => null } },
        { provide: AuthService, useValue: { getCachedProfile: () => ({ displayName: 'Test Person' }) } },
        { provide: NotificationService, useValue: { hasUnread: signal(false) } },
        { provide: PrivacyPreferencesService, useValue: { hideBalances: signal(false) } },
        { provide: InstallPromptService, useValue: { method: signal(null) } },
      ],
    });
  });

  afterEach(() => localStorage.removeItem('fintrackr-whats-new'));

  async function open() {
    const fixture = TestBed.createComponent(Dashboard);
    await fixture.whenStable();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const el = fixture.nativeElement as HTMLElement;
    return {
      fixture,
      navigate,
      name: () => el.querySelector<HTMLElement>('[aria-label^="Switch account"]')!,
      picture: () => el.querySelector<HTMLElement>('[aria-label="Profile"]')!,
      items: () => [...document.querySelectorAll<HTMLElement>('.account-switcher-item')],
    };
  }

  it('opens on a tap on the account name, closes on a tap outside, and switches', async () => {
    const page = await open();
    expect(page.items()).toHaveLength(0);
    page.name().click();
    await page.fixture.whenStable();
    expect(page.items().map((i) => i.textContent!.trim())).toEqual(['Personal', 'Home']);
    expect(page.navigate).not.toHaveBeenCalled();

    document.querySelector<HTMLElement>('.cdk-overlay-backdrop')!.click();
    await page.fixture.whenStable();
    expect(page.items()).toHaveLength(0);

    page.name().click();
    await page.fixture.whenStable();
    page.items()[1].click();
    await page.fixture.whenStable();
    expect(selectAccount).toHaveBeenCalledWith('b');
    expect(page.items()).toHaveLength(0);
    expect(page.name().textContent!.trim()).toBe('Home');
  });

  it('keeps the picture as it was: a tap opens settings, a long press the switcher', async () => {
    const page = await open();
    page.picture().dispatchEvent(new Event('pointerdown'));
    page.picture().dispatchEvent(new Event('pointerup'));
    expect(page.navigate).toHaveBeenCalledWith('/user/settings');
    page.navigate.mockClear();

    page.picture().dispatchEvent(new Event('pointerdown'));
    await new Promise((r) => setTimeout(r, 550));
    page.picture().dispatchEvent(new Event('pointerup'));
    await page.fixture.whenStable();
    expect(page.items()).toHaveLength(2);
    expect(page.navigate).not.toHaveBeenCalled();
  });

  it('opens from "Try now" in the What\'s new pop-up, which then never returns', async () => {
    localStorage.removeItem('fintrackr-whats-new');
    const page = await open();
    document.querySelector<HTMLElement>('[aria-label="Try switching accounts now"]')!.click();
    await vi.waitFor(() => expect(page.items()).toHaveLength(2), 2000);
    expect(localStorage.getItem('fintrackr-whats-new')).toBe('2027-01');
  });
});
