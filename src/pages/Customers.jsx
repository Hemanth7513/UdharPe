import { useState, useEffect, useCallback, useRef } from 'react';
import { motion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { supabase } from '../lib/supabase';
import { Search, Plus, UserPlus, ChevronLeft, Phone, Mail, Download, List, LayoutGrid, ChevronDown } from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import SkeletonLoader from '../components/SkeletonLoader';
import { Tilt3DCard, FadeInContainer, FadeInItem } from '../components/FramerComponents';
import { findDuplicateCustomer } from '../lib/customers';
import { exportCsv } from '../lib/csv';
import { createCustomerWithOpeningBalance, newRequestId, validateMoneyAmount } from '../lib/ledger';

export default function Customers() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [customers, setCustomers] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState('list');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showAdditionalFields, setShowAdditionalFields] = useState(false);
  
  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState('add'); // 'add' or 'edit'
  const [editingId, setEditingId] = useState(null);
  const [newCustomer, setNewCustomer] = useState({ name: '', phone: '', email: '', firm_name: '', address: '', gst_details: '', opening_balance: '', credit_limit: '' });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const addRequestIdRef = useRef(newRequestId());

  useEffect(() => {
    addRequestIdRef.current = newRequestId();
  }, [newCustomer, isModalOpen]);

  const fetchCustomers = useCallback(async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user ?? (navigator.onLine ? (await supabase.auth.getUser()).data?.user : null);
      if (!user) return;

      const { data, error } = await supabase
        .from('customers')
        .select('*')
        .eq('business_id', user.id)
        .order('name', { ascending: true });

      if (error) throw error;
      setCustomers(data || []);
    } catch (error) {
      console.error('Error fetching customers:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  const handleAddCustomer = async (e) => {
    e.preventDefault();
    const duplicate = findDuplicateCustomer(customers, newCustomer);
    if (duplicate) {
      toast.error(`Customer already exists: ${duplicate.name}`);
      return;
    }
    setIsSubmitting(true);

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('You must be logged in to add a customer.');

      const sanitized = {
        name: newCustomer.name.trim(),
        phone: newCustomer.phone.trim() || null,
        email: newCustomer.email.trim() || null,
        firm_name: newCustomer.firm_name.trim() || null,
        address: newCustomer.address.trim() || null,
        gst_details: newCustomer.gst_details.trim().toUpperCase() || null,
      };
      if (!sanitized.name) {
        toast.error('Please enter the customer name.');
        setIsSubmitting(false);
        return;
      }

      let openingAmt = 0;
      if (newCustomer.opening_balance && String(newCustomer.opening_balance).trim() !== '') {
        const money = validateMoneyAmount(newCustomer.opening_balance);
        if (!money.valid) {
          toast.error(money.error || 'Enter a valid opening balance.');
          setIsSubmitting(false);
          return;
        }
        openingAmt = money.value;
      }

      const created = await createCustomerWithOpeningBalance({
        name: sanitized.name,
        phone: sanitized.phone,
        email: sanitized.email,
        firmName: sanitized.firm_name,
        address: sanitized.address,
        gstDetails: sanitized.gst_details,
        openingBalance: openingAmt,
        requestId: addRequestIdRef.current,
      });

      addRequestIdRef.current = newRequestId();

      if (created) {
        let finalCustomer = created;
        const rawLimit = String(newCustomer.credit_limit || '').trim();
        if (rawLimit !== '') {
          const limitMoney = validateMoneyAmount(rawLimit);
          if (limitMoney.valid) {
            const { data: updatedLimitRow, error: limitErr } = await supabase
              .from('customers')
              .update({ credit_limit: limitMoney.value })
              .eq('id', created.id)
              .select()
              .maybeSingle();
            if (!limitErr && updatedLimitRow) {
              finalCustomer = updatedLimitRow;
            }
          }
        }
        setCustomers(prev => [...prev.filter(c => c.id !== finalCustomer.id), finalCustomer].sort((a, b) => a.name.localeCompare(b.name)));
      }
      
      // Close modal and reset form
      setIsModalOpen(false);
      setNewCustomer({ name: '', phone: '', email: '', firm_name: '', address: '', gst_details: '', opening_balance: '', credit_limit: '' });
      toast.success(t('customers.customerAdded'));
    } catch (error) {
      toast.error(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEditCustomer = async (e) => {
    e.preventDefault();
    const duplicate = findDuplicateCustomer(customers, newCustomer, editingId);
    if (duplicate) {
      toast.error(`Another customer already uses those details: ${duplicate.name}`);
      return;
    }
    setIsSubmitting(true);

    try {
      const sanitized = {
        name: newCustomer.name.trim(),
        phone: newCustomer.phone.trim() || null,
        email: newCustomer.email.trim() || null,
        firm_name: newCustomer.firm_name.trim() || null,
        address: newCustomer.address.trim() || null,
        gst_details: newCustomer.gst_details.trim().toUpperCase() || null,
      };
      if (!sanitized.name) {
        toast.error('Please enter the customer name.');
        setIsSubmitting(false);
        return;
      }

      const rawLimit = String(newCustomer.credit_limit || '').trim();
      let creditLimitVal = null;
      if (rawLimit !== '') {
        const limitMoney = validateMoneyAmount(rawLimit);
        if (!limitMoney.valid) {
          toast.error(limitMoney.error || 'Enter a valid credit limit.');
          setIsSubmitting(false);
          return;
        }
        creditLimitVal = limitMoney.value;
      }

      const updatePayload = { ...sanitized, credit_limit: creditLimitVal };
      let { error } = await supabase
        .from('customers')
        .update(updatePayload)
        .eq('id', editingId);

      if (error && (error.code === '42703' || String(error.message || '').includes('credit_limit'))) {
        const fallbackUpdate = await supabase
          .from('customers')
          .update(sanitized)
          .eq('id', editingId);
        error = fallbackUpdate.error;
      }

      if (error) throw error;

      // Update local state
      setCustomers(prev => prev.map(c => c.id === editingId ? { ...c, ...updatePayload } : c));
      
      setIsModalOpen(false);
      setNewCustomer({ name: '', phone: '', email: '', firm_name: '', address: '', gst_details: '', opening_balance: '', credit_limit: '' });
      toast.success(t('customers.customerUpdated'));
    } catch (error) {
      toast.error(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const openAddModal = () => {
    setModalMode('add');
    setEditingId(null);
    setShowAdditionalFields(false);
    setNewCustomer({ name: '', phone: '', email: '', firm_name: '', address: '', gst_details: '', opening_balance: '', credit_limit: '' });
    setIsModalOpen(true);
  };

  const openEditModal = (customer) => {
    setModalMode('edit');
    setEditingId(customer.id);
    setShowAdditionalFields(true);
    setNewCustomer({ 
      name: customer.name || '', 
      phone: customer.phone || '', 
      email: customer.email || '', 
      firm_name: customer.firm_name || '', 
      address: customer.address || '', 
      gst_details: customer.gst_details || '',
      opening_balance: '',
      credit_limit: customer.credit_limit ? String(customer.credit_limit) : '',
    });
    setIsModalOpen(true);
  };

  const handleExportExcel = () => {
    if (customers.length === 0) {
      toast.error("No customers to export.");
      return;
    }
    const headers = ['Party Name', 'Firm Name', 'Phone', 'Email', 'GSTIN', 'Address', 'Outstanding (INR)', 'Added On'];
    const rows = customers.map(c => [
      c.name || '',
      c.firm_name || 'N/A',
      c.phone || 'N/A',
      c.email || 'N/A',
      c.gst_details || 'N/A',
      c.address || 'N/A',
      Number(c.total_outstanding || 0),
      new Date(c.created_at).toLocaleDateString()
    ]);
    exportCsv('UdharPe_Customers.csv', headers, rows);
    toast.success("Customer list exported (.csv)!");
  };

  const filteredCustomers = customers.filter((c) => {
    const isArchived = Boolean(c.archived_at);
    if (statusFilter === 'archived' && !isArchived) return false;
    if (statusFilter !== 'archived' && isArchived) return false;
    if (statusFilter === 'outstanding' && Number(c.total_outstanding || 0) <= 0) return false;
    if (statusFilter === 'settled' && Number(c.total_outstanding || 0) > 0) return false;

    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      (c.name && c.name.toLowerCase().includes(q)) ||
      (c.phone && c.phone.toLowerCase().includes(q)) ||
      (c.firm_name && c.firm_name.toLowerCase().includes(q)) ||
      (c.gst_details && c.gst_details.toLowerCase().includes(q))
    );
  });

  if (loading) {
    return (
      <div className="max-w-6xl mx-auto p-4 sm:p-6 lg:p-8">
        <SkeletonLoader className="w-48 h-10 mb-8" />
        <SkeletonLoader className="w-full h-16 mb-8" />
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          <SkeletonLoader className="w-full h-48" count={6} />
        </div>
      </div>
    );
  }

  return (
    <motion.div
      className="max-w-6xl mx-auto p-4 sm:p-6 lg:p-8"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2 }}
    >
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
        <div className="flex items-center gap-3.5">
          <button
            onClick={() => navigate('/dashboard')}
            aria-label="Back to Dashboard"
            className="w-10 h-10 bg-white border border-zinc-300 rounded-md flex items-center justify-center text-zinc-600 hover:text-zinc-900 hover:border-zinc-400 transition-colors duration-150"
          >
            <ChevronLeft size={20} />
          </button>
          <div>
            <h1 className="text-3xl font-display font-bold text-zinc-900 tracking-tight">{t('customers.title')}</h1>
            <p className="text-zinc-600 mt-0.5 text-[14px] tabular-nums">{customers.filter((c) => !c.archived_at).length} {t('nav.customers')}</p>
          </div>
        </div>

        <div className="flex w-full sm:w-auto gap-2.5">
          <button onClick={handleExportExcel} className="btn-solid px-4 py-2 text-[14px]">
            <Download size={16} /> <span className="hidden sm:inline">{t('customers.exportCsv')}</span>
          </button>
          <button onClick={openAddModal} className="btn-primary flex-1 sm:flex-none">
            <UserPlus size={18} /> {t('customers.addCustomer')}
          </button>
        </div>
      </header>

      {/* Search Bar & Filters */}
      <div className="space-y-3 mb-6">
        <div className="flex gap-2.5 items-center">
          <div className="relative flex-1">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
            <input
              type="text"
              placeholder={t('customers.searchPlaceholder')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-white border border-zinc-300 text-zinc-900 placeholder-zinc-400 rounded-lg pl-11 pr-4 py-3 outline-none focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 transition-colors duration-150 text-[15px]"
            />
          </div>
          <div className="flex items-center bg-white border border-zinc-300 rounded-lg p-1 shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              aria-label="List view"
              className={`p-2 rounded ${viewMode === 'list' ? 'bg-zinc-900 text-white' : 'text-zinc-500 hover:text-zinc-900'}`}
            >
              <List size={17} />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="Grid view"
              className={`p-2 rounded ${viewMode === 'grid' ? 'bg-zinc-900 text-white' : 'text-zinc-500 hover:text-zinc-900'}`}
            >
              <LayoutGrid size={17} />
            </button>
          </div>
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1">
          {[
            { id: 'all', label: t('ledger.filterAll') },
            { id: 'outstanding', label: t('customers.outstanding') },
            { id: 'settled', label: t('customers.settled') },
            { id: 'archived', label: t('settlement.archived') },
          ].map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setStatusFilter(chip.id)}
              className={`px-3.5 py-1.5 rounded-full text-[13px] font-semibold border whitespace-nowrap transition-colors ${
                statusFilter === chip.id
                  ? 'border-zinc-900 bg-zinc-900 text-white'
                  : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50'
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      {/* Customer List */}
      {filteredCustomers.length === 0 ? (
        <div className="bg-white border border-zinc-300 rounded-lg p-12 text-center">
          <h3 className="text-xl font-display font-bold text-zinc-900 mb-2">{t('customers.noCustomersFound')}</h3>
          <p className="text-zinc-600 text-[15px] max-w-md mx-auto">
            {t('customers.noCustomersHint')}
          </p>
          {!searchQuery && (
            <button onClick={openAddModal} className="btn-primary mx-auto mt-6">
              {t('customers.addCustomer')}
            </button>
          )}
        </div>
      ) : viewMode === 'list' ? (
        <div className="bg-white border border-zinc-300 rounded-lg divide-y divide-zinc-200 overflow-hidden">
          {filteredCustomers.map((customer) => {
            const due = Number(customer.total_outstanding || 0);
            return (
              <div
                key={customer.id}
                className="px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-zinc-50/80 transition-colors"
              >
                <button
                  type="button"
                  onClick={() => navigate(`/customers/${customer.id}`)}
                  className="flex items-center justify-between gap-3 flex-1 min-w-0 text-left"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-md bg-zinc-100 border border-zinc-200 flex items-center justify-center text-zinc-900 font-display font-bold text-[15px] shrink-0">
                      {customer.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="font-display font-bold text-[15px] text-zinc-900 truncate">
                        {customer.name}
                      </p>
                      <p className="text-[12px] text-zinc-500 truncate">
                        {[customer.phone, customer.firm_name].filter(Boolean).join(' · ') || 'Tap to view ledger'}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className={`font-display font-bold text-[15px] tabular-nums ${due > 0 ? 'text-orange-700' : 'text-emerald-700'}`}>
                      ₹{due.toLocaleString('en-IN')}
                    </p>
                    <p className="text-[11px] font-medium text-zinc-500">
                      {due > 0 ? t('customers.outstanding') : t('customers.settled')}
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`/billing?customer_id=${customer.id}`)}
                  className="btn-solid px-2.5 py-1.5 text-[12px] hidden sm:inline-flex shrink-0"
                >
                  <Plus size={14} /> {t('customers.udharBtn')}
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <FadeInContainer className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredCustomers.map(customer => (
            <FadeInItem key={customer.id} className="h-full">
              <Tilt3DCard maxTilt={3.5}>
                <div className="bg-white border border-zinc-300 hover:border-zinc-400 rounded-lg p-5 flex flex-col justify-between h-full transition-colors duration-150">
                  <div>
                    <div className="flex justify-between items-start mb-3">
                      <div className="w-10 h-10 rounded-md bg-zinc-100 border border-zinc-200 flex items-center justify-center text-zinc-900 font-display font-bold text-[16px]">
                        {customer.name.charAt(0).toUpperCase()}
                      </div>
                      <div className="text-right">
                        <p className="text-[13px] text-zinc-500 font-medium">{t('customers.outstanding')}</p>
                        <p className={`font-display font-bold text-lg tabular-nums ${Number(customer.total_outstanding) > 0 ? 'text-orange-700' : 'text-emerald-700'}`}>
                          ₹{Number(customer.total_outstanding).toLocaleString('en-IN')}
                        </p>
                      </div>
                    </div>

                    <h3 className="font-display font-bold text-lg text-zinc-900 mb-2">{customer.name}</h3>

                    <div className="space-y-1.5 mb-3">
                      {customer.phone && (
                        <div className="flex items-center gap-2 text-zinc-600 text-[14px]">
                          <Phone size={14} className="text-zinc-400" /> {customer.phone}
                        </div>
                      )}
                      {customer.email && (
                        <div className="flex items-center gap-2 text-zinc-600 text-[14px] truncate">
                          <Mail size={14} className="text-zinc-400 shrink-0" /> {customer.email}
                        </div>
                      )}
                    </div>

                    <button
                      onClick={() => openEditModal(customer)}
                      className="text-[13px] font-semibold text-zinc-600 hover:text-zinc-900 underline underline-offset-4 transition-colors duration-150"
                    >
                      {t('customers.editDetails')}
                    </button>
                  </div>

                  <div className="mt-5 pt-4 border-t border-zinc-200 flex gap-2.5">
                    <button
                      onClick={() => navigate(`/customers/${customer.id}`)}
                      className="btn-solid flex-1 py-2 text-[14px]"
                    >
                      {t('customers.viewLedger')}
                    </button>
                    <button
                      onClick={() => navigate(`/billing?customer_id=${customer.id}`)}
                      className="btn-primary flex-1 py-2 text-[14px]"
                    >
                      <Plus size={16} /> {t('customers.udharBtn')}
                    </button>
                  </div>
                </div>
              </Tilt3DCard>
            </FadeInItem>
          ))}
        </FadeInContainer>
      )}

      {/* Add/Edit Customer Modal */}
      <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title={modalMode === 'add' ? t('customers.addPartyModal') : t('customers.editPartyModal')}>
        <form onSubmit={modalMode === 'add' ? handleAddCustomer : handleEditCustomer} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="customerName" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">{t('customers.partyName')} *</label>
              <input 
                id="customerName"
                type="text" required value={newCustomer.name} onChange={e => setNewCustomer({...newCustomer, name: e.target.value})}
                placeholder={t('customers.partyNamePlaceholder')} className="input-field"
              />
            </div>
            <div>
              <label htmlFor="customerPhone" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">{t('customers.phoneLabel')} (Recommended)</label>
              <input 
                id="customerPhone"
                type="tel" value={newCustomer.phone} onChange={e => setNewCustomer({...newCustomer, phone: e.target.value})}
                placeholder={t('customers.phonePlaceholder')} className="input-field"
              />
            </div>
          </div>

          {modalMode === 'add' && (
            <div>
              <label htmlFor="openingBalance" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">Opening Balance ₹ (Optional)</label>
              <input
                id="openingBalance"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={newCustomer.opening_balance}
                onChange={e => setNewCustomer({...newCustomer, opening_balance: e.target.value})}
                placeholder="0.00"
                className="input-field"
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowAdditionalFields((prev) => !prev)}
            className="w-full flex items-center justify-between px-3 py-2 rounded-md border border-zinc-200 bg-zinc-50 text-[13px] font-semibold text-zinc-700 hover:bg-zinc-100 transition-colors"
          >
            <span>Additional Details (Firm, Email, GST, Address)</span>
            <ChevronDown size={16} className={`transition-transform ${showAdditionalFields ? 'rotate-180' : ''}`} />
          </button>

          {showAdditionalFields && (
            <div className="space-y-4 pt-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="customerFirm" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">{t('settings.firmName')} (Optional)</label>
                  <input 
                    id="customerFirm"
                    type="text" value={newCustomer.firm_name} onChange={e => setNewCustomer({...newCustomer, firm_name: e.target.value})}
                    placeholder={t('settings.firmNamePlaceholder')} className="input-field"
                  />
                </div>
                <div>
                  <label htmlFor="customerEmail" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">{t('customers.emailLabel')} (Optional)</label>
                  <input 
                    id="customerEmail"
                    type="email" value={newCustomer.email} onChange={e => setNewCustomer({...newCustomer, email: e.target.value})}
                    placeholder={t('customers.emailPlaceholder')} className="input-field"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="customerCreditLimit" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">Credit Limit ₹ (Optional)</label>
                <input
                  id="customerCreditLimit"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  value={newCustomer.credit_limit}
                  onChange={e => setNewCustomer({...newCustomer, credit_limit: e.target.value})}
                  placeholder="e.g. 25000"
                  className="input-field"
                />
              </div>

              <div>
                <label htmlFor="customerGst" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">GST (Optional)</label>
                <input 
                  id="customerGst"
                  type="text" value={newCustomer.gst_details} onChange={e => setNewCustomer({...newCustomer, gst_details: e.target.value})}
                  placeholder="e.g. 29ABCDE1234F1Z5" className="input-field uppercase"
                />
              </div>

              <div>
                <label htmlFor="customerAddress" className="block text-sm font-semibold text-neu-heading mb-2 pl-1 uppercase tracking-wider text-xs">{t('customers.addressLabel')} (Optional)</label>
                <textarea 
                  id="customerAddress"
                  rows="2" value={newCustomer.address} onChange={e => setNewCustomer({...newCustomer, address: e.target.value})}
                  placeholder={t('customers.addressPlaceholder')} className="input-field resize-none"
                />
              </div>
            </div>
          )}

          <button type="submit" disabled={isSubmitting} className="btn-solid w-full mt-4 py-4">
            {isSubmitting ? t('settings.saving') : (modalMode === 'add' ? t('customers.saveParty') : t('customers.updateParty'))}
          </button>
        </form>
      </Modal>

    </motion.div>
  );
}
