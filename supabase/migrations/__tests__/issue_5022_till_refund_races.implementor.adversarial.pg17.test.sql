-- #5022: a failed Till card refund, sorted by two people at once, or while the
-- provider, Admin or the sweep is on it, under two real sessions. However they
-- meet, the guest gets the money one way, and nobody waits for ever.
-- MINGLA-INVARIANT: I-5022-TILL-REFUND-ONE-WAY-OUT | issue #5022 | Giving a failed card refund back another way, trying the card again and the provider's own news never both count for one refund, in any order of two sessions
-- Real PostgreSQL 17 through dblink. The data has to be committed for the
-- second session to see it, so this suite removes everything it made.
-- MINGLA-INVARIANT: I-5022-TRY-NUMBER-USED-ONCE | issue #5022 | Each try at a card refund has a number that no earlier try had, also when two people try at once and when an earlier try paid and came back in between: the provider answers a number it knows with that try's old result
\set ON_ERROR_STOP on
\getenv issue5022_dblink_password PGPASSWORD
SET issue_5022.dblink_password TO :'issue5022_dblink_password';
CREATE EXTENSION IF NOT EXISTS dblink;
CREATE TEMP TABLE t50_flags AS SELECT flag_key, is_enabled FROM public.feature_flags;

BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
-- One failed card refund for each race, and 30 for the last one.
DO $open$
DECLARE k text;
BEGIN
  FOREACH k IN ARRAY ARRAY['gg', 'gr', 'rg', 'ga', 'ag', 'gw', 'wg', 'rw', 'wr', 'gs', 'sg', 'kl', 'tn', 'ta'] || ARRAY(SELECT 'm' || n FROM generate_series(1, 30) n) LOOP
    PERFORM public.t50_card(k);
    -- These come back and are tried again, which Stripe refuses.
    IF k IN ('tn', 'ta') THEN PERFORM public.t50_paystack(public.t50_id(k || '_car')); END IF;
    PERFORM public.t50_refund(k); PERFORM public.t50_said(k, 'failed_terminal');
  END LOOP;
  -- Two that wait for the guest's bank details, with a link.
  FOREACH k IN ARRAY ARRAY['de', 'ed'] LOOP
    PERFORM public.t50_card(k, NULL, 50, 0, true); PERFORM public.t50_refund(k);
    PERFORM public.t50_said(k, 'needs_attention', 'buyer_refund', NULL, NULL, NULL, 'pr_' || k);
    PERFORM public.prepare_source_refund_attention_delivery(public.t50_id(k || '_ref'), 1, 'v1:k1:' || encode(sha256(convert_to(k, 'UTF8')), 'hex'), now());
  END LOOP;
  -- And two phone orders'.
  FOREACH k IN ARRAY ARRAY['oo', 'to'] LOOP
    PERFORM public.t50_order(k, '[{"item":"bread","qty":1}]'::jsonb, '{}'::jsonb);
    PERFORM public.t50_pay(public.t50_id(k)); IF k = 'to' THEN PERFORM public.t50_paystack(public.t50_id(k)); END IF;
    PERFORM public.pg_venue_order_mint_refund(public.t50_id(k), 'venue_order_guest_cancel', 'guest', NULL, 'The guest cancelled');
    INSERT INTO t50_ids SELECT k || '_ref', id FROM public.source_refunds WHERE source_id = public.t50_id(k);
    PERFORM public.t50_said(k, 'failed_terminal');
  END LOOP;
  -- Two more, still on their way.
  FOREACH k IN ARRAY ARRAY['fd', 'df'] LOOP
    PERFORM public.t50_order(k, '[{"item":"bread","qty":1}]'::jsonb, '{}'::jsonb);
    PERFORM public.t50_pay(public.t50_id(k));
    PERFORM public.pg_venue_order_mint_refund(public.t50_id(k), 'venue_order_guest_cancel', 'guest', NULL, 'The guest cancelled');
    INSERT INTO t50_ids SELECT k || '_ref', id FROM public.source_refunds WHERE source_id = public.t50_id(k);
    PERFORM public.t50_said(k, 'provider_pending');
  END LOOP;
  -- And two with two failed refunds each, and money from the dashboard before them: $12, less $4.
  FOREACH k IN ARRAY ARRAY['two', 'owt'] LOOP
    PERFORM public.t50_order(k, '[{"item":"bread","qty":1},{"item":"soda","qty":1}]'::jsonb, '{}'::jsonb);
    PERFORM public.t50_pay(public.t50_id(k));
    UPDATE public.venue_orders SET buyer_email = 'guest@t5022.test' WHERE id = public.t50_id(k);
    FOR n IN 1..2 LOOP
      PERFORM public.t50_out(public.t50_id(k), n); PERFORM public.t50_resolve(public.t50_id(k), n, NULL, k || n);
      INSERT INTO t50_ids SELECT k || n || '_ref', id FROM public.source_refunds WHERE source_id = public.t50_id(k) AND id NOT IN (SELECT v FROM t50_ids);
    END LOOP;
    PERFORM public.issue_5022_order_outside_refund('stripe', o.stripe_payment_intent_id, o.stripe_account_id, 're_' || k, 400, 'USD', false, NULL, true) FROM public.venue_orders o WHERE o.id = public.t50_id(k);
    PERFORM public.t50_said(k || '1', 'failed_terminal'); PERFORM public.t50_said(k || '2', 'failed_terminal');
  END LOOP;
