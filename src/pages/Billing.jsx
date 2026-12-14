import { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { supabase } from '../lib/supabase';
import { Receipt, CheckCircle, ArrowRight, UserPlus } from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import SkeletonLoader from '../components/SkeletonLoader';
import DueDatePicker from '../components/DueDatePicker';
import { findDuplicateCustomer } from '../lib/customers';
import { createBill, newRequestId, validateMoneyAmount, evaluateCreditLimit } from '../lib/ledger';

export default function Billing() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  
  // Form State
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  
  // Submit State
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [lastRecordedBill, setLastRecordedBill] = useState(null);
  const requestIdRef = useRef(newRequestId());

  useEffect(() => {
    requestIdRef.current = newRequestId();
  }, [selectedCustomerId, amount, description, dueDate]);

  // Inline Add Customer State
  const [isAddCustomerModalOpen, setIsAddCustomerModalOpen] = useState(false);
  const [newCustomer, setNewCustomer] = useState({ name: '', phone: '', email: '', firm_name: '', address: '', gst_details: '' });
  const [isAddingCustomer, setIsAddingCustomer] = useState(false);

  const fetchCustomers = useCallback(async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user ?? (navigator.onLine ? (await supabase.auth.getUser()).data?.user : null);
      if (!user) return;

      let { data, error } = await supabase
        .from('customers')
        .select('id, name, phone, total_outstanding, credit_limit')
        .eq('business_id', user.id)
        .order('name', { ascending: true });

      if (error && (error.code === '42703' || String(error.message || '').includes('credit_limit'))) {
        const fallbackRes = await supabase
          .from('customers')
          .select('id, name, phone, total_outstanding')
          .eq('business_id', user.id)
          .order('name', { ascending: true });
        data = fallbackRes.data;
        error = fallbackRes.error;
      }

      if (error) throw error;
      setCustomers(data || []);

      // Check for pre-filled customer in URL
      const searchParams = new URLSearchParams(location.search);
      const prefilledId = searchParams.get('customer_id');
      if (prefilledId && data && data.some(c => c.id === prefilledId)) {
        const c = data.find(c => c.id === prefilledId);
        setSelectedCustomerId(c.id);
        setCustomerSearch(c.name);
      }

    } catch (error) {
      console.error('Error fetching customers:', error);
    } finally {
      setLoading(false);
    }
  }, [location.search]);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  const handleAddCustomer = async (e) => {
    e.preventDefault();
    const duplicate = findDuplicateCustomer(customers, newCustomer);
    if (duplicate) {
      toast.error(`Party already exists: ${duplicate.name}`);
      return;
    }
    setIsAddingCustomer(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const sanitized = {
        name: newCustomer.name.trim(),
        phone: newCustomer.phone.trim() || null,
        email: newCustomer.email.trim() || null,
        firm_name: newCustomer.firm_name.trim() || null,
        address: newCustomer.address.trim() || null,
        gst_details: newCustomer.gst_details.trim().toUpperCase() || null,
      };
      if (!sanitized.name) {
        toast.error('Please enter the party name.');
        setIsAddingCustomer(false);
        return;
      }

      const { data, error } = await supabase
        .from('customers')
        .insert([{ 
          business_id: user.id, 
          ...sanitized,
        }])
        .select();

      if (error) throw error;

      if (data && data.length > 0) {
        const newCust = data[0];
        setCustomers(prev => [...prev, newCust].sort((a, b) => a.name.localeCompare(b.name)));
        setSelectedCustomerId(newCust.id);
        setCustomerSearch(newCust.name);
      }
      
      setIsAddCustomerModalOpen(false);
      setNewCustomer({ name: '', phone: '', email: '', firm_name: '', address: '', gst_details: '' });
      toast.success('Party added successfully!');
    } catch (error) {
      toast.error(error.message);
    } finally {
      setIsAddingCustomer(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const money = validateMoneyAmount(amount);
    if (!selectedCustomerId || !money.valid || !dueDate) {
      toast.error(money.error || 'Please select a party, valid amount, and a due date.');
      return;
    }

    setIsSubmitting(true);

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      await createBill({
        customerId: selectedCustomerId,
        amount: money.value,
        dueDate,
        note: description || null,
        billNo: `INV-${Date.now().toString().slice(-6)}`,
        requestId: requestIdRef.current,
      });

      requestIdRef.current = newRequestId();
      setLastRecordedBill({
        customerId: selectedCustomerId,
        customerName: selectedCustomer?.name || '',
        amount: money.value,
        updatedBalance: newProjectedBalance,
      });
      setIsSubmitting(false);
      setSuccess(true);

    } catch (error) {
      toast.error(error.message);
      setIsSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <div className="flex items-center gap-3 mb-8">
          <SkeletonLoader className="w-12 h-12 rounded-2xl" />
          <div>
            <SkeletonLoader className="w-48 h-8 mb-2" />
            <SkeletonLoader className="w-32 h-4" />
          </div>
        </div>
        <SkeletonLoader className="w-full h-[400px]" />
      </div>
    );
  }

  const selectedCustomer = customers.find((c) => c.id === selectedCustomerId);
  const newProjectedBalance = selectedCustomer
    ? Number(selectedCustomer.total_outstanding || 0) + (Number(amount) || 0)
    : Number(amount) || 0;
  const creditCheck = evaluateCreditLimit(
    selectedCustomer?.total_outstanding,
    amount,
    selectedCustomer?.credit_limit
  );

  return (
    <motion.div
      className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pb-12"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
    >
      <header className="mb-7 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-lg bg-white border border-zinc-300 flex items-center justify-center text-zinc-900">
            <Receipt size={22} />
          </div>
          <div>
            <h1 className="text-3xl font-display font-bold text-zinc-900 tracking-tight">{t('billing.title')}</h1>
            <p className="text-zinc-600 text-[14px] mt-0.5">{t('billing.subtitle')}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setIsAddCustomerModalOpen(true)}
          className="btn-solid px-4 py-2 text-[13px] hidden sm:inline-flex"
        >
          <UserPlus size={15} /> {t('customers.addCustomer')}
        </button>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-7 bg-white border border-zinc-300 rounded-lg p-6 sm:p-8 relative z-10">

        {success ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            className="py-10 text-center space-y-5"
          >
            <div className="w-16 h-16 mx-auto bg-emerald-50 border border-emerald-200 rounded-full flex items-center justify-center text-emerald-700">
              <CheckCircle size={32} />
            </div>
            <div>
              <h2 className="text-2xl font-display font-bold text-zinc-900">Udhar Recorded!</h2>
              {lastRecordedBill && (
                <p className="text-zinc-700 text-[15px] mt-1 tabular-nums">
                  +₹{lastRecordedBill.amount.toLocaleString('en-IN')} added for <span className="font-semibold">{lastRecordedBill.customerName}</span>
                </p>
              )}
              {lastRecordedBill && (
                <p className="text-[13px] text-zinc-500 mt-1 tabular-nums">
                  Updated outstanding: ₹{lastRecordedBill.updatedBalance.toLocaleString('en-IN')}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              {lastRecordedBill?.customerId && (
                <button
                  type="button"
                  onClick={() => navigate(`/customers/${lastRecordedBill.customerId}`)}
                  className="btn-primary px-4 py-2 text-[14px]"
                >
                  {t('customers.viewLedger')}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSuccess(false);
                  setAmount('');
                  setDescription('');
                  setLastRecordedBill(null);
                  fetchCustomers();
                }}
                className="btn-solid px-4 py-2 text-[14px]"
              >
                Add Another Udhar
              </button>
              <button
                type="button"
                onClick={() => navigate('/dashboard')}
                className="px-4 py-2 rounded-md border border-zinc-300 text-[14px] font-semibold text-zinc-700 hover:bg-zinc-50"
              >
                {t('nav.dashboard')}
              </button>
            </div>
          </motion.div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-6">

            {/* Customer / Party Selection */}
            <div className="relative">
              <div className="flex justify-between items-end mb-1.5">
                <label htmlFor="customerSearch" className="block text-[13px] font-semibold text-zinc-800">
                  {t('billing.selectCustomer')} *
                </label>
                {customers.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIsAddCustomerModalOpen(true)}
                    className="text-zinc-900 font-semibold flex items-center gap-1 hover:underline text-[13px]"
                  >
                    <UserPlus size={15} /> {t('billing.addNewParty')}
                  </button>
                )}
              </div>

              {customers.length === 0 ? (
                <div className="p-4 rounded-md border border-red-200 bg-red-50 text-red-700 font-medium text-[14px] flex justify-between items-center">
                  <span>{t('customers.noCustomersFound')}</span>
                  <button type="button" onClick={() => setIsAddCustomerModalOpen(true)} className="btn-primary text-[13px] py-1.5 px-3">
                    {t('customers.addCustomer')}
                  </button>
                </div>
              ) : (
                <div className="relative">
                  <input
                    id="customerSearch"
                    type="text"
                    value={customerSearch}
                    onChange={(e) => {
                      setCustomerSearch(e.target.value);
                      setIsDropdownOpen(true);
                      if (e.target.value === '') setSelectedCustomerId('');
                    }}
                    onFocus={() => setIsDropdownOpen(true)}
                    onBlur={() => setTimeout(() => setIsDropdownOpen(false), 200)}
                    placeholder={t('billing.searchCustomerPlaceholder')}
                    className="input-field py-3 font-semibold"
                  />

                  <AnimatePresence>
                    {isDropdownOpen && (
                      <motion.div
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.14 }}
                        className="absolute z-50 w-full mt-1.5 bg-white border border-zinc-300 shadow-elevated rounded-lg max-h-60 overflow-y-auto divide-y divide-zinc-200"
                      >
                        {customers.filter(c => c.name.toLowerCase().includes(customerSearch.toLowerCase())).length > 0 ? (
                          customers.filter(c => c.name.toLowerCase().includes(customerSearch.toLowerCase())).map(c => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => {
                                setSelectedCustomerId(c.id);
                                setCustomerSearch(c.name);
                                setIsDropdownOpen(false);
                              }}
                              className="w-full px-4 py-3 hover:bg-zinc-50 cursor-pointer font-semibold text-zinc-900 flex justify-between text-[14px] text-left"
                            >
                              <span>{c.name}</span>
                              <span className="text-orange-700 font-medium tabular-nums">₹{Number(c.total_outstanding).toLocaleString('en-IN')}</span>
                            </button>
                          ))
                        ) : (
                          <div className="px-4 py-3 text-neu-text text-sm">No match found.</div>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )}
            </div>

            {/* Amount */}
            <div>
              <div className="flex justify-between items-baseline mb-1.5">
                <label htmlFor="amount" className="block text-[13px] font-semibold text-zinc-800">
                  {t('billing.amountLabel')} *
                </label>
                {Number(amount) > 0 && (
                  <span className="text-[13px] font-semibold text-zinc-600 tabular-nums">
                    ₹{Number(amount).toLocaleString('en-IN')}
                  </span>
                )}
              </div>
              <div className="relative">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-900 font-display font-bold text-lg">₹</span>
                <input
                  id="amount"
                  type="number"
                  inputMode="decimal"
                  required
                  min="1"
                  step="0.01"
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                  placeholder="0.00"
                  className="input-field pl-10 py-3 font-display font-bold text-lg tabular-nums"
                />
              </div>
              <div className="grid grid-cols-4 gap-1.5 mt-2">
                {[500, 1000, 2000, 5000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAmount(String((Number(amount) || 0) + preset))}
                    className="py-1.5 rounded-md border border-zinc-200 bg-zinc-50 hover:bg-zinc-100 hover:border-zinc-300 text-[13px] font-semibold text-zinc-700 tabular-nums transition-colors duration-150"
                  >
                    +₹{preset.toLocaleString('en-IN')}
                  </button>
                ))}
              </div>
            </div>

            {/* Due Date */}
            <div>
              <label className="block text-[13px] font-semibold text-zinc-800 mb-1.5">
                {t('billing.dueDateLabel')} *
              </label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {[
                  { label: 'Today', days: 0 },
                  { label: '7 days', days: 7 },
                  { label: '15 days', days: 15 },
                  { label: '30 days', days: 30 },
                ].map((opt) => {
                  const target = new Date();
                  target.setDate(target.getDate() + opt.days);
                  const iso = new Intl.DateTimeFormat('en-CA', {
                    timeZone: 'Asia/Kolkata',
                    year: 'numeric',
                    month: '2-digit',
                    day: '2-digit',
                  }).format(target);
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => setDueDate(iso)}
                      className={`px-2.5 py-1 rounded border text-[12px] font-semibold transition-colors ${
                        dueDate === iso
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <DueDatePicker value={dueDate} onChange={setDueDate} />
            </div>

            {/* Description / Note */}
            <div>
              <label htmlFor="description" className="block text-[13px] font-semibold text-zinc-800 mb-1.5">
                {t('billing.noteLabel')}
              </label>
              <input
                id="description"
                type="text"
                value={description}
                onChange={e => setDescription(e.target.value)}
                placeholder={t('billing.notePlaceholder')}
                className="input-field"
              />
            </div>

            {selectedCustomer && Number(amount) > 0 && (
              <div className="rounded-lg border border-orange-200 bg-orange-50/60 p-4 space-y-1.5 text-[13px] tabular-nums">
                <div className="flex justify-between text-zinc-600">
                  <span>{t('billing.currentBalance')}</span>
                  <span>₹{Number(selectedCustomer.total_outstanding || 0).toLocaleString('en-IN')}</span>
                </div>
                <div className="flex justify-between text-orange-700 font-semibold">
                  <span>New Udhar</span>
                  <span>+₹{Number(amount).toLocaleString('en-IN')}</span>
                </div>
                <div className="flex justify-between text-zinc-900 font-bold pt-1.5 border-t border-orange-200/80 text-[14px]">
                  <span>Updated Outstanding</span>
                  <span>₹{newProjectedBalance.toLocaleString('en-IN')}</span>
                </div>
              </div>
            )}

            {creditCheck.exceeded && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-[13px] text-amber-900 font-medium">
                Credit limit warning: Projected balance (₹{creditCheck.projected.toLocaleString('en-IN')}) exceeds {selectedCustomer?.name}&apos;s ₹{creditCheck.limit.toLocaleString('en-IN')} limit by ₹{creditCheck.overage.toLocaleString('en-IN')}.
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || customers.length === 0}
              className="btn-primary w-full py-3.5 text-[15px] mt-2"
            >
              {isSubmitting
                ? t('settings.saving')
                : Number(amount) > 0
                  ? `Save ₹${Number(amount).toLocaleString('en-IN')} Udhar`
                  : t('billing.submitBtn')}
              {!isSubmitting && <ArrowRight size={18} />}
            </button>
          </form>
        )}

        </div>

        {/* Right Column: Live Customer Summary + Quick-Pick Action Cards */}
        <div className="lg:col-span-5 space-y-5">
          {selectedCustomer ? (
            <div className="bg-white border border-zinc-300 rounded-lg p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-[12px] font-semibold uppercase tracking-wider text-zinc-500">
                    {t('billing.selectedCustomer')}
                  </p>
                  <h2 className="text-xl font-display font-bold text-zinc-900 mt-0.5">
                    {selectedCustomer.name}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => navigate(`/customers/${selectedCustomer.id}`)}
                  className="btn-solid px-3 py-1.5 text-[13px]"
                >
                  {t('customers.viewLedger')}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-zinc-200">
                <div>
                  <p className="text-[12px] text-zinc-500">{t('billing.currentBalance')}</p>
                  <p className="text-lg font-display font-bold text-zinc-900 tabular-nums">
                    ₹{Number(selectedCustomer.total_outstanding || 0).toLocaleString('en-IN')}
                  </p>
                </div>
                <div>
                  <p className="text-[12px] text-zinc-500">{t('ledger.totalOutstanding')}</p>
                  <p className="text-lg font-display font-bold text-orange-700 tabular-nums">
                    ₹{newProjectedBalance.toLocaleString('en-IN')}
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {customers.length > 0 && (
            <div className="bg-white border border-zinc-300 rounded-lg p-6 space-y-3">
              <h3 className="text-[14px] font-display font-bold text-zinc-900">
                {t('billing.selectCustomer')}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
                {customers.slice(0, 6).map((c) => {
                  const isPicked = c.id === selectedCustomerId;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedCustomerId(c.id);
                        setCustomerSearch(c.name);
                        setIsDropdownOpen(false);
                      }}
                      className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg border text-left transition-colors duration-150 ${
                        isPicked
                          ? 'bg-zinc-900 text-white border-zinc-900'
                          : 'bg-zinc-50 text-zinc-900 border-zinc-200 hover:border-zinc-400'
                      }`}
                    >
                      <span className="text-[14px] font-semibold truncate pr-2">{c.name}</span>
                      <span className={`text-[13px] font-bold tabular-nums shrink-0 ${isPicked ? 'text-zinc-200' : 'text-red-600'}`}>
                        ₹{Number(c.total_outstanding || 0).toLocaleString('en-IN')}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Inline Add Customer Modal */}
      <Modal isOpen={isAddCustomerModalOpen} onClose={() => setIsAddCustomerModalOpen(false)} title="Add Party">
        <form onSubmit={handleAddCustomer} className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label htmlFor="newCustomerName" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">{t('customers.partyName')} *</label>
              <input 
                id="newCustomerName"
                type="text" required value={newCustomer.name} onChange={e => setNewCustomer({...newCustomer, name: e.target.value})}
                placeholder={t('customers.partyNamePlaceholder')} className="input-field"
              />
            </div>
            <div>
              <label htmlFor="newCustomerFirm" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">{t('settings.firmName')} (Optional)</label>
              <input 
                id="newCustomerFirm"
                type="text" value={newCustomer.firm_name} onChange={e => setNewCustomer({...newCustomer, firm_name: e.target.value})}
                placeholder={t('settings.firmNamePlaceholder')} className="input-field"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label htmlFor="newCustomerPhone" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">{t('customers.phoneLabel')} (Recommended)</label>
              <input 
                id="newCustomerPhone"
                type="tel" value={newCustomer.phone} onChange={e => setNewCustomer({...newCustomer, phone: e.target.value})}
                placeholder={t('customers.phonePlaceholder')} className="input-field"
              />
            </div>
            <div>
              <label htmlFor="newCustomerEmail" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">{t('customers.emailLabel')} (Optional)</label>
              <input 
                id="newCustomerEmail"
                type="email" value={newCustomer.email} onChange={e => setNewCustomer({...newCustomer, email: e.target.value})}
                placeholder={t('customers.emailPlaceholder')} className="input-field"
              />
            </div>
          </div>

          <div>
            <label htmlFor="newCustomerGst" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">GST (Optional)</label>
            <input 
              id="newCustomerGst"
              type="text" value={newCustomer.gst_details} onChange={e => setNewCustomer({...newCustomer, gst_details: e.target.value})}
              placeholder="e.g. 29ABCDE1234F1Z5" className="input-field uppercase"
            />
          </div>

          <div>
            <label htmlFor="newCustomerAddress" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">{t('customers.addressLabel')} (Optional)</label>
            <textarea 
              id="newCustomerAddress"
              rows="2" value={newCustomer.address} onChange={e => setNewCustomer({...newCustomer, address: e.target.value})}
              placeholder={t('customers.addressPlaceholder')} className="input-field resize-none"
            />
          </div>

          <button type="submit" disabled={isAddingCustomer} className="btn-solid w-full mt-6 py-4">
            {isAddingCustomer ? t('settings.saving') : t('customers.saveParty')}
          </button>
        </form>
      </Modal>
    </motion.div>
  );
}
