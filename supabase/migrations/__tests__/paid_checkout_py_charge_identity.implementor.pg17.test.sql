\set ON_ERROR_STOP on

-- Regression: a Stripe-hosted ticket checkout paid with Link has a `py_…`
-- Charge id. Before 20290309100000 the paid-identity check called it
-- "charge missing", and the attention capture then RAISED
-- `invalid_stripe_evidence` on the same id, so the sweep failed forever and
-- the buyer had paid with no ticket and no refund (16 Dec 2026).
--
-- Every case runs inside one transaction that is rolled back.

-- ── 0. No public function or constraint accepts only ch_ any more ──────────
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND position('''^ch_[A-Za-z0-9]+$''' IN p.prosrc) > 0
  ) THEN
    RAISE EXCEPTION 'py charge: a public function still accepts only ch_ charge ids';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE contype='c' AND pg_get_constraintdef(oid) LIKE '%^ch\_[A-Za-z0-9]+$%'
  ) THEN
    RAISE EXCEPTION 'py charge: a CHECK constraint still accepts only ch_ charge ids';
  END IF;
END $$;

BEGIN;

INSERT INTO auth.users(id) VALUES('9e7c0000-0000-4000-8000-000000000001');
INSERT INTO public.creator_accounts(id) VALUES('9e7c0000-0000-4000-8000-000000000001');
INSERT INTO public.brands(id,account_id,name,slug,default_currency,pricing_currency,payment_provider)
VALUES('9e7c0000-0000-4000-8000-000000000010','9e7c0000-0000-4000-8000-000000000001',
  'Py charge brand','py-charge-brand','USD','USD','stripe');
INSERT INTO public.events(id,brand_id,title,slug,event_type,status,visibility,timezone,currency)
VALUES('9e7c0000-0000-4000-8000-000000000011','9e7c0000-0000-4000-8000-000000000010',
  'Py charge event','py-charge-event','event','scheduled','public','UTC','USD');
INSERT INTO public.ticket_types(id,event_id,name,price_cents,currency,is_free,quantity_total,
  min_purchase_qty,available_online,available_in_person,display_order)
VALUES('9e7c0000-0000-4000-8000-000000000012','9e7c0000-0000-4000-8000-000000000011',
  'General',1500,'USD',false,100,1,true,false,0);

-- A Stripe-hosted checkout for one ticket, exactly as production holds it:
-- attempt committed with its cs_ id, the sweep has persisted the pi_, the
-- buyer is back from Stripe (awaiting_web_redirect), no order yet.
CREATE FUNCTION pg_temp.py_hosted(p_id uuid, p_cs text, p_pi text) RETURNS void
LANGUAGE plpgsql AS $f$
DECLARE v_claim jsonb;
BEGIN
  INSERT INTO public.ticket_checkout_sessions(id,event_id,brand_id,buyer_name,buyer_email,
    buyer_phone_e164,currency,subtotal_cents,total_cents,status,idempotency_key,expires_at,
    application_fee_amount_cents)
  VALUES(p_id,'9e7c0000-0000-4000-8000-000000000011','9e7c0000-0000-4000-8000-000000000010',
    'Link buyer','link-buyer@example.com','+15555550123','USD',1500,1500,'requires_payment',
    'py-charge-'||p_id,now()+interval '15 minutes',68);
  INSERT INTO public.ticket_checkout_session_items(checkout_session_id,ticket_type_id,
    ticket_name_at_purchase,quantity,unit_price_cents,total_cents)
  VALUES(p_id,'9e7c0000-0000-4000-8000-000000000012','General',1,1500,1500);
  v_claim:=public.issue_1930_claim_ticket_provider_attempt(p_id,
    '9e7c0000-0000-4000-8000-000000000011','stripe','stripe_checkout','py-charge-fp-'||p_id);
  IF v_claim->>'outcome'<>'fresh_claim' THEN
    RAISE EXCEPTION 'py charge fixture: claim failed %',v_claim;
  END IF;
  PERFORM public.issue_1930_commit_ticket_provider_attempt((v_claim->>'attemptId')::uuid,
    (v_claim->>'epoch')::bigint,NULL,p_cs,NULL,'py-charge-cont-'||p_id);
  UPDATE public.ticket_checkout_sessions
  SET stripe_account_id='acct_pycharge', stripe_checkout_session_id=p_cs,
      stripe_payment_intent_id=p_pi, status='awaiting_web_redirect'
  WHERE id=p_id;
END $f$;

DO $test$
DECLARE v jsonb; v_order jsonb;
  v_pepper text:='py-charge-test-pepper-0123456789abcdef';
  a uuid:='9e7c0000-0000-4000-8000-0000000000a1';
  b uuid:='9e7c0000-0000-4000-8000-0000000000b1';
  c uuid:='9e7c0000-0000-4000-8000-0000000000c1';
  d uuid:='9e7c0000-0000-4000-8000-0000000000d1';
  e uuid:='9e7c0000-0000-4000-8000-0000000000e1';
