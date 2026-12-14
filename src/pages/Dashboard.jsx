import { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { supabase } from '../lib/supabase';
import { Users, Receipt, Plus, ArrowUpRight, ArrowDownRight, AlertTriangle, Eye, EyeOff } from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import AnimatedCurrency from '../components/AnimatedCurrency';
import { Tilt3DCard } from '../components/FramerComponents';
import { getIntlLocale } from '../i18n';
import { getDashboardSummary, getOverdueAgingSummary } from '../lib/ledger';

export default function Dashboard() {
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const intlLocale = getIntlLocale(i18n.language);
  const [loading, setLoading] = useState(true);
  const [totalOutstanding, setTotalOutstanding] = useState(0);
  const [paymentsReceived, setPaymentsReceived] = useState(0);
  const [newUdhar, setNewUdhar] = useState(0);
  const [chartData, setChartData] = useState([]);
  const [firmName, setFirmName] = useState('Your Business');
  const [ownerName, setOwnerName] = useState('');
  const [customerCount, setCustomerCount] = useState(0);
  const [todaySummary, setTodaySummary] = useState({
    udhar: 0,
    received: 0,
    cash: 0,
    upi: 0,
    other: 0,
  });
  const [loadError, setLoadError] = useState('');
  const [agingSummary, setAgingSummary] = useState(null);
  const [hideBalances, setHideBalances] = useState(() => {
    try {
      return localStorage.getItem('udharpe_hide_balances') === 'true';
    } catch {
      return false;
    }
  });

  const togglePrivacy = () => {
    setHideBalances((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('udharpe_hide_balances', String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const fetchDashboardData = useCallback(async () => {
    try {
      setLoadError('');
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user ?? (navigator.onLine ? (await supabase.auth.getUser()).data?.user : null);
      if (!user) return;
      setFirmName(user.user_metadata?.firm_name || 'Your Business');
      setOwnerName((user.user_metadata?.owner_name || '').trim());

      const [summaryRes, agingRes] = await Promise.allSettled([
        getDashboardSummary('Asia/Kolkata'),
        getOverdueAgingSummary('Asia/Kolkata'),
      ]);
      if (summaryRes.status === 'rejected') throw summaryRes.reason;
      const summary = summaryRes.value;
      if (agingRes.status === 'fulfilled' && agingRes.value) {
        setAgingSummary(agingRes.value);
      }
      if (summary) {
        setTotalOutstanding(Number(summary.total_outstanding || 0));
        setCustomerCount(Number(summary.customer_count || 0));
        setPaymentsReceived(Number(summary.month_received || 0));
        setNewUdhar(Number(summary.month_udhar || 0));
        setTodaySummary({
          udhar: Number(summary.today_udhar || 0),
          received: Number(summary.today_received || 0),
          cash: Number(summary.today_cash || 0),
          upi: Number(summary.today_upi || 0),
          other: Number(summary.today_other || 0),
        });
        const series = Array.isArray(summary.chart_series) ? summary.chart_series : [];
        setChartData(
          series.map((pt) => {
            const [y, m, d] = String(pt.isoKey || '').split('-').map(Number);
            const dt = y && m && d ? new Date(Date.UTC(y, m - 1, d, 12, 0, 0)) : new Date();
            return {
              isoKey: pt.isoKey,
              date: dt.toLocaleDateString(intlLocale, { month: 'short', day: 'numeric', timeZone: 'Asia/Kolkata' }),
              given: Number(pt.given || 0),
              received: Number(pt.received || 0),
            };
          })
        );
      }

    } catch (error) {
      console.error('Error fetching dashboard data:', error);
      setLoadError(error.message || 'Unable to load dashboard totals. Please retry.');
    } finally {
      setLoading(false);
    }
  }, [intlLocale]);

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-pulse text-zinc-700 font-display font-bold text-lg">Loading your ledger...</div>
      </div>
    );
  }

  const hour = new Date().getHours();
  const timeSlot = hour >= 5 && hour < 12 ? 'Morning' : hour >= 12 && hour < 17 ? 'Afternoon' : 'Evening';
  const greetingText = ownerName
    ? t(`dashboard.greeting${timeSlot}Named`, { name: ownerName })
    : t(`dashboard.greeting${timeSlot}`);

  return (
    <motion.div
      className="px-4 sm:px-6 lg:px-8 py-2 space-y-8"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2 }}
    >
      {/* Compact Single-Row Header with Time-Based Owner Greeting */}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-display font-bold text-zinc-900 tracking-tight">{greetingText}</h1>
          <p className="text-zinc-500 mt-1 text-[15px]">{firmName} · {t('dashboard.subtitle')}</p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={togglePrivacy}
            aria-label={hideBalances ? 'Show balances' : 'Hide balances'}
            title={hideBalances ? 'Show balances' : 'Hide balances'}
            className="btn-solid px-3 py-2.5 text-[13px]"
          >
            {hideBalances ? <Eye size={16} /> : <EyeOff size={16} />}
            <span className="hidden sm:inline">{hideBalances ? t('dashboard.showBalances') : t('dashboard.hideBalances')}</span>
          </button>
          <button
            onClick={() => navigate('/billing')}
            className="btn-primary py-2.5 px-5 text-[14px]"
          >
            <Plus size={16} /> {t('nav.raiseBill')}
          </button>
        </div>
      </header>

      {loadError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 flex items-center justify-between gap-4 text-sm text-red-800">
          <div className="flex items-center gap-2.5">
            <AlertTriangle size={18} className="shrink-0 text-red-600" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={fetchDashboardData}
            className="px-3 py-1 rounded-md bg-red-600 text-white font-semibold text-xs hover:bg-red-700"
          >
            Retry
          </button>
        </div>
      )}

      {/* Spacious 12-Column Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Main Column (8 cols): KPIs + Cashflow Trend */}
        <div className="lg:col-span-8 space-y-6">
          {/* Unified 3-Column KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 bg-white border border-zinc-200/90 rounded-xl shadow-sm divide-y sm:divide-y-0 sm:divide-x divide-zinc-200/80">
            <div className="p-6 sm:p-7">
              <p className="text-[13px] font-medium text-zinc-500 mb-2">{t('dashboard.totalUdhar')}</p>
              <p className="text-2xl sm:text-3xl font-display font-bold text-orange-700 tracking-tight truncate">
                {hideBalances ? '₹•••••' : <AnimatedCurrency value={totalOutstanding} />}
              </p>
            </div>

            <div className="p-6 sm:p-7">
              <p className="text-[13px] font-medium text-zinc-500 mb-2">{t('dashboard.jamaMonth')}</p>
              <p className="text-2xl sm:text-3xl font-display font-bold text-emerald-700 tracking-tight truncate">
                {hideBalances ? '₹•••••' : <AnimatedCurrency value={paymentsReceived} />}
              </p>
            </div>

            <div className="p-6 sm:p-7">
              <p className="text-[13px] font-medium text-zinc-500 mb-2">{t('dashboard.udharMonth')}</p>
              <p className="text-2xl sm:text-3xl font-display font-bold text-zinc-900 tracking-tight truncate">
                {hideBalances ? '₹•••••' : <AnimatedCurrency value={newUdhar} />}
              </p>
            </div>
          </div>

          {/* Today's Closing Summary (Galla) */}
          <div className="bg-white border border-zinc-200/90 rounded-xl shadow-sm p-6 sm:p-7">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h2 className="text-base font-display font-bold text-zinc-900">{t('dashboard.todaysSummary')}</h2>
              <span className="text-xs font-medium text-zinc-500">End-of-day closing (IST)</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-lg bg-orange-50/50 border border-orange-200/70 p-4">
                <p className="text-xs font-medium text-orange-900/80 mb-1">{t('dashboard.todaysUdhar')}</p>
                <p className="text-xl font-display font-bold text-orange-700 tabular-nums">
                  {hideBalances ? '₹•••••' : `₹${todaySummary.udhar.toLocaleString('en-IN')}`}
                </p>
              </div>
              <div className="rounded-lg bg-emerald-50/60 border border-emerald-200/70 p-4">
                <p className="text-xs font-medium text-emerald-800 mb-1">{t('dashboard.todaysJama')}</p>
                <p className="text-xl font-display font-bold text-emerald-700 tabular-nums">
                  {hideBalances ? '₹•••••' : `₹${todaySummary.received.toLocaleString('en-IN')}`}
                </p>
                <div className="mt-2 flex flex-wrap gap-2 text-[11px] font-semibold text-zinc-600">
                  <span className="px-2 py-0.5 rounded bg-white border border-zinc-200">
                    Cash: {hideBalances ? '₹••••' : `₹${todaySummary.cash.toLocaleString('en-IN')}`}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-white border border-zinc-200">
                    UPI: {hideBalances ? '₹••••' : `₹${todaySummary.upi.toLocaleString('en-IN')}`}
                  </span>
                  {todaySummary.other > 0 && (
                    <span className="px-2 py-0.5 rounded bg-white border border-zinc-200">
                      Bank/Cheque: {hideBalances ? '₹••••' : `₹${todaySummary.other.toLocaleString('en-IN')}`}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Overdue Aging Buckets (shown when overdue bills exist) */}
          {agingSummary && ['d1_7', 'd8_15', 'd16_30', 'd31_60', 'd61_plus'].some((k) => Number(agingSummary[k]?.amount || 0) > 0) && (
            <div className="bg-white border border-zinc-200/90 rounded-xl shadow-sm p-6 sm:p-7">
              <div className="flex items-center justify-between gap-2 mb-4">
                <h2 className="text-base font-display font-bold text-zinc-900">{t('dashboard.overdueAging')}</h2>
                <button
                  type="button"
                  onClick={() => navigate('/customers')}
                  className="text-xs font-semibold text-zinc-600 hover:text-zinc-900 underline underline-offset-4"
                >
                  {t('customers.title')}
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                {[
                  { key: 'd1_7', label: '1–7 days', tone: 'text-orange-700 bg-orange-50/60 border-orange-200/80' },
                  { key: 'd8_15', label: '8–15 days', tone: 'text-orange-800 bg-orange-50 border-orange-200' },
                  { key: 'd16_30', label: '16–30 days', tone: 'text-red-600 bg-red-50/60 border-red-200/80' },
                  { key: 'd31_60', label: '31–60 days', tone: 'text-red-700 bg-red-50 border-red-200' },
                  { key: 'd61_plus', label: '61+ days', tone: 'text-red-800 bg-red-100/70 border-red-300' },
                ].map((b) => {
                  const amt = Number(agingSummary[b.key]?.amount || 0);
                  const cnt = Number(agingSummary[b.key]?.customers || 0);
                  return (
                    <div key={b.key} className={`rounded-lg border p-3 ${b.tone}`}>
                      <p className="text-[11px] font-semibold uppercase tracking-wide opacity-80">{b.label}</p>
                      <p className="text-[15px] font-display font-bold tabular-nums mt-1">
                        {hideBalances ? '₹••••' : `₹${amt.toLocaleString('en-IN')}`}
                      </p>
                      <p className="text-[11px] opacity-75 mt-0.5 tabular-nums">
                        {cnt} {cnt === 1 ? 'party' : 'parties'}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 30-Day Activity Chart */}
          {chartData.length > 0 && (
            <div className="bg-white border border-zinc-200/90 rounded-xl shadow-sm p-6 sm:p-7">
              <h2 className="text-lg font-display font-bold text-zinc-900 mb-5">{t('dashboard.cashflowTrend')}</h2>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorGiven" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#c2410c" stopOpacity={0.14} />
                        <stop offset="95%" stopColor="#c2410c" stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="colorReceived" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#15803d" stopOpacity={0.14} />
                        <stop offset="95%" stopColor="#15803d" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f4f4f5" />
                    <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fontSize: 13, fill: '#71717a' }} dy={8} />
                    <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 13, fill: '#71717a' }} tickFormatter={(value) => `₹${value}`} dx={-4} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#ffffff', borderRadius: '10px', border: '1px solid #e4e4e7', color: '#18181b' }}
                      itemStyle={{ fontWeight: 600, fontSize: '13px' }}
                    />
                    <Area type="monotone" dataKey="given" name={t('dashboard.udharGiven')} stroke="#c2410c" strokeWidth={2.5} fillOpacity={1} fill="url(#colorGiven)" />
                    <Area type="monotone" dataKey="received" name={t('dashboard.jamaReceived')} stroke="#15803d" strokeWidth={2.5} fillOpacity={1} fill="url(#colorReceived)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>

        {/* Right Sidebar Column (4 cols): Customer Count + Quick Actions */}
        <div className="lg:col-span-4 space-y-6">
          <Tilt3DCard maxTilt={3}>
            <button
              type="button"
              onClick={() => navigate('/customers')}
              className="w-full bg-white border border-zinc-200/90 hover:border-zinc-300 rounded-xl shadow-sm p-6 flex items-center justify-between text-left transition-colors duration-150"
            >
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-lg bg-zinc-100 border border-zinc-200/80 flex items-center justify-center text-zinc-900 shrink-0">
                  <Users size={20} />
                </div>
                <div>
                  <p className="font-display font-bold text-zinc-900 text-2xl tabular-nums leading-tight">{customerCount}</p>
                  <p className="text-[14px] text-zinc-500 font-medium">{t('dashboard.totalCustomers')}</p>
                </div>
              </div>
              <span className="text-[13px] font-semibold text-zinc-400">→</span>
            </button>
          </Tilt3DCard>

          {/* Compact Quick Actions Panel */}
          <div className="bg-white border border-zinc-200/90 rounded-xl shadow-sm overflow-hidden divide-y divide-zinc-100">
            <div className="px-6 py-4 bg-zinc-50/70">
              <h3 className="text-[14px] font-display font-bold text-zinc-900">{t('dashboard.quickActions')}</h3>
            </div>
            <button
              type="button"
              onClick={() => navigate('/billing')}
              className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-zinc-50 transition-colors duration-150"
            >
              <span className="flex items-center gap-2.5 text-[14px] font-semibold text-zinc-900">
                <ArrowUpRight size={16} className="text-zinc-600" /> {t('nav.raiseBill')}
              </span>
              <span className="text-[13px] text-zinc-400">→</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/settlement')}
              className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-zinc-50 transition-colors duration-150"
            >
              <span className="flex items-center gap-2.5 text-[14px] font-semibold text-emerald-700">
                <ArrowDownRight size={16} /> {t('nav.recordPayment')}
              </span>
              <span className="text-[13px] text-zinc-400">→</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/customers')}
              className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-zinc-50 transition-colors duration-150"
            >
              <span className="flex items-center gap-2.5 text-[14px] font-semibold text-zinc-900">
                <Plus size={16} className="text-zinc-600" /> {t('customers.addCustomer')}
              </span>
              <span className="text-[13px] text-zinc-400">→</span>
            </button>
          </div>
        </div>
      </div>

      {/* Floating Action Button (Mobile convenience) */}
      <motion.button
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.95 }}
        onClick={() => navigate('/billing')}
        className="md:hidden fixed bottom-24 right-5 w-14 h-14 bg-zinc-900 text-white rounded-full shadow-elevated flex items-center justify-center hover:bg-zinc-800 transition-colors duration-150 z-40"
        title="Raise New Bill"
      >
        <Receipt size={22} />
      </motion.button>
    </motion.div>
  );
}
