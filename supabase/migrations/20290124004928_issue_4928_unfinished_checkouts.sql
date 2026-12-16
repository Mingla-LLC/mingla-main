-- #4928 S1: unfinished checkouts — data model, capture, paid close, sweep, retention.
--
-- People who start buying a ticket on an event's checkout and do not pay are kept (as they type),
-- marked unfinished after 30 quiet minutes, and closed the moment they pay. Later slices of #4928
-- add the reminder emails (S2), the host Unfinished page (S3), Message / Message all (S4), the
-- early Meta checkout start (S5) and Admin + Work cards (S6).
--
--   1. feature_flags.checkout_recovery, OFF at apply. Off = the save writes nothing.
--   2. Tables: unfinished_checkouts, unfinished_checkout_messages, the two reminder-settings
--      tables and unfinished_checkout_attempts (per-attempt email-seen marker, no personal
--      data). RLS on, no policies, no anon / authenticated grants: service role only.
--   3. unfinished_checkout_save(p)          the one writer (edge unfinished-checkout, action save).
--      unfinished_checkout_rate_ok(hash)    per-IP save bucket on the #3872 TC-25 limiter table.
--      unfinished_checkout_link_session(..) ticket-checkout-create links the session it made.
--      unfinished_checkout_close_paid(order) closes every live record the order pays for.
--      unfinished_checkout_on_paid()        AFTER trigger on orders; never raises into the order.
--      unfinished_checkouts_sweep()         30 quiet min -> unfinished; books reminders (flag on);
--                                           backup paid match; 90-day retention. Row-isolated.
--      unfinished_checkout_resume(token)    the Finish booking link (tokens are minted in S2).
--   4. Cron unfinished-checkouts-sweep every 5 minutes (pure SQL, no secret).
--   5. Hosts no longer receive buyer contact for checkout sessions that never became an order:
--      the brand-team read policy on ticket_checkout_sessions is limited to sessions with an
--      order. Paid buyers stay visible to hosts through Orders, unchanged. Ships regardless of
--      the flag.
--
-- Before: select to_regclass('public.unfinished_checkouts');   -- null
-- After:  the table exists; select is_enabled from feature_flags where flag_key = 'checkout_recovery'; -- false
--         select jobname from cron.job where jobname = 'unfinished-checkouts-sweep';                 -- 1 row
--
-- ROLLBACK (manual):
--   SELECT cron.unschedule('unfinished-checkouts-sweep');
--   DROP TRIGGER IF EXISTS unfinished_checkout_on_paid ON public.orders;
--   DROP FUNCTION IF EXISTS public.unfinished_checkout_on_paid(), public.unfinished_checkouts_sweep(),
--     public.unfinished_checkout_close_paid(uuid), public.unfinished_checkout_save(jsonb),
--     public.unfinished_checkout_rate_ok(text), public.unfinished_checkout_link_session(uuid, uuid, uuid),
--     public.unfinished_checkout_resume(text), public.unfinished_checkout_paid_order_for(uuid);
--   DROP TABLE IF EXISTS public.unfinished_checkout_attempts, public.unfinished_checkout_messages, public.unfinished_checkouts,
--     public.event_checkout_reminder_settings, public.brand_checkout_reminder_settings;
--   DELETE FROM public.feature_flags WHERE flag_key = 'checkout_recovery';
--   ALTER POLICY "Brand team reads ticket_checkout_sessions" ON public.ticket_checkout_sessions
--     USING (biz_is_brand_member_for_read(brand_id, (SELECT auth.uid() AS uid)));   -- 20280707324423

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Mingla-wide switch. Off at apply: nothing saves until Seth switches it on in Admin.
-- ---------------------------------------------------------------------------
INSERT INTO public.feature_flags (flag_key, is_enabled, description)
VALUES ('checkout_recovery', false,
        '#4928: save unfinished checkouts, send reminders, early checkout-start. Off = none of it.')
