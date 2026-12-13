-- ============================================================================
-- Grant authenticated role table-level SELECT (and INSERT for merchant_feedback)
-- on tables introduced in 202612130100_ledger_integrity_and_reconciliation.sql.
-- RLS policies still restrict row access per business/user.
-- ============================================================================

GRANT SELECT ON public.settlement_allocations TO authenticated;
GRANT SELECT ON public.settlement_reversals TO authenticated;
GRANT SELECT ON public.ledger_annotations TO authenticated;
GRANT SELECT ON public.ledger_reconciliation_alerts TO authenticated;
GRANT SELECT ON public.reminder_delivery_logs TO authenticated;
GRANT SELECT, INSERT ON public.merchant_feedback TO authenticated;
