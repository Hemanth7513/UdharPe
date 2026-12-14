import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { supabase } from '../lib/supabase';
import { motion } from 'framer-motion';
import { ArrowLeft, User, Receipt, ArrowDownRight, ArrowUpRight, MessageCircle, Download, Mail, RotateCcw, QrCode, CalendarCheck } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import SkeletonLoader from '../components/SkeletonLoader';
import { exportCsv } from '../lib/csv';
import { getIntlLocale } from '../i18n';
import { recordPayment, reversePayment, addLedgerAnnotation, newRequestId, validateMoneyAmount, fetchAllPaged, fetchByIdChunks } from '../lib/ledger';
import { generateCustomerStatementPdf } from '../lib/pdf';

export default function CustomerLedger() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const intlLocale = getIntlLocale(i18n.language);
  
  const [customer, setCustomer] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [ledgerError, setLedgerError] = useState('');
  const [ledgerFilter, setLedgerFilter] = useState('all');
  const [visibleCount, setVisibleCount] = useState(50);

  // Payment Modal State
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentNote, setPaymentNote] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [chequeNo, setChequeNo] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedBillForPayment, setSelectedBillForPayment] = useState(null);
  const paymentRequestIdRef = useRef(newRequestId());

  useEffect(() => {
    paymentRequestIdRef.current = newRequestId();
  }, [paymentAmount, paymentNote, paymentMethod, chequeNo, selectedBillForPayment, isPaymentModalOpen]);

  // Append-only Note Modal State
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState(null);
  const [editNote, setEditNote] = useState('');

  // Reverse Payment Modal State
  const [isReverseModalOpen, setIsReverseModalOpen] = useState(false);
  const [reversingSettlement, setReversingSettlement] = useState(null);
  const [reverseReason, setReverseReason] = useState('');

  // Email state
  const [isEmailModalOpen, setIsEmailModalOpen] = useState(false);
  const [emailSubject, setEmailSubject] = useState('');
  const [emailMessage, setEmailMessage] = useState('');

  // UPI QR & Payment Promise State
  const [merchantUpiId, setMerchantUpiId] = useState('');
  const [merchantFirmName, setMerchantFirmName] = useState('UdharPe Merchant');
  const [isQrModalOpen, setIsQrModalOpen] = useState(false);
  const [qrAmount, setQrAmount] = useState('');
  const [promises, setPromises] = useState([]);
  const [isPromiseModalOpen, setIsPromiseModalOpen] = useState(false);
  const [promiseAmount, setPromiseAmount] = useState('');
  const [promiseDate, setPromiseDate] = useState('');
  const [promiseNote, setPromiseNote] = useState('');
  const [isSendingEmail, setIsSendingEmail] = useState(false);

  const fetchLedger = useCallback(async () => {
    try {
      setLedgerError('');
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user ?? (navigator.onLine ? (await supabase.auth.getUser()).data?.user : null);
      if (!user) return;
      setMerchantUpiId((user.user_metadata?.upi_id || '').trim());
      setMerchantFirmName((user.user_metadata?.firm_name || 'UdharPe Merchant').trim());

      // 1. Fetch Customer Details
      const { data: custData, error: custError } = await supabase
        .from('customers')
        .select('*')
        .eq('id', id)
        .eq('business_id', user.id)
        .single();
        
      if (custError) throw custError;
      setCustomer(custData);

      // 2. Fetch Bills (Udhar given)
      // 2. Fetch Bills scoped to this customer (paged to avoid 1,000-row PostgREST truncation)
      const billsData = await fetchAllPaged((from, to) =>
        supabase
          .from('bills')
          .select('id, amount, note, created_at, bill_no, remaining_amount, status')
          .eq('customer_id', id)
          .eq('business_id', user.id)
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to)
      );

      // 3. Fetch Settlements scoped to this customer (paged to avoid 1,000-row PostgREST truncation)
      let settlementsData = [];
      try {
        settlementsData = await fetchAllPaged((from, to) =>
          supabase
            .from('settlements')
            .select('id, amount_paid, note, created_at, payment_method, cheque_no')
            .eq('customer_id', id)
            .eq('business_id', user.id)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to)
        );
      } catch (sErr) {
        if (sErr?.code === '42703' || String(sErr?.message || '').includes('cheque_no')) {
          settlementsData = await fetchAllPaged((from, to) =>
            supabase
              .from('settlements')
              .select('id, amount_paid, note, created_at, payment_method')
              .eq('customer_id', id)
              .eq('business_id', user.id)
              .order('created_at', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to)
          );
        } else {
          throw sErr;
        }
      }

      const billIds = billsData.map((b) => b.id);
      const settlementIds = settlementsData.map((s) => s.id);
      const entityIds = [...billIds, ...settlementIds];

      // 4. Fetch Reversals, Allocations, and Annotations in bounded ID chunks
      const [reversalsData, allocationsData, annotationsData] = await Promise.all([
        fetchByIdChunks(settlementIds, (chunk) =>
          supabase
            .from('settlement_reversals')
            .select('settlement_id, reason, created_at')
            .eq('business_id', user.id)
            .in('settlement_id', chunk)
        ),
        fetchByIdChunks(settlementIds, (chunk) =>
          supabase
            .from('settlement_allocations')
            .select('settlement_id, bill_id, allocated_amount, bills(bill_no)')
            .eq('business_id', user.id)
            .in('settlement_id', chunk)
        ),
        fetchByIdChunks(entityIds, (chunk) =>
          supabase
            .from('ledger_annotations')
            .select('entity_type, entity_id, note, created_at')
            .eq('business_id', user.id)
            .in('entity_id', chunk)
            .order('created_at', { ascending: true })
        ),
      ]);

      const revData = reversalsData;
      const allocData = allocationsData;
      const annData = annotationsData;
      const reversalBySettlement = new Map((revData || []).map((r) => [r.settlement_id, r]));
      const allocationsBySettlement = new Map();
      (allocData || []).forEach((a) => {
        const list = allocationsBySettlement.get(a.settlement_id) || [];
        list.push(a);
        allocationsBySettlement.set(a.settlement_id, list);
      });
      const annotationsByKey = new Map();
      (annData || []).forEach((a) => {
        const key = `${a.entity_type}:${a.entity_id}`;
        const list = annotationsByKey.get(key) || [];
        list.push(a);
        annotationsByKey.set(key, list);
      });

      // 4. Combine and Sort by Date (chronological first to compute running balance)
      const combined = [
        ...(billsData || []).map((b) => ({
          ...b,
          type: 'bill',
          amount: Number(b.amount),
          annotations: annotationsByKey.get(`bill:${b.id}`) || [],
        })),
        ...settlementsData.map((s) => ({
          ...s,
          type: 'payment',
          amount: Number(s.amount_paid),
          reversal: reversalBySettlement.get(s.id) || null,
          allocations: allocationsBySettlement.get(s.id) || [],
          annotations: annotationsByKey.get(`settlement:${s.id}`) || [],
        })),
      ];

      // Sort chronological (oldest to newest) to compute balance tally
      combined.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      let currentTally = 0;
      combined.forEach(t => {
        if (t.type === 'bill') {
          currentTally += t.amount;
        } else if (!t.reversal) {
          currentTally = Math.max(0, currentTally - t.amount);
        }
        t.runningBalance = currentTally;
      });

      // Sort newest first for reverse chronological UI stream
      combined.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      
      setTransactions(combined);

      // 6. Fetch active payment promises for this customer (non-blocking if migration not pushed yet)
      try {
        const { data: promiseRows, error: promiseErr } = await supabase
          .from('payment_promises')
          .select('id, promised_amount, promised_date, note, status, created_at')
          .eq('customer_id', id)
          .eq('business_id', user.id)
          .eq('status', 'pending')
          .order('promised_date', { ascending: true });
        if (!promiseErr) {
          setPromises(promiseRows || []);
        }
      } catch {
        // ignore if payment_promises table is not yet migrated
      }

    } catch (error) {
      console.error('Error fetching ledger:', error);
      setLedgerError(error.message || 'Could not load complete ledger records. Exports are disabled until all records load.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchLedger();
  }, [fetchLedger]);

  const handleRecordPayment = async (e) => {
    e.preventDefault();
    const money = validateMoneyAmount(paymentAmount);
    if (!money.valid) {
      toast.error(money.error || 'Please enter a valid amount.');
      return;
    }

    setIsSubmitting(true);

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const numericAmount = money.value;

      if (selectedBillForPayment) {
        if (numericAmount > Number(selectedBillForPayment.remaining_amount)) {
            throw new Error('Payment amount cannot be greater than the remaining amount for this bill.');
        }
      } else {
        if (numericAmount > Number(customer.total_outstanding)) {
            throw new Error('Payment amount cannot be greater than the outstanding Udhar.');
        }
      }

      if (paymentMethod === 'cheque' && !chequeNo.trim()) {
        toast.error('Please enter the cheque number.');
        setIsSubmitting(false);
        return;
      }

      await recordPayment({
        customerId: id,
        amount: numericAmount,
        note: paymentNote || null,
        billId: selectedBillForPayment?.id || null,
        requestId: paymentRequestIdRef.current,
        paymentMethod,
        chequeNo: paymentMethod === 'cheque' ? chequeNo.trim() : null,
      });

      paymentRequestIdRef.current = newRequestId();
      setIsPaymentModalOpen(false);
      setSelectedBillForPayment(null);
      setPaymentAmount('');
      setPaymentNote('');
      setPaymentMethod('cash');
      setChequeNo('');
      toast.success('Payment recorded successfully!');
      fetchLedger();

    } catch (error) {
      toast.error(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddAnnotation = async (e) => {
    e.preventDefault();
    if (!editNote.trim()) {
      toast.error('Please enter a note.');
      return;
    }
    setIsSubmitting(true);
    try {
      await addLedgerAnnotation({
        entityType: editingTransaction.type === 'bill' ? 'bill' : 'settlement',
        entityId: editingTransaction.id,
        note: editNote,
      });

      toast.success('Note added to ledger!');
      setIsEditModalOpen(false);
      setEditingTransaction(null);
      setEditNote('');
      fetchLedger();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReversePayment = async (e) => {
    e.preventDefault();
    if (!reverseReason.trim()) {
      toast.error('Please enter a reason for reversing this payment.');
      return;
    }
    setIsSubmitting(true);
    try {
      await reversePayment({
        settlementId: reversingSettlement.id,
        reason: reverseReason,
      });
      toast.success('Payment reversed and bill balances restored.');
      setIsReverseModalOpen(false);
      setReversingSettlement(null);
      setReverseReason('');
      fetchLedger();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleWhatsAppRemind = () => {
    if (!customer) return;
    const outstanding = Number(customer.total_outstanding || 0);
    if (outstanding <= 0) {
      toast('This customer has ₹0 outstanding balance.');
      return;
    }
    const amtText = `₹${outstanding.toLocaleString('en-IN')}`;
    const lang = i18n.language || 'en';
    const messages = {
      te: `నమస్తే ${customer.name} గారు, మీ ఖాతాలో ${amtText} బాకీ ఉంది. దయచేసి వీలైనంత త్వరగా చెల్లించగలరు. - UdharPe`,
      hi: `नमस्ते ${customer.name} जी, आपका ${amtText} बकाया है। कृपया जल्द भुगतान करें। - UdharPe`,
      ta: `வணக்கம் ${customer.name}, உங்கள் கணக்கில் ${amtText} நிலுவையில் உள்ளது. தயவுசெய்து விரைவில் செலுத்தவும். - UdharPe`,
      en: `Namaste ${customer.name}, a gentle reminder that your pending balance is ${amtText}. Please settle at your convenience. - UdharPe`,
    };
    const text = encodeURIComponent(messages[lang] || messages.en);
    const digits = (customer.phone || '').replace(/\D/g, '');
    const waPhone = digits.length === 10 ? `91${digits}` : digits;
    const url = waPhone ? `https://wa.me/${waPhone}?text=${text}` : `https://wa.me/?text=${text}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const generatePDF = async (returnBase64 = false) => {
    if (!customer || transactions.length === 0) {
      if (!returnBase64) toast.error("No data to generate PDF.");
      return null;
    }

    const base64 = await generateCustomerStatementPdf({
      customer,
      transactions,
      intlLocale,
      returnBase64: returnBase64 === true,
    });
    if (returnBase64 === true) {
      return base64;
    }
    toast.success("PDF Statement downloaded!");
    return null;
  };

  const handleExportExcel = () => {
    if (!customer || transactions.length === 0) {
      toast.error("No data to export.");
      return;
    }
    const headers = ['Date', 'Type', 'Note', 'Amount (INR)'];
    const rows = transactions.map(t => [
      new Date(t.created_at).toLocaleString(),
      t.type === 'bill' ? 'Udhar Given' : 'Payment Received',
      t.note || '-',
      t.amount
    ]);
    rows.push(['Total Outstanding', '', '', Number(customer.total_outstanding)]);
    exportCsv(`${customer.name.replace(/\s+/g, '_')}_Ledger.csv`, headers, rows);
    toast.success("Ledger exported (.csv)!");
  };

  const sendEmailToBackend = async ({ subject, message, template, attachments = [] }) => {
    if (!customer?.email) {
      throw new Error('Customer does not have an email address on file');
    }

    const { data, error } = await supabase.functions.invoke('send-email', {
      body: {
        customer_id: customer.id,
        subject,
        message,
        template,
        attachments,
      },
    });

    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    return data;
  };

  const handleSendSupportEmail = async (e) => {
    e.preventDefault();
    if (!emailSubject || !emailMessage) {
      toast.error("Please fill in both subject and message.");
      return;
    }
    if (!customer.email) {
      toast.error("Customer does not have an email address on file.");
      return;
    }

    setIsSendingEmail(true);
    try {
      await sendEmailToBackend({ subject: emailSubject, message: emailMessage });
      toast.success("Email sent successfully!");
      setIsEmailModalOpen(false);
      setEmailSubject('');
      setEmailMessage('');
    } catch (error) {
      toast.error(error.message);
    } finally {
      setIsSendingEmail(false);
    }
  };

  const handleEmailReminder = async () => {
    if (!customer.email) {
      toast.error('Customer does not have an email address saved.');
      return;
    }

    setIsSendingEmail(true);
    try {
      await sendEmailToBackend({
        subject: `Payment Reminder: ₹${Number(customer.total_outstanding).toLocaleString('en-IN')} Outstanding`,
        template: 'reminder',
      });
      toast.success(`Payment reminder emailed to ${customer.email}!`);
    } catch (error) {
      toast.error('Failed to send reminder: ' + error.message);
    } finally {
      setIsSendingEmail(false);
    }
  };

  const handleEmailStatement = async () => {
    if (!customer.email) {
      toast.error("Customer does not have an email address on file.");
      return;
    }

    setIsSendingEmail(true);
    const pdfBase64 = await generatePDF(true);
    if (!pdfBase64) {
      setIsSendingEmail(false);
      return;
    }

    try {
      await sendEmailToBackend({
        subject: `Statement for ${customer.name}`,
        template: 'statement',
        attachments: [{
          filename: `${customer.name.replace(/\s+/g, '_')}_Statement.pdf`,
          content: pdfBase64
        }],
      });
      toast.success("Statement emailed successfully!");
    } catch (error) {
      toast.error("Failed to email statement: " + error.message);
    } finally {
      setIsSendingEmail(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <SkeletonLoader className="w-32 h-6 mb-6" />
        <SkeletonLoader className="w-full h-32 mb-8" />
        <SkeletonLoader className="w-48 h-8 mb-6" />
        <div className="space-y-4">
          <SkeletonLoader className="w-full h-24" count={3} />
        </div>
      </div>
    );
  }

  if (!customer) {
    return (
      <div className="p-8 text-center">
        <h2 className="text-xl font-bold text-neu-heading">Customer not found</h2>
        <button onClick={() => navigate('/customers')} className="btn-primary mt-4 px-4 py-2 text-sm">Go Back</button>
      </div>
    );
  }

  return (
    <motion.div
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 pb-24"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
    >
      <button
        onClick={() => navigate('/customers')}
        className="mb-5 flex items-center gap-2 text-zinc-600 hover:text-zinc-900 transition-colors duration-150 font-semibold text-[14px]"
      >
        <ArrowLeft size={16} /> {t('ledger.backToCustomers')}
      </button>

      {/* Customer Header Card */}
      <div className="bg-white border border-zinc-300 rounded-lg p-6 sm:p-7 mb-7 flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-lg bg-zinc-100 border border-zinc-200 flex items-center justify-center text-zinc-900 shrink-0">
            <User size={26} />
          </div>
          <div>
            <h1 className="text-2xl sm:text-3xl font-display font-bold text-zinc-900 tracking-tight">{customer.name}</h1>
            {customer.phone && <p className="text-zinc-600 mt-0.5 text-[14px] tabular-nums">{customer.phone}</p>}
          </div>
        </div>

        <div className="text-left md:text-right w-full md:w-auto flex flex-col md:items-end gap-3">
          <div>
            <p className="text-[13px] text-zinc-500 font-medium mb-0.5">{t('ledger.totalOutstanding')}</p>
            <p className={`text-3xl sm:text-4xl font-display font-bold tabular-nums ${Number(customer.total_outstanding) > 0 ? 'text-red-600' : 'text-emerald-700'}`}>
              ₹{Number(customer.total_outstanding).toLocaleString('en-IN')}
            </p>
          </div>

          <div className="flex flex-wrap gap-2 w-full md:w-auto">
            {Number(customer.total_outstanding) > 0 && (
              <>
                <button
                  onClick={() => {
                    setSelectedBillForPayment(null);
                    setIsPaymentModalOpen(true);
                  }}
                  className="btn-primary flex-1 md:flex-none py-2 px-4 text-[14px]"
                >
                  {t('ledger.recordPayment')}
                </button>
                <button
                  onClick={handleEmailReminder}
                  disabled={isSendingEmail}
                  className="btn-solid py-2 px-3.5 text-[14px] shrink-0 disabled:opacity-50"
                  title={customer.email ? `${t('ledger.emailReminder')}: ${customer.email}` : t('ledger.noEmailError')}
                >
                  <Mail size={16} /> {isSendingEmail ? t('settings.saving') : t('ledger.emailReminder')}
                </button>
                <button
                  onClick={handleWhatsAppRemind}
                  disabled={Boolean(ledgerError)}
                  className="btn-solid px-3 h-10 text-emerald-700 shrink-0 text-[13px] disabled:opacity-50"
                  title="Send WhatsApp Reminder"
                >
                  <MessageCircle size={16} />
                  <span className="hidden sm:inline font-semibold">WhatsApp</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setQrAmount(String(Number(customer.total_outstanding || 0)));
                    setIsQrModalOpen(true);
                  }}
                  className="btn-solid px-3 h-10 shrink-0 text-[13px]"
                  title="Show UPI Payment QR"
                >
                  <QrCode size={16} />
                  <span className="hidden sm:inline font-semibold">UPI QR</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPromiseAmount(String(Number(customer.total_outstanding || 0)));
                    setPromiseDate('');
                    setPromiseNote('');
                    setIsPromiseModalOpen(true);
                  }}
                  className="btn-solid px-3 h-10 shrink-0 text-[13px]"
                  title="Record Payment Promise"
                >
                  <CalendarCheck size={16} />
                  <span className="hidden sm:inline font-semibold">Promise</span>
                </button>
              </>
            )}
            <button
              onClick={handleEmailStatement}
              disabled={isSendingEmail || Boolean(ledgerError)}
              className="btn-solid w-10 h-10 p-0 shrink-0 disabled:opacity-50"
              title={t('ledger.emailStatement')}
            >
              <Mail size={18} />
            </button>
            <button
              onClick={() => generatePDF(false)}
              disabled={Boolean(ledgerError)}
              className="btn-solid w-10 h-10 p-0 shrink-0 disabled:opacity-50"
              title={t('ledger.downloadPdf')}
            >
              <Download size={18} />
            </button>
            <button
              onClick={handleExportExcel}
              disabled={Boolean(ledgerError)}
              className="btn-solid w-10 h-10 p-0 text-emerald-700 shrink-0 font-bold text-[13px] disabled:opacity-50"
              title={t('ledger.exportExcel')}
            >
              CSV
            </button>
            <button
              onClick={() => setIsEmailModalOpen(true)}
              className="btn-solid py-2 px-3.5 text-[14px] shrink-0"
            >
              Support Email
            </button>
          </div>
        </div>
      </div>

      {promises.length > 0 && (
        <div className="mb-6 space-y-2.5">
          {promises.map((p) => (
            <div key={p.id} className="rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-[13px] text-amber-950">
                <span className="font-bold">Payment Promise:</span>{' '}
                <span className="font-semibold tabular-nums">₹{Number(p.promised_amount).toLocaleString('en-IN')}</span>{' '}
                by <span className="font-semibold">{p.promised_date}</span>
                {p.note ? <span className="text-amber-800"> · {p.note}</span> : null}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    await supabase
                      .from('payment_promises')
                      .update({ status: 'fulfilled', resolved_at: new Date().toISOString() })
                      .eq('id', p.id);
                    setPromises((prev) => prev.filter((item) => item.id !== p.id));
                    toast.success('Promise marked fulfilled');
                  }}
                  className="px-2.5 py-1 rounded bg-emerald-700 text-white text-[12px] font-semibold hover:bg-emerald-800"
                >
                  Fulfilled
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await supabase
                      .from('payment_promises')
                      .update({ status: 'missed', resolved_at: new Date().toISOString() })
                      .eq('id', p.id);
                    setPromises((prev) => prev.filter((item) => item.id !== p.id));
                    toast('Promise marked missed');
                  }}
                  className="px-2.5 py-1 rounded border border-amber-300 bg-white text-amber-900 text-[12px] font-semibold hover:bg-amber-100"
                >
                  Missed
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {ledgerError && (
        <div className="mb-5 rounded-lg border border-red-300 bg-red-50 px-4 py-3 flex items-center justify-between gap-4 text-sm text-red-800">
          <span>{ledgerError}</span>
          <button
            type="button"
            onClick={fetchLedger}
            className="px-3 py-1 rounded bg-red-600 text-white font-semibold text-xs hover:bg-red-700 shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
        <h2 className="text-xl font-display font-bold text-zinc-900">{t('dashboard.recentTransactions')}</h2>
        <div className="flex items-center gap-1 p-1 bg-zinc-200/70 rounded-md border border-zinc-300 self-start sm:self-auto">
          {[
            { id: 'all', label: t('ledger.filterAll') },
            { id: 'bill', label: t('ledger.filterBills') },
            { id: 'payment', label: t('ledger.filterPayments') },
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => {
                setLedgerFilter(tab.id);
                setVisibleCount(50);
              }}
              className={`relative px-3 py-1 rounded text-[13px] font-semibold transition-colors duration-150 ${
                ledgerFilter === tab.id
                  ? 'text-zinc-900'
                  : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              {ledgerFilter === tab.id && (
                <motion.span
                  layoutId="ledgerFilterPill"
                  transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute inset-0 bg-white rounded shadow-neu"
                />
              )}
              <span className="relative z-10">{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white border border-zinc-300 rounded-lg divide-y divide-zinc-200" style={{ perspective: '900px' }}>
        {transactions.filter(tx => ledgerFilter === 'all' || tx.type === ledgerFilter).length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-zinc-600 font-medium text-[15px]">{t('ledger.noEntries')}</p>
          </div>
        ) : (
          transactions
            .filter(tx => ledgerFilter === 'all' || tx.type === ledgerFilter)
            .slice(0, visibleCount)
            .map((tx, idx) => (
            <motion.div
              key={tx.id}
              initial={{ opacity: 0, rotateX: -6, y: 6 }}
              animate={{ opacity: 1, rotateX: 0, y: 0 }}
              transition={{ delay: Math.min(idx * 0.03, 0.24), duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="p-5 sm:p-6 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 hover:bg-zinc-50/70 transition-colors duration-150"
            >
              <div className="flex items-start gap-4">
                {tx.type === 'bill' ? (
                  <div className="w-10 h-10 rounded-md border border-red-200 bg-red-50 flex items-center justify-center text-red-600 shrink-0 mt-0.5">
                    <ArrowUpRight size={20} />
                  </div>
                ) : (
                  <div className="w-10 h-10 rounded-md border border-emerald-200 bg-emerald-50 flex items-center justify-center text-emerald-700 shrink-0 mt-0.5">
                    <ArrowDownRight size={20} />
                  </div>
                )}
                <div>
                  <h4 className="font-display font-bold text-zinc-900 text-[16px] flex items-center gap-2.5 flex-wrap">
                    <span>{tx.type === 'bill' ? (tx.bill_no || t('dashboard.udharGiven')) : t('dashboard.jamaReceived')}</span>
                    {tx.type === 'payment' && tx.payment_method && (
                      <span className="text-[11px] uppercase tracking-wide font-semibold px-2 py-0.5 rounded bg-zinc-100 text-zinc-600">
                        {tx.payment_method}{tx.cheque_no ? ` #${tx.cheque_no}` : ''}
                      </span>
                    )}
                    {tx.type === 'payment' && tx.reversal && (
                      <span className="text-[12px] font-semibold px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200">
                        Reversed
                      </span>
                    )}
                    {tx.type === 'bill' && tx.status === 'paid' && (
                      <span className="text-[13px] font-semibold text-emerald-700">· {t('common.paid')}</span>
                    )}
                    {tx.type === 'bill' && tx.status === 'partial' && (
                      <span className="text-[13px] font-semibold text-amber-700">· {t('common.partial')}</span>
                    )}
                    {tx.type === 'bill' && tx.status === 'pending' && (
                      <span className="text-[13px] font-semibold text-red-600">· {t('common.pending')}</span>
                    )}
                  </h4>
                  <p className="text-[13px] text-zinc-500 mt-0.5">
                    {new Date(tx.created_at).toLocaleString(intlLocale, { dateStyle: 'medium', timeStyle: 'short' })}
                  </p>
                  {tx.note && (
                    <p className="text-[14px] text-zinc-700 mt-1.5 italic">
                      "{tx.note}"
                    </p>
                  )}
                  {tx.type === 'payment' && tx.allocations?.length > 0 && (
                    <p className="text-[12px] text-zinc-500 mt-1">
                      Applied to: {tx.allocations.map((a) => `${a.bills?.bill_no || 'Bill'} (₹${Number(a.allocated_amount).toLocaleString('en-IN')})`).join(', ')}
                    </p>
                  )}
                  {tx.type === 'payment' && tx.reversal && (
                    <p className="text-[12px] text-red-600 font-medium mt-1">
                      Reversed: {tx.reversal.reason}
                    </p>
                  )}
                  {tx.annotations?.length > 0 && (
                    <div className="mt-1.5 space-y-1">
                      {tx.annotations.map((ann, idx) => (
                        <p key={idx} className="text-[12px] text-zinc-600 bg-zinc-50 border border-zinc-200 rounded px-2 py-1">
                          Note: {ann.note}
                        </p>
                      ))}
                    </div>
                  )}
                  {tx.type === 'bill' && tx.remaining_amount > 0 && (
                    <p className="text-[13px] text-red-600 font-semibold mt-1.5 tabular-nums">
                      {t('ledger.balanceDue')}: ₹{Number(tx.remaining_amount).toLocaleString('en-IN')}
                    </p>
                  )}

                  <div className="mt-2 flex items-center gap-4">
                    <button
                      onClick={() => {
                        setEditingTransaction(tx);
                        setEditNote('');
                        setIsEditModalOpen(true);
                      }}
                      className="text-[13px] font-semibold text-zinc-500 hover:text-zinc-900 transition-colors duration-150"
                    >
                      Add Note
                    </button>
                    {tx.type === 'payment' && !tx.reversal && (
                      <button
                        onClick={() => {
                          setReversingSettlement(tx);
                          setReverseReason('');
                          setIsReverseModalOpen(true);
                        }}
                        className="text-[13px] font-semibold text-red-600 hover:text-red-800 transition-colors duration-150 inline-flex items-center gap-1"
                      >
                        <RotateCcw size={13} /> Reverse
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <div className="text-left sm:text-right w-full sm:w-auto flex flex-row sm:flex-col justify-between sm:items-end items-center">
                <div>
                  <p className={`font-display font-bold text-xl tabular-nums ${tx.type === 'bill' ? 'text-red-600' : 'text-emerald-700'}`}>
                    {tx.type === 'bill' ? '+' : '-'}₹{tx.amount.toLocaleString('en-IN')}
                  </p>
                  {tx.runningBalance !== undefined && (
                    <p className="text-[13px] font-medium text-zinc-500 mt-0.5 tabular-nums">
                      {t('ledger.runningBalance')}: ₹{tx.runningBalance.toLocaleString('en-IN')}
                    </p>
                  )}
                </div>
                {tx.type === 'bill' && tx.remaining_amount > 0 && (
                  <button
                    onClick={() => {
                      setSelectedBillForPayment(tx);
                      setIsPaymentModalOpen(true);
                    }}
                    className="mt-0 sm:mt-2 btn-solid py-1.5 px-3 text-[13px]"
                  >
                    {t('ledger.applyPayment')}
                  </button>
                )}
              </div>
            </motion.div>
          ))
        )}
        {transactions.filter(tx => ledgerFilter === 'all' || tx.type === ledgerFilter).length > visibleCount && (
          <div className="p-4 text-center bg-zinc-50/70">
            <button
              type="button"
              onClick={() => setVisibleCount((prev) => prev + 50)}
              className="px-4 py-2 rounded-md border border-zinc-300 bg-white text-[13px] font-semibold text-zinc-800 hover:bg-zinc-100 transition-colors"
            >
              Show 50 more ({transactions.filter(tx => ledgerFilter === 'all' || tx.type === ledgerFilter).length - visibleCount} remaining)
            </button>
          </div>
        )}
      </div>

      {/* Floating Action Button (Charcoal, not Red) */}
      <motion.button
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.95 }}
        onClick={() => navigate(`/billing?customer_id=${customer.id}`)}
        className="fixed bottom-24 md:bottom-8 right-6 w-14 h-14 bg-zinc-900 text-white rounded-full shadow-elevated flex items-center justify-center hover:bg-zinc-800 transition-colors duration-150 z-40"
        title="Raise Udhar for this customer"
      >
        <Receipt size={22} />
      </motion.button>

      {/* Record Payment Modal */}
      <Modal isOpen={isPaymentModalOpen} onClose={() => { setIsPaymentModalOpen(false); setSelectedBillForPayment(null); }} title={selectedBillForPayment ? `${t('ledger.paymentModalTitle')} (${selectedBillForPayment.bill_no || ''})` : t('ledger.paymentModalTitle')}>
        <form onSubmit={handleRecordPayment} className="space-y-5">
          {selectedBillForPayment && (
            <div className="bg-neu-primary/10 border border-neu-primary/20 rounded-xl p-4 mb-4 text-sm font-bold text-neu-primary">
              {t('ledger.balanceDue')}: ₹{Number(selectedBillForPayment.remaining_amount).toLocaleString('en-IN')}
            </div>
          )}
          <div>
            <label htmlFor="paymentAmount" className="block text-sm font-bold text-neu-heading mb-2 pl-1 uppercase tracking-wide">
              {t('ledger.amountReceived')} *
            </label>
            <div className="relative">
              <span className="absolute left-5 top-1/2 -translate-y-1/2 text-neu-heading font-black text-xl">₹</span>
              <input 
                id="paymentAmount"
                type="number" required min="1" step="0.01"
                value={paymentAmount} onChange={e => setPaymentAmount(e.target.value)}
                placeholder="0.00" 
                className="input-field pl-10 py-3 font-display font-bold text-lg tabular-nums"
              />
            </div>
            {/* Quick Amount Suggestion Chips */}
            {(() => {
              const maxPayable = selectedBillForPayment ? Number(selectedBillForPayment.remaining_amount) : Number(customer?.total_outstanding || 0);
              if (maxPayable <= 0) return null;
              return (
                <div className="flex flex-wrap gap-2 mt-3">
                  <button
                    type="button"
                    onClick={() => setPaymentAmount(String(maxPayable))}
                    className="px-3 py-1 rounded-full text-xs font-bold bg-neu-primary/10 text-neu-primary border border-neu-primary/30 hover:bg-neu-primary hover:text-white transition-colors"
                  >
                    {t('ledger.fullBalance')} (₹{maxPayable.toLocaleString('en-IN')})
                  </button>
                  {maxPayable > 100 && (
                    <button
                      type="button"
                      onClick={() => setPaymentAmount(String(Math.round(maxPayable / 2)))}
                      className="px-3 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
                    >
                      {t('ledger.halfBalance')} (₹{Math.round(maxPayable / 2).toLocaleString('en-IN')})
                    </button>
                  )}
                  {[500, 1000, 2000, 5000].filter(amt => amt < maxPayable).map(amt => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setPaymentAmount(String(amt))}
                      className="px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
                    >
                      +₹{amt.toLocaleString('en-IN')}
                    </button>
                  ))}
                </div>
              );
            })()}
          </div>
          <div>
            <span className="block text-sm font-bold text-neu-heading mb-2 pl-1 uppercase tracking-wide">
              Payment Method
            </span>
            <div className="flex flex-wrap gap-2 mb-4">
              {[
                { id: 'cash', label: 'Cash' },
                { id: 'upi', label: 'UPI' },
                { id: 'bank', label: 'Bank' },
                { id: 'cheque', label: 'Cheque' },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setPaymentMethod(m.id);
                    if (m.id !== 'cheque') setChequeNo('');
                  }}
                  className={`px-3 py-1.5 rounded-md border text-xs font-semibold ${
                    paymentMethod === m.id
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-700'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            {paymentMethod === 'cheque' && (
              <div className="mb-4">
                <label htmlFor="modalChequeNo" className="block text-sm font-bold text-neu-heading mb-2 pl-1 uppercase tracking-wide">
                  Cheque Number *
                </label>
                <input
                  id="modalChequeNo"
                  type="text"
                  required
                  value={chequeNo}
                  onChange={(e) => setChequeNo(e.target.value)}
                  placeholder="e.g. 482910"
                  className="input-field font-mono"
                />
              </div>
            )}
            <label htmlFor="paymentNote" className="block text-sm font-bold text-neu-heading mb-2 pl-1 uppercase tracking-wide">
              Note (Optional)
            </label>
            <input 
              id="paymentNote"
              type="text" value={paymentNote} onChange={e => setPaymentNote(e.target.value)}
              placeholder="e.g. Paid at counter, UPI ref..." className="input-field"
            />
          </div>

          <button type="submit" disabled={isSubmitting} className="btn-solid w-full mt-6 py-4">
            {isSubmitting ? 'Processing...' : 'Save Payment'}
          </button>
        </form>
      </Modal>

      {/* Append-only Note Modal */}
      <Modal isOpen={isEditModalOpen} onClose={() => setIsEditModalOpen(false)} title="Add Ledger Note">
        <form onSubmit={handleAddAnnotation} className="space-y-5">
          <div>
            <label htmlFor="editNote" className="block text-sm font-bold text-neu-heading mb-2 pl-1 uppercase tracking-wide">
              Annotation Note
            </label>
            <input 
              id="editNote"
              type="text" value={editNote} onChange={e => setEditNote(e.target.value)}
              placeholder="Add a clarification note (append-only)..." className="input-field" required
            />
          </div>
          <button type="submit" disabled={isSubmitting} className="btn-solid w-full mt-4">
            {isSubmitting ? 'Saving...' : 'Save Note'}
          </button>
        </form>
      </Modal>

      {/* Reverse Payment Modal */}
      <Modal isOpen={isReverseModalOpen} onClose={() => setIsReverseModalOpen(false)} title="Reverse Payment">
        <form onSubmit={handleReversePayment} className="space-y-5">
          <p className="text-sm text-zinc-600">
            Reversing this ₹{Number(reversingSettlement?.amount || 0).toLocaleString('en-IN')} payment will restore the customer&apos;s balance and reopen the allocated bills. The original payment stays in the audit log.
          </p>
          <div>
            <label htmlFor="reverseReason" className="block text-sm font-bold text-neu-heading mb-2 pl-1 uppercase tracking-wide">
              Reason for Reversal *
            </label>
            <input
              id="reverseReason"
              type="text"
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="e.g. Wrong customer selected, bounced cheque..."
              className="input-field"
              required
            />
          </div>
          <button type="submit" disabled={isSubmitting} className="w-full py-3 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold text-sm">
            {isSubmitting ? 'Reversing...' : 'Confirm Reversal'}
          </button>
        </form>
      </Modal>

      {/* Support Email Modal */}
      <Modal isOpen={isEmailModalOpen} onClose={() => setIsEmailModalOpen(false)} title="Send Email to Customer">
        <form onSubmit={handleSendSupportEmail} className="space-y-5">
          <div>
            <label htmlFor="emailSubject" className="block text-sm font-bold text-neu-heading mb-2 pl-1 uppercase tracking-wide">
              Subject
            </label>
            <input
              id="emailSubject"
              type="text"
              value={emailSubject}
              onChange={(e) => setEmailSubject(e.target.value)}
              className="input-field"
              placeholder="e.g. Question about your recent bill"
              required
            />
          </div>
          <div>
            <label htmlFor="emailMessage" className="block text-sm font-bold text-neu-heading mb-2 pl-1 uppercase tracking-wide">
              Message
            </label>
            <textarea
              id="emailMessage"
              value={emailMessage}
              onChange={(e) => setEmailMessage(e.target.value)}
              className="input-field min-h-[150px] resize-y"
              placeholder="Type your message here..."
              required
            />
          </div>
          <button 
            type="submit" 
            className="btn-solid w-full mt-4 flex items-center justify-center gap-2"
            disabled={isSendingEmail}
          >
            {isSendingEmail ? 'Sending...' : 'Send Email'} <Mail size={18} />
          </button>
        </form>
      </Modal>

      {/* Amount-Specific UPI QR Modal */}
      <Modal isOpen={isQrModalOpen} onClose={() => setIsQrModalOpen(false)} title="UPI Payment QR">
        {!merchantUpiId ? (
          <div className="space-y-4 text-center py-4">
            <p className="text-[14px] text-zinc-600">
              Add your UPI ID in Settings to generate amount-specific payment QR codes for customers.
            </p>
            <button
              type="button"
              onClick={() => {
                setIsQrModalOpen(false);
                navigate('/settings');
              }}
              className="btn-primary mx-auto"
            >
              Go to Settings
            </button>
          </div>
        ) : (
          <div className="space-y-4 text-center">
            <div className="text-left">
              <label htmlFor="upiQrAmount" className="block text-[13px] font-semibold text-zinc-700 mb-1">
                Amount (₹)
              </label>
              <input
                id="upiQrAmount"
                type="number"
                min="1"
                step="0.01"
                value={qrAmount}
                onChange={(e) => setQrAmount(e.target.value)}
                className="input-field font-display font-bold tabular-nums"
              />
            </div>
            <div className="inline-flex flex-col items-center p-5 bg-white border border-zinc-300 rounded-xl">
              <QRCodeSVG
                value={`upi://pay?pa=${encodeURIComponent(merchantUpiId)}&pn=${encodeURIComponent(merchantFirmName)}&am=${encodeURIComponent(String(Number(qrAmount) || 0))}&cu=INR&tn=${encodeURIComponent(`UdharPe ${customer.name}`)}`}
                size={200}
              />
              <p className="text-[13px] font-semibold text-zinc-900 mt-3">{merchantFirmName}</p>
              <p className="text-[12px] text-zinc-500 font-mono">{merchantUpiId}</p>
              <p className="text-[15px] font-display font-bold text-emerald-700 mt-1 tabular-nums">
                ₹{(Number(qrAmount) || 0).toLocaleString('en-IN')}
              </p>
            </div>
            <p className="text-[12px] text-zinc-500">
              After confirming receipt in your UPI app, tap &ldquo;Record Payment&rdquo; to update the ledger.
            </p>
          </div>
        )}
      </Modal>

      {/* Record Payment Promise Modal */}
      <Modal isOpen={isPromiseModalOpen} onClose={() => setIsPromiseModalOpen(false)} title="Record Payment Promise">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const money = validateMoneyAmount(promiseAmount);
            if (!money.valid || !promiseDate) {
              toast.error(money.error || 'Enter a valid amount and promised date.');
              return;
            }
            setIsSubmitting(true);
            try {
              const { data: { user } } = await supabase.auth.getUser();
              if (!user) throw new Error('Not authenticated');
              const { data, error } = await supabase
                .from('payment_promises')
                .insert({
                  business_id: customer.business_id || user.id,
                  customer_id: id,
                  promised_amount: money.value,
                  promised_date: promiseDate,
                  note: promiseNote.trim() || null,
                  created_by: user.id,
                })
                .select('id, promised_amount, promised_date, note, status, created_at')
                .single();
              if (error) throw error;
              setPromises((prev) => [...prev, data].sort((a, b) => a.promised_date.localeCompare(b.promised_date)));
              setIsPromiseModalOpen(false);
              toast.success('Payment promise saved');
            } catch (err) {
              toast.error(err.message || 'Could not save promise');
            } finally {
              setIsSubmitting(false);
            }
          }}
          className="space-y-4"
        >
          <div>
            <label htmlFor="promiseAmount" className="block text-[13px] font-semibold text-zinc-800 mb-1">
              Promised Amount (₹) *
            </label>
            <input
              id="promiseAmount"
              type="number"
              required
              min="1"
              step="0.01"
              value={promiseAmount}
              onChange={(e) => setPromiseAmount(e.target.value)}
              className="input-field font-display font-bold tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="promiseDate" className="block text-[13px] font-semibold text-zinc-800 mb-1">
              Promised Date *
            </label>
            <input
              id="promiseDate"
              type="date"
              required
              value={promiseDate}
              onChange={(e) => setPromiseDate(e.target.value)}
              className="input-field"
            />
          </div>
          <div>
            <label htmlFor="promiseNote" className="block text-[13px] font-semibold text-zinc-800 mb-1">
              Note (Optional)
            </label>
            <input
              id="promiseNote"
              type="text"
              value={promiseNote}
              onChange={(e) => setPromiseNote(e.target.value)}
              placeholder="e.g. Will pay via UPI after 5 PM"
              className="input-field"
            />
          </div>
          <button type="submit" disabled={isSubmitting} className="btn-primary w-full py-3">
            {isSubmitting ? t('settings.saving') : 'Save Promise'}
          </button>
        </form>
      </Modal>
    </motion.div>
  );
}