ON CONFLICT (flag_key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.brand_checkout_reminder_settings (
  brand_id         uuid PRIMARY KEY REFERENCES public.brands(id) ON DELETE CASCADE,
  enabled          boolean NOT NULL DEFAULT true,                       -- D3-A: on by default
  first_after_min  integer NOT NULL DEFAULT 60   CHECK (first_after_min  IN (60, 120, 240)),
  second_after_min integer NOT NULL DEFAULT 1440 CHECK (second_after_min IN (720, 1440, 2880)),
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.event_checkout_reminder_settings (
  event_id         uuid PRIMARY KEY REFERENCES public.events(id) ON DELETE CASCADE,
  enabled          boolean,          -- NULL = follow the brand default
  first_after_min  integer CHECK (first_after_min IS NULL OR first_after_min IN (60, 120, 240)),
  second_after_min integer CHECK (second_after_min IS NULL OR second_after_min IN (720, 1440, 2880)),
  reminder2_discount_id uuid REFERENCES public.brand_discounts(id) ON DELETE SET NULL,  -- D4-B, off by default
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.unfinished_checkouts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unfinished_key     uuid NOT NULL,                       -- client-made, one per cart attempt
  event_id           uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  event_date_id      uuid REFERENCES public.event_dates(id) ON DELETE SET NULL,
  brand_id           uuid NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  buyer_user_id      uuid,                                -- signed-in buyer (no FK: auth schema)
  name               text CHECK (name IS NULL OR length(btrim(name)) BETWEEN 2 AND 80),
  email              text CHECK (email IS NULL OR (email = lower(btrim(email)) AND length(email) <= 254
                       AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
  phone_e164         text CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  phone_country      text CHECK (phone_country IS NULL OR phone_country ~ '^[A-Z]{2}$'),
  cart               jsonb NOT NULL CHECK (jsonb_typeof(cart) = 'object' AND octet_length(cart::text) <= 8192),
                       -- {lines:[{ticket_type_id, qty}], event_date_ids:[...]}; priced by the server
  cart_total_minor   bigint NOT NULL CHECK (cart_total_minor > 0),          -- free carts never stored
  currency           char(3) NOT NULL,
  step               text NOT NULL DEFAULT 'details' CHECK (step IN ('details','payment')),
  surface            text NOT NULL CHECK (surface IN ('web','native')),
  client_tz          text CHECK (client_tz IS NULL OR length(client_tz) <= 64),
  traffic            text NOT NULL DEFAULT 'none' CHECK (traffic IN ('mingla_ad','host_ad','none')),
  attribution_click_id text CHECK (attribution_click_id IS NULL OR length(attribution_click_id) <= 200),
  fbp text CHECK (fbp IS NULL OR length(fbp) <= 200), fbc text CHECK (fbc IS NULL OR length(fbc) <= 300),
  ttp text CHECK (ttp IS NULL OR length(ttp) <= 200), scid text CHECK (scid IS NULL OR length(scid) <= 200),
  ad_tracking_opt_out boolean NOT NULL DEFAULT false,
  -- never stored: raw IP address, user agent
  is_test            boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'open'
                       CHECK (status IN ('open','unfinished','paid','closed')),
  close_reason       text CHECK (close_reason IS NULL OR close_reason IN
                       ('sold_out','sales_closed','event_started','event_gone','expired','test','already_bought')),
  reminders_on       boolean NOT NULL DEFAULT true,       -- per-person "Stop reminders"
  reminders_stopped_at timestamptz,
  reminders_stopped_by uuid,
  resume_token_hash  text,                                -- sha256 hex of the Finish booking token
  resume_expires_at  timestamptz,
  came_back_at       timestamptz,
  checkout_session_id uuid REFERENCES public.ticket_checkout_sessions(id) ON DELETE SET NULL,
  order_id           uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  recovered          boolean NOT NULL DEFAULT false,
  recovered_minor    bigint CHECK (recovered_minor IS NULL OR recovered_minor >= 0),
  ad_start_sent_at   timestamptz,
  ad_start_response  jsonb NOT NULL DEFAULT '{}'::jsonb,
  work_card_id       uuid REFERENCES public.ops_work_cards(id) ON DELETE SET NULL,
  last_error         text,
  save_count         integer NOT NULL DEFAULT 1 CHECK (save_count BETWEEN 1 AND 500),
  scrubbed_at        timestamptz,                         -- D10: paid row reduced to the order link
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_activity_at   timestamptz NOT NULL DEFAULT now(),
  contact_saved_at   timestamptz,
  unfinished_at      timestamptz,
  paid_at            timestamptz,
  closed_at          timestamptz,
  CONSTRAINT unfinished_checkouts_one_key UNIQUE (event_id, unfinished_key),
  CONSTRAINT unfinished_checkouts_paid_shape CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
  CONSTRAINT unfinished_checkouts_recovered_shape CHECK (NOT recovered OR (status = 'paid' AND order_id IS NOT NULL))
);
-- One live record per person per event ("a second try updates it").
CREATE UNIQUE INDEX unfinished_checkouts_live_email ON public.unfinished_checkouts (event_id, email)
  WHERE email IS NOT NULL AND status IN ('open','unfinished');
CREATE UNIQUE INDEX unfinished_checkouts_live_phone ON public.unfinished_checkouts (event_id, phone_e164)
  WHERE phone_e164 IS NOT NULL AND status IN ('open','unfinished');
CREATE INDEX unfinished_checkouts_sweep_idx ON public.unfinished_checkouts (last_activity_at) WHERE status = 'open';
CREATE INDEX unfinished_checkouts_event_idx ON public.unfinished_checkouts (event_id, status);
CREATE INDEX unfinished_checkouts_user_idx  ON public.unfinished_checkouts (event_id, buyer_user_id) WHERE buyer_user_id IS NOT NULL;
CREATE INDEX unfinished_checkouts_session_idx ON public.unfinished_checkouts (checkout_session_id) WHERE checkout_session_id IS NOT NULL;
CREATE INDEX unfinished_checkouts_retention_idx ON public.unfinished_checkouts (coalesce(unfinished_at, last_activity_at));
CREATE UNIQUE INDEX unfinished_checkouts_token_idx ON public.unfinished_checkouts (resume_token_hash) WHERE resume_token_hash IS NOT NULL;

-- Timeline and send ledger: automatic reminders and host Messages.
CREATE TABLE public.unfinished_checkout_messages (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unfinished_id     uuid NOT NULL REFERENCES public.unfinished_checkouts(id) ON DELETE CASCADE,
  kind              text NOT NULL CHECK (kind IN ('reminder_1','reminder_2','host_message')),
  channel           text CHECK (channel IS NULL OR channel IN ('email','sms','push')),
  state             text NOT NULL DEFAULT 'scheduled' CHECK (state IN
                      ('scheduled','sent','skipped_host_message','skipped_rule','cancelled','failed')),
  skip_reason       text CHECK (skip_reason IS NULL OR length(skip_reason) <= 60),
  due_at            timestamptz,
  sent_at           timestamptz,
  outbox_id         uuid,                 -- notification_outbox row (reminders)
  campaign_id       uuid REFERENCES public.marketing_campaigns(id) ON DELETE SET NULL,
  campaign_group_id uuid,                 -- one message per person per Message all (D11)
  discount_id       uuid REFERENCES public.brand_discounts(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ucm_one_reminder UNIQUE NULLS NOT DISTINCT (unfinished_id, kind, campaign_group_id)
);
CREATE INDEX ucm_due_idx ON public.unfinished_checkout_messages (due_at) WHERE state = 'scheduled';
CREATE INDEX ucm_unfinished_idx ON public.unfinished_checkout_messages (unfinished_id);

-- One row per cart attempt (event, client key). It holds only whether this attempt has carried a
-- valid email, so adStart.fire is computed from this attempt's own history and never from whether
-- the person has bought or holds another live record (I-4928-SAVE-UNIFORM). No personal data.
CREATE TABLE public.unfinished_checkout_attempts (
  event_id       uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  unfinished_key uuid NOT NULL,
  email_seen_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, unfinished_key)
);
CREATE INDEX unfinished_checkout_attempts_created_idx ON public.unfinished_checkout_attempts (created_at);

ALTER TABLE public.unfinished_checkouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unfinished_checkout_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brand_checkout_reminder_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_checkout_reminder_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unfinished_checkout_attempts ENABLE ROW LEVEL SECURITY;
-- No policies, no grants to anon/authenticated: every read and write goes through the functions below.
REVOKE ALL ON public.unfinished_checkouts, public.unfinished_checkout_messages,
  public.brand_checkout_reminder_settings, public.event_checkout_reminder_settings,
  public.unfinished_checkout_attempts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.unfinished_checkouts, public.unfinished_checkout_messages,
  public.brand_checkout_reminder_settings, public.event_checkout_reminder_settings,
  public.unfinished_checkout_attempts TO service_role;

COMMENT ON TABLE public.unfinished_checkouts IS
  '#4928: a buyer who started an event checkout and has not paid. Service role only; hosts never read contact (I-4928-HOST-NO-CONTACT).';

-- ---------------------------------------------------------------------------
-- 3. Functions
-- ---------------------------------------------------------------------------

-- The paid order (amount > 0) this person already holds for the event, if any. One owner for
-- "has bought": the save (already_bought) and the sweep's backup match both read it.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_paid_order_for(p_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT o.id
    FROM public.unfinished_checkouts u
    JOIN public.orders o ON o.event_id = u.event_id
   WHERE u.id = p_id
     AND o.confirmed_at IS NOT NULL
     AND o.payment_status IN ('paid','partial_refund')
     AND COALESCE(o.buyer_total_cents, o.total_cents::bigint, 0) > 0
     AND ((u.checkout_session_id IS NOT NULL AND o.checkout_session_id = u.checkout_session_id)
       OR (u.buyer_user_id IS NOT NULL AND o.buyer_user_id = u.buyer_user_id)
       OR (u.email IS NOT NULL AND lower(btrim(o.buyer_email)) = u.email)
       OR (u.phone_e164 IS NOT NULL AND o.buyer_phone_e164 = u.phone_e164))
   ORDER BY o.confirmed_at DESC
   LIMIT 1
$fn$;

-- Closes every live record the order pays for (I-4928-PAID-LEAVES-UNFINISHED). Returns the count.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_close_paid(p_order_id uuid)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  o public.orders%ROWTYPE;
  r record;
  v_paid_at timestamptz;
  v_recovered boolean;
  v_counted boolean := false;
  v_n integer := 0;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND OR o.confirmed_at IS NULL OR o.payment_status NOT IN ('paid','partial_refund')
     OR COALESCE(o.buyer_total_cents, o.total_cents::bigint, 0) <= 0 THEN
    RETURN 0;
  END IF;
  v_paid_at := o.confirmed_at;
  FOR r IN
    SELECT u.id FROM public.unfinished_checkouts u
     WHERE u.event_id = o.event_id
       AND u.status IN ('open','unfinished')
       AND ((o.checkout_session_id IS NOT NULL AND u.checkout_session_id = o.checkout_session_id)
         OR (o.buyer_user_id IS NOT NULL AND u.buyer_user_id = o.buyer_user_id)
         OR (o.buyer_email IS NOT NULL AND u.email = lower(btrim(o.buyer_email)))
         OR (o.buyer_phone_e164 IS NOT NULL AND u.phone_e164 = o.buyer_phone_e164))
     ORDER BY u.created_at
     FOR UPDATE
  LOOP
    -- D9-A: recovered only when a reminder or host message was sent in the 7 days before paying.
    -- One order counts once, however many records it closes.
    v_recovered := NOT v_counted AND EXISTS (
      SELECT 1 FROM public.unfinished_checkout_messages m
       WHERE m.unfinished_id = r.id AND m.state = 'sent'
         AND m.sent_at IS NOT NULL
         AND m.sent_at <= v_paid_at AND m.sent_at > v_paid_at - interval '7 days');
    v_counted := v_counted OR v_recovered;
    UPDATE public.unfinished_checkouts
       SET status = 'paid', paid_at = v_paid_at, order_id = o.id,
           recovered = v_recovered,
           recovered_minor = CASE WHEN v_recovered THEN COALESCE(o.buyer_total_cents, o.total_cents::bigint) END,
           resume_token_hash = NULL, resume_expires_at = NULL, last_error = NULL
     WHERE id = r.id;
    UPDATE public.unfinished_checkout_messages
       SET state = 'cancelled'
     WHERE unfinished_id = r.id AND state = 'scheduled';
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$fn$;

-- AFTER trigger on orders. Never raises into the order write.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_on_paid()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
  IF NEW.confirmed_at IS NULL OR NEW.payment_status NOT IN ('paid','partial_refund') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.confirmed_at IS NOT NULL
     AND OLD.payment_status IN ('paid','partial_refund') THEN
    RETURN NEW;   -- already paid before this write; handled then
  END IF;
  BEGIN
    PERFORM public.unfinished_checkout_close_paid(NEW.id);
  EXCEPTION WHEN others THEN
    RAISE WARNING '#4928 unfinished_checkout_on_paid order=% failed: % %', NEW.id, SQLSTATE, SQLERRM;
  END;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS unfinished_checkout_on_paid ON public.orders;
CREATE TRIGGER unfinished_checkout_on_paid
  AFTER INSERT OR UPDATE OF confirmed_at, payment_status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.unfinished_checkout_on_paid();

-- Per-IP save bucket (a separate bucket on the #3872 TC-25 limiter table). 120 saves / 10 min.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_rate_ok(p_scope_hash text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_scope text;
  v_ok boolean;
BEGIN
  IF p_scope_hash IS NULL OR p_scope_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023';
  END IF;
  v_scope := 'unfinished_save:' || p_scope_hash;
  SELECT count(*) < 120 INTO v_ok
    FROM public.discount_code_attempts a
   WHERE a.scope_hash = v_scope AND a.failed_at > now() - interval '10 minutes';
  IF v_ok THEN
    INSERT INTO public.discount_code_attempts (scope_hash) VALUES (v_scope);
  END IF;
  RETURN v_ok;
END;
$fn$;

-- The one writer. The answer is identical for new, merged, already-bought, test, flag-off and
-- excluded saves (I-4928-SAVE-UNIFORM). adStart.fire reads only this attempt's own history
-- (unfinished_checkout_attempts), so it is the same for fresh, merged and already-bought people.
-- Test checkouts are never saved.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_save(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_event_id uuid; v_key uuid; v_date uuid; v_user uuid; v_total bigint;
  v_name text; v_email text; v_phone text; v_country text; v_currency text;
  v_step text; v_surface text; v_tz text; v_cart jsonb;
  v_click text; v_fbp text; v_fbc text; v_ttp text; v_scid text; v_optout boolean;
  v_ev record;
  v_by_key public.unfinished_checkouts%ROWTYPE;
  v_target public.unfinished_checkouts%ROWTYPE;
  v_row public.unfinished_checkouts%ROWTYPE;
  v_answer_id uuid;
  v_seen boolean;
  v_fire boolean := false;
  v_test boolean;
  v_bought boolean;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_event_id := (p->>'event_id')::uuid;
    v_key := (p->>'unfinished_key')::uuid;
    v_date := NULLIF(p->>'event_date_id', '')::uuid;
    v_user := NULLIF(p->>'buyer_user_id', '')::uuid;
    v_total := (p->>'cart_total_minor')::bigint;
    v_optout := COALESCE((p->>'ad_tracking_opt_out')::boolean, false);
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR datatype_mismatch THEN
    RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023';
  END;
  v_cart := p->'cart';
  v_step := COALESCE(p->>'step', 'details');
  v_surface := p->>'surface';
  IF v_event_id IS NULL OR v_key IS NULL OR v_cart IS NULL OR jsonb_typeof(v_cart) <> 'object'
     OR octet_length(v_cart::text) > 8192 OR v_step NOT IN ('details','payment')
     OR v_surface IS NULL OR v_surface NOT IN ('web','native') THEN
    RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023';
  END IF;

  -- A stable answer id per attempt; never the id of a record another attempt made.
  v_answer_id := md5('unfinished_checkout:' || v_event_id::text || ':' || v_key::text)::uuid;

  -- Contact fields are kept only when valid (half-typed values are dropped, never an error).
  v_name := NULLIF(btrim(COALESCE(p->>'name', '')), '');
  IF v_name IS NOT NULL AND length(v_name) NOT BETWEEN 2 AND 80 THEN v_name := NULL; END IF;
  v_email := lower(btrim(COALESCE(p->>'email', '')));
  IF length(v_email) > 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN v_email := NULL; END IF;
  v_phone := btrim(COALESCE(p->>'phone_e164', ''));
  IF v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN v_phone := NULL; END IF;
  v_country := upper(btrim(COALESCE(p->>'phone_country', '')));
  IF v_country !~ '^[A-Z]{2}$' OR v_phone IS NULL THEN v_country := NULL; END IF;
  v_currency := upper(btrim(COALESCE(p->>'currency', '')));
  v_tz := NULLIF(btrim(COALESCE(p->>'client_tz', '')), '');
  IF v_tz IS NOT NULL AND length(v_tz) > 64 THEN v_tz := NULL; END IF;
  v_click := left(NULLIF(btrim(COALESCE(p->>'attribution_click_id', '')), ''), 200);
  v_fbp := left(NULLIF(btrim(COALESCE(p->>'fbp', '')), ''), 200);
  v_fbc := left(NULLIF(btrim(COALESCE(p->>'fbc', '')), ''), 300);
  v_ttp := left(NULLIF(btrim(COALESCE(p->>'ttp', '')), ''), 200);
  v_scid := left(NULLIF(btrim(COALESCE(p->>'scid', '')), ''), 200);
  IF v_optout THEN v_click := NULL; v_fbp := NULL; v_fbc := NULL; v_ttp := NULL; v_scid := NULL; END IF;

  -- Writes nothing (same answer): flag off, private ticket link, bot, free cart, no field yet.
  IF NOT COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false)
     OR COALESCE((p->>'ticket_link')::boolean, false)
     OR COALESCE((p->>'bot')::boolean, false)
     OR v_total IS NULL OR v_total <= 0
     OR v_currency !~ '^[A-Z]{3}$'
     OR (v_name IS NULL AND v_email IS NULL AND v_phone IS NULL AND v_user IS NULL) THEN
    RETURN jsonb_build_object('saved', true, 'id', v_answer_id, 'resumeHint', false,
                              'adStart', jsonb_build_object('fire', false));
  END IF;

  -- Writes nothing (same answer): not a live, published, ticketed event; or a brand team member.
  SELECT e.id, e.brand_id, e.status, e.event_type, e.deleted_at INTO v_ev
    FROM public.events e WHERE e.id = v_event_id;
  IF NOT FOUND OR v_ev.deleted_at IS NOT NULL OR v_ev.status NOT IN ('scheduled','live')
     OR v_ev.event_type <> 'event'
     OR (v_user IS NOT NULL AND public.biz_is_brand_member_for_read(v_ev.brand_id, v_user)) THEN
    RETURN jsonb_build_object('saved', true, 'id', v_answer_id, 'resumeHint', false,
                              'adStart', jsonb_build_object('fire', false));
  END IF;
  IF v_date IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.event_dates d WHERE d.id = v_date AND d.event_id = v_event_id) THEN
    v_date := NULL;
  END IF;

  -- One writer per event at a time: merges by key or contact cannot race.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('unfinished_checkout:' || v_event_id::text, 0));

  SELECT * INTO v_by_key FROM public.unfinished_checkouts u
   WHERE u.event_id = v_event_id AND u.unfinished_key = v_key FOR UPDATE;

  -- adStart.fire: the first save of this attempt that carries a valid email, on the web. It reads
  -- this attempt's own history only, never another record, an order or a staff list, so it is
  -- the same for fresh, merged, already-bought and test people.
  SELECT a.email_seen_at IS NOT NULL INTO v_seen FROM public.unfinished_checkout_attempts a
   WHERE a.event_id = v_event_id AND a.unfinished_key = v_key FOR UPDATE;
  v_fire := v_email IS NOT NULL AND v_surface = 'web' AND NOT COALESCE(v_seen, false);
  INSERT INTO public.unfinished_checkout_attempts AS a (event_id, unfinished_key, email_seen_at)
  VALUES (v_event_id, v_key, CASE WHEN v_email IS NOT NULL THEN now() END)
  ON CONFLICT (event_id, unfinished_key)
  DO UPDATE SET email_seen_at = COALESCE(a.email_seen_at, EXCLUDED.email_seen_at);

  -- Test checkouts are never saved (same answer): this attempt's live record, if an earlier save
  -- made one, is removed with its messages.
  v_test := COALESCE(public.inbound_lead_is_test(v_email, v_name), false);
  IF v_test THEN
    IF v_by_key.id IS NOT NULL AND v_by_key.status IN ('open','unfinished') THEN
      DELETE FROM public.unfinished_checkouts WHERE id = v_by_key.id;
    END IF;
    RETURN jsonb_build_object('saved', true, 'id', v_answer_id, 'resumeHint', false,
                              'adStart', jsonb_build_object('fire', v_fire));
  END IF;

  v_bought := EXISTS (
    SELECT 1 FROM public.orders o
     WHERE o.event_id = v_event_id
       AND o.confirmed_at IS NOT NULL
       AND o.payment_status IN ('paid','partial_refund')
       AND COALESCE(o.buyer_total_cents, o.total_cents::bigint, 0) > 0
       AND ((v_user IS NOT NULL AND o.buyer_user_id = v_user)
         OR (v_email IS NOT NULL AND lower(btrim(o.buyer_email)) = v_email)
         OR (v_phone IS NOT NULL AND o.buyer_phone_e164 = v_phone)));

  IF v_by_key.id IS NOT NULL AND v_by_key.status NOT IN ('open','unfinished') THEN
    -- This attempt already paid or closed: nothing changes.
    RETURN jsonb_build_object('saved', true, 'id', v_answer_id, 'resumeHint', false,
                              'adStart', jsonb_build_object('fire', v_fire));
  END IF;

  IF v_bought THEN
    -- SC-B3: someone who already bought is never listed or reminded. Contact is not kept.
    IF v_by_key.id IS NULL THEN
      INSERT INTO public.unfinished_checkouts (id, unfinished_key, event_id, event_date_id, brand_id,
        buyer_user_id, cart, cart_total_minor, currency, step, surface, is_test, status, close_reason,
        closed_at, reminders_on)
      VALUES (v_answer_id, v_key, v_event_id, v_date, v_ev.brand_id, v_user, v_cart, v_total, v_currency,
        v_step, v_surface, v_test, 'closed', 'already_bought', now(), false);
    ELSE
      UPDATE public.unfinished_checkouts
         SET status = 'closed', close_reason = 'already_bought', closed_at = now(), reminders_on = false,
             name = NULL, email = NULL, phone_e164 = NULL, phone_country = NULL,
             resume_token_hash = NULL, resume_expires_at = NULL, last_activity_at = now()
       WHERE id = v_by_key.id;
      UPDATE public.unfinished_checkout_messages SET state = 'cancelled'
       WHERE unfinished_id = v_by_key.id AND state = 'scheduled';
    END IF;
    RETURN jsonb_build_object('saved', true, 'id', v_answer_id, 'resumeHint', false,
                              'adStart', jsonb_build_object('fire', v_fire));
  END IF;

  -- The live record for this person (email, then phone, then account).
  IF v_email IS NOT NULL THEN
    SELECT * INTO v_target FROM public.unfinished_checkouts u
     WHERE u.event_id = v_event_id AND u.email = v_email AND u.status IN ('open','unfinished') FOR UPDATE;
  END IF;
  IF v_target.id IS NULL AND v_phone IS NOT NULL THEN
    SELECT * INTO v_target FROM public.unfinished_checkouts u
     WHERE u.event_id = v_event_id AND u.phone_e164 = v_phone AND u.status IN ('open','unfinished') FOR UPDATE;
  END IF;
  IF v_target.id IS NULL AND v_user IS NOT NULL THEN
    SELECT * INTO v_target FROM public.unfinished_checkouts u
     WHERE u.event_id = v_event_id AND u.buyer_user_id = v_user AND u.status IN ('open','unfinished')
     ORDER BY u.created_at LIMIT 1 FOR UPDATE;
  END IF;

  IF v_target.id IS NOT NULL AND v_by_key.id IS NOT NULL AND v_target.id <> v_by_key.id THEN
    -- A second try for the same person: fold this attempt's partial record into theirs, keeping
    -- what this attempt typed earlier.
    v_name := COALESCE(v_name, v_by_key.name);
    IF v_phone IS NULL AND v_by_key.phone_e164 IS NOT NULL THEN
      v_phone := v_by_key.phone_e164; v_country := v_by_key.phone_country;
    END IF;
    v_user := COALESCE(v_user, v_by_key.buyer_user_id);
    DELETE FROM public.unfinished_checkouts WHERE id = v_by_key.id;
    v_row := v_target;
  ELSIF v_by_key.id IS NOT NULL THEN
    v_row := v_by_key;
  ELSE
    v_row := v_target;
  END IF;

  IF v_row.id IS NULL THEN
    INSERT INTO public.unfinished_checkouts (id, unfinished_key, event_id, event_date_id, brand_id,
      buyer_user_id, name, email, phone_e164, phone_country, cart, cart_total_minor, currency, step,
      surface, client_tz, attribution_click_id, fbp, fbc, ttp, scid, ad_tracking_opt_out, is_test,
      contact_saved_at)
    VALUES (v_answer_id, v_key, v_event_id, v_date, v_ev.brand_id, v_user, v_name, v_email, v_phone,
      v_country, v_cart, v_total, v_currency, v_step, v_surface, v_tz, v_click, v_fbp, v_fbc, v_ttp,
      v_scid, v_optout, v_test,
      CASE WHEN v_email IS NOT NULL OR v_phone IS NOT NULL THEN now() END)
    RETURNING * INTO v_row;
  ELSE
    -- Never take an email or phone that another live record of this event holds.
    IF v_email IS NOT NULL AND EXISTS (SELECT 1 FROM public.unfinished_checkouts u
         WHERE u.event_id = v_event_id AND u.email = v_email AND u.status IN ('open','unfinished')
           AND u.id <> v_row.id) THEN
      v_email := NULL;
    END IF;
    IF v_phone IS NOT NULL AND EXISTS (SELECT 1 FROM public.unfinished_checkouts u
         WHERE u.event_id = v_event_id AND u.phone_e164 = v_phone AND u.status IN ('open','unfinished')
           AND u.id <> v_row.id) THEN
      v_phone := NULL; v_country := NULL;
    END IF;
    UPDATE public.unfinished_checkouts u
       SET name = COALESCE(v_name, u.name),
           email = COALESCE(v_email, u.email),
           phone_e164 = COALESCE(v_phone, u.phone_e164),
           phone_country = CASE WHEN v_phone IS NOT NULL THEN v_country ELSE u.phone_country END,
           cart = v_cart, cart_total_minor = v_total, currency = v_currency,
           event_date_id = COALESCE(v_date, u.event_date_id),
           step = CASE WHEN u.step = 'payment' OR v_step = 'payment' THEN 'payment' ELSE 'details' END,
           buyer_user_id = COALESCE(u.buyer_user_id, v_user),
           client_tz = COALESCE(v_tz, u.client_tz),
           attribution_click_id = CASE WHEN v_optout THEN NULL ELSE COALESCE(v_click, u.attribution_click_id) END,
           fbp = CASE WHEN v_optout THEN NULL ELSE COALESCE(v_fbp, u.fbp) END,
           fbc = CASE WHEN v_optout THEN NULL ELSE COALESCE(v_fbc, u.fbc) END,
           ttp = CASE WHEN v_optout THEN NULL ELSE COALESCE(v_ttp, u.ttp) END,
           scid = CASE WHEN v_optout THEN NULL ELSE COALESCE(v_scid, u.scid) END,
           ad_tracking_opt_out = u.ad_tracking_opt_out OR v_optout,
           is_test = u.is_test OR v_test,
           save_count = LEAST(u.save_count + 1, 500),
           last_activity_at = now(),
           contact_saved_at = COALESCE(u.contact_saved_at,
             CASE WHEN v_email IS NOT NULL OR v_phone IS NOT NULL THEN now() END)
     WHERE u.id = v_row.id
     RETURNING * INTO v_row;
  END IF;

  RETURN jsonb_build_object('saved', true, 'id', v_answer_id, 'resumeHint', false,
                            'adStart', jsonb_build_object('fire', v_fire));
END;
$fn$;

-- ticket-checkout-create links the session it made to this attempt's live record (by key, else by
-- the session's buyer contact) and moves it to the payment step.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_link_session(p_key uuid, p_event uuid, p_session uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_id uuid;
  v_resp jsonb;
  s record;
BEGIN
  IF p_key IS NULL OR p_event IS NULL OR p_session IS NULL THEN
    RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT t.event_id, t.buyer_user_id, lower(btrim(t.buyer_email)) AS email, t.buyer_phone_e164 AS phone
    INTO s FROM public.ticket_checkout_sessions t WHERE t.id = p_session;
  IF NOT FOUND OR s.event_id IS DISTINCT FROM p_event THEN
    RETURN jsonb_build_object('linked', false);
  END IF;
  SELECT u.id INTO v_id FROM public.unfinished_checkouts u
   WHERE u.event_id = p_event AND u.unfinished_key = p_key AND u.status IN ('open','unfinished')
   FOR UPDATE;
  IF v_id IS NULL THEN
    SELECT u.id INTO v_id FROM public.unfinished_checkouts u
     WHERE u.event_id = p_event AND u.status IN ('open','unfinished')
       AND ((s.email IS NOT NULL AND u.email = s.email)
         OR (s.phone IS NOT NULL AND u.phone_e164 = s.phone)
         OR (s.buyer_user_id IS NOT NULL AND u.buyer_user_id = s.buyer_user_id))
     ORDER BY u.created_at LIMIT 1 FOR UPDATE;
  END IF;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('linked', false);
  END IF;
  UPDATE public.unfinished_checkouts
     SET checkout_session_id = p_session, step = 'payment', last_activity_at = now()
   WHERE id = v_id
   RETURNING ad_start_response INTO v_resp;
  RETURN jsonb_build_object('linked', true, 'id', v_id, 'adStartResponse', v_resp);
END;
$fn$;

-- The Finish booking link. Tokens are minted by the reminder sender (S2); stored only as a hash.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_resume(p_token text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_hash text;
  u public.unfinished_checkouts%ROWTYPE;
BEGIN
  IF p_token IS NULL OR length(p_token) NOT BETWEEN 32 AND 200 THEN
    RETURN jsonb_build_object('expired', true, 'eventId', NULL);
  END IF;
  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  SELECT * INTO u FROM public.unfinished_checkouts x WHERE x.resume_token_hash = v_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('expired', true, 'eventId', NULL);
  END IF;
  IF u.status NOT IN ('open','unfinished') OR u.resume_expires_at IS NULL OR u.resume_expires_at <= now() THEN
    RETURN jsonb_build_object('expired', true, 'eventId', u.event_id);
  END IF;
  UPDATE public.unfinished_checkouts SET came_back_at = now() WHERE id = u.id;
  RETURN jsonb_build_object('expired', false, 'eventId', u.event_id, 'eventDateId', u.event_date_id,
    'cart', u.cart, 'name', u.name, 'email', u.email, 'phone', u.phone_e164,
    'phoneCountry', u.phone_country);
END;
$fn$;

-- Every 5 minutes. Each row runs in its own sub-block ending with SET CONSTRAINTS ALL IMMEDIATE:
-- a failing row is marked and never rolls back the run (I-4928-SWEEP-ROW-ISOLATION).
CREATE OR REPLACE FUNCTION public.unfinished_checkouts_sweep()
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  r record;
  u public.unfinished_checkouts%ROWTYPE;
  v_flag boolean;
  v_order uuid;
  v_enabled boolean; v_first integer; v_second integer;
  v_marked integer := 0; v_paid integer := 0; v_tests integer := 0; v_booked integer := 0;
  v_failed integer := 0; v_deleted integer := 0; v_scrubbed integer := 0;
BEGIN
  v_flag := COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false);

  -- (1) Quiet for 30 minutes -> unfinished (or paid / closed test); (2) book reminders.
  FOR r IN
    SELECT x.id FROM public.unfinished_checkouts x
     WHERE x.status = 'open' AND x.last_activity_at < now() - interval '30 minutes'
     ORDER BY x.last_activity_at
     LIMIT 500
     FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      SELECT * INTO u FROM public.unfinished_checkouts WHERE id = r.id;
      v_order := public.unfinished_checkout_paid_order_for(u.id);
      IF v_order IS NOT NULL THEN
        PERFORM public.unfinished_checkout_close_paid(v_order);
        v_paid := v_paid + 1;
      ELSIF u.is_test THEN
        UPDATE public.unfinished_checkouts
           SET status = 'closed', close_reason = 'test', closed_at = now()
         WHERE id = u.id;
        v_tests := v_tests + 1;
      ELSE
        UPDATE public.unfinished_checkouts
           SET status = 'unfinished', unfinished_at = now(), last_error = NULL
         WHERE id = u.id;
        v_marked := v_marked + 1;
        IF v_flag AND u.email IS NOT NULL AND u.reminders_on THEN
          SELECT COALESCE(es.enabled, bs.enabled, true),
                 COALESCE(es.first_after_min, bs.first_after_min, 60),
                 COALESCE(es.second_after_min, bs.second_after_min, 1440)
            INTO v_enabled, v_first, v_second
            FROM (SELECT 1) one
            LEFT JOIN public.event_checkout_reminder_settings es ON es.event_id = u.event_id
            LEFT JOIN public.brand_checkout_reminder_settings bs ON bs.brand_id = u.brand_id;
          IF v_enabled THEN
            INSERT INTO public.unfinished_checkout_messages (unfinished_id, kind, channel, due_at)
            VALUES (u.id, 'reminder_1', 'email', now() + make_interval(mins => v_first)),
                   (u.id, 'reminder_2', 'email', now() + make_interval(mins => v_second))
            ON CONFLICT ON CONSTRAINT ucm_one_reminder DO NOTHING;
            v_booked := v_booked + 1;
          END IF;
        END IF;
      END IF;
      SET CONSTRAINTS ALL IMMEDIATE;
    EXCEPTION WHEN others THEN
      v_failed := v_failed + 1;
      UPDATE public.unfinished_checkouts
         SET last_error = left(SQLSTATE || ': ' || SQLERRM, 300)
       WHERE id = r.id;
    END;
  END LOOP;

  -- (4) Backup paid match: an unfinished record whose order the trigger missed.
  FOR r IN
    SELECT x.id FROM public.unfinished_checkouts x
     WHERE x.status = 'unfinished'
       AND public.unfinished_checkout_paid_order_for(x.id) IS NOT NULL
     LIMIT 500
     FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      PERFORM public.unfinished_checkout_close_paid(public.unfinished_checkout_paid_order_for(r.id));
      v_paid := v_paid + 1;
      SET CONSTRAINTS ALL IMMEDIATE;
    EXCEPTION WHEN others THEN
      v_failed := v_failed + 1;
      UPDATE public.unfinished_checkouts
         SET last_error = left(SQLSTATE || ': ' || SQLERRM, 300)
       WHERE id = r.id;
    END;
  END LOOP;

  -- (5) Retention (D10): 90 days after the person left. Paid records keep only the order link.
  WITH gone AS (
    DELETE FROM public.unfinished_checkouts x
     WHERE x.status <> 'paid'
       AND coalesce(x.unfinished_at, x.last_activity_at) < now() - interval '90 days'
    RETURNING 1)
  SELECT count(*) INTO v_deleted FROM gone;
  DELETE FROM public.unfinished_checkout_attempts x WHERE x.created_at < now() - interval '90 days';
  WITH scrubbed AS (
    UPDATE public.unfinished_checkouts x
       SET name = NULL, email = NULL, phone_e164 = NULL, phone_country = NULL, cart = '{}'::jsonb,
           attribution_click_id = NULL, fbp = NULL, fbc = NULL, ttp = NULL, scid = NULL,
           client_tz = NULL, resume_token_hash = NULL, resume_expires_at = NULL,
           scrubbed_at = now()
     WHERE x.status = 'paid' AND x.scrubbed_at IS NULL
       AND coalesce(x.unfinished_at, x.last_activity_at) < now() - interval '90 days'
    RETURNING 1)
  SELECT count(*) INTO v_scrubbed FROM scrubbed;

  RETURN jsonb_build_object('unfinished', v_marked, 'paid', v_paid, 'tests', v_tests,
    'booked', v_booked, 'failed', v_failed, 'deleted', v_deleted, 'scrubbed', v_scrubbed);
END;
$fn$;

REVOKE ALL ON FUNCTION public.unfinished_checkout_paid_order_for(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_close_paid(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_on_paid() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_rate_ok(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_save(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_link_session(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_resume(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkouts_sweep() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_paid_order_for(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_close_paid(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_rate_ok(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_save(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_link_session(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_resume(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkouts_sweep() TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Cron (pure SQL; no secret, no edge call)
-- ---------------------------------------------------------------------------
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'unfinished-checkouts-sweep') THEN
    PERFORM cron.unschedule('unfinished-checkouts-sweep');
  END IF;
  PERFORM cron.schedule('unfinished-checkouts-sweep', '*/5 * * * *',
    $job$SELECT public.unfinished_checkouts_sweep()$job$);
END
$cron$;

-- ---------------------------------------------------------------------------
-- 5. Hosts no longer receive contact for checkout sessions that never became an order.
--    Paid (and free-completed) sessions carry an order and stay readable; Orders is unchanged.
-- ---------------------------------------------------------------------------
ALTER POLICY "Brand team reads ticket_checkout_sessions" ON public.ticket_checkout_sessions
  USING (order_id IS NOT NULL
         AND public.biz_is_brand_member_for_read(brand_id, (SELECT auth.uid() AS uid)));

COMMIT;
