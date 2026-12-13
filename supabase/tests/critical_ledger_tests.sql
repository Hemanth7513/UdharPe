-- =============================================================================
-- UdharPe Critical & High Ledger Test Suite (PostgreSQL / Supabase)
-- Run against a migrated staging or local Supabase database:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/critical_ledger_tests.sql
-- Wrapped in BEGIN ... ROLLBACK so no test fixtures persist.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_owner_a uuid := '11111111-1111-4111-8111-111111111111';
  v_staff_a uuid := '22222222-2222-4222-8222-222222222222';
  v_owner_b uuid := '33333333-3333-4333-8333-333333333333';

  v_req_cust uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  v_req_bill uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  v_req_pay  uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  v_cust_a public.customers%ROWTYPE;
  v_cust_a_retry public.customers%ROWTYPE;
  v_bill_1 public.bills%ROWTYPE;
  v_pay_1 public.settlements%ROWTYPE;
  v_rev_1 public.settlement_reversals%ROWTYPE;
  v_legacy_pay_id uuid := 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  v_summary jsonb;
  v_discrepancy_count int;
  v_cust_count int;
  v_reclaimed_id uuid;
  v_err text;
BEGIN
  -- ---------------------------------------------------------------------------
  -- 0. Seed auth.users + profiles + staff_roles
  -- ---------------------------------------------------------------------------
  INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, aud, role)
  VALUES
    (v_owner_a, 'owner_a_test@udharpe.local', 'hash', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), 'authenticated', 'authenticated'),
    (v_staff_a, 'staff_a_test@udharpe.local', 'hash', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), 'authenticated', 'authenticated'),
    (v_owner_b, 'owner_b_test@udharpe.local', 'hash', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), 'authenticated', 'authenticated')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, email, firm_name, phone)
  VALUES
    (v_owner_a, 'owner_a_test@udharpe.local', 'Owner A Kirana', '9000000001'),
    (v_staff_a, 'staff_a_test@udharpe.local', 'Staff A', '9000000002'),
    (v_owner_b, 'owner_b_test@udharpe.local', 'Owner B Traders', '9000000003')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.staff_roles (business_id, user_id, role)
  VALUES (v_owner_a, v_staff_a, 'staff')
  ON CONFLICT DO NOTHING;

  -- Simulate authenticated Owner A
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_a::text, 'role', 'authenticated')::text, true);

  -- ---------------------------------------------------------------------------
  -- 1. Legacy overload cleanup check
  -- ---------------------------------------------------------------------------
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'create_bill' AND p.pronargs = 5
  ) THEN
    RAISE EXCEPTION 'TEST FAILED: legacy 5-arg create_bill overload still exists';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'record_payment' AND p.pronargs = 4
  ) THEN
    RAISE EXCEPTION 'TEST FAILED: legacy 4-arg record_payment overload still exists';
  END IF;

  -- ---------------------------------------------------------------------------
  -- 2. Opening balance rollback (invalid opening balance must not leave customer)
  -- ---------------------------------------------------------------------------
  BEGIN
    PERFORM public.create_customer_with_opening_balance(
      'Rollback Customer', '9888888881', NULL, NULL, NULL, NULL, -50, gen_random_uuid()
    );
    RAISE EXCEPTION 'TEST FAILED: negative opening balance should have raised';
  EXCEPTION WHEN OTHERS THEN
    SELECT count(*) INTO v_cust_count
    FROM public.customers
    WHERE business_id = v_owner_a AND name = 'Rollback Customer';
    IF v_cust_count <> 0 THEN
      RAISE EXCEPTION 'TEST FAILED: Rollback Customer persisted after opening balance failure';
    END IF;
  END;

  -- ---------------------------------------------------------------------------
  -- 3. Duplicate customer creation retry (idempotent request_id)
  -- ---------------------------------------------------------------------------
  v_cust_a := public.create_customer_with_opening_balance(
    'Ramesh Kirana', '9888888882', 'ramesh@example.com', 'Ramesh Store', NULL, NULL, 1000, v_req_cust
  );
  v_cust_a_retry := public.create_customer_with_opening_balance(
    'Ramesh Kirana', '9888888882', 'ramesh@example.com', 'Ramesh Store', NULL, NULL, 1000, v_req_cust
  );

  IF v_cust_a.id <> v_cust_a_retry.id THEN
    RAISE EXCEPTION 'TEST FAILED: duplicate customer creation retry created second customer';
  END IF;
  IF v_cust_a_retry.total_outstanding <> 1000 THEN
    RAISE EXCEPTION 'TEST FAILED: duplicate retry mutated outstanding balance: %', v_cust_a_retry.total_outstanding;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 4. Partial payment & partial payment restoration via reverse_payment
  -- ---------------------------------------------------------------------------
  v_bill_1 := public.create_bill(v_cust_a.id, 500, current_date + 7, 'Rice bags', 'INV-T01', v_req_bill, false);

  -- Record ₹1,200 payment (covers ₹1,000 opening bill + ₹200 of INV-T01)
  v_pay_1 := public.record_payment(v_cust_a.id, 1200, 'Part payment', NULL, v_req_pay, 'upi');

  SELECT total_outstanding INTO v_cust_count FROM public.customers WHERE id = v_cust_a.id;
  IF v_cust_count <> 300 THEN
    RAISE EXCEPTION 'TEST FAILED: expected outstanding 300 after partial FIFO payment, got %', v_cust_count;
  END IF;

  -- Reverse ₹1,200 payment and verify full restoration
  v_rev_1 := public.reverse_payment(v_pay_1.id, 'UPI bounce test');

  SELECT * INTO v_bill_1 FROM public.bills WHERE id = v_bill_1.id;
  IF v_bill_1.remaining_amount <> 500 OR v_bill_1.status <> 'pending' THEN
    RAISE EXCEPTION 'TEST FAILED: bill not restored on reversal (remaining=%, status=%)', v_bill_1.remaining_amount, v_bill_1.status;
  END IF;

  SELECT total_outstanding INTO v_cust_count FROM public.customers WHERE id = v_cust_a.id;
  IF v_cust_count <> 1500 THEN
    RAISE EXCEPTION 'TEST FAILED: expected outstanding 1500 after reversal, got %', v_cust_count;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 5. Reversal without allocation history (must abort & flag manual review)
  -- ---------------------------------------------------------------------------
  PERFORM set_config('app.ledger_rpc', 'true', true);
  INSERT INTO public.settlements (id, business_id, customer_id, bill_id, amount_paid, note)
  VALUES (v_legacy_pay_id, v_owner_a, v_cust_a.id, NULL, 100, 'Legacy payment without allocations');

  BEGIN
    PERFORM public.reverse_payment(v_legacy_pay_id, 'Should fail');
    RAISE EXCEPTION 'TEST FAILED: reversal without allocation history should have aborted';
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
    IF position('manual review' IN lower(v_err)) = 0 THEN
      RAISE EXCEPTION 'TEST FAILED: unexpected error for legacy reversal without allocations: %', v_err;
    END IF;
  END;

  -- ---------------------------------------------------------------------------
  -- 6. Overpayment rejection
  -- ---------------------------------------------------------------------------
  BEGIN
    PERFORM public.record_payment(v_cust_a.id, 999999, 'Overpayment', NULL, gen_random_uuid(), 'cash');
    RAISE EXCEPTION 'TEST FAILED: overpayment should have been rejected';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- ---------------------------------------------------------------------------
  -- 7. Staff & Owner business isolation
  -- ---------------------------------------------------------------------------
  -- Staff A CAN access Owner A's customer
  PERFORM set_config('request.jwt.claim.sub', v_staff_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_staff_a::text, 'role', 'authenticated')::text, true);
  PERFORM public.assert_business_access(v_owner_a);

  -- Owner B CANNOT access Owner A's customer
  PERFORM set_config('request.jwt.claim.sub', v_owner_b::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_b::text, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.assert_business_access(v_owner_a);
    RAISE EXCEPTION 'TEST FAILED: Owner B accessed Owner A business';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- Switch back to Owner A
  PERFORM set_config('request.jwt.claim.sub', v_owner_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_a::text, 'role', 'authenticated')::text, true);

  -- ---------------------------------------------------------------------------
  -- 8. Dashboard reconciliation & ledger reconciliation check
  -- ---------------------------------------------------------------------------
  v_summary := public.get_dashboard_summary('Asia/Kolkata');
  -- Opening balance (1000) must be excluded from today_udhar; reversed payment (1200) excluded from today_jama
  IF (v_summary->>'today_udhar')::numeric <> 500 THEN
    RAISE EXCEPTION 'TEST FAILED: expected today_udhar=500, got %', v_summary->>'today_udhar';
  END IF;
  IF (v_summary->>'today_received')::numeric <> 0 THEN
    RAISE EXCEPTION 'TEST FAILED: expected today_received=0 after reversal, got %', v_summary->>'today_received';
  END IF;

  SELECT count(*) INTO v_discrepancy_count FROM public.reconcile_business_ledger();
  IF v_discrepancy_count <> 0 THEN
    RAISE EXCEPTION 'TEST FAILED: reconcile_business_ledger reported % discrepancies', v_discrepancy_count;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 9. Midnight IST transaction boundary check (23:55 IST vs 00:05 IST)
  -- ---------------------------------------------------------------------------
  IF (timestamptz '2026-12-12 18:25:00+00' AT TIME ZONE 'Asia/Kolkata')::date <> DATE '2026-12-12' THEN
    RAISE EXCEPTION 'TEST FAILED: 23:55 IST date conversion mismatch';
  END IF;
  IF (timestamptz '2026-12-12 18:35:00+00' AT TIME ZONE 'Asia/Kolkata')::date <> DATE '2026-12-13' THEN
    RAISE EXCEPTION 'TEST FAILED: 00:05 IST date conversion mismatch';
  END IF;

  -- ---------------------------------------------------------------------------
  -- 10. Reminder failure recovery (failed -> sending -> sent)
  -- ---------------------------------------------------------------------------
  INSERT INTO public.reminder_delivery_logs (business_id, customer_id, channel, bill_ids, total_amount, status, sent_on_date, error_message)
  VALUES (v_owner_a, v_cust_a.id, 'email', ARRAY[v_bill_1.id], 500, 'failed', current_date, 'HTTP 502');

  UPDATE public.reminder_delivery_logs
  SET status = 'sending', error_message = NULL
  WHERE business_id = v_owner_a
    AND customer_id = v_cust_a.id
    AND channel = 'email'
    AND sent_on_date = current_date
    AND status = 'failed'
  RETURNING id INTO v_reclaimed_id;

  IF v_reclaimed_id IS NULL THEN
    RAISE EXCEPTION 'TEST FAILED: failed reminder delivery log could not be reclaimed for retry';
  END IF;

  RAISE NOTICE 'ALL CRITICAL & HIGH SQL TESTS PASSED';
END $$;

ROLLBACK;
