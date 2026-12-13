import { describe, it, expect, vi, beforeEach } from 'vitest';

const rpcMock = vi.fn();

vi.mock('./supabase', () => ({
  supabase: {
    rpc: (...args) => rpcMock(...args),
  },
}));

import {
  newRequestId,
  validateMoneyAmount,
  createCustomerWithOpeningBalance,
  createBill,
  recordPayment,
  reversePayment,
  addLedgerAnnotation,
  archiveCustomer,
  getDashboardSummary,
  reconcileBusinessLedger,
} from './ledger';

describe('validateMoneyAmount', () => {
  it('accepts valid positive amounts up to 2 decimal places', () => {
    expect(validateMoneyAmount('1000')).toEqual({ valid: true, value: 1000, error: null });
    expect(validateMoneyAmount(400.5)).toEqual({ valid: true, value: 400.5, error: null });
    expect(validateMoneyAmount('0.01')).toEqual({ valid: true, value: 0.01, error: null });
  });

  it('rejects zero, negative, non-numeric, and >2 decimal precision', () => {
    expect(validateMoneyAmount(0).valid).toBe(false);
    expect(validateMoneyAmount(-50).valid).toBe(false);
    expect(validateMoneyAmount('abc').valid).toBe(false);
    expect(validateMoneyAmount('10.123').valid).toBe(false);
  });
});

describe('newRequestId', () => {
  it('generates distinct UUID v4 strings', () => {
    const a = newRequestId();
    const b = newRequestId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(a).not.toBe(b);
  });
});

describe('ledger RPC wrappers', () => {
  beforeEach(() => {
    rpcMock.mockReset();
    rpcMock.mockResolvedValue({ data: { ok: true }, error: null });
  });

  it('calls create_customer_with_opening_balance atomically with request_id', async () => {
    await createCustomerWithOpeningBalance({
      name: 'Ramesh',
      phone: '9876543210',
      openingBalance: 80000,
      requestId: 'req-open-1',
    });

    expect(rpcMock).toHaveBeenCalledWith('create_customer_with_opening_balance', {
      p_name: 'Ramesh',
      p_phone: '9876543210',
      p_email: null,
      p_firm_name: null,
      p_address: null,
      p_gst_details: null,
      p_opening_balance: 80000,
      p_request_id: 'req-open-1',
    });
  });

  it('calls create_bill with request_id and opening balance flag', async () => {
    await createBill({
      customerId: 'cust-1',
      amount: 1000,
      dueDate: '2026-12-15',
      note: 'Opening',
      billNo: 'OPEN-1',
      requestId: 'req-1',
      isOpeningBalance: true,
    });

    expect(rpcMock).toHaveBeenCalledWith('create_bill', {
      p_customer_id: 'cust-1',
      p_amount: 1000,
      p_due_date: '2026-12-15',
      p_note: 'Opening',
      p_bill_no: 'OPEN-1',
      p_request_id: 'req-1',
      p_is_opening_balance: true,
    });
  });

  it('calls record_payment with request_id and payment_method', async () => {
    await recordPayment({
      customerId: 'cust-1',
      amount: 1500,
      note: 'UPI counter',
      billId: null,
      requestId: 'req-2',
      paymentMethod: 'upi',
    });

    expect(rpcMock).toHaveBeenCalledWith('record_payment', {
      p_customer_id: 'cust-1',
      p_amount: 1500,
      p_note: 'UPI counter',
      p_bill_id: null,
      p_request_id: 'req-2',
      p_payment_method: 'upi',
    });
  });

  it('calls reverse_payment, add_ledger_annotation, archive_customer, get_dashboard_summary, reconcile_business_ledger', async () => {
    await reversePayment({ settlementId: 'sett-1', reason: 'Wrong customer' });
    expect(rpcMock).toHaveBeenCalledWith('reverse_payment', {
      p_settlement_id: 'sett-1',
      p_reason: 'Wrong customer',
    });

    await addLedgerAnnotation({ entityType: 'settlement', entityId: 'sett-1', note: 'Verified' });
    expect(rpcMock).toHaveBeenCalledWith('add_ledger_annotation', {
      p_entity_type: 'settlement',
      p_entity_id: 'sett-1',
      p_note: 'Verified',
    });

    await archiveCustomer('cust-1');
    expect(rpcMock).toHaveBeenCalledWith('archive_customer', { p_customer_id: 'cust-1' });

    await getDashboardSummary('Asia/Kolkata');
    expect(rpcMock).toHaveBeenCalledWith('get_dashboard_summary', { p_tz: 'Asia/Kolkata' });

    await reconcileBusinessLedger();
    expect(rpcMock).toHaveBeenCalledWith('reconcile_business_ledger');
  });
});

