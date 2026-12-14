import { supabase } from './supabase';

export function newRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function validateMoneyAmount(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return { valid: false, value: 0, error: 'Enter a valid positive amount.' };
  }
  const rounded = Math.round(num * 100) / 100;
  if (Math.abs(num - rounded) > 1e-9) {
    return { valid: false, value: 0, error: 'Amount cannot have more than 2 decimal places.' };
  }
  return { valid: true, value: rounded, error: null };
}

export async function createCustomerWithOpeningBalance({
  name,
  phone = null,
  email = null,
  firmName = null,
  address = null,
  gstDetails = null,
  openingBalance = 0,
  requestId = newRequestId(),
}) {
  const { data, error } = await supabase.rpc('create_customer_with_opening_balance', {
    p_name: name,
    p_phone: phone,
    p_email: email,
    p_firm_name: firmName,
    p_address: address,
    p_gst_details: gstDetails,
    p_opening_balance: openingBalance,
    p_request_id: requestId,
  });
  if (error) throw error;
  return data;
}

export async function createBill({
  customerId,
  amount,
  dueDate,
  note = null,
  billNo = null,
  requestId = newRequestId(),
  isOpeningBalance = false,
}) {
  const { data, error } = await supabase.rpc('create_bill', {
    p_customer_id: customerId,
    p_amount: amount,
    p_due_date: dueDate,
    p_note: note,
    p_bill_no: billNo,
    p_request_id: requestId,
    p_is_opening_balance: isOpeningBalance,
  });
  if (error) throw error;
  return data;
}

export async function recordPayment({
  customerId,
  amount,
  note = null,
  billId = null,
  requestId = newRequestId(),
  paymentMethod = 'cash',
  chequeNo = null,
}) {
  const cleanChequeNo = paymentMethod === 'cheque' ? (chequeNo?.trim() || null) : null;
  const payload = {
    p_customer_id: customerId,
    p_amount: amount,
    p_note: note,
    p_bill_id: billId,
    p_request_id: requestId,
    p_payment_method: paymentMethod,
  };

  if (cleanChequeNo) {
    payload.p_cheque_no = cleanChequeNo;
  }

  const { data, error } = await supabase.rpc('record_payment', payload);
  if (error) {
    // Graceful fallback if DB migration for p_cheque_no has not been pushed yet
    if (cleanChequeNo && (error.code === 'PGRST202' || String(error.message || '').includes('p_cheque_no'))) {
      const fallbackNote = [note?.trim(), `Cheque #${cleanChequeNo}`].filter(Boolean).join(' · ');
      const { data: fallbackData, error: fallbackError } = await supabase.rpc('record_payment', {
        p_customer_id: customerId,
        p_amount: amount,
        p_note: fallbackNote,
        p_bill_id: billId,
        p_request_id: requestId,
        p_payment_method: paymentMethod,
      });
      if (fallbackError) throw fallbackError;
      return fallbackData;
    }
    throw error;
  }
  return data;
}

export async function reversePayment({ settlementId, reason }) {
  const { data, error } = await supabase.rpc('reverse_payment', {
    p_settlement_id: settlementId,
    p_reason: reason,
  });
  if (error) throw error;
  return data;
}

export async function addLedgerAnnotation({ entityType, entityId, note }) {
  const { data, error } = await supabase.rpc('add_ledger_annotation', {
    p_entity_type: entityType,
    p_entity_id: entityId,
    p_note: note,
  });
  if (error) throw error;
  return data;
}

export async function archiveCustomer(customerId) {
  const { data, error } = await supabase.rpc('archive_customer', {
    p_customer_id: customerId,
  });
  if (error) throw error;
  return data;
}

export async function getDashboardSummary(tz = 'Asia/Kolkata') {
  const { data, error } = await supabase.rpc('get_dashboard_summary', {
    p_tz: tz,
  });
  if (error) throw error;
  return data;
}

export async function reconcileBusinessLedger() {
  const { data, error } = await supabase.rpc('reconcile_business_ledger');
  if (error) throw error;
  return data || [];
}

export async function getOverdueAgingSummary(tz = 'Asia/Kolkata') {
  const { data, error } = await supabase.rpc('get_overdue_aging_summary', {
    p_tz: tz,
  });
  if (error) throw error;
  return data;
}

export function evaluateCreditLimit(currentOutstanding, newAmount, creditLimit) {
  const limit = Number(creditLimit);
  const current = Number(currentOutstanding || 0);
  const added = Number(newAmount || 0);
  const projected = Math.round((current + added) * 100) / 100;

  if (!Number.isFinite(limit) || limit <= 0) {
    return { hasLimit: false, exceeded: false, limit: 0, projected, overage: 0 };
  }
  const overage = Math.max(0, Math.round((projected - limit) * 100) / 100);
  return {
    hasLimit: true,
    exceeded: projected > limit,
    limit,
    projected,
    overage,
  };
}

/**
 * Fetch all rows from a paginated Supabase query using `.range(from, to)`.
 * Prevents silent truncation at PostgREST's 1,000-row default limit on large statements.
 */
export async function fetchAllPaged(buildQuery, pageSize = 1000) {
  const allRows = [];
  let from = 0;

  while (true) {
    const to = from + pageSize - 1;
    const { data, error } = await buildQuery(from, to);
    if (error) throw error;
    const rows = data || [];
    allRows.push(...rows);
    if (rows.length < pageSize) break;
    from += pageSize;
  }

  return allRows;
}

/**
 * Fetch related rows by splitting large ID arrays into chunks so PostgREST `.in()`
 * query strings never exceed URL length limits on large customer statements.
 */
export async function fetchByIdChunks(ids, fetchChunk, chunkSize = 100) {
  if (!ids || ids.length === 0) return [];
  const results = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const { data, error } = await fetchChunk(chunk);
    if (error) throw error;
    if (data?.length) results.push(...data);
  }
  return results;
}
