-- ============================================================================
-- Add cheque_no column to settlements and support p_cheque_no in record_payment
-- ============================================================================

ALTER TABLE public.settlements
  ADD COLUMN IF NOT EXISTS cheque_no TEXT;

DROP FUNCTION IF EXISTS public.record_payment(uuid, numeric, text, uuid, uuid, text);

CREATE OR REPLACE FUNCTION public.record_payment(
  p_customer_id uuid,
  p_amount numeric,
  p_note text DEFAULT NULL,
  p_bill_id uuid DEFAULT NULL,
  p_request_id uuid DEFAULT NULL,
  p_payment_method text DEFAULT 'cash',
  p_cheque_no text DEFAULT NULL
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
  v_cheque_no text := CASE
    WHEN COALESCE(NULLIF(trim(p_payment_method), ''), 'cash') = 'cheque'
      THEN NULLIF(trim(COALESCE(p_cheque_no, '')), '')
    ELSE NULL
  END;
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

    INSERT INTO public.settlements (business_id, customer_id, amount_paid, note, bill_id, request_id, payment_method, cheque_no)
    VALUES (
      v_customer.business_id,
      p_customer_id,
      p_amount,
      NULLIF(trim(COALESCE(p_note, '')), '') || CASE WHEN v_bill.bill_no IS NOT NULL THEN ' (Ref: ' || v_bill.bill_no || ')' ELSE '' END,
      p_bill_id,
      p_request_id,
      v_method,
      v_cheque_no
    )
    RETURNING * INTO v_settlement;

    INSERT INTO public.settlement_allocations (business_id, settlement_id, bill_id, allocated_amount)
    VALUES (v_customer.business_id, v_settlement.id, v_bill.id, p_amount);
    v_allocated_sum := p_amount;
  ELSE
    INSERT INTO public.settlements (business_id, customer_id, amount_paid, note, bill_id, request_id, payment_method, cheque_no)
    VALUES (
      v_customer.business_id,
      p_customer_id,
      p_amount,
      NULLIF(trim(COALESCE(p_note, '')), ''),
      NULL,
      p_request_id,
      v_method,
      v_cheque_no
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

REVOKE ALL ON FUNCTION public.record_payment(uuid, numeric, text, uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_payment(uuid, numeric, text, uuid, uuid, text, text) TO authenticated;
