import { TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { Functions } from '@angular/fire/functions';
import { UserLookupHit, UsersLookupService } from './users-lookup.service';

describe('UsersLookupService', () => {
  let service: UsersLookupService;
  const answers: Record<string, (hit: UserLookupHit | null) => void> = {};
  const hit = (email: string): UserLookupHit => ({ uid: email, email, displayName: '' });

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        { provide: Auth, useValue: { currentUser: { uid: 'me' } } },
        { provide: Functions, useValue: {} },
      ],
    });
    service = TestBed.inject(UsersLookupService);
    vi.spyOn(service, 'findByEmail').mockImplementation(
      (email) => new Promise((resolve) => (answers[email] = resolve)),
    );
  });

  afterEach(() => vi.useRealTimers());

  it('asks the server once typing pauses', async () => {
    void service.searchByEmail('a@example.co');
    void service.searchByEmail('a@example.com');
    await vi.advanceTimersByTimeAsync(300);
    expect(service.findByEmail).toHaveBeenCalledExactlyOnceWith('a@example.com');
  });

  it('a slow answer to an earlier search does not replace the latest one', async () => {
    void service.searchByEmail('a@example.co');
    await vi.advanceTimersByTimeAsync(300);
    void service.searchByEmail('a@example.com');
    await vi.advanceTimersByTimeAsync(300);
    answers['a@example.com'](hit('a@example.com'));
    await vi.advanceTimersByTimeAsync(0);
    answers['a@example.co'](null);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.directoryUsers()).toEqual([hit('a@example.com')]);
    expect(service.directoryLoading()).toBe(false);
  });

  it('shows nothing after the search is reset', async () => {
    void service.searchByEmail('a@example.com');
    await vi.advanceTimersByTimeAsync(300);
    service.resetDirectory();
    answers['a@example.com'](hit('a@example.com'));
    await vi.advanceTimersByTimeAsync(0);
    expect(service.directoryUsers()).toEqual([]);
  });
});
