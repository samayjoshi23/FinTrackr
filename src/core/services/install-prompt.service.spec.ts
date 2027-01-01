import { InstallPromptService } from './install-prompt.service';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

describe('InstallPromptService', () => {
  const device = (userAgent: string, maxTouchPoints = 5, standalone = false) => {
    const values = { userAgent, maxTouchPoints, standalone };
    for (const [key, value] of Object.entries(values)) {
      Object.defineProperty(navigator, key, { value, configurable: true });
    }
  };
  const offer = (outcome: 'accepted' | 'dismissed' = 'accepted') => {
    const prompt = vi.fn(async () => {});
    const event = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(
      Object.assign(event, { prompt, userChoice: Promise.resolve({ outcome }) }),
    );
    return prompt;
  };

  beforeEach(() => localStorage.removeItem('fintrackr-install-banner'));
  afterEach(() => {
    localStorage.removeItem('fintrackr-install-banner');
    for (const key of ['userAgent', 'maxTouchPoints', 'standalone']) {
      delete (navigator as unknown as Record<string, unknown>)[key];
    }
  });

  it('on Android, offers only while Chrome says the app can be installed', async () => {
    device(ANDROID);
    const service = new InstallPromptService();
    expect(service.method()).toBe(null);

    const prompt = offer();
    expect(service.method()).toBe('prompt');
    await service.install();
    expect(prompt).toHaveBeenCalledOnce();
    expect(service.method()).toBe(null);
    expect(new InstallPromptService().method()).toBe(null);
  });

  it('hides when the app is installed from the browser menu', () => {
    device(ANDROID);
    const service = new InstallPromptService();
    offer();
    window.dispatchEvent(new Event('appinstalled'));
    expect(service.method()).toBe(null);
  });

  it('asks again on the next visit after a cancel, then with a way to opt out', async () => {
    device(ANDROID);
    const first = new InstallPromptService();
    offer('dismissed');
    expect(first.askedBefore).toBe(false);
    first.markAsked();
    await first.install(); // cancelled in Chrome's own dialog
    offer();
    expect(first.method()).toBe(null);

    const second = new InstallPromptService();
    offer();
    expect(second.method()).toBe('prompt');
    expect(second.askedBefore).toBe(true);
    second.cancel();
    expect(second.method()).toBe(null);

    const third = new InstallPromptService();
    offer();
    third.neverAsk();
    const fourth = new InstallPromptService();
    offer();
    expect(fourth.method()).toBe(null);
  });

  it('on iPhone and iPad, offers instructions until the user says it is installed', () => {
    device(MAC);
    expect(new InstallPromptService().method()).toBe('ios');
    device(IPHONE);
    const service = new InstallPromptService();
    expect(service.method()).toBe('ios');
    service.neverAsk();
    expect(service.method()).toBe(null);
    expect(new InstallPromptService().method()).toBe(null);
  });

  it('never offers inside the installed app', () => {
    device(IPHONE, 5, true);
    expect(new InstallPromptService().method()).toBe(null);
  });

  it('never offers on a computer or in a browser inside another iOS app', () => {
    device(MAC, 0);
    const service = new InstallPromptService();
    offer();
    expect(service.method()).toBe(null);
    device(IPHONE.replace(/ Version.*/, ' Mobile/15E148 Instagram 300.0'));
    expect(new InstallPromptService().method()).toBe(null);
  });
});
