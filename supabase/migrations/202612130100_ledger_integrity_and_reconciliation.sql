-- ============================================================================
-- Ledger Integrity, Idempotency, Allocations, Reversals, Reconciliation,
-- Grouped Reminder Logs & Merchant Feedback
-- ============================================================================

-- 1) Idempotency & metadata columns
ALTER TABLE public.bills
  ADD COLUMN IF NOT EXISTS request_id UUID,
  ADD COLUMN IF NOT EXISTS is_opening_balance BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS bills_business_request_id_uq
  ON public.bills (business_id, request_id)
  WHERE request_id IS NOT NULL;

ALTER TABLE public.settlements
  ADD COLUMN IF NOT EXISTS request_id UUID,
  ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'cash'
    CHECK (payment_method IN ('cash', 'upi', 'bank', 'cheque', 'other'));

CREATE UNIQUE INDEX IF NOT EXISTS settlements_business_request_id_uq
  ON public.settlements (business_id, request_id)
  WHERE request_id IS NOT NULL;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS request_id UUID,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reminder_opt_out BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS reminder_paused_until DATE,
  ADD COLUMN IF NOT EXISTS reminder_language TEXT NOT NULL DEFAULT 'en'
    CHECK (reminder_language IN ('en', 'te', 'hi', 'ta'));

CREATE UNIQUE INDEX IF NOT EXISTS customers_business_request_id_uq
  ON public.customers (business_id, request_id)
  WHERE request_id IS NOT NULL;

-- 2) Per-bill allocation history
CREATE TABLE IF NOT EXISTS public.settlement_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  settlement_id UUID NOT NULL REFERENCES public.settlements(id) ON DELETE CASCADE,
  bill_id UUID NOT NULL REFERENCES public.bills(id) ON DELETE CASCADE,
  allocated_amount NUMERIC(12,2) NOT NULL CHECK (allocated_amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS settlement_allocations_settlement_idx
  ON public.settlement_allocations (settlement_id);
CREATE INDEX IF NOT EXISTS settlement_allocations_bill_idx
  ON public.settlement_allocations (bill_id);

ALTER TABLE public.settlement_allocations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owners_staff_select_settlement_allocations" ON public.settlement_allocations;
CREATE POLICY "owners_staff_select_settlement_allocations" ON public.settlement_allocations
  FOR SELECT USING (
    business_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.staff_roles sr
      WHERE sr.user_id = auth.uid() AND sr.business_id = settlement_allocations.business_id
    )
  );

-- 3) Append-only linked reversals
CREATE TABLE IF NOT EXISTS public.settlement_reversals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  settlement_id UUID NOT NULL UNIQUE REFERENCES public.settlements(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) > 0),
  reversed_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS settlement_reversals_business_idx
  ON public.settlement_reversals (business_id, created_at DESC);

ALTER TABLE public.settlement_reversals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owners_staff_select_settlement_reversals" ON public.settlement_reversals;
CREATE POLICY "owners_staff_select_settlement_reversals" ON public.settlement_reversals
  FOR SELECT USING (
    business_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.staff_roles sr
      WHERE sr.user_id = auth.uid() AND sr.business_id = settlement_reversals.business_id
    )
  );

-- 4) Append-only annotations
CREATE TABLE IF NOT EXISTS public.ledger_annotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('bill', 'settlement')),
  entity_id UUID NOT NULL,
  note TEXT NOT NULL CHECK (char_length(trim(note)) > 0),
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ledger_annotations_entity_idx
  ON public.ledger_annotations (entity_type, entity_id, created_at DESC);

ALTER TABLE public.ledger_annotations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owners_staff_select_ledger_annotations" ON public.ledger_annotations;
CREATE POLICY "owners_staff_select_ledger_annotations" ON public.ledger_annotations
  FOR SELECT USING (
    business_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.staff_roles sr
      WHERE sr.user_id = auth.uid() AND sr.business_id = ledger_annotations.business_id
    )
  );

