-- #5022: many small changes in random order, the same ones on every run. After
-- EVERY one, what each order says its guest still needs is compared with a
-- model that knows only what this file did, and with what "Try again" would do,
-- and no more of Mingla's fee went back than was taken (I-5022-FEE-NEVER-OVER-RETURNED).
-- Checks I-5022-ONE-RULE-FOR-WHAT-IS-OWED and I-5022-ASK-BEFORE-TRYING-AGAIN
-- where no single case was thought of.
-- MINGLA-INVARIANT: I-5022-ONE-RULE-FOR-WHAT-IS-OWED | issue #5022 | What a guest still needs back on an order is worked out by issue_5022_order_refund_ledger and nowhere else, from rows of that order only: its refunds, its payment's dashboard refunds and disputes, what Admin decided, and money given back on the Till payment it carries. refund_failed_minor always equals it, and a retry sends exactly it or is refused
\set ON_ERROR_STOP on
BEGIN;
\ir issue_5022_money.fixture.sql
\ir issue_5022_till_refund.fixture.sql
INSERT INTO t50_ids VALUES ('helper', gen_random_uuid());
INSERT INTO auth.users (id, email) VALUES (public.t50_id('helper'), 'helper@t5022-random.test');
INSERT INTO public.admin_users (id, email, role, status) VALUES (public.t50_id('helper'), 'helper@t5022-random.test', 'admin', 'active');

CREATE TEMP TABLE rr_order (n integer PRIMARY KEY, id uuid, provider text, src text, total bigint, closed boolean NOT NULL DEFAULT false) ON COMMIT DROP;
-- closed: Stripe made a refund of it that came back, so it takes no other (I-5022-CARD-CLOSED-IS-FINAL).
CREATE TEMP TABLE rr_ref (id uuid PRIMARY KEY, n integer, kind text, minor bigint, asked numeric, failed numeric, state text DEFAULT 'live', sent boolean DEFAULT false, sorted numeric, beside uuid[], final boolean NOT NULL DEFAULT false, back boolean NOT NULL DEFAULT false) ON COMMIT DROP;
-- final: sorted by Admin while the card was closed, which nothing opens again. back: made by the provider, and it came back.
-- beside: refunds on their way when this one was asked for, so not in its amount.
-- kind: dash (the provider's dashboard), cash, bank (a lost dispute). t: when. known: whether we heard.
CREATE TEMP TABLE rr_money (n integer, kind text, ref text, minor bigint, t numeric, known boolean) ON COMMIT DROP;
CREATE TEMP TABLE rr_dispute (n integer PRIMARY KEY, state text, t numeric) ON COMMIT DROP;
CREATE TEMP TABLE rr_count (what text PRIMARY KEY, times integer) ON COMMIT DROP;
CREATE TEMP TABLE rr_seed (x bigint) ON COMMIT DROP;
CREATE TEMP TABLE rr_debt (seq bigint GENERATED ALWAYS AS IDENTITY, id uuid, rest bigint) ON COMMIT DROP;
CREATE FUNCTION pg_temp.rr_note(p text) RETURNS void LANGUAGE sql AS $f$ INSERT INTO rr_count VALUES (p, 1) ON CONFLICT (what) DO UPDATE SET times = rr_count.times + 1 $f$;
CREATE FUNCTION pg_temp.rr_int(p integer) RETURNS integer LANGUAGE sql AS $f$
  UPDATE rr_seed SET x = (x * 1103515245 + 12345) % 2147483648 RETURNING (x / 65536 % p)::integer $f$;

-- The model: walk the order's own history once. p_all: also money we have not heard of.
CREATE FUNCTION pg_temp.rr_owed(p_n integer, p_all boolean DEFAULT false) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE
  h record; d record; v_beside uuid[]; v_over uuid[] := '{}'; v_give bigint; v_part bigint; v_room bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM rr_dispute x WHERE x.n = p_n AND x.state = 'open') THEN RETURN 0; END IF;
  DELETE FROM rr_debt;
  SELECT o.total - COALESCE((SELECT sum(r.minor) FROM rr_ref r WHERE r.n = p_n AND r.state <> 'failed'), 0) INTO v_room FROM rr_order o WHERE o.n = p_n;
  FOR h IN
    SELECT r.failed AS t, 1 AS k, r.id, r.minor FROM rr_ref r WHERE r.n = p_n AND r.state = 'failed'
    UNION ALL SELECT r.asked, 2, r.id, CASE r.kind WHEN 'rest' THEN r.minor ELSE 1000000000 END FROM rr_ref r WHERE r.n = p_n AND r.kind IN ('rest', 'whole')
    UNION ALL SELECT m.t, 3, NULL, m.minor FROM rr_money m WHERE m.n = p_n AND (m.known OR p_all)
    UNION ALL SELECT GREATEST(r.failed, r.sorted), 4, r.id, 0 FROM rr_ref r WHERE r.n = p_n AND r.state = 'failed' AND r.sorted IS NOT NULL
    ORDER BY 1, 2, 3
  LOOP
    IF h.k = 1 THEN INSERT INTO rr_debt (id, rest) VALUES (h.id, h.minor);
    ELSIF h.k = 4 THEN
      SELECT rest INTO v_part FROM rr_debt WHERE id = h.id;
      UPDATE rr_debt SET rest = 0 WHERE id = h.id;
      -- One that a later refund stood in for: what failed refunds still ask for is not sorted with it.
      IF h.id = ANY (v_over) THEN
        v_part := LEAST(v_part, GREATEST(0, v_room - (SELECT sum(x.rest) FROM rr_debt x) - COALESCE((SELECT sum(r.minor) FROM rr_ref r
          WHERE r.n = p_n AND r.state = 'failed' AND r.asked <= h.t AND r.id NOT IN (SELECT x.id FROM rr_debt x)), 0)));
      END IF;
      v_room := v_room - v_part;
    ELSE
      IF h.k = 3 THEN v_room := v_room - h.minor; END IF;
      v_give := h.minor;
      v_beside := CASE WHEN h.k = 2 THEN (SELECT r.beside FROM rr_ref r WHERE r.id = h.id) END;
      FOR d IN SELECT * FROM rr_debt WHERE id IS DISTINCT FROM h.id AND NOT id = ANY (COALESCE(v_beside, '{}')) ORDER BY seq LOOP
        IF h.k = 2 THEN v_over := v_over || d.id; END IF;
        v_part := LEAST(d.rest, v_give);
        UPDATE rr_debt SET rest = rest - v_part WHERE id = d.id;
        v_give := v_give - v_part;
      END LOOP;
    END IF;
  END LOOP;
  SELECT GREATEST(0, LEAST(v_room, COALESCE(sum(rest), 0))) INTO v_give FROM rr_debt;
  RETURN v_give;
