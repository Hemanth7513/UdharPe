-- ============================================================================
-- Schedule automated daily ledger reconciliation & deduplicate open alerts
-- ============================================================================

CREATE OR REPLACE FUNCTION public.run_daily_reconciliation()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inserted int := 0;
BEGIN
  -- Auto-resolve any open alerts where the customer's balance now matches bills
  UPDATE public.ledger_reconciliation_alerts a
  SET resolved_at = NOW()
  WHERE a.resolved_at IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.customers c
      LEFT JOIN public.bills b ON b.customer_id = c.id
      WHERE c.id = a.customer_id
      GROUP BY c.id, c.total_outstanding
      HAVING c.total_outstanding <> COALESCE(SUM(b.remaining_amount), 0)
    );

  -- Insert new alerts only for customers without an active unresolved alert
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
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.ledger_reconciliation_alerts a
    WHERE a.customer_id = c.id
      AND a.resolved_at IS NULL
  )
  GROUP BY c.business_id, c.id, c.total_outstanding
  HAVING c.total_outstanding <> COALESCE(SUM(b.remaining_amount), 0);

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.run_daily_reconciliation() FROM PUBLIC;

-- Schedule daily reconciliation at 20:00 UTC (01:30 AM IST) when pg_cron is enabled
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'daily-ledger-reconciliation';

    PERFORM cron.schedule(
      'daily-ledger-reconciliation',
      '0 20 * * *',
      'SELECT public.run_daily_reconciliation();'
    );
  END IF;
END $$;