-- 5) Financial reconciliation alerts, reminder logs & merchant feedback
CREATE TABLE IF NOT EXISTS public.ledger_reconciliation_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  recorded_outstanding NUMERIC(12,2) NOT NULL,
  bills_remaining_sum NUMERIC(12,2) NOT NULL,
  discrepancy NUMERIC(12,2) NOT NULL,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

ALTER TABLE public.ledger_reconciliation_alerts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owners_select_reconciliation_alerts" ON public.ledger_reconciliation_alerts;
CREATE POLICY "owners_select_reconciliation_alerts" ON public.ledger_reconciliation_alerts
  FOR SELECT USING (business_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.reminder_delivery_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  channel TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'whatsapp')),
  bill_ids UUID[] NOT NULL DEFAULT '{}',
  total_amount NUMERIC(12,2) NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed', 'skipped')),
  sent_on_date DATE NOT NULL DEFAULT CURRENT_DATE,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, customer_id, channel, sent_on_date)
);

ALTER TABLE public.reminder_delivery_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owners_staff_select_reminder_logs" ON public.reminder_delivery_logs;
CREATE POLICY "owners_staff_select_reminder_logs" ON public.reminder_delivery_logs
  FOR SELECT USING (
    business_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.staff_roles sr
      WHERE sr.user_id = auth.uid() AND sr.business_id = reminder_delivery_logs.business_id
    )
  );

CREATE TABLE IF NOT EXISTS public.merchant_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  category TEXT NOT NULL DEFAULT 'issue' CHECK (category IN ('issue', 'feature', 'other')),
  message TEXT NOT NULL CHECK (char_length(trim(message)) > 0),
  page_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.merchant_feedback ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "users_insert_own_feedback" ON public.merchant_feedback;
CREATE POLICY "users_insert_own_feedback" ON public.merchant_feedback
  FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "users_select_own_feedback" ON public.merchant_feedback;
CREATE POLICY "users_select_own_feedback" ON public.merchant_feedback
  FOR SELECT USING (auth.uid() = user_id);

-- 6) Lock down direct financial writes
DROP POLICY IF EXISTS "owners_staff_insert_bills" ON public.bills;
DROP POLICY IF EXISTS "owners_staff_update_bills" ON public.bills;
DROP POLICY IF EXISTS "owners_delete_bills" ON public.bills;
DROP POLICY IF EXISTS "owners_staff_insert_settlements" ON public.settlements;
DROP POLICY IF EXISTS "owners_staff_update_settlements" ON public.settlements;
DROP POLICY IF EXISTS "owners_delete_settlements" ON public.settlements;
DROP POLICY IF EXISTS "owners_delete_customers" ON public.customers;

CREATE OR REPLACE FUNCTION public.guard_customer_financial_columns()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('app.ledger_rpc', true) IS DISTINCT FROM 'true' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.total_outstanding IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'Direct non-zero total_outstanding on insert is not allowed; use create_bill';
      END IF;
      NEW.archived_at := NULL;
      NEW.archived_by := NULL;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.total_outstanding IS DISTINCT FROM OLD.total_outstanding THEN
        RAISE EXCEPTION 'Direct modification of total_outstanding is not allowed';
      END IF;
      IF NEW.business_id IS DISTINCT FROM OLD.business_id THEN
        RAISE EXCEPTION 'Cannot reassign customer business_id';
      END IF;
      IF NEW.archived_at IS DISTINCT FROM OLD.archived_at OR NEW.archived_by IS DISTINCT FROM OLD.archived_by THEN
        RAISE EXCEPTION 'Use archive_customer RPC to archive or restore a customer';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_customer_financial_columns ON public.customers;
CREATE TRIGGER trg_guard_customer_financial_columns
  BEFORE INSERT OR UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.guard_customer_financial_columns();

CREATE OR REPLACE FUNCTION public.assert_business_access(p_business_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_business_id <> v_uid AND NOT EXISTS (
    SELECT 1 FROM public.staff_roles sr
    WHERE sr.user_id = v_uid AND sr.business_id = p_business_id
  ) THEN
    RAISE EXCEPTION 'Forbidden';
  END IF;
END;
$$;

-- 7) Drop legacy SECURITY INVOKER overloads and upgrade create_bill to SECURITY DEFINER
DROP FUNCTION IF EXISTS public.create_bill(uuid, numeric, date, text, text);

