import { useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRight, RotateCcw } from 'lucide-react';
import { Tilt3DCard } from '../components/FramerComponents';
import BrandMark from '../components/BrandMark';
import LanguageSelector from '../components/LanguageSelector';

export default function Landing() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const shouldReduceMotion = useReducedMotion();

  const [demoBalance, setDemoBalance] = useState(1000);
  const [demoLog, setDemoLog] = useState([
    { id: 1, type: 'udhar', amount: 1000, label: 'Opening Credit · Rice & Oil' },
  ]);

  const handleDemoUdhar = () => {
    setDemoBalance((b) => b + 500);
    setDemoLog((prev) => [{ id: Date.now(), type: 'udhar', amount: 500, label: 'Sale on Udhar' }, ...prev.slice(0, 3)]);
  };

  const handleDemoJama = () => {
    if (demoBalance <= 0) return;
    const amt = Math.min(400, demoBalance);
    setDemoBalance((b) => b - amt);
    setDemoLog((prev) => [{ id: Date.now(), type: 'jama', amount: amt, label: 'Payment Received (Jama)' }, ...prev.slice(0, 3)]);
  };

  const handleDemoReset = () => {
    setDemoBalance(1000);
    setDemoLog([{ id: 1, type: 'udhar', amount: 1000, label: 'Opening Credit · Rice & Oil' }]);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#f4f4f5] text-zinc-900">
      {/* Compact Single-Line Header */}
      <header className="w-full border-b border-zinc-300">
        <div className="max-w-7xl mx-auto px-6 h-16 flex justify-between items-center">
          <span className="flex items-center" aria-label="UdharPe">
            <BrandMark size={40} />
          </span>
          <div className="flex items-center gap-3">
            <LanguageSelector variant="compact" />
            <button
              onClick={() => navigate('/auth')}
              className="btn-solid px-5 py-2 text-[14px]"
            >
              {t('landing.signIn')}
            </button>
          </div>
        </div>
      </header>

      {/* Monumental Centered Stage */}
      <main className="flex-grow flex items-center justify-center max-w-5xl mx-auto px-6 py-16 w-full">
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
          className="flex flex-col items-center text-center"
        >
          <h1 className="text-4xl sm:text-6xl lg:text-7xl font-display font-bold text-zinc-900 leading-[0.98] tracking-[-0.04em] mb-6">
            {t('landing.heroTitle')}
          </h1>

          <p className="text-[17px] text-zinc-600 mb-10 max-w-xl leading-relaxed">
            {t('landing.heroSubtitle')}
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3">
            <motion.button
              whileHover={shouldReduceMotion ? undefined : { scale: 1.02 }}
              whileTap={shouldReduceMotion ? undefined : { scale: 0.98 }}
              transition={{ duration: 0.14 }}
              onClick={() => navigate('/auth?mode=signup')}
              className="btn-primary text-[15px] px-7 py-3.5"
            >
              {t('landing.ctaPrimary')} <ArrowRight size={18} />
            </motion.button>
            <a
              href="#live-demo"
              className="btn-solid text-[15px] px-6 py-3.5"
            >
              Try Demo
            </a>
          </div>
        </motion.div>
      </main>

      {/* Interactive Resettable Demo */}
      <section id="live-demo" className="w-full max-w-3xl mx-auto px-6 pb-10">
        <div className="bg-white border border-zinc-300 rounded-lg p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-zinc-200">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-2 py-0.5">
                Interactive Sample Ledger
              </span>
              <h2 className="text-lg font-display font-bold text-zinc-900 mt-1">
                Ramesh Kirana Store
              </h2>
            </div>
            <div className="text-right">
              <p className="text-xs text-zinc-500">Outstanding Balance</p>
              <p className="text-2xl font-display font-bold text-zinc-900 tabular-nums">
                ₹{demoBalance.toLocaleString('en-IN')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5 py-4">
            <button
              type="button"
              onClick={handleDemoUdhar}
              className="px-4 py-2 rounded-md bg-red-600 hover:bg-red-700 text-white text-sm font-semibold"
            >
              + Give ₹500 Udhar
            </button>
            <button
              type="button"
              onClick={handleDemoJama}
              disabled={demoBalance <= 0}
              className="px-4 py-2 rounded-md bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-sm font-semibold"
            >
              - Receive ₹400 Jama
            </button>
            <button
              type="button"
              onClick={handleDemoReset}
              className="px-3 py-2 rounded-md border border-zinc-300 text-zinc-700 hover:bg-zinc-100 text-sm font-semibold inline-flex items-center gap-1.5 ml-auto"
            >
              <RotateCcw size={14} /> Reset
            </button>
          </div>

          <div className="space-y-1.5 pt-2 border-t border-zinc-100">
            {demoLog.map((item) => (
              <div key={item.id} className="flex items-center justify-between text-sm py-1">
                <span className="text-zinc-700">{item.label}</span>
                <span className={`font-semibold tabular-nums ${item.type === 'udhar' ? 'text-red-600' : 'text-emerald-700'}`}>
                  {item.type === 'udhar' ? '+' : '-'}₹{item.amount.toLocaleString('en-IN')}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Architectural 3-Column Feature Strip */}
      <section className="w-full max-w-7xl mx-auto px-6 pb-10">
        <Tilt3DCard maxTilt={1.5}>
          <div className="grid md:grid-cols-3 bg-white border border-zinc-300 rounded-lg divide-y md:divide-y-0 md:divide-x divide-zinc-200">
            <div className="p-6">
              <h2 className="text-[17px] font-display font-bold text-zinc-900 mb-1.5">{t('landing.feature1Title')}</h2>
              <p className="text-[15px] text-zinc-600">{t('landing.feature1Desc')}</p>
            </div>
            <div className="p-6">
              <h2 className="text-[17px] font-display font-bold text-zinc-900 mb-1.5">{t('landing.feature2Title')}</h2>
              <p className="text-[15px] text-zinc-600">{t('landing.feature2Desc')}</p>
            </div>
            <div className="p-6">
              <h2 className="text-[17px] font-display font-bold text-zinc-900 mb-1.5">{t('landing.feature3Title')}</h2>
              <p className="text-[15px] text-zinc-600">{t('landing.feature3Desc')}</p>
            </div>
          </div>
        </Tilt3DCard>
      </section>

      {/* Subscription Plans (In Development — No Pricing) */}
      <section className="w-full max-w-7xl mx-auto px-6 pb-14">
        <div className="bg-white border border-zinc-300 rounded-lg p-6 sm:p-8">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-6 border-b border-zinc-200">
            <div>
              <span className="inline-block text-[12px] font-semibold uppercase tracking-wider text-zinc-700 bg-zinc-100 border border-zinc-200 rounded px-2.5 py-0.5 mb-2">
                {t('plans.badge')}
              </span>
              <h2 className="text-2xl font-display font-bold text-zinc-900 tracking-tight">
                {t('plans.sectionTitle')}
              </h2>
              <p className="text-[15px] text-zinc-600 mt-1 max-w-2xl">
                {t('plans.sectionSubtitle')}
              </p>
            </div>
          </div>

          <div className="grid md:grid-cols-2 gap-5 pt-6">
            <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-5">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h3 className="text-[16px] font-display font-bold text-zinc-900">{t('plans.freeTierTitle')}</h3>
                <span className="text-[12px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2 py-0.5 shrink-0">
                  {t('plans.freeTierStatus')}
                </span>
              </div>
              <p className="text-[14px] text-zinc-600 leading-relaxed">{t('plans.freeTierDesc')}</p>
            </div>

            <div className="rounded-lg border border-dashed border-zinc-300 bg-white p-5">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h3 className="text-[16px] font-display font-bold text-zinc-900">{t('plans.proTierTitle')}</h3>
                <span className="text-[12px] font-semibold text-zinc-700 bg-zinc-100 border border-zinc-200 rounded px-2 py-0.5 shrink-0">
                  {t('plans.proTierStatus')}
                </span>
              </div>
              <p className="text-[14px] text-zinc-600 leading-relaxed">{t('plans.proTierDesc')}</p>
            </div>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="w-full border-t border-zinc-300 py-5 px-6 flex justify-center gap-6 text-[13px] font-medium text-zinc-600">
        <button onClick={() => navigate('/privacy-policy')} className="hover:text-zinc-900 transition-colors duration-150">
          {t('landing.privacy')}
        </button>
        <button onClick={() => navigate('/terms-of-service')} className="hover:text-zinc-900 transition-colors duration-150">
          {t('landing.terms')}
        </button>
      </footer>
    </div>
  );
}
