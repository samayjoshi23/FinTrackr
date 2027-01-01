import { TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { SwUpdate } from '@angular/service-worker';
import { AuthService } from '../core/auth/auth.service';
import { IconSpriteService } from '../shared/components/icon/icon-sprite.service';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        { provide: Auth, useValue: { currentUser: null } },
        { provide: AuthService, useValue: {} },
        { provide: SwUpdate, useValue: { isEnabled: false } },
        { provide: IconSpriteService, useValue: { load: async () => undefined } },
      ],
    }).compileComponents();
  });

  afterEach(() => vi.restoreAllMocks());

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render title', async () => {
    // The name is on the start screen, which only shows when the page is opened or reloaded.
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { type: 'navigate' } as unknown as PerformanceEntry,
    ]);
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('FinTrackr');
  });
});