CREATE OR REPLACE FUNCTION public.create_bill(
  p_customer_id uuid,
  p_amount numeric,
  p_due_date date,
  p_note text DEFAULT NULL,
  p_bill_no text DEFAULT NULL,
  p_request_id uuid DEFAULT NULL,
  p_is_opening_balance boolean DEFAULT FALSE
)
RETURNS public.bills
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_customer public.customers%ROWTYPE;
  v_bill public.bills%ROWTYPE;
  v_bill_no text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be positive';
  END IF;
  IF round(p_amount, 2) <> p_amount THEN
    RAISE EXCEPTION 'Amount cannot have more than 2 decimal places';
  END IF;
  IF p_due_date IS NULL THEN
    RAISE EXCEPTION 'Due date is required';
  END IF;

  SELECT * INTO v_customer
  FROM public.customers
  WHERE id = p_customer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer not found';
  END IF;

  PERFORM public.assert_business_access(v_customer.business_id);

  IF v_customer.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot add a bill to an archived customer';
  END IF;

  IF p_request_id IS NOT NULL THEN
    SELECT * INTO v_bill
    FROM public.bills
    WHERE business_id = v_customer.business_id AND request_id = p_request_id;
    IF FOUND THEN
      RETURN v_bill;
    END IF;
  END IF;

  v_bill_no := COALESCE(
    NULLIF(trim(p_bill_no), ''),
    CASE WHEN p_is_opening_balance THEN 'OPEN-' ELSE 'INV-' END || right(replace(gen_random_uuid()::text, '-', ''), 6)
  );

  PERFORM set_config('app.ledger_rpc', 'true', true);

  INSERT INTO public.bills (
    business_id, customer_id, amount, remaining_amount, due_date, note, status, bill_no, request_id, is_opening_balance
  ) VALUES (
    v_customer.business_id, p_customer_id, p_amount, p_amount, p_due_date, NULLIF(trim(COALESCE(p_note, '')), ''), 'pending', v_bill_no, p_request_id, COALESCE(p_is_opening_balance, FALSE)
  )
  RETURNING * INTO v_bill;

  UPDATE public.customers
  SET total_outstanding = total_outstanding + p_amount
  WHERE id = p_customer_id;

  RETURN v_bill;
END;
$$;

REVOKE ALL ON FUNCTION public.create_bill(uuid, numeric, date, text, text, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_bill(uuid, numeric, date, text, text, uuid, boolean) TO authenticated;

-- 8) Drop legacy SECURITY INVOKER overload and upgrade record_payment to SECURITY DEFINER
DROP FUNCTION IF EXISTS public.record_payment(uuid, numeric, text, uuid);