END $f$;

CREATE FUNCTION pg_temp.rr_show(p_n integer) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.asked) FROM rr_ref x WHERE x.n = p_n), (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.t) FROM rr_money x WHERE x.n = p_n),
    (SELECT to_jsonb(x) FROM rr_dispute x WHERE x.n = p_n)) $f$;

-- What the provider would answer about this order's payment now.
CREATE FUNCTION pg_temp.rr_answer(p_n integer) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(x), '[]') FROM (
    SELECT jsonb_build_object('id', m.ref, 'amount', m.minor, 'state', 'processed', 'operationId', NULL, 'attemptNo', NULL,
      'madeAt', CASE WHEN m.t = 0 THEN now() - interval '3 days' ELSE clock_timestamp() END) AS x FROM rr_money m WHERE m.n = p_n AND m.kind = 'dash'
    UNION ALL SELECT jsonb_build_object('id', 're_' || r.id, 'amount', r.minor, 'state', CASE r.state WHEN 'failed' THEN 'failed_terminal' WHEN 'paid' THEN 'processed' ELSE 'provider_pending' END,
      'operationId', r.id, 'attemptNo', 1, 'madeAt', NULL) FROM rr_ref r WHERE r.n = p_n) y $f$;

CREATE FUNCTION pg_temp.rr_run(p_seed bigint, p_rounds integer, p_steps integer) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  o rr_order%ROWTYPE; r rr_ref%ROWTYPE; u record; v text; t numeric := 0; i integer; g integer; k text; v_key text;
  v_owed bigint; v_new bigint; v_minor bigint; v_said text; v_ok boolean; v_step text; v_ref text; v_seen bigint; v_got jsonb;
