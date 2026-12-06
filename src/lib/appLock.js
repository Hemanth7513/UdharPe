const STORAGE_PREFIX = 'udharpe_applock_v1_';
export const INACTIVITY_LOCK_MS = 5 * 60 * 1000;

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getKey(userId) {
  return `${STORAGE_PREFIX}${userId}`;
}

export function hasAppLockPin(userId) {
  if (!userId || typeof localStorage === 'undefined') return false;
  return Boolean(localStorage.getItem(getKey(userId)));
}

export async function setAppLockPin(userId, pin) {
  if (!userId || !/^\d{4}$/.test(pin)) {
    throw new Error('PIN must be exactly 4 digits.');
  }
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const salt = Array.from(saltBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const hash = await sha256Hex(`${salt}:${pin}`);
  localStorage.setItem(getKey(userId), JSON.stringify({ salt, hash }));
}

export async function verifyAppLockPin(userId, pin) {
  if (!userId || !/^\d{4}$/.test(pin)) return false;
  const raw = localStorage.getItem(getKey(userId));
  if (!raw) return true;
  try {
    const { salt, hash } = JSON.parse(raw);
    const candidate = await sha256Hex(`${salt}:${pin}`);
    return candidate === hash;
  } catch {
    return false;
  }
}

export function clearAppLockPin(userId) {
  if (!userId || typeof localStorage === 'undefined') return;
  localStorage.removeItem(getKey(userId));
}