CREATE OR REPLACE FUNCTION public.record_payment(
  p_customer_id uuid,
  p_amount numeric,
  p_note text DEFAULT NULL,
  p_bill_id uuid DEFAULT NULL,
  p_request_id uuid DEFAULT NULL,
  p_payment_method text DEFAULT 'cash'
)
RETURNS public.settlements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_customer public.customers%ROWTYPE;
  v_settlement public.settlements%ROWTYPE;
  v_remaining numeric;
  v_apply numeric;
  v_bill public.bills%ROWTYPE;
  v_left numeric;
  v_allocated_sum numeric := 0;
  v_method text := COALESCE(NULLIF(trim(p_payment_method), ''), 'cash');
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be positive';
  END IF;
  IF round(p_amount, 2) <> p_amount THEN
    RAISE EXCEPTION 'Amount cannot have more than 2 decimal places';
  END IF;
  IF v_method NOT IN ('cash', 'upi', 'bank', 'cheque', 'other') THEN
    RAISE EXCEPTION 'Invalid payment method';
  END IF;

  SELECT * INTO v_customer
  FROM public.customers
  WHERE id = p_customer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer not found';
  END IF;

  PERFORM public.assert_business_access(v_customer.business_id);

  IF v_customer.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot record a payment for an archived customer';
  END IF;

  IF p_request_id IS NOT NULL THEN
    SELECT * INTO v_settlement
    FROM public.settlements
    WHERE business_id = v_customer.business_id AND request_id = p_request_id;
    IF FOUND THEN
      RETURN v_settlement;
    END IF;
  END IF;

  IF p_amount > v_customer.total_outstanding THEN
    RAISE EXCEPTION 'Payment exceeds outstanding balance';
  END IF;

  PERFORM set_config('app.ledger_rpc', 'true', true);

  IF p_bill_id IS NOT NULL THEN
    SELECT * INTO v_bill
    FROM public.bills
    WHERE id = p_bill_id AND customer_id = p_customer_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Bill not found';
    END IF;
    IF p_amount > v_bill.remaining_amount THEN
      RAISE EXCEPTION 'Payment exceeds bill remaining amount';
    END IF;

    v_remaining := v_bill.remaining_amount - p_amount;
    UPDATE public.bills
    SET remaining_amount = v_remaining,
        status = public.bill_status_from_remaining(v_bill.amount, v_remaining)
    WHERE id = v_bill.id;

    INSERT INTO public.settlements (business_id, customer_id, amount_paid, note, bill_id, request_id, payment_method)
    VALUES (
      v_customer.business_id,
      p_customer_id,
      p_amount,
      NULLIF(trim(COALESCE(p_note, '')), '') || CASE WHEN v_bill.bill_no IS NOT NULL THEN ' (Ref: ' || v_bill.bill_no || ')' ELSE '' END,
      p_bill_id,
      p_request_id,
      v_method
    )
    RETURNING * INTO v_settlement;

    INSERT INTO public.settlement_allocations (business_id, settlement_id, bill_id, allocated_amount)
    VALUES (v_customer.business_id, v_settlement.id, v_bill.id, p_amount);
    v_allocated_sum := p_amount;
  ELSE
    INSERT INTO public.settlements (business_id, customer_id, amount_paid, note, bill_id, request_id, payment_method)
    VALUES (
      v_customer.business_id,
      p_customer_id,
      p_amount,
      NULLIF(trim(COALESCE(p_note, '')), ''),
      NULL,
      p_request_id,
      v_method
    )
    RETURNING * INTO v_settlement;

    v_left := p_amount;
    FOR v_bill IN
      SELECT * FROM public.bills
      WHERE customer_id = p_customer_id
        AND remaining_amount > 0
        AND status IN ('pending', 'partial')
      ORDER BY due_date ASC NULLS LAST, created_at ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_left <= 0;
      v_apply := LEAST(v_left, v_bill.remaining_amount);
      v_remaining := v_bill.remaining_amount - v_apply;

      UPDATE public.bills
      SET remaining_amount = v_remaining,
          status = public.bill_status_from_remaining(v_bill.amount, v_remaining)
      WHERE id = v_bill.id;

      INSERT INTO public.settlement_allocations (business_id, settlement_id, bill_id, allocated_amount)
      VALUES (v_customer.business_id, v_settlement.id, v_bill.id, v_apply);

      v_allocated_sum := v_allocated_sum + v_apply;
      v_left := v_left - v_apply;
    END LOOP;

    IF v_left > 0 OR v_allocated_sum <> p_amount THEN
      RAISE EXCEPTION 'Could not fully allocate payment to open bills';
    END IF;
  END IF;

  UPDATE public.customers
  SET total_outstanding = total_outstanding - p_amount
  WHERE id = p_customer_id;

  RETURN v_settlement;
END;
$$;

