-- ============================================================================
-- Data Integrity, Composite Indexes, Ledger Repair RPC & Feedback Rate Limit
-- ============================================================================

-- 1) Composite indexes for reminder cron and dashboard/statement queries
CREATE INDEX IF NOT EXISTS bills_business_status_due_idx
  ON public.bills (business_id, status, due_date);

CREATE INDEX IF NOT EXISTS settlements_business_created_idx
  ON public.settlements (business_id, created_at DESC);

-- 2) Enforce remaining_amount bounds on bills (0 <= remaining_amount <= amount)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'bills_remaining_bounds_chk'
      AND conrelid = 'public.bills'::regclass
  ) THEN
    ALTER TABLE public.bills
      ADD CONSTRAINT bills_remaining_bounds_chk
      CHECK (remaining_amount >= 0 AND remaining_amount <= amount) NOT VALID;
    ALTER TABLE public.bills
      VALIDATE CONSTRAINT bills_remaining_bounds_chk;
  END IF;
END $$;

-- 3) Prevent deleting bills that have recorded payment allocations
ALTER TABLE public.settlement_allocations
  DROP CONSTRAINT IF EXISTS settlement_allocations_bill_id_fkey;

ALTER TABLE public.settlement_allocations
  ADD CONSTRAINT settlement_allocations_bill_id_fkey
  FOREIGN KEY (bill_id) REFERENCES public.bills(id) ON DELETE RESTRICT;

-- 4) Safe, audited RPC to recompute a customer's outstanding balance from bills
CREATE OR REPLACE FUNCTION public.repair_customer_outstanding(p_customer_id uuid)
RETURNS public.customers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_customer public.customers%ROWTYPE;
  v_bills_sum numeric(12,2);
BEGIN
  SELECT * INTO v_customer
  FROM public.customers
  WHERE id = p_customer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer not found';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    PERFORM public.assert_business_access(v_customer.business_id);
  END IF;

  SELECT COALESCE(SUM(remaining_amount), 0)::numeric(12,2)
  INTO v_bills_sum
  FROM public.bills
  WHERE customer_id = p_customer_id;

  PERFORM set_config('app.ledger_rpc', 'true', true);

  UPDATE public.customers
  SET total_outstanding = v_bills_sum
  WHERE id = p_customer_id
  RETURNING * INTO v_customer;

  UPDATE public.ledger_reconciliation_alerts
  SET resolved_at = NOW()
  WHERE customer_id = p_customer_id
    AND resolved_at IS NULL;

  RETURN v_customer;
END;
$$;

REVOKE ALL ON FUNCTION public.repair_customer_outstanding(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.repair_customer_outstanding(uuid) TO authenticated;

-- 5) Rate limit merchant_feedback inserts (5 submissions per user per 24 hours)
CREATE OR REPLACE FUNCTION public.enforce_merchant_feedback_rate_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.check_rate_limit('feedback:' || NEW.user_id::text, 86400, 5) THEN
    RAISE EXCEPTION 'Feedback rate limit exceeded. Please try again tomorrow.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS merchant_feedback_rate_limit_trg ON public.merchant_feedback;
CREATE TRIGGER merchant_feedback_rate_limit_trg
  BEFORE INSERT ON public.merchant_feedback
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_merchant_feedback_rate_limit();