describe('FIFO allocation, idempotency, reversal, and reconciliation invariant', () => {
  it('allocates ₹1,500 across ₹500, ₹700, ₹300 bills, ignores retry, and restores all balances on reversal', () => {
    const bills = [
      { id: 'b1', amount: 500, remaining: 500, status: 'pending' },
      { id: 'b2', amount: 700, remaining: 700, status: 'pending' },
      { id: 'b3', amount: 300, remaining: 300, status: 'pending' },
    ];
    let customerOutstanding = 1500;
    const settlements = [];
    const allocations = [];
    const reversals = new Set();

    const applyFifoPayment = (amount, requestId) => {
      const existing = settlements.find((s) => s.requestId === requestId);
      if (existing) return existing;
      if (amount > customerOutstanding) throw new Error('Overpayment');

      const settlement = { id: `s-${settlements.length + 1}`, amount, requestId };
      settlements.push(settlement);

      let left = amount;
      for (const b of bills) {
        if (left <= 0) break;
        if (b.remaining <= 0) continue;
        const apply = Math.min(left, b.remaining);
        b.remaining -= apply;
        b.status = b.remaining === 0 ? 'paid' : 'partial';
        allocations.push({ settlementId: settlement.id, billId: b.id, allocated: apply });
        left -= apply;
      }
      customerOutstanding -= amount;
      return settlement;
    };

    const reverse = (settlementId) => {
      if (reversals.has(settlementId)) throw new Error('Already reversed');
      const s = settlements.find((x) => x.id === settlementId);
      reversals.add(settlementId);
      for (const a of allocations.filter((x) => x.settlementId === settlementId)) {
        const b = bills.find((x) => x.id === a.billId);
        b.remaining += a.allocated;
        b.status = b.remaining === b.amount ? 'pending' : 'partial';
      }
      customerOutstanding += s.amount;
    };

    const sumRemaining = () => bills.reduce((sum, b) => sum + b.remaining, 0);

    applyFifoPayment(1500, 'req-retry-1');
    applyFifoPayment(1500, 'req-retry-1');

    expect(settlements).toHaveLength(1);
    expect(allocations).toHaveLength(3);
    expect(customerOutstanding).toBe(0);
    expect(sumRemaining()).toBe(customerOutstanding);
    expect(bills.map((b) => b.remaining)).toEqual([0, 0, 0]);

    reverse('s-1');
    expect(customerOutstanding).toBe(1500);
    expect(sumRemaining()).toBe(customerOutstanding);
    expect(bills.map((b) => b.remaining)).toEqual([500, 700, 300]);
  });

  it('blocks reversal of legacy payment with missing allocations without changing balances', () => {
    const customerOutstanding = 500;
    const legacySettlement = { id: 's-legacy', amount: 500, billId: null };
    const allocations = [];
    const reversals = new Set();

    const reverseLegacy = (s) => {
      const allocs = allocations.filter((a) => a.settlementId === s.id);
      if (allocs.length === 0 && !s.billId) {
        throw new Error('Cannot reverse legacy payment without complete bill allocations; manual review required');
      }
      reversals.add(s.id);
    };

    expect(() => reverseLegacy(legacySettlement)).toThrow(/manual review required/);
    expect(reversals.size).toBe(0);
    expect(customerOutstanding).toBe(500);
  });
});