REVOKE ALL ON FUNCTION public.record_payment(uuid, numeric, text, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_payment(uuid, numeric, text, uuid, uuid, text) TO authenticated;

-- 9) Linked payment reversal, annotations, soft-archive, dashboard summary & reconciliation
CREATE OR REPLACE FUNCTION public.reverse_payment(
  p_settlement_id uuid,
  p_reason text
)
RETURNS public.settlement_reversals
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_settlement public.settlements%ROWTYPE;
  v_reversal public.settlement_reversals%ROWTYPE;
  v_alloc RECORD;
  v_bill public.bills%ROWTYPE;
  v_new_remaining numeric;
  v_alloc_count int := 0;
  v_restored_sum numeric := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_reason IS NULL OR char_length(trim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'Reversal reason is required';
  END IF;

  SELECT * INTO v_settlement
  FROM public.settlements
  WHERE id = p_settlement_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found';
  END IF;

  PERFORM public.assert_business_access(v_settlement.business_id);
  PERFORM 1 FROM public.customers WHERE id = v_settlement.customer_id FOR UPDATE;

  IF EXISTS (SELECT 1 FROM public.settlement_reversals WHERE settlement_id = p_settlement_id) THEN
    RAISE EXCEPTION 'Payment is already reversed';
  END IF;

  PERFORM set_config('app.ledger_rpc', 'true', true);

  FOR v_alloc IN
    SELECT bill_id, allocated_amount
    FROM public.settlement_allocations
    WHERE settlement_id = p_settlement_id
  LOOP
    v_alloc_count := v_alloc_count + 1;
    SELECT * INTO v_bill FROM public.bills WHERE id = v_alloc.bill_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Allocated bill % not found; manual review required', v_alloc.bill_id;
    END IF;
    v_new_remaining := LEAST(v_bill.amount, v_bill.remaining_amount + v_alloc.allocated_amount);
    IF (v_new_remaining - v_bill.remaining_amount) <> v_alloc.allocated_amount THEN
      RAISE EXCEPTION 'Bill % restoration mismatch; manual review required', v_bill.id;
    END IF;
    UPDATE public.bills
    SET remaining_amount = v_new_remaining,
        status = public.bill_status_from_remaining(v_bill.amount, v_new_remaining)
    WHERE id = v_bill.id;
    v_restored_sum := v_restored_sum + v_alloc.allocated_amount;
  END LOOP;

  IF v_alloc_count = 0 AND v_settlement.bill_id IS NOT NULL THEN
    SELECT * INTO v_bill FROM public.bills WHERE id = v_settlement.bill_id FOR UPDATE;
    IF FOUND THEN
      v_new_remaining := LEAST(v_bill.amount, v_bill.remaining_amount + v_settlement.amount_paid);
      IF (v_new_remaining - v_bill.remaining_amount) <> v_settlement.amount_paid THEN
        RAISE EXCEPTION 'Linked bill restoration mismatch; manual review required';
      END IF;
      UPDATE public.bills
      SET remaining_amount = v_new_remaining,
          status = public.bill_status_from_remaining(v_bill.amount, v_new_remaining)
      WHERE id = v_bill.id;
      v_restored_sum := v_settlement.amount_paid;
    END IF;
  END IF;

  IF v_restored_sum <> v_settlement.amount_paid THEN
    RAISE EXCEPTION 'Cannot reverse legacy payment without complete bill allocations; manual review required';
  END IF;

  INSERT INTO public.settlement_reversals (business_id, settlement_id, reason, reversed_by)
  VALUES (v_settlement.business_id, p_settlement_id, trim(p_reason), v_uid)
  RETURNING * INTO v_reversal;

  UPDATE public.customers
  SET total_outstanding = total_outstanding + v_settlement.amount_paid
  WHERE id = v_settlement.customer_id;

  RETURN v_reversal;
END;
$$;

REVOKE ALL ON FUNCTION public.reverse_payment(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reverse_payment(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.add_ledger_annotation(
  p_entity_type text,
  p_entity_id uuid,
  p_note text
)
RETURNS public.ledger_annotations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_business_id uuid;
  v_row public.ledger_annotations%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_entity_type NOT IN ('bill', 'settlement') THEN
    RAISE EXCEPTION 'Invalid entity type';
  END IF;
  IF p_note IS NULL OR char_length(trim(p_note)) = 0 THEN
    RAISE EXCEPTION 'Note cannot be empty';
  END IF;

  IF p_entity_type = 'bill' THEN
    SELECT business_id INTO v_business_id FROM public.bills WHERE id = p_entity_id;
  ELSE
    SELECT business_id INTO v_business_id FROM public.settlements WHERE id = p_entity_id;
  END IF;

  IF v_business_id IS NULL THEN
    RAISE EXCEPTION 'Ledger entry not found';
  END IF;

  PERFORM public.assert_business_access(v_business_id);

  INSERT INTO public.ledger_annotations (business_id, entity_type, entity_id, note, created_by)
  VALUES (v_business_id, p_entity_type, p_entity_id, trim(p_note), v_uid)
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.add_ledger_annotation(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.add_ledger_annotation(text, uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.archive_customer(p_customer_id uuid)
RETURNS public.customers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_customer public.customers%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_customer FROM public.customers WHERE id = p_customer_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer not found';
  END IF;

  PERFORM public.assert_business_access(v_customer.business_id);

  IF v_customer.total_outstanding > 0 THEN
    RAISE EXCEPTION 'Cannot archive a customer with an unpaid balance';
  END IF;

  PERFORM set_config('app.ledger_rpc', 'true', true);

  UPDATE public.customers
  SET archived_at = NOW(),
      archived_by = v_uid
  WHERE id = p_customer_id
  RETURNING * INTO v_customer;

  RETURN v_customer;
END;
$$;

REVOKE ALL ON FUNCTION public.archive_customer(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.archive_customer(uuid) TO authenticated;

-- Atomic customer creation + optional opening balance bill
CREATE OR REPLACE FUNCTION public.create_customer_with_opening_balance(
  p_name text,
  p_phone text DEFAULT NULL,
  p_email text DEFAULT NULL,
  p_firm_name text DEFAULT NULL,
  p_address text DEFAULT NULL,
  p_gst_details text DEFAULT NULL,
  p_opening_balance numeric DEFAULT 0,
  p_request_id uuid DEFAULT NULL
)
RETURNS public.customers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_business_id uuid;
  v_customer public.customers%ROWTYPE;
  v_opening numeric := COALESCE(p_opening_balance, 0);
  v_today date := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_name IS NULL OR char_length(trim(p_name)) = 0 THEN
    RAISE EXCEPTION 'Customer name is required';
  END IF;
  IF v_opening < 0 OR round(v_opening, 2) <> v_opening THEN
    RAISE EXCEPTION 'Invalid opening balance amount';
  END IF;

  SELECT COALESCE(
    (SELECT sr.business_id FROM public.staff_roles sr WHERE sr.user_id = v_uid LIMIT 1),
    v_uid
  ) INTO v_business_id;

  IF p_request_id IS NOT NULL THEN
    SELECT * INTO v_customer
    FROM public.customers
    WHERE business_id = v_business_id AND request_id = p_request_id;
    IF FOUND THEN
      RETURN v_customer;
    END IF;
  END IF;

  PERFORM set_config('app.ledger_rpc', 'true', true);

  INSERT INTO public.customers (
    business_id, name, phone, email, firm_name, address, gst_details, total_outstanding, request_id
  ) VALUES (
    v_business_id,
    trim(p_name),
    NULLIF(trim(COALESCE(p_phone, '')), ''),
    NULLIF(trim(COALESCE(p_email, '')), ''),
    NULLIF(trim(COALESCE(p_firm_name, '')), ''),
    NULLIF(trim(COALESCE(p_address, '')), ''),
    NULLIF(upper(trim(COALESCE(p_gst_details, ''))), ''),
    v_opening,
    p_request_id
  )
  RETURNING * INTO v_customer;

  IF v_opening > 0 THEN
    INSERT INTO public.bills (
      business_id, customer_id, amount, remaining_amount, due_date, note, status, bill_no, request_id, is_opening_balance
    ) VALUES (
      v_business_id,
      v_customer.id,
      v_opening,
      v_opening,
      v_today,
      'Opening Balance',
      'pending',
      'OPEN-' || right(replace(gen_random_uuid()::text, '-', ''), 6),
      p_request_id,
      TRUE
    );
  END IF;

  RETURN v_customer;
END;
$$;

REVOKE ALL ON FUNCTION public.create_customer_with_opening_balance(text, text, text, text, text, text, numeric, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_customer_with_opening_balance(text, text, text, text, text, text, numeric, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_dashboard_summary(p_tz text DEFAULT 'Asia/Kolkata')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_business_id uuid;
  v_month_start timestamptz;
  v_today_start timestamptz;
  v_today date;
  v_total_outstanding numeric(12,2);
  v_customer_count int;
  v_month_udhar numeric(12,2);
  v_month_received numeric(12,2);
  v_today_udhar numeric(12,2);
  v_today_received numeric(12,2);
  v_today_cash numeric(12,2);
  v_today_upi numeric(12,2);
  v_today_other numeric(12,2);
  v_overdue_total numeric(12,2);
  v_overdue_count int;
  v_recent jsonb;
  v_chart jsonb;
  v_chart_start timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT COALESCE(
    (SELECT sr.business_id FROM public.staff_roles sr WHERE sr.user_id = v_uid LIMIT 1),
    v_uid
  ) INTO v_business_id;

  v_month_start := date_trunc('month', NOW() AT TIME ZONE p_tz) AT TIME ZONE p_tz;
  v_today_start := date_trunc('day', NOW() AT TIME ZONE p_tz) AT TIME ZONE p_tz;
  v_chart_start := ((NOW() AT TIME ZONE p_tz)::date - 29)::timestamp AT TIME ZONE p_tz;
  v_today := (NOW() AT TIME ZONE p_tz)::date;

  SELECT COALESCE(SUM(total_outstanding), 0), COUNT(*)
  INTO v_total_outstanding, v_customer_count
  FROM public.customers
  WHERE business_id = v_business_id AND archived_at IS NULL;

  SELECT COALESCE(SUM(amount), 0)
  INTO v_month_udhar
  FROM public.bills
  WHERE business_id = v_business_id
    AND is_opening_balance = FALSE
    AND created_at >= v_month_start;

  SELECT COALESCE(SUM(s.amount_paid), 0)
  INTO v_month_received
  FROM public.settlements s
  WHERE s.business_id = v_business_id
    AND s.created_at >= v_month_start
    AND NOT EXISTS (SELECT 1 FROM public.settlement_reversals r WHERE r.settlement_id = s.id);

  SELECT COALESCE(SUM(amount), 0)
  INTO v_today_udhar
  FROM public.bills
  WHERE business_id = v_business_id
    AND is_opening_balance = FALSE
    AND created_at >= v_today_start;

  SELECT
    COALESCE(SUM(s.amount_paid), 0),
    COALESCE(SUM(s.amount_paid) FILTER (WHERE s.payment_method = 'cash'), 0),
    COALESCE(SUM(s.amount_paid) FILTER (WHERE s.payment_method = 'upi'), 0),
    COALESCE(SUM(s.amount_paid) FILTER (WHERE s.payment_method NOT IN ('cash', 'upi')), 0)
  INTO v_today_received, v_today_cash, v_today_upi, v_today_other
  FROM public.settlements s
  WHERE s.business_id = v_business_id
    AND s.created_at >= v_today_start
    AND NOT EXISTS (SELECT 1 FROM public.settlement_reversals r WHERE r.settlement_id = s.id);

  SELECT COALESCE(SUM(remaining_amount), 0), COUNT(*)
  INTO v_overdue_total, v_overdue_count
  FROM public.bills
  WHERE business_id = v_business_id
    AND remaining_amount > 0
    AND status IN ('pending', 'partial')
    AND due_date < v_today;

  SELECT COALESCE(jsonb_agg(item ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_recent
  FROM (
    SELECT * FROM (
      (
        SELECT
          'bill-' || b.id::text AS id,
          'bill'::text AS type,
          b.amount,
          b.status,
          b.created_at,
          jsonb_build_object('id', c.id, 'name', c.name) AS customers
        FROM public.bills b
        JOIN public.customers c ON c.id = b.customer_id
        WHERE b.business_id = v_business_id
        ORDER BY b.created_at DESC
        LIMIT 6
      )
      UNION ALL
      (
        SELECT
          'sett-' || s.id::text AS id,
          'payment'::text AS type,
          s.amount_paid AS amount,
          CASE WHEN r.id IS NOT NULL THEN 'reversed' ELSE 'paid' END AS status,
          s.created_at,
          jsonb_build_object('id', c.id, 'name', c.name) AS customers
        FROM public.settlements s
        JOIN public.customers c ON c.id = s.customer_id
        LEFT JOIN public.settlement_reversals r ON r.settlement_id = s.id
        WHERE s.business_id = v_business_id
        ORDER BY s.created_at DESC
        LIMIT 6
      )
    ) merged
    ORDER BY created_at DESC
    LIMIT 6
  ) item;

  SELECT COALESCE(jsonb_agg(day_row ORDER BY "isoKey" ASC), '[]'::jsonb)
  INTO v_chart
  FROM (
    SELECT
      to_char(day_key, 'YYYY-MM-DD') AS "isoKey",
      COALESCE(SUM(given), 0)::numeric(12,2) AS given,
      COALESCE(SUM(received), 0)::numeric(12,2) AS received
    FROM (
      SELECT (b.created_at AT TIME ZONE p_tz)::date AS day_key, b.amount AS given, 0::numeric AS received
      FROM public.bills b
      WHERE b.business_id = v_business_id
        AND b.is_opening_balance = FALSE
        AND b.created_at >= v_chart_start
      UNION ALL
      SELECT (s.created_at AT TIME ZONE p_tz)::date AS day_key, 0::numeric AS given, s.amount_paid AS received
      FROM public.settlements s
      WHERE s.business_id = v_business_id
        AND s.created_at >= v_chart_start
        AND NOT EXISTS (SELECT 1 FROM public.settlement_reversals r WHERE r.settlement_id = s.id)
    ) raw_days
    GROUP BY day_key
  ) day_row;

  RETURN jsonb_build_object(
    'total_outstanding', v_total_outstanding,
    'customer_count', v_customer_count,
    'month_udhar', v_month_udhar,
    'month_received', v_month_received,
    'today_udhar', v_today_udhar,
    'today_received', v_today_received,
    'today_cash', v_today_cash,
    'today_upi', v_today_upi,
    'today_other', v_today_other,
    'overdue_total', v_overdue_total,
    'overdue_count', v_overdue_count,
    'recent_entries', v_recent,
    'chart_series', v_chart
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_dashboard_summary(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_dashboard_summary(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.reconcile_business_ledger(p_business_id uuid DEFAULT NULL)
RETURNS TABLE (
  customer_id uuid,
  customer_name text,
  recorded_outstanding numeric,
  bills_remaining_sum numeric,
  discrepancy numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target uuid := COALESCE(p_business_id, auth.uid());
BEGIN
  IF auth.uid() IS NOT NULL THEN
    PERFORM public.assert_business_access(v_target);
  END IF;

  RETURN QUERY
  SELECT
    c.id AS customer_id,
    c.name AS customer_name,
    c.total_outstanding AS recorded_outstanding,
    COALESCE(SUM(b.remaining_amount), 0)::numeric(12,2) AS bills_remaining_sum,
    (c.total_outstanding - COALESCE(SUM(b.remaining_amount), 0))::numeric(12,2) AS discrepancy
  FROM public.customers c
  LEFT JOIN public.bills b ON b.customer_id = c.id
  WHERE c.business_id = v_target
  GROUP BY c.id, c.name, c.total_outstanding
  HAVING c.total_outstanding <> COALESCE(SUM(b.remaining_amount), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_business_ledger(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reconcile_business_ledger(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.run_daily_reconciliation()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inserted int := 0;
BEGIN
  INSERT INTO public.ledger_reconciliation_alerts (
    business_id, customer_id, recorded_outstanding, bills_remaining_sum, discrepancy
  )
  SELECT
    c.business_id,
    c.id,
    c.total_outstanding,
    COALESCE(SUM(b.remaining_amount), 0)::numeric(12,2),
    (c.total_outstanding - COALESCE(SUM(b.remaining_amount), 0))::numeric(12,2)
  FROM public.customers c
  LEFT JOIN public.bills b ON b.customer_id = c.id
  GROUP BY c.business_id, c.id, c.total_outstanding
  HAVING c.total_outstanding <> COALESCE(SUM(b.remaining_amount), 0);

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.run_daily_reconciliation() FROM PUBLIC;