END $open$;
CREATE TABLE public.t50_race_ids AS SELECT * FROM t50_ids;
CREATE OR REPLACE FUNCTION public.t50_id(p_k text) RETURNS uuid LANGUAGE sql AS $f$ SELECT v FROM public.t50_race_ids WHERE k = p_k $f$;
-- One step on one refund, as its own transaction: what it answered.
--   give / retry: staff in the Till. admin: Admin's Retry. sweep: the worker
--   takes the refund and prepares the try it is about to send. paid: the
--   provider reports the first try as paid after all.
CREATE FUNCTION public.t50_step(p_step text, p_k text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v jsonb; r public.source_refunds%ROWTYPE;
BEGIN
  PERFORM public.t50_service();
  CASE p_step
    WHEN 'give' THEN PERFORM public.issue_5022_till_refund_give_back(public.t50_id(p_k || '_pay'), 'cash', public.t50_id('owner'), NULL, gen_random_uuid(), NULL, public.t50_seen(public.t50_id(p_k || '_pay')));
    WHEN 'retry' THEN PERFORM public.issue_5022_till_refund_retry(public.t50_id(p_k || '_pay'), public.t50_id('owner'), NULL, gen_random_uuid(), '[]', public.t50_seen(public.t50_id(p_k || '_pay')), 1);
    WHEN 'admin' THEN PERFORM public.issue_5022_admin_refund_retry(public.t50_id(p_k || '_ref'), 'Again', public.t50_id('stranger'), 'ops@example.com', '[]', 1);
    WHEN 'sweep' THEN
      SELECT * INTO r FROM public.issue_3391_claim_source_refund_operation(public.t50_id(p_k || '_ref'), 'sweep-test');
      IF r.id IS NULL THEN RETURN 'nothing to send'; END IF;
      IF r.settled_elsewhere_at IS NOT NULL THEN RETURN 'fee only'; END IF;
      PERFORM public.ensure_source_refund_attempt(r.id, 'buyer_refund');
      RETURN 'sending';
    WHEN 'paid' THEN
      v := public.t50_said(p_k, 'processed', 'buyer_refund', NULL, 'provider_status_confirmed', 1, 're_t5022_' || left(public.t50_id(p_k || '_ref')::text, 8) || '_1');
      RETURN CASE WHEN v ? 'review' THEN 'for a person' ELSE 'counted' END;
    -- The guest sends their bank details in the link's last seconds; the worker
    -- ends the wait just after; staff give back this naira one.
    WHEN 'details' THEN
      RETURN CASE WHEN (public.claim_source_refund_attention_submission(public.t50_id(p_k || '_ref'), 1, 'attention_token_guest', (SELECT attention_expires_at - interval '10 seconds' FROM public.source_refunds WHERE id = public.t50_id(p_k || '_ref')))->>'claimed')::boolean THEN 'sent in' ELSE 'refused' END;
    WHEN 'end' THEN
      RETURN CASE WHEN public.issue_5022_refund_attention_end(public.t50_id(p_k || '_ref'), 1, (SELECT COALESCE(attention_expires_at, now()) + interval '10 seconds' FROM public.source_refunds WHERE id = public.t50_id(p_k || '_ref'))) THEN 'over' ELSE 'not over' END;
    WHEN 'give2' THEN PERFORM public.issue_5022_till_refund_give_back(public.t50_id(p_k || '_pay'), 'cash', public.t50_id('owner2'), NULL, gen_random_uuid(), NULL, public.t50_seen(public.t50_id(p_k || '_pay')));
    WHEN 'again' THEN PERFORM public.issue_5022_order_refund_retry(public.t50_id(p_k), public.t50_id('owner'), gen_random_uuid(), '[]', public.t50_seen_order(public.t50_id(p_k)), 1);
    WHEN 'back' THEN
      PERFORM public.t50_said(p_k, 'failed_terminal', 'buyer_refund', NULL, 'provider_status_confirmed', 1, 're_t5022_' || left(public.t50_id(p_k || '_ref')::text, 8) || '_1');
    WHEN 'number' THEN
      v := public.ensure_source_refund_attempt(public.t50_id(p_k || '_ref'), 'buyer_refund');
      RETURN (v->>'attempt_no') || CASE WHEN (v->>'first_run')::boolean THEN ' new' ELSE ' known' END;
    WHEN 'fails' THEN PERFORM public.t50_said(p_k, 'failed_terminal');
    WHEN 'dispute' THEN
      INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_payment_intent_id, stripe_account_id, venue_order_id, amount, currency, status, reason, raw_event)
      SELECT 'dp_' || o.id, 'ch_none_' || o.id, o.stripe_payment_intent_id, COALESCE(o.stripe_account_id, 'acct_t5022'), o.id, o.total_cents, 'usd', 'needs_response', 'fraudulent', '{}'
      FROM public.venue_orders o WHERE o.id = public.t50_id(p_k);
    WHEN 'won' THEN UPDATE public.stripe_disputes SET status = 'won' WHERE stripe_dispute_id = 'dp_' || public.t50_id(p_k);
  END CASE;
  RETURN 'done';
