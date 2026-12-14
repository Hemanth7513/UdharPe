-- ============================================================================
-- P1 Merchant Features:
--   1. Per-customer credit limits (`customers.credit_limit`)
--   2. Payment promises (`public.payment_promises`) with RLS + grants
--   3. Overdue aging summary RPC (`get_overdue_aging_summary`)
-- ============================================================================

-- 1) Optional per-customer credit limit
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS credit_limit NUMERIC(12,2)
  CHECK (credit_limit IS NULL OR credit_limit >= 0);

-- 2) Payment promises tracking
CREATE TABLE IF NOT EXISTS public.payment_promises (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  promised_amount NUMERIC(12,2) NOT NULL CHECK (promised_amount > 0),
  promised_date DATE NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'fulfilled', 'missed', 'cancelled')),
  created_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS payment_promises_business_date_idx
  ON public.payment_promises (business_id, status, promised_date);

CREATE INDEX IF NOT EXISTS payment_promises_customer_idx
  ON public.payment_promises (customer_id, created_at DESC);

ALTER TABLE public.payment_promises ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owners_staff_select_payment_promises" ON public.payment_promises;
CREATE POLICY "owners_staff_select_payment_promises" ON public.payment_promises
  FOR SELECT USING (
    business_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.staff_roles sr
      WHERE sr.user_id = auth.uid() AND sr.business_id = payment_promises.business_id
    )
  );

DROP POLICY IF EXISTS "owners_staff_insert_payment_promises" ON public.payment_promises;
CREATE POLICY "owners_staff_insert_payment_promises" ON public.payment_promises
  FOR INSERT WITH CHECK (
    (
      business_id = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.staff_roles sr
        WHERE sr.user_id = auth.uid() AND sr.business_id = payment_promises.business_id
      )
    )
    AND created_by = auth.uid()
  );

DROP POLICY IF EXISTS "owners_staff_update_payment_promises" ON public.payment_promises;
CREATE POLICY "owners_staff_update_payment_promises" ON public.payment_promises
  FOR UPDATE USING (
    business_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.staff_roles sr
      WHERE sr.user_id = auth.uid() AND sr.business_id = payment_promises.business_id
    )
  )
  WITH CHECK (
    business_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.staff_roles sr
      WHERE sr.user_id = auth.uid() AND sr.business_id = payment_promises.business_id
    )
  );

GRANT SELECT, INSERT, UPDATE ON public.payment_promises TO authenticated;

-- 3) Overdue aging buckets (1-7, 8-15, 16-30, 31-60, 61+ days) in IST
CREATE OR REPLACE FUNCTION public.get_overdue_aging_summary(p_tz text DEFAULT 'Asia/Kolkata')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_business_id uuid;
  v_today date;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT COALESCE(
    (SELECT sr.business_id FROM public.staff_roles sr WHERE sr.user_id = v_uid LIMIT 1),
    v_uid
  ) INTO v_business_id;

  v_today := (NOW() AT TIME ZONE p_tz)::date;

  WITH overdue_bills AS (
    SELECT
      b.customer_id,
      b.remaining_amount,
      (v_today - b.due_date) AS days_overdue
    FROM public.bills b
    JOIN public.customers c ON c.id = b.customer_id
    WHERE b.business_id = v_business_id
      AND c.archived_at IS NULL
      AND b.status IN ('pending', 'partial')
      AND b.remaining_amount > 0
      AND b.due_date < v_today
  ),
  bucketed AS (
    SELECT
      CASE
        WHEN days_overdue BETWEEN 1 AND 7 THEN '1_7'
        WHEN days_overdue BETWEEN 8 AND 15 THEN '8_15'
        WHEN days_overdue BETWEEN 16 AND 30 THEN '16_30'
        WHEN days_overdue BETWEEN 31 AND 60 THEN '31_60'
        ELSE '61_plus'
      END AS bucket,
      customer_id,
      remaining_amount
    FROM overdue_bills
  ),
  agg AS (
    SELECT
      bucket,
      COALESCE(SUM(remaining_amount), 0)::numeric(12,2) AS amount,
      COUNT(DISTINCT customer_id)::int AS customer_count
    FROM bucketed
    GROUP BY bucket
  )
  SELECT jsonb_build_object(
    'd1_7',  COALESCE((SELECT jsonb_build_object('amount', amount, 'customers', customer_count) FROM agg WHERE bucket = '1_7'), '{"amount":0,"customers":0}'::jsonb),
    'd8_15', COALESCE((SELECT jsonb_build_object('amount', amount, 'customers', customer_count) FROM agg WHERE bucket = '8_15'), '{"amount":0,"customers":0}'::jsonb),
    'd16_30',COALESCE((SELECT jsonb_build_object('amount', amount, 'customers', customer_count) FROM agg WHERE bucket = '16_30'), '{"amount":0,"customers":0}'::jsonb),
    'd31_60',COALESCE((SELECT jsonb_build_object('amount', amount, 'customers', customer_count) FROM agg WHERE bucket = '31_60'), '{"amount":0,"customers":0}'::jsonb),
    'd61_plus',COALESCE((SELECT jsonb_build_object('amount', amount, 'customers', customer_count) FROM agg WHERE bucket = '61_plus'), '{"amount":0,"customers":0}'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_overdue_aging_summary(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_overdue_aging_summary(text) TO authenticated;
