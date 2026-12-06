import { useState, useEffect } from 'react';
import { Shield, LogOut } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { hasAppLockPin, setAppLockPin, clearAppLockPin } from '../lib/appLock';

export default function SecurityControlsCard() {
  const [userId, setUserId] = useState(null);
  const [pinEnabled, setPinEnabled] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [savingPin, setSavingPin] = useState(false);
  const [signingOutAll, setSigningOutAll] = useState(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      const uid = session?.user?.id || null;
      setUserId(uid);
      if (uid) setPinEnabled(hasAppLockPin(uid));
    });
  }, []);

  const handleSavePin = async (e) => {
    e.preventDefault();
    if (!userId) return;
    setSavingPin(true);
    try {
      await setAppLockPin(userId, pinInput);
      setPinEnabled(true);
      setPinInput('');
      toast.success('4-digit App Lock PIN enabled (auto-locks after 5 min idle).');
    } catch (err) {
      toast.error(err.message || 'PIN must be 4 digits.');
    } finally {
      setSavingPin(false);
    }
  };

  const handleDisablePin = () => {
    if (!userId) return;
    clearAppLockPin(userId);
    setPinEnabled(false);
    toast.success('App Lock PIN removed.');
  };

  const handleSignOutAll = async () => {
    setSigningOutAll(true);
    try {
      const { error } = await supabase.auth.signOut({ scope: 'global' });
      if (error) throw error;
      toast.success('Signed out of all devices.');
    } catch (err) {
      toast.error(err.message || 'Could not sign out all devices.');
      setSigningOutAll(false);
    }
  };

  return (
    <section className="bg-white border border-zinc-300 rounded-lg p-6 sm:p-7 space-y-5">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-md bg-zinc-100 border border-zinc-200 flex items-center justify-center shrink-0">
          <Shield size={18} className="text-zinc-700" />
        </div>
        <div>
          <h2 className="text-[16px] font-display font-bold text-zinc-900">
            Shared-Phone Lock & Sessions
          </h2>
          <p className="text-[13px] text-zinc-600 mt-0.5">
            Protect your ledger on shared shop phones and revoke active sessions.
          </p>
        </div>
      </div>

      {pinEnabled ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3">
          <span className="text-sm font-semibold text-emerald-900">4-digit App Lock PIN is active</span>
          <button
            type="button"
            onClick={handleDisablePin}
            className="text-xs font-semibold text-red-700 hover:text-red-900 underline"
          >
            Disable PIN
          </button>
        </div>
      ) : (
        <form onSubmit={handleSavePin} className="flex flex-col sm:flex-row gap-3">
          <input
            type="password"
            inputMode="numeric"
            pattern="\d{4}"
            maxLength={4}
            required
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
            placeholder="Set 4-digit PIN (e.g. 1234)"
            className="input-field flex-1"
          />
          <button type="submit" disabled={savingPin || pinInput.length !== 4} className="btn-solid disabled:opacity-50">
            {savingPin ? 'Saving...' : 'Enable App Lock'}
          </button>
        </form>
      )}

      <div className="pt-3 border-t border-zinc-200 flex items-center justify-between gap-3">
        <span className="text-[13px] text-zinc-600">Lost a phone or signed in elsewhere?</span>
        <button
          type="button"
          onClick={handleSignOutAll}
          disabled={signingOutAll}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 text-xs font-semibold"
        >
          <LogOut size={14} />
          {signingOutAll ? 'Signing out...' : 'Sign Out All Devices'}
        </button>
      </div>
    </section>
  );
}