BEGIN
  DELETE FROM rr_seed; INSERT INTO rr_seed VALUES (p_seed);
  FOR g IN 1 .. p_rounds LOOP
    TRUNCATE rr_order, rr_ref, rr_money, rr_dispute;
    -- Two checks, dollars and naira, with two phone orders each. The second of
    -- each carries its check's card payment; other guests' money is on another.
    FOR i IN 1 .. 4 LOOP
      k := CASE WHEN i < 3 THEN 'rr' ELSE 'rn' END || p_seed || '_' || g;
      IF i IN (1, 3) THEN PERFORM public.t50_card(k, k, 50, 0, i = 3); PERFORM public.t50_card(k || 'x', k || 'x', 50, 0, i = 3); END IF;
      v_key := k || '_o' || i;
      PERFORM public.t50_order(v_key, CASE WHEN i < 3 THEN '[{"item":"bread","qty":1},{"item":"soda","qty":1},{"item":"cocktail","qty":1}]' ELSE '[{"item":"jollof","qty":1},{"item":"jollof","qty":2}]' END::jsonb);
      PERFORM public.t50_pay(public.t50_id(v_key));
      UPDATE public.venue_orders SET session_id = (SELECT s.session_id FROM public.venue_till_sales s WHERE s.id = public.t50_id(k)),
        till_payment_id = CASE WHEN i IN (2, 4) THEN public.t50_id(k || '_pay') END WHERE id = public.t50_id(v_key);
      INSERT INTO rr_order SELECT i, x.id, x.provider, COALESCE(x.stripe_payment_intent_id, x.paystack_reference), x.total_cents FROM public.venue_orders x WHERE x.id = public.t50_id(v_key);
      INSERT INTO t50_ids VALUES ('rr_owner' || g || '_' || i, public.t50_id(CASE WHEN i < 3 THEN 'owner' ELSE 'owner2' END));
    END LOOP;
    FOR i IN 1 .. p_steps LOOP
      t := t + 1;
      v_new := 1 + pg_temp.rr_int(4);
      SELECT * INTO STRICT o FROM rr_order x WHERE x.n = v_new;
      k := CASE WHEN o.n < 3 THEN 'rr' ELSE 'rn' END || p_seed || '_' || g;
      v := (ARRAY['item', 'item', 'item', 'whole', 'pending', 'pending', 'fails', 'fails', 'fails', 'fails', 'paid', 'dash', 'old dash', 'cash', 'other cash', 'dispute', 'sorted', 'not sorted',
        'again', 'again', 'again', 'unheard, again', 'admin again', 'old admin again'])[1 + pg_temp.rr_int(24)];
      v_step := format('seed %s round %s step %s: %s, order %s', p_seed, g, i, v, o.n);
      SELECT * INTO r FROM rr_ref x WHERE x.n = o.n AND CASE v WHEN 'pending' THEN x.state = 'live' WHEN 'fails' THEN x.state <> 'failed' WHEN 'paid' THEN x.state <> 'paid'
          AND x.minor <= o.total - COALESCE((SELECT sum(y.minor) FROM rr_ref y WHERE y.n = o.n AND y.state <> 'failed' AND y.id <> x.id), 0) - COALESCE((SELECT sum(m.minor) FROM rr_money m WHERE m.n = o.n AND m.kind = 'dash'), 0)
        ELSE x.state = 'failed' END AND NOT x.final ORDER BY (x.asked * 7919 + i * 104729 + x.minor) % 101, x.asked LIMIT 1;
      v_ok := FOUND;
      -- What the payment has left at the provider.
      v_minor := o.total - COALESCE((SELECT sum(y.minor) FROM rr_ref y WHERE y.n = o.n AND y.state <> 'failed'), 0) - COALESCE((SELECT sum(m.minor) FROM rr_money m WHERE m.n = o.n AND m.kind = 'dash'), 0);
      v_ref := 'dash_' || p_seed || '_' || g || '_' || i;
      IF v_ok THEN DELETE FROM t50_ids WHERE t50_ids.k = 'rrx_ref'; INSERT INTO t50_ids VALUES ('rrx_ref', r.id); END IF;
      IF v = 'item' THEN
        BEGIN
          v_said := (1 + pg_temp.rr_int(CASE WHEN o.n < 3 THEN 3 ELSE 2 END))::text;
          PERFORM public.t50_out(o.id, v_said::integer);
          PERFORM public.issue_4490_order_sold_out_resolve(o.id, ARRAY[public.t50_line(o.id, v_said::integer)], 'refund', NULL, public.t50_id('rr_owner' || g || '_' || o.n), NULL, 't5022-' || v_ref);
        EXCEPTION WHEN raise_exception OR SQLSTATE 'PT409' OR invalid_parameter_value OR object_not_in_prerequisite_state THEN CONTINUE;
        END;
      ELSIF v = 'whole' THEN
        CONTINUE WHEN EXISTS (SELECT 1 FROM rr_ref x WHERE x.n = o.n AND x.kind = 'whole'); -- An order is cancelled once.
        BEGIN PERFORM public.pg_venue_order_mint_refund(o.id, 'venue_order_guest_cancel', 'guest', NULL, 'The guest cancelled');
        EXCEPTION WHEN raise_exception OR SQLSTATE 'PT409' OR invalid_parameter_value OR object_not_in_prerequisite_state THEN CONTINUE;
        END;
      ELSIF v IN ('pending', 'fails', 'paid') THEN
        CONTINUE WHEN NOT v_ok;
        PERFORM public.t50_said('rrx', CASE v WHEN 'pending' THEN 'provider_pending' WHEN 'fails' THEN 'failed_terminal' ELSE 'processed' END, 'buyer_refund', v_ref, 'provider_status_confirmed');
        IF v = 'fails' THEN
          UPDATE rr_ref SET state = 'failed', back = r.sent, failed = CASE WHEN failed IS NULL OR r.sent THEN CASE WHEN kind = 'rest' AND NOT r.sent THEN asked ELSE t END ELSE failed END, sent = false, sorted = NULL WHERE id = r.id;
        ELSE UPDATE rr_ref SET state = CASE v WHEN 'paid' THEN 'paid' ELSE 'live' END, sent = true, back = false WHERE id = r.id;
        END IF;
        UPDATE rr_order SET closed = EXISTS (SELECT 1 FROM rr_ref x WHERE x.n = o.n AND x.back) WHERE n = o.n AND provider = 'stripe';
        -- Its share of Mingla's fee goes back too, now or after something else happened.
        IF v = 'paid' AND i % 3 > 0 AND (public.t50_ref('rrx')).fee_state NOT IN ('processed', 'not_required') THEN
          PERFORM public.t50_said('rrx', 'processed', 'application_fee_reversal', v_ref); PERFORM pg_temp.rr_note('fee');
        END IF;
      ELSIF v IN ('dash', 'old dash', 'unheard, again') AND v_minor > 1 THEN
        v_new := 1 + pg_temp.rr_int(v_minor::integer / 2);
        INSERT INTO rr_money VALUES (o.n, 'dash', v_ref, v_new, CASE v WHEN 'old dash' THEN 0 WHEN 'dash' THEN t ELSE t - 0.5 END, v = 'dash');
        IF v = 'dash' THEN
          PERFORM public.issue_5022_order_outside_refund(o.provider, o.src, CASE o.provider WHEN 'stripe' THEN 'acct_t5022' END, v_ref, v_new, NULL, false, NULL, true);
        END IF;
      ELSIF v IN ('cash', 'other cash') THEN
        v_new := 1 + pg_temp.rr_int(o.total::integer / 3);
        INSERT INTO public.venue_till_refunds (payment_id, amount_minor, method, reason, by_user_id, device_user_id, business_date, client_request_id, created_at)
        SELECT p.id, v_new, 'cash', 'Mistake', public.t50_id('owner'), public.t50_id('owner'), p.business_date, gen_random_uuid(), clock_timestamp()
        FROM public.venue_till_payments p WHERE p.id = public.t50_id(k || CASE v WHEN 'cash' THEN '_pay' ELSE 'x_pay' END);
        IF v = 'cash' THEN INSERT INTO rr_money VALUES (CASE WHEN o.n < 3 THEN 2 ELSE 4 END, 'cash', NULL, v_new, t, true); END IF;
      ELSIF v = 'dispute' THEN
        CONTINUE WHEN pg_temp.rr_int(2) = 0;
        v_said := COALESCE((SELECT CASE x.state WHEN 'open' THEN CASE WHEN pg_temp.rr_int(3) = 0 THEN 'lost' ELSE 'won' END ELSE 'open' END FROM rr_dispute x WHERE x.n = o.n), 'open');
        IF o.provider = 'stripe' THEN
          INSERT INTO public.stripe_disputes (stripe_dispute_id, stripe_charge_id, stripe_payment_intent_id, stripe_account_id, amount, currency, status, reason, raw_event, created_at)
          VALUES ('dp_' || o.id, 'ch_none_' || o.id, o.src, 'acct_t5022', o.total, 'usd', CASE v_said WHEN 'open' THEN 'needs_response' ELSE v_said END, 'fraudulent', '{}', clock_timestamp())
          ON CONFLICT (stripe_dispute_id) DO UPDATE SET status = EXCLUDED.status;
        ELSE
          INSERT INTO public.paystack_disputes (paystack_dispute_id, transaction_reference, amount_cents, currency, status, resolution, is_resolved, created_at)
          VALUES ('dp_' || o.id, o.src, o.total, 'ngn', CASE v_said WHEN 'open' THEN 'pending' ELSE 'resolved' END, CASE v_said WHEN 'won' THEN 'declined' WHEN 'lost' THEN 'merchant-accepted' END, v_said <> 'open', clock_timestamp())
          ON CONFLICT (paystack_dispute_id) DO UPDATE SET status = EXCLUDED.status, resolution = EXCLUDED.resolution, is_resolved = EXCLUDED.is_resolved;
        END IF;
        INSERT INTO rr_dispute VALUES (o.n, v_said, t) ON CONFLICT (n) DO UPDATE SET state = EXCLUDED.state;
        DELETE FROM rr_money m WHERE m.n = o.n AND m.kind = 'bank';
        IF v_said = 'lost' THEN INSERT INTO rr_money SELECT o.n, 'bank', NULL, o.total, x.t, true FROM rr_dispute x WHERE x.n = o.n; END IF;
      ELSIF v IN ('sorted', 'not sorted') THEN
        CONTINUE WHEN NOT v_ok;
        PERFORM public.admin_request_source_refund_action(r.id, CASE v WHEN 'sorted' THEN 'resolve_ops' ELSE 'escalate' END, 'Asked by the guest', public.t50_id('helper'), 'helper@t5022-random.test');
        UPDATE rr_ref SET sorted = CASE v WHEN 'sorted' THEN COALESCE(sorted, t) END, final = (SELECT s.settled_elsewhere_at IS NOT NULL FROM public.source_refunds s WHERE s.id = r.id) WHERE id = r.id RETURNING final INTO v_ok;
        IF v_ok AND NOT (o.closed AND v = 'sorted') THEN RAISE EXCEPTION 'T5022 FAIL: %: over for good while the card is open', v_step; END IF;
        IF v_ok THEN PERFORM pg_temp.rr_note('closed for good'); END IF;
      ELSIF v = 'old admin again' THEN
        CONTINUE WHEN NOT v_ok;
        PERFORM set_config('mingla.issue_5022_asked', '', true);
        BEGIN
          PERFORM public.admin_request_source_refund_action(r.id, 'retry_terminal', 'Asked by the guest', public.t50_id('helper'), 'helper@t5022-random.test');
          RAISE EXCEPTION 'T5022 FAIL: % was sent without asking the provider', v_step USING ERRCODE = 'XX000';
        EXCEPTION WHEN raise_exception OR SQLSTATE 'PT409' THEN NULL;
        END;
      ELSIF v = 'admin again' THEN
        CONTINUE WHEN NOT v_ok;
        v_owed := pg_temp.rr_owed(o.n, true);
        BEGIN PERFORM public.issue_5022_admin_refund_retry(r.id, 'Asked by the guest', public.t50_id('helper'), 'helper@t5022-random.test', pg_temp.rr_answer(o.n), 5000); v_said := NULL;
        EXCEPTION WHEN raise_exception OR SQLSTATE 'PT409' THEN v_said := SQLERRM;
        END;
        IF v_said IS NULL THEN
          IF r.minor > v_owed OR r.sorted IS NOT NULL OR o.closed THEN RAISE EXCEPTION 'T5022 FAIL: %: sent % when % was owed', v_step, r.minor, v_owed; END IF;
          UPDATE rr_ref SET state = 'live' WHERE id = r.id;
          UPDATE rr_money m SET known = true WHERE m.n = o.n;
        END IF;
      END IF;
      IF v IN ('again', 'unheard, again') THEN
        v_owed := pg_temp.rr_owed(o.n, true);
        v_seen := public.t50_seen_order(o.id);
        BEGIN SELECT public.issue_5022_order_refund_retry(o.id, public.t50_id('rr_owner' || g || '_' || o.n), gen_random_uuid(), pg_temp.rr_answer(o.n), v_seen, 5000) INTO v_got; v_said := NULL;
          -- Money that we had not heard of: nothing is sent, and staff tap again on the new amount.
          IF (v_got ? 'changed') <> (v_seen <> v_owed) THEN RAISE EXCEPTION 'T5022 FAIL: %: staff saw %, % is owed, and it answered %', v_step, v_seen, v_owed, v_got; END IF;
          IF v_got ? 'changed' THEN
            UPDATE rr_money m SET known = true WHERE m.n = o.n;
            PERFORM pg_temp.rr_note('changed');
            IF (SELECT y.refund_failed_minor FROM public.venue_orders y WHERE y.id = o.id) <> v_owed OR EXISTS (SELECT 1 FROM public.source_refunds s JOIN rr_ref x ON x.id = s.id WHERE s.source_id = o.id AND s.buyer_state = 'queued' AND x.state = 'failed') THEN
              RAISE EXCEPTION 'T5022 FAIL: %: the amount changed, and something was sent', v_step; END IF;
            v_said := 'nothing is left';
            IF v_owed > 0 THEN SELECT public.issue_5022_order_refund_retry(o.id, public.t50_id('rr_owner' || g || '_' || o.n), gen_random_uuid(), pg_temp.rr_answer(o.n), v_owed, 5000) INTO v_got; v_said := NULL; END IF;
          END IF;
          IF v_got ? 'cardClosed' THEN v_said := 'the card is closed'; UPDATE rr_money m SET known = true WHERE m.n = o.n; PERFORM pg_temp.rr_note('refused, closed'); END IF;
        EXCEPTION WHEN raise_exception OR SQLSTATE 'PT409' THEN v_said := SQLERRM;
        END;
        IF (v_said IS NULL) <> (v_owed >= CASE o.provider WHEN 'paystack' THEN 5000 ELSE 1 END AND NOT o.closed) THEN RAISE EXCEPTION 'T5022 FAIL: %: % is owed, and it answered %. %', v_step, v_owed, COALESCE(v_said, 'sent'), pg_temp.rr_show(o.n); END IF;
        IF v_said IS NULL THEN
          SELECT sum(s.buyer_refund_requested_cents) INTO v_new FROM public.source_refunds s LEFT JOIN rr_ref x ON x.id = s.id
          WHERE s.source_type = 'venue_menu_order' AND s.source_id = o.id AND s.buyer_state = 'queued' AND COALESCE(x.state, 'failed') = 'failed';
          IF v_new IS DISTINCT FROM v_owed OR v_owed > v_minor THEN RAISE EXCEPTION 'T5022 FAIL: %: sent % when % was owed and % left. %', v_step, v_new, v_owed, v_minor,
            pg_temp.rr_show(o.n); END IF;
          UPDATE rr_ref x SET state = 'live' FROM public.source_refunds s WHERE s.id = x.id AND s.source_id = o.id AND s.buyer_state = 'queued';
          UPDATE rr_money m SET known = true WHERE m.n = o.n;
          PERFORM pg_temp.rr_note('sent again');
        ELSIF v = 'unheard, again' AND EXISTS (SELECT 1 FROM rr_money m WHERE m.ref = v_ref) THEN
          -- Refused, so nothing was written: we hear of it now (or did, when only the amount changed).
          PERFORM public.issue_5022_order_outside_refund(o.provider, o.src, CASE o.provider WHEN 'stripe' THEN 'acct_t5022' END, v_ref, v_new, NULL, false, NULL, true);
          UPDATE rr_money m SET known = true WHERE m.ref = v_ref;
        END IF;
      END IF;
      -- Refunds asked for in this step. One transaction has one now(): give it this step's time.
      FOR u IN SELECT s.id, s.refund_kind, s.buyer_refund_requested_cents AS minor FROM public.source_refunds s WHERE s.source_type = 'venue_menu_order' AND s.source_id = o.id AND s.id NOT IN (SELECT x.id FROM rr_ref x) LOOP
        UPDATE public.source_refunds SET requested_at = clock_timestamp() WHERE id = u.id;
        INSERT INTO rr_ref (beside, id, n, kind, minor, asked) VALUES ((SELECT array_agg(x.id) FROM rr_ref x WHERE x.n = o.n AND x.state <> 'failed'), u.id, o.n, CASE WHEN u.refund_kind = 'venue_order_guest_cancel' THEN 'whole' WHEN v = 'item' THEN 'item' ELSE 'rest' END, u.minor, t);
        PERFORM public.issue_5022_order_refund_store(o.id);
      END LOOP;
      PERFORM pg_temp.rr_note(v);
      FOR u IN SELECT x.n, x.id, x.provider, x.closed, y.refund_card_closed AS says_closed, y.refund_failed_minor AS stored FROM rr_order x JOIN public.venue_orders y ON y.id = x.id ORDER BY x.n LOOP
        v_owed := pg_temp.rr_owed(u.n);
        IF u.stored <> v_owed THEN
          RAISE EXCEPTION 'T5022 FAIL: %: order % says %, the model says %. %', v_step, u.n, u.stored, v_owed, pg_temp.rr_show(u.n);
        END IF;
        IF u.closed <> u.says_closed THEN RAISE EXCEPTION 'T5022 FAIL: %: order % says closed %, the model says %. %', v_step, u.n, u.says_closed, u.closed, pg_temp.rr_show(u.n); END IF;
        -- I-5022-FEE-NEVER-OVER-RETURNED, and the money book says what the refund says.
        SELECT format('%s of %s', sum(x.fee_reversal_processed_cents), min(y.mingla_fee_cents + COALESCE(y.platform_service_fee_cents, 0))) INTO v_said
        FROM public.source_refunds x JOIN public.venue_orders y ON y.id = x.source_id WHERE x.source_id = u.id
        HAVING sum(x.fee_reversal_processed_cents) > min(y.mingla_fee_cents + COALESCE(y.platform_service_fee_cents, 0))
          OR bool_or(EXISTS (SELECT 1 FROM public.source_refund_ledger_allocations a WHERE a.refund_id = x.id
            AND a.amount_cents <> CASE a.allocation_type WHEN 'buyer_refund' THEN x.buyer_refund_requested_cents WHEN 'organizer_refund_liability' THEN x.organizer_refund_liability_cents ELSE x.fee_reversal_required_cents END));
        IF FOUND THEN RAISE EXCEPTION 'T5022 FAIL: %: order % gave back % of the fee, or its money book differs. %', v_step, u.n, v_said, pg_temp.rr_show(u.n); END IF;
        -- The button is there exactly when pressing it works.
        BEGIN
          SELECT public.issue_5022_order_refund_retry(u.id, public.t50_id('rr_owner' || g || '_' || u.n), gen_random_uuid(), '[]', public.t50_seen_order(u.id), 5000) INTO v_got;
          IF v_got ? 'cardClosed' THEN RAISE EXCEPTION 'the card is closed'; END IF;
          RAISE EXCEPTION 'worked' USING ERRCODE = 'P5022';
        EXCEPTION WHEN SQLSTATE 'P5022' OR SQLSTATE 'PT409' OR raise_exception THEN v_said := SQLERRM;
        END;
        IF (v_said = 'worked') <> (u.stored >= CASE u.provider WHEN 'paystack' THEN 5000 ELSE 1 END AND NOT u.closed) THEN RAISE EXCEPTION 'T5022 FAIL: %: order % says %, and trying again says %. %', v_step, u.n, u.stored, v_said,
          pg_temp.rr_show(u.n); END IF;
      END LOOP;
      PERFORM pg_temp.rr_note('steps');
    END LOOP;
  END LOOP;
END $f$;

SELECT pg_temp.rr_run(COALESCE(NULLIF(current_setting('t5022.seed', true), ''), '5022')::bigint, 6, 100);
SELECT public.t50_ok((SELECT times FROM rr_count WHERE what = 'steps') >= 250, 'R1 every random step left every order with what the model says');
SELECT public.t50_ok((SELECT count(*) FROM rr_count WHERE what IN ('fails', 'paid', 'dash', 'cash', 'other cash', 'dispute', 'sorted', 'not sorted', 'sent again', 'unheard, again', 'admin again', 'old admin again', 'whole', 'item', 'refused, closed', 'closed for good', 'fee')) = 17, 'R2 and all of them were tried');
DO $$ BEGIN RAISE NOTICE 'R3 %', (SELECT jsonb_object_agg(what, times) FROM rr_count); END $$;
ROLLBACK;
