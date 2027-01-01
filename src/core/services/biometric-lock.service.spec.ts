import { BiometricLockService } from './biometric-lock.service';

describe('BiometricLockService', () => {
  const create = vi.fn();
  const get = vi.fn();
  const turnOn = async () => {
    localStorage.setItem('fintrackr-privacy-prefs', JSON.stringify({ biometricLock: true }));
    return new BiometricLockService().enroll('me@example.com');
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    create.mockReset().mockResolvedValue({ rawId: new Uint8Array([1, 2, 250]).buffer });
    get.mockReset().mockResolvedValue({});
    vi.stubGlobal('navigator', { credentials: { create, get } });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('locks the next session and checks the passkey made when it was turned on', async () => {
    expect(await turnOn()).toBe(true);
    sessionStorage.clear();
    const lock = new BiometricLockService();
    lock.checkStartupLock();
    expect(lock.locked()).toBe(true);
    expect(await lock.requestBiometric()).toBe(true);
    const { allowCredentials, userVerification } = get.mock.calls[0][0].publicKey;
    expect([...allowCredentials[0].id]).toEqual([1, 2, 250]);
    expect(userVerification).toBe('required');
  });

  it('stays locked when the check fails or is unavailable', async () => {
    await turnOn();
    get.mockRejectedValue(new Error('cancelled'));
    expect(await new BiometricLockService().requestBiometric()).toBe(false);
    vi.stubGlobal('navigator', {});
    expect(await new BiometricLockService().requestBiometric()).toBe(false);
  });

  it('never locks someone who has no passkey to unlock with', async () => {
    create.mockRejectedValue(new Error('cancelled'));
    expect(await turnOn()).toBe(false);
    const lock = new BiometricLockService();
    lock.checkStartupLock();
    expect(lock.locked()).toBe(false);
  });
});
