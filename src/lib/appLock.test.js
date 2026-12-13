import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setAppLockPin, verifyAppLockPin, hasAppLockPin, clearAppLockPin } from './appLock';

describe('appLock', () => {
  const store = new Map();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stores salted SHA-256 hash and verifies 4-digit PIN', async () => {
    expect(hasAppLockPin('user-1')).toBe(false);
    await setAppLockPin('user-1', '4829');
    expect(hasAppLockPin('user-1')).toBe(true);
    expect(store.get('udharpe_applock_v1_user-1')).not.toContain('4829');
    expect(await verifyAppLockPin('user-1', '4829')).toBe(true);
    expect(await verifyAppLockPin('user-1', '0000')).toBe(false);
    clearAppLockPin('user-1');
    expect(hasAppLockPin('user-1')).toBe(false);
  });

  it('rejects non-4-digit PINs', async () => {
    await expect(setAppLockPin('user-1', '123')).rejects.toThrow();
    await expect(setAppLockPin('user-1', 'abcd')).rejects.toThrow();
  });
});
