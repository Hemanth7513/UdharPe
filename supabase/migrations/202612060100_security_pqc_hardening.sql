-- ============================================================================
-- Security Hardening: Persistent Voice Quotas & SHA-256 Audit Hash Chain
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1) Persistent Voice-to-Bill usage log (prevents API cost abuse across cold starts)
CREATE TABLE IF NOT EXISTS public.voice_usage_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  language TEXT NOT NULL DEFAULT 'en',
  status TEXT NOT NULL CHECK (status IN ('ready', 'unclear', 'error')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS voice_usage_logs_user_created_idx
  ON public.voice_usage_logs (user_id, created_at DESC);

ALTER TABLE public.voice_usage_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "users_insert_own_voice_usage" ON public.voice_usage_logs;
CREATE POLICY "users_insert_own_voice_usage" ON public.voice_usage_logs
  FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "users_select_own_voice_usage" ON public.voice_usage_logs;
CREATE POLICY "users_select_own_voice_usage" ON public.voice_usage_logs
  FOR SELECT USING (auth.uid() = user_id);

-- 2) Quantum-resistant (SHA-256) tamper-evident ledger audit hash chain
CREATE TABLE IF NOT EXISTS public.ledger_audit_chain (
  id BIGSERIAL PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('bill', 'settlement')),
  entity_id UUID NOT NULL,
  payload_hash TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  row_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ledger_audit_chain_business_idx
  ON public.ledger_audit_chain (business_id, id DESC);

ALTER TABLE public.ledger_audit_chain ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owners_select_own_audit_chain" ON public.ledger_audit_chain;
CREATE POLICY "owners_select_own_audit_chain" ON public.ledger_audit_chain
  FOR SELECT USING (business_id = auth.uid());

CREATE OR REPLACE FUNCTION public.append_ledger_audit_chain()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_entity_type text;
  v_payload text;
  v_payload_hash text;
  v_prev_hash text;
  v_row_hash text;
BEGIN
  IF TG_TABLE_NAME = 'bills' THEN
    v_entity_type := 'bill';
    v_payload := NEW.business_id::text || '|' || NEW.customer_id::text || '|' || NEW.id::text || '|' || NEW.amount::text || '|' || NEW.created_at::text;
  ELSE
    v_entity_type := 'settlement';
    v_payload := NEW.business_id::text || '|' || NEW.customer_id::text || '|' || NEW.id::text || '|' || NEW.amount_paid::text || '|' || NEW.created_at::text;
  END IF;

  v_payload_hash := encode(digest(convert_to(v_payload, 'UTF8'), 'sha256'), 'hex');

  SELECT row_hash INTO v_prev_hash
  FROM public.ledger_audit_chain
  WHERE business_id = NEW.business_id
  ORDER BY id DESC
  LIMIT 1;

  v_prev_hash := COALESCE(v_prev_hash, repeat('0', 64));
  v_row_hash := encode(digest(convert_to(v_prev_hash || '|' || v_entity_type || '|' || v_payload_hash, 'UTF8'), 'sha256'), 'hex');

  INSERT INTO public.ledger_audit_chain (business_id, entity_type, entity_id, payload_hash, prev_hash, row_hash)
  VALUES (NEW.business_id, v_entity_type, NEW.id, v_payload_hash, v_prev_hash, v_row_hash);

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bills_audit_chain ON public.bills;
CREATE TRIGGER trg_bills_audit_chain
  AFTER INSERT ON public.bills
  FOR EACH ROW EXECUTE FUNCTION public.append_ledger_audit_chain();

DROP TRIGGER IF EXISTS trg_settlements_audit_chain ON public.settlements;
CREATE TRIGGER trg_settlements_audit_chain
  AFTER INSERT ON public.settlements
  FOR EACH ROW EXECUTE FUNCTION public.append_ledger_audit_chain();

-- 3) Single-query persistent rate limit + usage log for Voice-to-Bill
CREATE OR REPLACE FUNCTION public.check_and_log_voice_usage(
  p_language text DEFAULT 'en',
  p_max_10m int DEFAULT 20,
  p_max_day int DEFAULT 150
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_count_10m int;
  v_count_day int;
BEGIN
  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '10 minutes'),
    COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')
  INTO v_count_10m, v_count_day
  FROM public.voice_usage_logs
  WHERE user_id = v_uid
    AND created_at >= NOW() - INTERVAL '24 hours';

  IF v_count_10m >= p_max_10m OR v_count_day >= p_max_day THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public.voice_usage_logs (user_id, language, status)
  VALUES (v_uid, COALESCE(NULLIF(p_language, ''), 'en'), 'ready');

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.check_and_log_voice_usage(text, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_and_log_voice_usage(text, int, int) TO authenticated;