BEGIN
  -- ── 1. The live case: Link paid, py_ charge → verified → ticket issued ────
  PERFORM pg_temp.py_hosted(a,'cs_live_pychargeA','pi_pychargeA');
  v:=public.issue_2079_verify_ticket_paid_identity(a,'stripe','pi_pychargeA',NULL,
    'py_pychargeA','acct_pycharge');
  IF v->>'outcome'<>'verified' THEN
    RAISE EXCEPTION 'py charge 1: a py_ Link charge did not verify: %',v;
  END IF;
  v_order:=public.biz_ticket_checkout_finalize(a,'pi_pychargeA','py_pychargeA','link',v_pepper);
  IF v_order->>'outcome'<>'finalized' OR v_order->>'orderId' IS NULL
     OR NOT EXISTS(SELECT 1 FROM public.ticket_checkout_sessions WHERE id=a
       AND order_id=(v_order->>'orderId')::uuid)
     OR NOT EXISTS(SELECT 1 FROM public.orders WHERE id=(v_order->>'orderId')::uuid
       AND stripe_charge_id='py_pychargeA')
     OR (SELECT count(*) FROM public.tickets WHERE order_id=(v_order->>'orderId')::uuid)<>1 THEN
    RAISE EXCEPTION 'py charge 1: the Link payment did not issue exactly one ticket: %',v_order;
  END IF;
  IF EXISTS(SELECT 1 FROM public.source_refunds WHERE source_id=a) THEN
    RAISE EXCEPTION 'py charge 1: a verified Link payment opened a refund';
  END IF;

  -- ── 2. A real conflict with a py_ charge is HELD for review, not raised ──
  PERFORM pg_temp.py_hosted(b,'cs_live_pychargeB','pi_pychargeB');
  v:=public.issue_2079_capture_ticket_paid_identity_attention(b,'stripe','pi_pychargeB',NULL,
    'py_pychargeB','acct_pycharge','paid_provider_checkout_conflict');
  IF v->>'outcome'<>'attention'
     OR NOT EXISTS(SELECT 1 FROM public.source_refunds WHERE source_id=b
       AND stripe_charge_id='py_pychargeB' AND buyer_state='needs_attention'
       AND ops_status='needs_review')
     OR NOT EXISTS(SELECT 1 FROM public.ticket_checkout_sessions WHERE id=b
       AND reversal_state='paid_reversal_pending' AND order_id IS NULL) THEN
    RAISE EXCEPTION 'py charge 2: a py_ conflict was not durably held: %',v;
  END IF;

  -- ── 3. The late-reversal mint accepts a py_ charge as complete evidence ──
  PERFORM pg_temp.py_hosted(c,'cs_live_pychargeC','pi_pychargeC');
  v:=public.issue_1930_mint_ticket_late_reversal(c,'stripe','pi_pychargeC',NULL,'py_pychargeC');
  IF EXISTS(SELECT 1 FROM public.source_refunds WHERE source_id=c
       AND last_error_code='paid_provider_charge_missing') THEN
    RAISE EXCEPTION 'py charge 3: late reversal still calls a py_ charge missing: %',v;
  END IF;

  -- ── 4. Anything that is not a Charge id is still refused ─────────────────
  PERFORM pg_temp.py_hosted(d,'cs_live_pychargeD','pi_pychargeD');
  v:=public.issue_2079_verify_ticket_paid_identity(d,'stripe','pi_pychargeD',NULL,
    'pi_notacharge','acct_pycharge');
  -- ...and it is HELD (no charge id recorded), never raised: a raise here is
  -- what made the sweep fail every 15 minutes on 16 Dec.
  IF v->>'outcome'<>'attention' OR NOT EXISTS(SELECT 1 FROM public.source_refunds
       WHERE source_id=d AND last_error_code='paid_provider_charge_missing'
         AND stripe_charge_id IS NULL AND buyer_state='needs_attention') THEN
    RAISE EXCEPTION 'py charge 4: a non-charge id was not held for review: %',v;
  END IF;
  -- The late-reversal path holds an unrecognised charge the same way.
  PERFORM pg_temp.py_hosted(e,'cs_live_pychargeE','pi_pychargeE');
  v:=public.issue_1930_mint_ticket_late_reversal(e,'stripe','pi_pychargeE',NULL,'zz_pychargeE');
  IF NOT EXISTS(SELECT 1 FROM public.source_refunds WHERE source_id=e
       AND last_error_code='paid_provider_charge_missing' AND stripe_charge_id IS NULL) THEN
    RAISE EXCEPTION 'py charge 4: late reversal did not hold an unrecognised charge: %',v;
  END IF;
  BEGIN
    PERFORM public.issue_2079_capture_ticket_paid_identity_attention(d,'stripe','pi_pychargeD',
      NULL,'zz_notacharge','acct_pycharge','paid_provider_charge_missing');
    RAISE EXCEPTION 'py charge 4: zz_ was accepted as Stripe evidence';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'invalid_stripe_evidence' THEN RAISE; END IF;
  END;
END $test$;

ROLLBACK;