EXCEPTION WHEN deadlock_detected THEN RETURN 'deadlock'; WHEN OTHERS THEN RETURN SQLERRM;
END $f$;
CREATE FUNCTION public.t50_how(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT public.issue_5022_till_refund_status(public.t50_id(p_k || '_ref')) || ':' || COALESCE((SELECT string_agg(m.kind, ',' ORDER BY m.seq)
    FROM public.venue_till_refund_moves m JOIN public.venue_till_refunds r ON r.id = m.refund_id WHERE r.source_refund_id = public.t50_id(p_k || '_ref')), '') $f$;
COMMIT;

DO $race$
DECLARE
  v_conn text := format('dbname=%L user=%L password=%L host=%L port=%L', current_database(), current_user,
    current_setting('issue_5022.dblink_password'), host(inet_server_addr()), current_setting('port'));
  v_a text; v_b text; x record; n integer; v_k text; v_first text; v_second text;
  v_steps text[] := ARRAY['give', 'retry', 'admin', 'sweep', 'paid']; v_ways jsonb := '{}'; v_how text; v_was timestamptz;
BEGIN
  PERFORM dblink_connect('t50_a', v_conn);
  PERFORM dblink_connect('t50_b', v_conn);
  -- 1. The first has it, the second comes in the middle and waits.
  FOR x IN SELECT * FROM (VALUES
    ('gg', 'give',  'give',  'done',    'till_refund_already_sorted', 'returned:failed,given_back',        'two people give it back: one does'),
    ('gr', 'give',  'retry', 'done',    'till_refund_already_sorted', 'returned:failed,given_back',        'given back while a colleague tries the card again: no card'),
    ('rg', 'retry', 'give',  'done',    'till_refund_already_sorted', 'sent:failed,retried',               'the card again while a colleague gives it back: no cash'),
    ('ga', 'give',  'admin', 'done',    'till_refund_already_sorted', 'returned:failed,given_back',        'given back while Admin tries again: no card'),
    ('ag', 'admin', 'give',  'done',    'till_refund_already_sorted', 'sent:failed,retried',               'Admin tries again while it is given back: no cash'),
    ('gw', 'give',  'paid',  'done',    'for a person',               'returned:failed,given_back,paid_after', 'given back as the provider reports it paid: a person looks'),
    ('wg', 'paid',  'give',  'counted', 'till_refund_not_failed',     'refunded:failed,paid_late',         'the provider reports it paid as it is given back: no cash'),
    ('rw', 'retry', 'paid',  'done',    'counted',                    'refunded:failed,retried',           'the card again as the first try is reported paid: that one counts'),
    ('wr', 'paid',  'retry', 'counted', 'till_refund_not_failed',     'refunded:failed,paid_late',         'reported paid as staff try again: no second try')
  ) t(k, one, two, got_one, got_two, how, label) LOOP
    PERFORM dblink_exec('t50_a', 'BEGIN');
    SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_step(%L, %L)', x.one, x.k)) t(r text);
    PERFORM dblink_send_query('t50_b', format('SELECT public.t50_step(%L, %L)', x.two, x.k));
    PERFORM pg_sleep(0.3);
    IF dblink_is_busy('t50_b') <> 1 THEN RAISE EXCEPTION 'T5022 FAIL: R1 % did not wait for %', x.two, x.one; END IF;
    PERFORM dblink_exec('t50_a', 'COMMIT');
    SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
    PERFORM * FROM dblink_get_result('t50_b') t(r text);
    PERFORM public.t50_eq(v_a || ' / ' || v_b || ' / ' || public.t50_how(x.k), x.got_one || ' / ' || x.got_two || ' / ' || x.how, 'R1 ' || x.label);
  END LOOP;
  -- 2. The sweep comes as it is given back: there is nothing to send, and once
  -- that is done only Mingla's fee is left to return.
  PERFORM dblink_exec('t50_a', 'BEGIN');
  PERFORM * FROM dblink('t50_a', 'SELECT public.t50_step(''give'', ''gs'')') t(r text);
  SELECT r INTO v_a FROM dblink('t50_b', 'SELECT public.t50_step(''sweep'', ''gs'')') t(r text);
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink('t50_b', 'SELECT public.t50_step(''sweep'', ''gs'')') t(r text);
  PERFORM public.t50_eq(v_a || ' / ' || v_b, 'nothing to send / fee only', 'R2 the sweep never sends what is being given back');
  -- The sweep took a retried refund and is about to send it: no cash then,
  -- and none after.
  PERFORM * FROM dblink('t50_a', 'SELECT public.t50_step(''retry'', ''sg'')') t(r text);
  PERFORM dblink_exec('t50_a', 'BEGIN');
  SELECT r INTO v_a FROM dblink('t50_a', 'SELECT public.t50_step(''sweep'', ''sg'')') t(r text);
  PERFORM dblink_send_query('t50_b', 'SELECT public.t50_step(''give'', ''sg'')');
  PERFORM pg_sleep(0.3);
  PERFORM dblink_exec('t50_a', 'COMMIT');
  SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
  PERFORM * FROM dblink_get_result('t50_b') t(r text);
  PERFORM public.t50_eq(v_a || ' / ' || v_b, 'sending / till_refund_already_sorted', 'R2 no cash while the sweep sends the card refund');

  -- I-5022-TRY-NUMBER-USED-ONCE (#5022): Each try at a card refund has a number that no earlier try had, also when two people try at once and when an earlier try paid and came back in between: the provider answers a number it knows with that try's old result
  -- Two sessions try at once, eight times over: one new number each time, never
  -- one that was sent before. In every other round the first try is paid late
  -- and comes back, which takes the refund back to try 1.
  FOR x IN SELECT * FROM (VALUES ('tn', 'retry', 'retry'), ('ta', 'retry', 'admin'), ('to', 'again', 'again')) t(k, one, two) LOOP
    v_first := '1';
    FOR n IN 1..8 LOOP
      IF n % 2 = 0 THEN
        PERFORM * FROM dblink('t50_a', format('SELECT public.t50_step(%L, %L)', 'paid', x.k)) t(r text);
        PERFORM * FROM dblink('t50_a', format('SELECT public.t50_step(%L, %L)', 'back', x.k)) t(r text);
      END IF;
      PERFORM dblink_send_query('t50_a', format('SELECT public.t50_step(%L, %L)', x.one, x.k));
      PERFORM dblink_send_query('t50_b', format('SELECT public.t50_step(%L, %L)', x.two, x.k));
      SELECT r INTO v_a FROM dblink_get_result('t50_a') t(r text);
      PERFORM * FROM dblink_get_result('t50_a') t(r text);
      SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
      PERFORM * FROM dblink_get_result('t50_b') t(r text);
      IF (v_a = 'done') = (v_b = 'done') THEN RAISE EXCEPTION 'T5022 FAIL: R4 % round %: % / %', x.k, n, v_a, v_b; END IF;
      -- Both workers take it at once: one sends it, and it is a try of its own.
      PERFORM dblink_send_query('t50_a', format('SELECT public.t50_step(%L, %L)', 'number', x.k));
      PERFORM dblink_send_query('t50_b', format('SELECT public.t50_step(%L, %L)', 'number', x.k));
      SELECT r INTO v_a FROM dblink_get_result('t50_a') t(r text);
      PERFORM * FROM dblink_get_result('t50_a') t(r text);
      SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
      PERFORM * FROM dblink_get_result('t50_b') t(r text);
      IF split_part(v_a, ' ', 1) <> split_part(v_b, ' ', 1) OR (v_a LIKE '% new') = (v_b LIKE '% new') THEN RAISE EXCEPTION 'T5022 FAIL: R4 % round %: tries % and %', x.k, n, v_a, v_b; END IF;
      v_first := v_first || ' ' || split_part(v_a, ' ', 1);
      PERFORM * FROM dblink('t50_a', format('SELECT public.t50_step(%L, %L)', 'fails', x.k)) t(r text);
    END LOOP;
    PERFORM public.t50_eq(v_first, '1 2 3 4 5 6 7 8 9', 'R4 ' || x.one || ' and ' || x.two || ' at once: every try has a number of its own');
    PERFORM public.t50_eq((SELECT count(DISTINCT a.provider_idempotency_key) || ' of ' || count(*) FROM public.source_refund_attempts a WHERE a.refund_id = public.t50_id(x.k || '_ref') AND a.leg_type = 'buyer_refund'),
      '9 of 9', 'R4 and the provider never sees one twice');
  END LOOP;

  -- 3. Every pair of steps at once, with nothing held to order them, and then
  -- one more of each: one way out, whoever comes when.
  FOR n IN 1..30 LOOP
    v_k := 'm' || n;
    v_first := v_steps[1 + (n % 5)]; v_second := v_steps[1 + ((n / 5) % 5)];
    PERFORM dblink_send_query('t50_a', format('SELECT public.t50_step(%L, %L)', v_first, v_k));
    IF n % 3 = 0 THEN PERFORM pg_sleep((n % 7) * 0.001); END IF;
    PERFORM dblink_send_query('t50_b', format('SELECT public.t50_step(%L, %L)', v_second, v_k));
    SELECT r INTO v_a FROM dblink_get_result('t50_a') t(r text);
    PERFORM * FROM dblink_get_result('t50_a') t(r text);
    SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
    PERFORM * FROM dblink_get_result('t50_b') t(r text);
    PERFORM * FROM dblink('t50_a', format('SELECT public.t50_step(%L, %L)', v_steps[1 + (n % 4)], v_k)) t(r text);
    PERFORM * FROM dblink('t50_b', format('SELECT public.t50_step(%L, %L)', 'give', v_k)) t(r text);
    v_how := public.t50_how(v_k);
    -- Cash and a card refund that can still go out never stand together; the
    -- card payment of a returned refund is whole; a paid one has no cash.
    IF 'deadlock' IN (v_a, v_b) OR v_how LIKE 'failed%' OR (v_how LIKE '%given_back%') <> (v_how LIKE 'returned:%') OR v_how LIKE '%given_back%retried%'
       OR (SELECT count(*) FROM regexp_matches(v_how, 'given_back|paid_late', 'g')) > 1
       OR EXISTS (SELECT 1 FROM public.source_refunds sr WHERE sr.id = public.t50_id(v_k || '_ref')
           AND (sr.settled_elsewhere_at IS NOT NULL) <> (v_how LIKE 'returned:%'))
       OR (SELECT o.refunded_amount_cents FROM public.venue_orders o WHERE o.id = public.t50_id(v_k || '_car')) <> (CASE WHEN v_how LIKE 'refunded:%' THEN 900 ELSE 0 END) THEN
      RAISE EXCEPTION 'T5022 FAIL: R3 race % (% + %: % / %, %)', n, v_first, v_second, v_a, v_b, v_how;
    END IF;
    v_ways := v_ways || jsonb_build_object(split_part(v_how, ':', 1), COALESCE((v_ways->>split_part(v_how, ':', 1))::int, 0) + 1);
  END LOOP;
  PERFORM public.t50_ok(v_ways ?& ARRAY['returned', 'refunded', 'sent'], 'R3 30 races, one way out of each, and every way was met ' || v_ways::text);
  -- 4. Someone adds a payment to the check (its row is only pinned, not
  -- changed) as the provider's news lands: the check is still touched, so an
  -- open Till hears it.
  SELECT updated_at INTO v_was FROM public.venue_till_sales WHERE id = public.t50_id('kl');
  PERFORM dblink_exec('t50_a', 'BEGIN');
  PERFORM * FROM dblink('t50_a', 'SELECT 1 FROM public.venue_till_sales WHERE id = public.t50_id(''kl'') FOR KEY SHARE') t(r int);
  SELECT r INTO v_b FROM dblink('t50_b', 'SELECT public.t50_step(''paid'', ''kl'')') t(r text);
  PERFORM dblink_exec('t50_a', 'COMMIT');
  PERFORM public.t50_ok(v_b = 'counted' AND (SELECT updated_at > v_was FROM public.venue_till_sales WHERE id = public.t50_id('kl')), 'R4 the check is touched while a payment is being added to it');
  -- 5. The guest's details against the end of the wait, and then the cash.
  FOR x IN SELECT * FROM (VALUES
    ('de', 'details', 'end', 'sent in', 'not over', 'till_refund_not_failed', 'sent:', 'details came first: the card refund goes on, and there is no cash'),
    ('ed', 'end', 'details', 'over', 'refused', 'done', 'returned:failed,given_back', 'the wait ended first: late details are refused, and the cash is the only way'),
    ('oo', 'again', 'again', 'done', 'order_refund_not_failed', NULL, NULL, 'two people try an order''s refund again: one does')
  ) t(k, one, two, got_one, got_two, give, how, label) LOOP
    PERFORM dblink_exec('t50_a', 'BEGIN');
    SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_step(%L, %L)', x.one, x.k)) t(r text);
    PERFORM dblink_send_query('t50_b', format('SELECT public.t50_step(%L, %L)', x.two, x.k));
    PERFORM pg_sleep(0.3);
    IF dblink_is_busy('t50_b') <> 1 THEN RAISE EXCEPTION 'T5022 FAIL: R5 % did not wait for %', x.two, x.one; END IF;
    PERFORM dblink_exec('t50_a', 'COMMIT');
    SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
    PERFORM * FROM dblink_get_result('t50_b') t(r text);
    PERFORM public.t50_eq(v_a || ' / ' || v_b, x.got_one || ' / ' || x.got_two, 'R5 ' || x.label);
    IF x.give IS NOT NULL THEN
      SELECT r INTO v_b FROM dblink('t50_b', format('SELECT public.t50_step(''give2'', %L)', x.k)) t(r text);
      PERFORM public.t50_eq(v_b || ' / ' || public.t50_how(x.k), x.give || ' / ' || x.how, 'R5 then giving it back');
    END IF;
  END LOOP;
  PERFORM public.t50_eq((SELECT count(*) || ' ' || max(active_buyer_attempt_no) FROM public.source_refunds WHERE source_id = public.t50_id('oo')), '1 2', 'R5 one refund, one new try');
  -- 6. A phone order's refund stops while the bank opens a dispute on the same
  -- payment. Neither sees the other: the second waits, and what is stored
  -- counts both.
  FOR x IN SELECT * FROM (VALUES ('fd', 'fails', 'dispute'), ('df', 'dispute', 'fails')) t(k, one, two) LOOP
    PERFORM dblink_exec('t50_a', 'BEGIN');
    SELECT r INTO v_a FROM dblink('t50_a', format('SELECT public.t50_step(%L, %L)', x.one, x.k)) t(r text);
    PERFORM dblink_send_query('t50_b', format('SELECT public.t50_step(%L, %L)', x.two, x.k));
    PERFORM pg_sleep(0.3);
    PERFORM dblink_exec('t50_a', 'COMMIT');
    SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text);
    PERFORM * FROM dblink_get_result('t50_b') t(r text);
    PERFORM public.t50_eq(v_a || ' / ' || v_b || ' / ' || (SELECT refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id(x.k)), 'done / done / 0', 'R6 ' || x.one || ' and ' || x.two || ' at once: nothing to try while the bank decides');
    PERFORM * FROM dblink('t50_b', format('SELECT public.t50_step(''won'', %L)', x.k)) t(r text);
    PERFORM public.t50_eq((SELECT refund_failed_minor FROM public.venue_orders WHERE id = public.t50_id(x.k)), 900::bigint, 'R6 and the guest is owed again once the venue has won');
  END LOOP;
  PERFORM dblink_disconnect('t50_a');
  PERFORM dblink_disconnect('t50_b');
END $race$;

-- Two workers at once, a message each about one order: the second waits for the
-- first to be asked, and together they name what is owed (I-5022-MESSAGES-NEVER-NAME-MORE).
DO $told$
DECLARE
  v_conn text := format('dbname=%L user=%L password=%L host=%L port=%L', current_database(), current_user,
    current_setting('issue_5022.dblink_password'), host(inet_server_addr()), current_setting('port'));
  x record; v_a text; v_b text; c text; q text := 'SELECT public.issue_5022_order_refund_notice_amount(%L)'; m uuid[];
BEGIN
  FOREACH c IN ARRAY ARRAY['t50_a', 't50_b'] LOOP
    PERFORM dblink_connect(c, v_conn);
  END LOOP;
  FOR x IN SELECT * FROM (VALUES ('two', 1, 2, '$8.00 / wait', '$8.00 / nothing'), ('owt', 2, 1, '$3.00 / wait', '$3.00 / $5.00')) t(k, one, two, want, after) LOOP
    m := ARRAY(SELECT o.id FROM unnest(ARRAY[x.one, x.two]) WITH ORDINALITY w(n, i) JOIN public.source_refund_events e ON e.refund_id = public.t50_id(x.k || w.n || '_ref')
      JOIN public.notification_outbox o ON o.idempotency_key = 'buyer_till_refund_failed:order:' || e.id || ':email' ORDER BY w.i);
    PERFORM dblink_exec('t50_a', format('UPDATE public.notification_outbox SET status = ''processing'' WHERE id = ANY (%L::uuid[])', m));
    PERFORM dblink_exec('t50_a', 'BEGIN');
    SELECT r INTO v_a FROM dblink('t50_a', format(q, m[1])) t(r text);
    PERFORM dblink_send_query('t50_b', format(q, m[2]));
    PERFORM pg_sleep(0.3);
    PERFORM public.t50_ok(dblink_is_busy('t50_b') = 1, 'R7 the second is held until the first was asked');
    PERFORM dblink_exec('t50_a', 'COMMIT');
    SELECT r INTO v_b FROM dblink_get_result('t50_b') t(r text); PERFORM * FROM dblink_get_result('t50_b') t(r text);
    PERFORM public.t50_eq(v_a || ' / ' || COALESCE(v_b, 'nothing'), x.want, 'R7 ' || x.k || ': the first is on its way');
    PERFORM dblink_exec('t50_a', format('UPDATE public.notification_outbox SET status = ''done'' WHERE id = %L', m[1]));
    SELECT r INTO v_b FROM dblink('t50_b', format(q, m[2])) t(r text);
    PERFORM public.t50_eq(v_a || ' / ' || COALESCE(v_b, 'nothing'), x.after, 'R7 ' || x.k || ': it was sent, and together they name $8.00');
  END LOOP;
  PERFORM dblink_disconnect('t50_a'); PERFORM dblink_disconnect('t50_b');
END $told$;

-- Everything this suite made, in every table.
SET session_replication_role = replica;
DO $clean$
DECLARE
  v_brands uuid[] := ARRAY(SELECT v FROM public.t50_race_ids WHERE k IN ('brand', 'brand2'));
  v_all uuid[] := ARRAY(SELECT v FROM public.t50_race_ids);
  t record;
BEGIN
  DELETE FROM public.venue_till_refund_moves m USING public.venue_till_refunds r, public.venue_till_payments p, public.venue_till_sales s
  WHERE r.id = m.refund_id AND p.id = r.payment_id AND s.id = p.sale_id AND s.brand_id = ANY (v_brands);
  DELETE FROM public.venue_till_lines WHERE sale_id IN (SELECT id FROM public.venue_till_sales WHERE brand_id = ANY (v_brands));
  DELETE FROM public.venue_order_item_modifiers WHERE venue_order_item_id IN (SELECT i.id FROM public.venue_order_items i JOIN public.venue_orders o ON o.id = i.venue_order_id WHERE o.brand_id = ANY (v_brands));
  DELETE FROM public.venue_order_items WHERE venue_order_id IN (SELECT id FROM public.venue_orders WHERE brand_id = ANY (v_brands));
  -- Any row that names one of this suite's own ids (brands, venues, people,
  -- items, discounts, orders).
  FOR t IN SELECT c.table_name, string_agg(format('%I::text = ANY ($1::text[])', c.column_name), ' OR ') AS hit
           FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
           WHERE c.table_schema = 'public' AND c.udt_name IN ('uuid', 'text') AND x.table_type = 'BASE TABLE'
             AND c.table_name <> 't50_race_ids' GROUP BY c.table_name LOOP
    EXECUTE format('DELETE FROM public.%I WHERE %s', t.table_name, t.hit) USING v_all;
  END LOOP;
  DELETE FROM auth.users WHERE id = ANY (v_all);
  DELETE FROM public.feature_flags f WHERE NOT EXISTS (SELECT 1 FROM t50_flags s WHERE s.flag_key = f.flag_key);
  UPDATE public.feature_flags f SET is_enabled = s.is_enabled FROM t50_flags s WHERE s.flag_key = f.flag_key AND f.is_enabled <> s.is_enabled;
END $clean$;
SET session_replication_role = origin;
DO $drop$
DECLARE r regprocedure;
BEGIN
  FOR r IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 't50\_%' LOOP
    EXECUTE 'DROP FUNCTION ' || r;
  END LOOP;
END $drop$;
DROP TABLE public.t50_race_ids;
DROP SEQUENCE public.t50_code;
\echo 'issue #5022 till refund races: PASS'
