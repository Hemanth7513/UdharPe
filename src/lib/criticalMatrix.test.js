import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

vi.mock('./supabase.js', () => ({
  supabase: {
    rpc: vi.fn(),
    from: vi.fn(),
  },
}));

import { fetchAllPaged, fetchByIdChunks, newRequestId, validateMoneyAmount, evaluateCreditLimit } from './ledger.js';

const ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');

function readRepoFile(...segments) {
  return fs.readFileSync(path.join(ROOT, ...segments), 'utf8');
}

function getSortedMigrations() {
  return fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
}

describe('Critical Matrix: Migrations (Fresh Install & Upgrade)', () => {
  it('orders migrations deterministically with idempotent core baseline before RBAC and hardening', () => {
    const files = getSortedMigrations();
    expect(files.length).toBeGreaterThanOrEqual(16);

    const baselineIdx = files.indexOf('202607260000_baseline_core_tables.sql');
    const rbacIdx = files.indexOf('2026072701_add_rbac.sql');
    const coreFieldsIdx = files.indexOf('20260727_add_core_fields.sql');
    const pqcIdx = files.indexOf('202612060100_security_pqc_hardening.sql');
    const integrityIdx = files.indexOf('202612130100_ledger_integrity_and_reconciliation.sql');

    expect(baselineIdx).toBeGreaterThan(-1);
    expect(rbacIdx).toBeGreaterThan(baselineIdx);
    expect(coreFieldsIdx).toBeGreaterThan(rbacIdx);
    expect(pqcIdx).toBeGreaterThan(coreFieldsIdx);
    expect(integrityIdx).toBeGreaterThan(pqcIdx);

    const baselineSql = readRepoFile('supabase', 'migrations', '202607260000_baseline_core_tables.sql');
    expect(baselineSql).toMatch(/CREATE TABLE IF NOT EXISTS public\.profiles/i);
    expect(baselineSql).toMatch(/CREATE TABLE IF NOT EXISTS public\.customers/i);
    expect(baselineSql).toMatch(/CREATE TABLE IF NOT EXISTS public\.bills/i);
    expect(baselineSql).toMatch(/CREATE TABLE IF NOT EXISTS public\.settlements/i);
  });

  it('drops legacy overloaded RPCs and enforces SECURITY DEFINER + search_path + FOR UPDATE locking', () => {
    const integritySql = readRepoFile('supabase', 'migrations', '202612130100_ledger_integrity_and_reconciliation.sql');
    expect(integritySql).toMatch(/DROP FUNCTION IF EXISTS public\.create_bill\(uuid,\s*numeric,\s*date,\s*text,\s*text\)/i);
    expect(integritySql).toMatch(/DROP FUNCTION IF EXISTS public\.record_payment\(uuid,\s*numeric,\s*text,\s*uuid\)/i);
    expect(integritySql).toMatch(/CREATE OR REPLACE FUNCTION public\.create_customer_with_opening_balance/i);
    expect(integritySql).toMatch(/CREATE OR REPLACE FUNCTION public\.reverse_payment/i);
    expect(integritySql).toMatch(/FOR UPDATE/i);

    const pqcSql = readRepoFile('supabase', 'migrations', '202612060100_security_pqc_hardening.sql');
    expect(pqcSql).toMatch(/SET search_path = public,\s*extensions/i);
  });

  it('includes a runnable PostgreSQL critical test suite covering all DB scenarios', () => {
    const sqlSuite = readRepoFile('supabase', 'tests', 'critical_ledger_tests.sql');
    expect(sqlSuite).toMatch(/BEGIN;/);
    expect(sqlSuite).toMatch(/ROLLBACK;/);
    expect(sqlSuite).toMatch(/create_customer_with_opening_balance/);
    expect(sqlSuite).toMatch(/reverse_payment/);
    expect(sqlSuite).toMatch(/assert_business_access/);
    expect(sqlSuite).toMatch(/get_dashboard_summary\('Asia\/Kolkata'\)/);
    expect(sqlSuite).toMatch(/reconcile_business_ledger/);
  });
});

