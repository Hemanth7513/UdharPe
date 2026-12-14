import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import BrandMark from './BrandMark';

const SPLASH_KEY = 'udharpe_splash_seen';

function shouldShowSplash() {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return false;
    }
    return sessionStorage.getItem(SPLASH_KEY) !== '1';
  } catch {
    return false;
  }
}

export default function LaunchSplash() {
  const [visible, setVisible] = useState(shouldShowSplash);

  useEffect(() => {
    if (!visible) return undefined;
    try {
      sessionStorage.setItem(SPLASH_KEY, '1');
    } catch {
      // ignore storage errors
    }

    const timer = window.setTimeout(() => {
      setVisible(false);
    }, 900);

    return () => window.clearTimeout(timer);
  }, [visible]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="launch-splash"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.25, ease: [0.22, 1, 0.36, 1] } }}
          className="fixed inset-0 z-[100] bg-[#f4f4f5] flex flex-col items-center justify-center px-6 select-none pointer-events-none"
          aria-hidden="true"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.86 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
            className="shadow-sm rounded-[18px]"
          >
            <BrandMark size={68} />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.18, duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
            className="mt-4 text-center"
          >
            <p className="font-display font-bold text-2xl tracking-tight text-zinc-900">
              UdharPe
            </p>
            <motion.p
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.34, duration: 0.28 }}
              className="text-[13px] font-medium text-emerald-700 mt-1"
            >
              Simple Credit &amp; Payment Ledger
            </motion.p>
          </motion.div>

          <div className="mt-6 w-28 h-1 rounded-full bg-zinc-200 overflow-hidden">
            <motion.div
              initial={{ scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ delay: 0.2, duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
              style={{ transformOrigin: 'left center' }}
              className="h-full w-full bg-zinc-900 rounded-full"
            />
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
