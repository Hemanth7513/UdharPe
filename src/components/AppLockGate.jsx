import { useState, useEffect, useCallback } from 'react';
import { Lock } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { hasAppLockPin, verifyAppLockPin, clearAppLockPin, INACTIVITY_LOCK_MS } from '../lib/appLock';

export default function AppLockGate({ userId, children }) {
  const [locked, setLocked] = useState(false);
  const [pin, setPin] = useState('');
  const [checking, setChecking] = useState(false);

  const lockIfEnabled = useCallback(() => {
    if (userId && hasAppLockPin(userId)) {
      setLocked(true);
    }
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    let timer = null;

    const resetTimer = () => {
      if (timer) clearTimeout(timer);
      if (hasAppLockPin(userId)) {
        timer = setTimeout(lockIfEnabled, INACTIVITY_LOCK_MS);
      }
    };

    const events = ['pointerdown', 'keydown', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));
    resetTimer();

    return () => {
      if (timer) clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [userId, lockIfEnabled]);

  const handleUnlock = async (e) => {
    e.preventDefault();
    if (checking) return;
    setChecking(true);
    try {
      const ok = await verifyAppLockPin(userId, pin);
      if (ok) {
        setLocked(false);
        setPin('');
      } else {
        toast.error('Incorrect 4-digit PIN.');
        setPin('');
      }
    } finally {
      setChecking(false);
    }
  };

  const handleSignOutReset = async () => {
    clearAppLockPin(userId);
    await supabase.auth.signOut();
  };

  if (!locked) {
    return children;
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#f4f4f5] px-4">
      <div className="w-full max-w-sm bg-white border border-zinc-300 rounded-lg p-6 shadow-sm text-center space-y-5">
        <div className="w-12 h-12 rounded-full bg-zinc-900 text-white flex items-center justify-center mx-auto">
          <Lock size={20} />
        </div>
        <div>
          <h1 className="font-display font-bold text-xl text-zinc-900">UdharPe Locked</h1>
          <p className="text-sm text-zinc-600 mt-1">Enter your 4-digit shop PIN to continue.</p>
        </div>
        <form onSubmit={handleUnlock} className="space-y-4">
          <input
            type="password"
            inputMode="numeric"
            pattern="\d{4}"
            maxLength={4}
            required
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
            placeholder="••••"
            className="input-field text-center text-2xl tracking-[0.5em] font-display font-bold"
          />
          <button type="submit" disabled={checking || pin.length !== 4} className="btn-primary w-full py-3 disabled:opacity-50">
            {checking ? 'Checking...' : 'Unlock'}
          </button>
        </form>
        <button
          type="button"
          onClick={handleSignOutReset}
          className="text-xs font-semibold text-zinc-500 hover:text-zinc-900 underline"
        >
          Forgot PIN? Sign out to reset
        </button>
      </div>
    </div>
  );
}