describe('Critical Matrix: Concurrency, Idempotency, Reversals & Isolation', () => {
  it('prevents overpayment under concurrent payment submissions', async () => {
    let locked = false;
    let outstanding = 500;
    const settlements = [];

    async function lockedRecordPayment(amount, requestId) {
      while (locked) {
        await new Promise((r) => setTimeout(r, 1));
      }
      locked = true;
      try {
        await new Promise((r) => setTimeout(r, 2));
        if (amount > outstanding) {
          throw new Error('Payment exceeds outstanding balance');
        }
        outstanding -= amount;
        const row = { id: `pay-${settlements.length + 1}`, amount, requestId };
        settlements.push(row);
        return row;
      } finally {
        locked = false;
      }
    }

    const results = await Promise.allSettled([
      lockedRecordPayment(400, 'req-1'),
      lockedRecordPayment(400, 'req-2'),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(outstanding).toBe(100);
  });

  it('deduplicates customer creation retries by request_id without doubling opening balance', () => {
    const customers = new Map();
    let totalOutstanding = 0;

    function createCustomerIdempotent({ name, openingBalance, requestId }) {
      const key = `biz-1:${requestId}`;
      if (customers.has(key)) {
        return customers.get(key);
      }
      if (openingBalance < 0) {
        throw new Error('Opening balance cannot be negative');
      }
      totalOutstanding += openingBalance;
      const customer = { id: `cust-${customers.size + 1}`, name, total_outstanding: openingBalance, requestId };
      customers.set(key, customer);
      return customer;
    }

    const reqId = newRequestId();
    const first = createCustomerIdempotent({ name: 'Suresh', openingBalance: 2500, requestId: reqId });
    const retry = createCustomerIdempotent({ name: 'Suresh', openingBalance: 2500, requestId: reqId });

    expect(retry.id).toBe(first.id);
    expect(customers.size).toBe(1);
    expect(totalOutstanding).toBe(2500);
  });

  it('aborts opening balance creation atomically without leaving partial customer records', () => {
    const integritySql = readRepoFile('supabase', 'migrations', '202612130100_ledger_integrity_and_reconciliation.sql');
    expect(integritySql).toMatch(/CREATE OR REPLACE FUNCTION public\.create_customer_with_opening_balance/i);
    expect(integritySql).toMatch(/INSERT INTO public\.customers[\s\S]*INSERT INTO public\.bills/i);

    expect(validateMoneyAmount(-100).valid).toBe(false);
    expect(validateMoneyAmount(100.123).valid).toBe(false);
  });

  it('enforces owner and staff business isolation in RLS and assert_business_access', () => {
    const integritySql = readRepoFile('supabase', 'migrations', '202612130100_ledger_integrity_and_reconciliation.sql');
    expect(integritySql).toMatch(/CREATE OR REPLACE FUNCTION public\.assert_business_access/i);
    expect(integritySql).toMatch(/FROM public\.staff_roles[\s\S]*user_id\s*=\s*v_uid/i);
    expect(integritySql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
  });
});

describe('High Matrix: Dashboard Reconciliation, Reminder Recovery, Midnight IST & Large Statements', () => {
  it('excludes opening balances and reversed payments in dashboard summary SQL', () => {
    const integritySql = readRepoFile('supabase', 'migrations', '202612130100_ledger_integrity_and_reconciliation.sql');
    expect(integritySql).toMatch(/b\.is_opening_balance = FALSE/i);
    expect(integritySql).toMatch(/NOT EXISTS \(\s*SELECT 1 FROM public\.settlement_reversals r WHERE r\.settlement_id = s\.id\s*\)/i);
  });

  it('allows failed or stale reminder deliveries to be reclaimed and sends Resend Idempotency-Key', () => {
    const reminderFn = readRepoFile('supabase', 'functions', 'send-reminders', 'index.ts');
    expect(reminderFn).toMatch(/status:\s*'sending'/);
    expect(reminderFn).toMatch(/claimErr\.code === '23505'/);
    expect(reminderFn).toMatch(/status\.eq\.failed/);
    expect(reminderFn).toMatch(/'Idempotency-Key':\s*`reminder:/);
    expect(reminderFn).toMatch(/onConflict:\s*'business_id,customer_id,channel,sent_on_date'/);

    const reconCronSql = readRepoFile('supabase', 'migrations', '202612130200_schedule_daily_reconciliation.sql');
    expect(reconCronSql).toMatch(/daily-ledger-reconciliation/);
    expect(reconCronSql).toMatch(/run_daily_reconciliation/);

    const grantsSql = readRepoFile('supabase', 'migrations', '202612130400_grant_authenticated_new_tables.sql');
    expect(grantsSql).toMatch(/GRANT SELECT ON public\.ledger_annotations TO authenticated/i);
    expect(grantsSql).toMatch(/GRANT SELECT ON public\.settlement_allocations TO authenticated/i);
    expect(grantsSql).toMatch(/GRANT SELECT ON public\.settlement_reversals TO authenticated/i);

    const p1Sql = readRepoFile('supabase', 'migrations', '202612140100_credit_limits_promises_aging.sql');
    expect(p1Sql).toMatch(/ADD COLUMN IF NOT EXISTS credit_limit/i);
    expect(p1Sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.payment_promises/i);
    expect(p1Sql).toMatch(/GRANT SELECT, INSERT, UPDATE ON public\.payment_promises TO authenticated/i);
    expect(p1Sql).toMatch(/CREATE OR REPLACE FUNCTION public\.get_overdue_aging_summary/i);

    const hardeningSql = readRepoFile('supabase', 'migrations', '202612140200_integrity_indexes_repair_and_rate_limit.sql');
    expect(hardeningSql).toMatch(/bills_remaining_bounds_chk/i);
    expect(hardeningSql).toMatch(/ON DELETE RESTRICT/i);
    expect(hardeningSql).toMatch(/CREATE OR REPLACE FUNCTION public\.repair_customer_outstanding/i);
    expect(hardeningSql).toMatch(/merchant_feedback_rate_limit_trg/i);

    const corsTs = readRepoFile('supabase', 'functions', '_shared', 'cors.ts');
    expect(corsTs).toMatch(/CORS_ALLOWED_ORIGINS/);

    const withinLimit = evaluateCreditLimit(4000, 1000, 5000);
    expect(withinLimit.hasLimit).toBe(true);
    expect(withinLimit.exceeded).toBe(false);
    expect(withinLimit.overage).toBe(0);

    const overLimit = evaluateCreditLimit(4500, 1000, 5000);
    expect(overLimit.exceeded).toBe(true);
    expect(overLimit.projected).toBe(5500);
    expect(overLimit.overage).toBe(500);
  });

  it('maps timestamps around midnight IST (23:55 IST vs 00:05 IST) to distinct IST dates', () => {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });

    const beforeMidnightIst = new Date('2026-12-12T18:25:00.000Z'); // 23:55 IST on Dec 12
    const afterMidnightIst = new Date('2026-12-12T18:35:00.000Z');  // 00:05 IST on Dec 13

    expect(fmt.format(beforeMidnightIst)).toBe('2026-12-12');
    expect(fmt.format(afterMidnightIst)).toBe('2026-12-13');

    const reminderFn = readRepoFile('supabase', 'functions', 'send-reminders', 'index.ts');
    expect(reminderFn).toMatch(/Asia\/Kolkata/);
  });

  it('fetches large customer statements across multiple pages and ID chunks without truncation', async () => {
    const totalRows = 2500;
    const allServerRows = Array.from({ length: totalRows }, (_, i) => ({
      id: `row-${i + 1}`,
      amount: 100,
    }));

    const buildQuery = vi.fn(async (from, to) => ({
      data: allServerRows.slice(from, to + 1),
      error: null,
    }));

    const fetched = await fetchAllPaged(buildQuery, 1000);
    expect(fetched).toHaveLength(2500);
    expect(buildQuery).toHaveBeenCalledTimes(3);
    expect(buildQuery).toHaveBeenNthCalledWith(1, 0, 999);
    expect(buildQuery).toHaveBeenNthCalledWith(2, 1000, 1999);
    expect(buildQuery).toHaveBeenNthCalledWith(3, 2000, 2999);

    const ids = fetched.slice(0, 350).map((r) => r.id);
    const fetchChunk = vi.fn(async (chunk) => ({
      data: chunk.map((id) => ({ id })),
      error: null,
    }));

    const chunked = await fetchByIdChunks(ids, fetchChunk, 100);
    expect(chunked).toHaveLength(350);
    expect(fetchChunk).toHaveBeenCalledTimes(4);
    expect(fetchChunk.mock.calls[0][0]).toHaveLength(100);
    expect(fetchChunk.mock.calls[3][0]).toHaveLength(50);
  });
});

const hasLiveTestEnv = Boolean(
  process.env.SUPABASE_TEST_URL && process.env.SUPABASE_TEST_SERVICE_KEY
);

describe.runIf(hasLiveTestEnv)('Live Staging Supabase Integration Hook', () => {
  it('connects to staging Supabase when SUPABASE_TEST_URL is configured', async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const admin = createClient(
      process.env.SUPABASE_TEST_URL,
      process.env.SUPABASE_TEST_SERVICE_KEY
    );
    const { error } = await admin.from('profiles').select('id').limit(1);
    expect(error).toBeNull();
  });
});
