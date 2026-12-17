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
--   6. (S2) Reminder emails: notification category unfinished_checkout_reminder (NOT
--      transactional, email only), unfinished_checkout_claim_due / _send_context / _begin_send /
--      _mark_message for the unfinished-checkout-remind edge function, per-message Finish booking
--      token hashes, the host's reminder settings (biz_checkout_reminder_settings_get / _set) and
--      cron unfinished-checkouts-remind every 5 minutes (vault-invoked like the forms sender).
--   7. (S3) The host's Unfinished tile, page and person sheet, and Orders' "After reminder":
--      biz_unfinished_checkout_summary / biz_unfinished_checkouts_list / biz_unfinished_checkout_stop /
--      biz_event_recovered_order_ids (marketing_manager+ to read, event_manager+ to stop; no contact),
--      over the internal unfinished_checkout_host_row / unfinished_checkout_host_brand.
--   8. (S4) Message / Message all (D11-A): Blast audience kind unfinished_checkouts (event-scoped);
--      biz_marketing_unfinished_quote_v1 (host, counts only); unfinished_checkout_message_prepare /
--      biz_marketing_unfinished_send_audience_v1 (paged) / _message_begin / _finish / _finalize /
--      _group_totals (service role, marketing-send send_unfinished_v1, resumable under a time
--      budget): one message per person per group by push, email, then SMS, and at most one host
--      message per person per event in unfinished_checkout_host_message_window() (24 h, pending
--      Seth); the next automatic reminder is skipped; marketing_messages.recipient_ref with no
--      recipient_email / recipient_phone; Message sends count in the Blast allowance
--      (biz_assert_brand_blast_allowance_v1, same blast_cap lock) and in biz_brand_blast_usage_v1.
--   9. (S5) Early checkout start (D8-C, counsel-gated): unfinished_checkout_ad_start_claim (live,
--      web, not test, not bought, once per record) and unfinished_checkout_ad_start_record for the
--      unfinished-checkout edge function; unfinished_checkout_link_session also pre-marks the
--      channels the early start sent as skipped/started_early on the new checkout session.
--  10. (S6) Admin page and Work cards (D7-A): the sweep resolves traffic from the stored click id
--      (unfinished_checkout_traffic) and makes ONE Work card per unfinished person with a phone on
--      an event in a live Mingla-run campaign through ops_auto_card_upsert
--      ('unfinished_checkout:<id>'; unfinished_checkout_make_card), row-isolated; the card closes
--      itself "Recovered · {amount}" on payment (trigger unfinished_checkout_card_on_paid) or when the
--      event starts (sweep). Staff-only (is_admin_user) admin_unfinished_checkouts_summary /
--      admin_unfinished_checkouts_people (no contact) / admin_checkout_recovery_set_enabled (reason
--      required, audited through admin_set_feature_flag). The switch stays OFF at apply.
--  11. Feature Guide entry checkout-recovery (planned, switched off): new key only, never written
--      over, no status above 'planned'. Idempotent: an existing key is left alone.
--   5. Hosts no longer receive buyer contact for checkout sessions that never became an order:
--      the brand-team read policy on ticket_checkout_sessions is limited to sessions with an
--      order. Paid buyers stay visible to hosts through Orders, unchanged. Ships regardless of
--      the flag.
--
-- Before: select to_regclass('public.unfinished_checkouts');   -- null
-- After:  the table exists; select is_enabled from feature_flags where flag_key = 'checkout_recovery'; -- false
--         (S6) select to_regprocedure('public.admin_unfinished_checkouts_summary(timestamptz,timestamptz,uuid,text)'); -- not null
--         select jobname from cron.job where jobname = 'unfinished-checkouts-sweep';                 -- 1 row
--
-- ROLLBACK (manual):
--   (11) DELETE FROM public.product_capabilities WHERE capability_key = 'checkout-recovery';
--     (its product_truth_audit rows go with it or stay as history).
--   (S6) DROP TRIGGER IF EXISTS unfinished_checkout_card_on_paid ON public.unfinished_checkouts;
--     DROP FUNCTION IF EXISTS public.admin_unfinished_checkouts_summary(timestamptz, timestamptz, uuid, text),
--     public.admin_unfinished_checkouts_people(uuid), public.admin_checkout_recovery_set_enabled(boolean, text),
--     public.unfinished_checkout_make_card(uuid), public.unfinished_checkout_card_on_paid(),
--     public.unfinished_checkout_card_close(uuid, text), public.unfinished_checkout_recovered_words(uuid),
--     public.unfinished_checkout_mingla_campaign(uuid), public.unfinished_checkout_traffic(text),
--     public.unfinished_checkout_email_unsubscribed(text, uuid), public.unfinished_checkout_money_words(bigint, text);
--     DROP INDEX IF EXISTS public.unfinished_checkouts_card_idx;
--     ALTER TABLE public.unfinished_checkouts DROP COLUMN IF EXISTS work_card_tried_at;
--     unfinished_checkouts_sweep is dropped below with the S1 functions. Open Work cards with
--     auto_key 'unfinished_checkout:%' stay on the board (close them there if wanted).
--   (S5) DROP FUNCTION IF EXISTS public.unfinished_checkout_ad_start_claim(uuid, uuid, text),
--     public.unfinished_checkout_ad_start_record(uuid, jsonb); unfinished_checkout_link_session is
--     dropped below with the S1 functions.
--   (S4) DROP FUNCTION IF EXISTS public.biz_marketing_unfinished_quote_v1(uuid, uuid[]),
--     public.unfinished_checkout_message_prepare(uuid, uuid, uuid[], uuid, jsonb),
--     public.unfinished_checkout_message_replay(uuid, uuid, uuid, uuid),
--     public.biz_marketing_unfinished_send_audience_v1(uuid, uuid, integer),
--     public.unfinished_checkout_message_begin(uuid, uuid, text),
--     public.unfinished_checkout_message_finish(uuid, boolean, text), public.unfinished_checkout_message_finalize(uuid),
--     public.unfinished_checkout_message_group_totals(uuid),
--     public.unfinished_checkout_message_pool(uuid, uuid[]), public.unfinished_checkout_waiting_pool(uuid, uuid[]),
--     public.unfinished_checkout_best_method(uuid, text[]), public.unfinished_checkout_reach(uuid),
--     public.unfinished_checkout_recently_messaged(uuid), public.unfinished_checkout_host_message_window(),
--     public.unfinished_checkout_budget_ok(uuid, text);
--     Restore mkt_claim_campaigns from 20280405004273.
--     Restore biz_assert_brand_blast_allowance_v1 and biz_brand_blast_usage_v1 from 20281230004656, then
--     drop unfinished_checkout_host_sends_this_month(uuid, text) and unfinished_checkout_host_groups_this_week(uuid).
--     Restore marketing_audiences_query_kind_valid and marketing_messages_recipient_present from
--     20280405004273 / 20260602000003; drop marketing_messages_ref_has_no_contact,
--     issue_4928_one_ref_row_per_campaign and marketing_messages.recipient_ref; restore
--     marketing_clicks_link_kind_check ('content','opt_out') from 20280522004273 after deleting 'finish' rows.
--   SELECT cron.unschedule('unfinished-checkouts-sweep'); SELECT cron.unschedule('unfinished-checkouts-remind');
--   DROP FUNCTION IF EXISTS public.biz_unfinished_checkout_summary(uuid),
--     public.biz_unfinished_checkouts_list(uuid, uuid, text), public.biz_unfinished_checkout_stop(uuid, uuid),
--     public.biz_event_recovered_order_ids(uuid), public.unfinished_checkout_host_row(uuid),
--     public.unfinished_checkout_host_brand(uuid, text);
--   DROP FUNCTION IF EXISTS public.unfinished_checkout_claim_due(integer),
--     public.unfinished_checkout_send_context(uuid), public.unfinished_checkout_occurrence_start(uuid), public.unfinished_checkout_begin_send(uuid, text, timestamptz, uuid),
--     public.unfinished_checkout_mark_message(uuid, text, text, timestamptz),
--     public.unfinished_checkout_code_fits_event(uuid, uuid),
--     public.biz_checkout_reminder_settings_get(uuid, uuid), public.biz_checkout_reminder_settings_set(jsonb),
--     public.unfinished_checkout_rate_ok(text, text);
--   DELETE FROM public.notification_categories WHERE key = 'unfinished_checkout_reminder';
--   DROP TRIGGER IF EXISTS unfinished_checkout_on_paid ON public.orders;
--   DROP FUNCTION IF EXISTS public.unfinished_checkout_on_paid(), public.unfinished_checkouts_sweep(),
--     public.unfinished_checkout_close_paid(uuid), public.unfinished_checkout_save(jsonb),
--     public.unfinished_checkout_link_session(uuid, uuid, uuid),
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
  claimed_at        timestamptz,          -- S2: the remind run that holds this row (10-min lease)
  resume_token_hash text,                 -- S2: sha256 hex of this message's Finish booking token
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ucm_one_reminder UNIQUE NULLS NOT DISTINCT (unfinished_id, kind, campaign_group_id)
);
CREATE INDEX ucm_due_idx ON public.unfinished_checkout_messages (due_at) WHERE state = 'scheduled';
CREATE INDEX ucm_unfinished_idx ON public.unfinished_checkout_messages (unfinished_id);
CREATE UNIQUE INDEX ucm_token_idx ON public.unfinished_checkout_messages (resume_token_hash)
  WHERE resume_token_hash IS NOT NULL;
CREATE INDEX ucm_sent_idx ON public.unfinished_checkout_messages (sent_at) WHERE state = 'sent';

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

-- Per-address save bucket (a separate bucket on the #3872 TC-25 limiter table). 120 saves / 10 min
-- per address (an IPv6 address counts by its /64, keyed by the edge function). Callers with no
-- platform address get their own generous bucket (2,000 / 10 min), like brand-form-submit's
-- 'unknown' bucket, so they never share an address's 120.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_rate_ok(p_scope_hash text, p_bucket text DEFAULT 'ip')
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_scope text;
  v_limit integer;
  v_ok boolean;
BEGIN
  IF p_scope_hash IS NULL OR p_scope_hash !~ '^[0-9a-f]{64}$'
     OR p_bucket IS NULL OR p_bucket NOT IN ('ip', 'unknown') THEN
    RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_bucket = 'unknown' THEN
    v_scope := 'unfinished_save_unknown:' || p_scope_hash;
    v_limit := 2000;
  ELSE
    v_scope := 'unfinished_save:' || p_scope_hash;
    v_limit := 120;
  END IF;
  SELECT count(*) < v_limit INTO v_ok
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
  -- S2 rework: a cart that chose exactly one of this event's dates records it as the occurrence
  -- (the web sends a multi-date pick only inside the cart). Several chosen dates stay in the cart.
  IF v_date IS NULL AND jsonb_typeof(v_cart->'event_date_ids') = 'array' THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(d.id))[1] END INTO v_date
      FROM public.event_dates d
     WHERE d.event_id = v_event_id
       AND d.id::text IN (SELECT lower(x) FROM jsonb_array_elements_text(v_cart->'event_date_ids') x);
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

-- The Finish booking link. Each reminder carries its own token (S2), stored only as a sha256 hash
-- on its message row; a record-level hash is honoured the same way. Reusable until the record's
-- resume_expires_at (24 h after Reminder 2, capped at the event start) or they pay (Q6).
CREATE OR REPLACE FUNCTION public.unfinished_checkout_resume(p_token text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_hash text;
  v_msg public.unfinished_checkout_messages%ROWTYPE;
  u public.unfinished_checkouts%ROWTYPE;
  v_code text;
BEGIN
  IF p_token IS NULL OR length(p_token) NOT BETWEEN 32 AND 200 THEN
    RETURN jsonb_build_object('expired', true, 'eventId', NULL);
  END IF;
  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  SELECT * INTO u FROM public.unfinished_checkouts x WHERE x.resume_token_hash = v_hash FOR UPDATE;
  IF NOT FOUND THEN
    SELECT * INTO v_msg FROM public.unfinished_checkout_messages m
     WHERE m.resume_token_hash = v_hash AND m.state = 'sent';
    IF FOUND THEN
      SELECT * INTO u FROM public.unfinished_checkouts x WHERE x.id = v_msg.unfinished_id FOR UPDATE;
    END IF;
  END IF;
  IF u.id IS NULL THEN
    RETURN jsonb_build_object('expired', true, 'eventId', NULL);
  END IF;
  IF u.status NOT IN ('open','unfinished') OR u.resume_expires_at IS NULL OR u.resume_expires_at <= now() THEN
    RETURN jsonb_build_object('expired', true, 'eventId', u.event_id);
  END IF;
  -- D4-B: the code the host attached to this reminder, while it is still a live code of the brand.
  IF v_msg.discount_id IS NOT NULL THEN
    SELECT d.code INTO v_code FROM public.brand_discounts d
     WHERE d.id = v_msg.discount_id AND d.brand_id = u.brand_id AND d.kind = 'code'
       AND d.status = 'active' AND d.deleted_at IS NULL AND (d.ends_at IS NULL OR d.ends_at > now());
  END IF;
  UPDATE public.unfinished_checkouts SET came_back_at = now() WHERE id = u.id;
  RETURN jsonb_build_object('expired', false, 'eventId', u.event_id, 'eventDateId', u.event_date_id,
    'cart', u.cart, 'name', u.name, 'email', u.email, 'phone', u.phone_e164,
    'phoneCountry', u.phone_country, 'discountCode', v_code);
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
REVOKE ALL ON FUNCTION public.unfinished_checkout_rate_ok(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_save(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_link_session(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_resume(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkouts_sweep() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_paid_order_for(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_close_paid(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_rate_ok(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_save(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_link_session(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_resume(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkouts_sweep() TO service_role;

-- ---------------------------------------------------------------------------
-- 3b. (S2) Reminder emails, the sender's database side, and the host's settings
-- ---------------------------------------------------------------------------

-- Email category. NOT transactional: can_send applies the 'marketing' email suppressions.
INSERT INTO public.notification_categories (key, section, is_transactional, urgency, default_channels, reach_mode, active)
VALUES ('unfinished_checkout_reminder', 'Purchases', false, 'normal', ARRAY['email']::text[], 'reach_once', true)
ON CONFLICT (key) DO NOTHING;

-- The start the reminder rules judge (SC-C2 "started" and "within 2 h of the start"):
--   1. the date(s) the person chose (event_date_id, else the cart's event_date_ids): the earliest;
--   2. no chosen date: the event's dates. The next one that starts 2 h or more from now; when
--      none does (every date has started or starts within 2 h), the latest start. A single-date
--      event therefore reads its one start, before and after it begins.
-- "No future date" is never "no start": null only when the event has no dates at all.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_occurrence_start(p_unfinished_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  u public.unfinished_checkouts%ROWTYPE;
  v_start timestamptz;
BEGIN
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = p_unfinished_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT min(d.start_at) INTO v_start FROM public.event_dates d
   WHERE d.event_id = u.event_id
     AND (d.id = u.event_date_id
       OR (jsonb_typeof(u.cart->'event_date_ids') = 'array'
           AND d.id::text IN (SELECT lower(x) FROM jsonb_array_elements_text(u.cart->'event_date_ids') x)));
  IF v_start IS NOT NULL THEN RETURN v_start; END IF;
  SELECT COALESCE(min(d.start_at) FILTER (WHERE d.start_at >= now() + interval '2 hours'), max(d.start_at))
    INTO v_start FROM public.event_dates d WHERE d.event_id = u.event_id;
  RETURN v_start;
END;
$fn$;

-- Everything the sender needs to decide and render one reminder, read fresh (spec §4.2 checks).
-- The sender applies the rules in order; this function only reports facts.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_send_context(p_message_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  m public.unfinished_checkout_messages%ROWTYPE;
  u public.unfinished_checkouts%ROWTYPE;
  v_ev record;
  v_brand record;
  v_enabled boolean; v_disc uuid;
  v_start timestamptz;
  v_prev timestamptz;
  v_r2_due timestamptz;
  v_quote_error text;
  v_sold_out boolean := false;
  v_lines jsonb;
  v_dates uuid[];
  v_disc_row jsonb;
BEGIN
  SELECT * INTO m FROM public.unfinished_checkout_messages WHERE id = p_message_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('messageId', p_message_id, 'missing', true); END IF;
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = m.unfinished_id;
  SELECT e.id, e.title, e.timezone, e.status, e.deleted_at, e.event_type INTO v_ev
    FROM public.events e WHERE e.id = u.event_id;
  SELECT b.id, b.name, b.slug, b.contact_email INTO v_brand FROM public.brands b WHERE b.id = u.brand_id;
  SELECT COALESCE(es.enabled, bs.enabled, true), es.reminder2_discount_id
    INTO v_enabled, v_disc
    FROM (SELECT 1) one
    LEFT JOIN public.event_checkout_reminder_settings es ON es.event_id = u.event_id
    LEFT JOIN public.brand_checkout_reminder_settings bs ON bs.brand_id = u.brand_id;

  -- The start the "started" and "within 2 h" rules judge (never null while the event has dates).
  v_start := public.unfinished_checkout_occurrence_start(u.id);

  -- Sold out: a cart line asks for more than the ticket has left (same reader as the public page).
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(u.cart->'lines', '[]'::jsonb)) l
      JOIN public.pg_public_ticket_types_remaining(u.event_id) r
        ON r.ticket_type_id = (l->>'ticket_type_id')::uuid
     WHERE r.remaining IS NOT NULL AND r.remaining < COALESCE((l->>'qty')::int, 1))
    INTO v_sold_out;

  -- Sales closed / event over: the checkout quote's own verdict (the same truth as checkout).
  v_lines := COALESCE((SELECT jsonb_agg(jsonb_build_object('ticketTypeId', l->>'ticket_type_id',
               'quantity', (l->>'qty')::int, 'paymentPlanChoice', 'full'))
             FROM jsonb_array_elements(COALESCE(u.cart->'lines', '[]'::jsonb)) l), '[]'::jsonb);
  v_dates := ARRAY(SELECT jsonb_array_elements_text(COALESCE(u.cart->'event_date_ids', '[]'::jsonb))::uuid);
  IF cardinality(v_dates) = 0 AND u.event_date_id IS NOT NULL THEN v_dates := ARRAY[u.event_date_id]; END IF;
  BEGIN
    PERFORM public.issue_3872_ticket_quote(u.event_id, v_lines,
      CASE WHEN cardinality(v_dates) > 0 THEN v_dates END, NULL, NULL, NULL, 'full', NULL,
      NULL, NULL, u.buyer_user_id, NULL, false);
  EXCEPTION WHEN others THEN
    v_quote_error := left(SQLERRM, 60);
  END;

  -- Rule 7: a host message sent after the previous reminder (or after they left, for Reminder 1).
  IF m.kind = 'reminder_2' THEN
    SELECT max(x.sent_at) INTO v_prev FROM public.unfinished_checkout_messages x
     WHERE x.unfinished_id = u.id AND x.kind = 'reminder_1' AND x.state = 'sent';
  END IF;
  v_prev := COALESCE(v_prev, u.unfinished_at, u.created_at);
  SELECT x.due_at INTO v_r2_due FROM public.unfinished_checkout_messages x
   WHERE x.unfinished_id = u.id AND x.kind = 'reminder_2';

  IF m.kind = 'reminder_2' AND v_disc IS NOT NULL THEN
    SELECT jsonb_build_object('id', d.id, 'code', d.code, 'valueType', d.value_type,
             'valueBps', d.value_bps, 'valueMinor', d.value_minor, 'currency', d.currency) INTO v_disc_row
      FROM public.brand_discounts d
     WHERE d.id = v_disc AND d.brand_id = u.brand_id AND d.kind = 'code' AND d.status = 'active'
       AND d.deleted_at IS NULL AND d.code IS NOT NULL AND (d.ends_at IS NULL OR d.ends_at > now())
       -- P3: never a code the checkout will not apply (discounts switched off for the brand).
       AND public.issue_3872_discounts_on(u.brand_id)
       AND public.unfinished_checkout_code_fits_event(d.id, u.event_id);
  END IF;

  RETURN jsonb_build_object(
    'messageId', m.id, 'kind', m.kind, 'state', m.state, 'dueAt', m.due_at,
    'unfinishedId', u.id, 'status', u.status, 'email', u.email, 'name', u.name,
    'remindersOn', u.reminders_on, 'clientTz', u.client_tz, 'cart', u.cart,
    'cartTotalMinor', u.cart_total_minor, 'currency', u.currency,
    'eventId', u.event_id, 'eventDateId', u.event_date_id, 'brandId', u.brand_id,
    'paid', public.unfinished_checkout_paid_order_for(u.id) IS NOT NULL,
    'flagOn', COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false),
    'remindersEnabled', COALESCE(v_enabled, true),
    'eventTitle', v_ev.title, 'eventTimezone', v_ev.timezone,
    'eventLive', v_ev.id IS NOT NULL AND v_ev.deleted_at IS NULL AND v_ev.status IN ('scheduled','live'),
    'occurrenceStart', v_start,
    'soldOut', COALESCE(v_sold_out, false), 'quoteError', v_quote_error,
    'unsubscribed', u.email IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.marketing_unsubscribes mu
        WHERE lower(mu.contact_email) = u.email AND mu.channel IN ('email','all')
          AND (mu.scope = 'global' OR (mu.scope = 'brand' AND mu.brand_id = u.brand_id)
               OR (mu.scope = 'account' AND mu.account_id IN (
                     SELECT b.account_id FROM public.brands b WHERE b.id = u.brand_id)))),
    'canSend', u.email IS NOT NULL AND public.can_send(NULL, 'unfinished_checkout_reminder', 'email', u.email),
    'hostMessageAfterPrevious', EXISTS (
       SELECT 1 FROM public.unfinished_checkout_messages x
        WHERE x.unfinished_id = u.id AND x.kind = 'host_message' AND x.state = 'sent' AND x.sent_at > v_prev),
    -- SC-C6 "2 per event" counts this address on this event, across its records.
    'remindersSentThisRecord', (SELECT count(*) FROM public.unfinished_checkout_messages x
        JOIN public.unfinished_checkouts y ON y.id = x.unfinished_id
        WHERE (y.id = u.id OR (u.email IS NOT NULL AND y.email = u.email AND y.event_id = u.event_id))
          AND x.kind IN ('reminder_1','reminder_2') AND x.state = 'sent'),
    'remindersSentToAddress7d', (SELECT count(*) FROM public.unfinished_checkout_messages x
        JOIN public.unfinished_checkouts y ON y.id = x.unfinished_id
        WHERE y.email = u.email AND x.kind IN ('reminder_1','reminder_2') AND x.state = 'sent'
          AND x.sent_at > now() - interval '7 days'),
    'reminder2DueAt', v_r2_due,
    'brandName', v_brand.name, 'brandSlug', v_brand.slug, 'brandContactEmail', v_brand.contact_email,
    'discount', v_disc_row,
    'ticketNames', COALESCE((SELECT jsonb_object_agg(tt.id::text, tt.name) FROM public.ticket_types tt
        WHERE tt.event_id = u.event_id), '{}'::jsonb));
END;
$fn$;

-- Claims due reminders (10-minute lease, SKIP LOCKED) and returns each one's send context.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_claim_due(p_limit integer DEFAULT 50)
RETURNS SETOF jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT x.id FROM public.unfinished_checkout_messages x
     WHERE x.state = 'scheduled' AND x.kind IN ('reminder_1','reminder_2')
       AND x.due_at <= now()
       AND (x.claimed_at IS NULL OR x.claimed_at < now() - interval '10 minutes')
     ORDER BY x.due_at
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.unfinished_checkout_messages SET claimed_at = now() WHERE id = r.id;
    RETURN NEXT public.unfinished_checkout_send_context(r.id);
  END LOOP;
END;
$fn$;

-- The last word before the provider: re-checks under a row lock that the person has not paid,
-- the record is still waiting, the message is still scheduled and the flag is on; then, under one
-- lock per address, the SC-C6 caps (2 per event, 4 in 7 days across events) and that an attached
-- code still applies; then marks it sent with its token hash. Returns false (and sends nothing)
-- otherwise. A cap refusal is recorded here as skipped_rule cap_event / cap_week. A provider
-- failure after this is recorded with unfinished_checkout_mark_message(..., 'failed').
CREATE OR REPLACE FUNCTION public.unfinished_checkout_begin_send(
  p_message_id uuid, p_token_hash text, p_resume_expires_at timestamptz, p_discount_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  m public.unfinished_checkout_messages%ROWTYPE;
  u public.unfinished_checkouts%ROWTYPE;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO m FROM public.unfinished_checkout_messages WHERE id = p_message_id FOR UPDATE;
  IF NOT FOUND OR m.state <> 'scheduled' OR m.kind NOT IN ('reminder_1','reminder_2') THEN RETURN false; END IF;
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = m.unfinished_id FOR UPDATE;
  IF u.status <> 'unfinished' OR NOT u.reminders_on OR u.email IS NULL
     OR public.unfinished_checkout_paid_order_for(u.id) IS NOT NULL
     OR NOT COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false) THEN
    RETURN false;
  END IF;
  -- SC-C6 under one lock per address: concurrent runs and sends in the same run queue here, and
  -- each count below takes a fresh snapshot after the lock, so it sees every send committed before
  -- it. A send in flight is already 'sent' (marked here, before the provider call), so it counts;
  -- a provider failure turns it 'failed' and frees the slot.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('unfinished_checkout_address:' || u.email, 0));
  IF (SELECT count(*) FROM public.unfinished_checkout_messages x
        JOIN public.unfinished_checkouts y ON y.id = x.unfinished_id
       WHERE (y.id = u.id OR (y.email = u.email AND y.event_id = u.event_id))
         AND x.kind IN ('reminder_1','reminder_2') AND x.state = 'sent') >= 2 THEN
    UPDATE public.unfinished_checkout_messages
       SET state = 'skipped_rule', skip_reason = 'cap_event', claimed_at = NULL WHERE id = m.id;
    RETURN false;
  END IF;
  IF (SELECT count(*) FROM public.unfinished_checkout_messages x
        JOIN public.unfinished_checkouts y ON y.id = x.unfinished_id
       WHERE y.email = u.email AND x.kind IN ('reminder_1','reminder_2') AND x.state = 'sent'
         AND x.sent_at > now() - interval '7 days') >= 4 THEN
    UPDATE public.unfinished_checkout_messages
       SET state = 'skipped_rule', skip_reason = 'cap_week', claimed_at = NULL WHERE id = m.id;
    RETURN false;
  END IF;
  -- P3: an attached code must still apply now (the brand's discounts on, the code live and fitting
  -- the event). Otherwise nothing is marked: the sender builds the email again without the code.
  IF p_discount_id IS NOT NULL AND NOT (
       public.issue_3872_discounts_on(u.brand_id)
       AND EXISTS (SELECT 1 FROM public.brand_discounts d
                    WHERE d.id = p_discount_id AND d.brand_id = u.brand_id AND d.kind = 'code'
                      AND d.status = 'active' AND d.deleted_at IS NULL AND d.code IS NOT NULL
                      AND (d.ends_at IS NULL OR d.ends_at > now()))
       AND public.unfinished_checkout_code_fits_event(p_discount_id, u.event_id)) THEN
    RETURN false;
  END IF;
  UPDATE public.unfinished_checkout_messages
     SET state = 'sent', sent_at = now(), claimed_at = NULL, resume_token_hash = p_token_hash,
         discount_id = p_discount_id, skip_reason = NULL
   WHERE id = m.id;
  UPDATE public.unfinished_checkouts
     SET resume_expires_at = GREATEST(COALESCE(resume_expires_at, p_resume_expires_at), p_resume_expires_at)
   WHERE id = u.id;
  RETURN true;
END;
$fn$;

-- Records a claimed reminder's outcome: skipped_rule / skipped_host_message with the reason,
-- failed (provider), or scheduled again with a new due time (quiet hours).
CREATE OR REPLACE FUNCTION public.unfinished_checkout_mark_message(
  p_message_id uuid, p_state text, p_reason text, p_due_at timestamptz DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_n integer;
BEGIN
  IF p_state NOT IN ('scheduled','skipped_rule','skipped_host_message','failed','cancelled')
     OR (p_state = 'scheduled' AND p_due_at IS NULL) THEN
    RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_state = 'failed' THEN
    -- Only a message this run marked sent can fail; its token stops working.
    UPDATE public.unfinished_checkout_messages
       SET state = 'failed', sent_at = NULL, resume_token_hash = NULL, claimed_at = NULL,
           skip_reason = left(p_reason, 60)
     WHERE id = p_message_id AND state = 'sent';
  ELSE
    UPDATE public.unfinished_checkout_messages
       SET state = p_state, claimed_at = NULL,
           due_at = CASE WHEN p_state = 'scheduled' THEN p_due_at ELSE due_at END,
           skip_reason = CASE WHEN p_state = 'scheduled' THEN skip_reason ELSE left(p_reason, 60) END
     WHERE id = p_message_id AND state = 'scheduled';
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END;
$fn$;

-- D4-B: a brand code that applies to this event (the whole brand, every event, this event, or one
-- of its ticket types).
CREATE OR REPLACE FUNCTION public.unfinished_checkout_code_fits_event(p_discount_id uuid, p_event_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.brand_discounts d
      JOIN public.events ev ON ev.id = p_event_id AND ev.brand_id = d.brand_id
     WHERE d.id = p_discount_id
       AND (d.scope_kind = 'brand'
         OR EXISTS (SELECT 1 FROM public.brand_discount_targets t
                     WHERE t.discount_id = d.id AND t.orphaned_at IS NULL
                       AND ((t.target_kind = 'listing_kind' AND t.listing_kind = 'event')
                         OR (t.target_kind = 'event' AND t.target_id = p_event_id)
                         OR (t.target_kind = 'ticket_type' AND t.target_id IN (
                               SELECT tt.id FROM public.ticket_types tt WHERE tt.event_id = p_event_id))))))
$fn$;

-- Host settings (Checkout reminders): read and write. Event rows win over the brand default.
-- Reading needs the rank that opens the event (or brand); writing needs event_manager (event) or
-- brand_admin (brand default). The code list carries no buyer data, and is returned only to ranks
-- the discounts table itself lets read codes (bd_read: rank >= marketing_manager, 20) and only
-- while the brand's discounts are on; anyone else gets the settings with no codes.
CREATE OR REPLACE FUNCTION public.biz_checkout_reminder_settings_get(p_brand_id uuid, p_event_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_brand uuid := p_brand_id;
  b public.brand_checkout_reminder_settings%ROWTYPE;
  e public.event_checkout_reminder_settings%ROWTYPE;
  v_codes_ok boolean;
BEGIN
  IF p_event_id IS NOT NULL THEN
    SELECT ev.brand_id INTO v_brand FROM public.events ev WHERE ev.id = p_event_id AND ev.deleted_at IS NULL;
    IF v_brand IS NULL OR (p_brand_id IS NOT NULL AND v_brand <> p_brand_id) THEN
      RAISE EXCEPTION 'event_not_found' USING ERRCODE = 'P0002';
    END IF;
  END IF;
  IF v_uid IS NULL OR v_brand IS NULL
     OR NOT public.biz_is_brand_member_for_read(v_brand, v_uid) THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501';
  END IF;
  v_codes_ok := COALESCE(public.biz_brand_effective_rank(v_brand, v_uid), 0) >= public.biz_role_rank('marketing_manager')
    AND public.issue_3872_discounts_on(v_brand);
  SELECT * INTO b FROM public.brand_checkout_reminder_settings WHERE brand_id = v_brand;
  IF p_event_id IS NOT NULL THEN
    SELECT * INTO e FROM public.event_checkout_reminder_settings WHERE event_id = p_event_id;
  END IF;
  RETURN jsonb_build_object(
    'brand', jsonb_build_object('enabled', COALESCE(b.enabled, true),
      'firstAfterMin', COALESCE(b.first_after_min, 60), 'secondAfterMin', COALESCE(b.second_after_min, 1440)),
    'event', CASE WHEN p_event_id IS NULL THEN NULL ELSE jsonb_build_object(
      'enabled', COALESCE(e.enabled, b.enabled, true),
      'firstAfterMin', COALESCE(e.first_after_min, b.first_after_min, 60),
      'secondAfterMin', COALESCE(e.second_after_min, b.second_after_min, 1440),
      'reminder2DiscountId', CASE WHEN v_codes_ok THEN e.reminder2_discount_id END,
      'followsBrand', e.event_id IS NULL) END,
    'codes', CASE WHEN p_event_id IS NULL OR NOT v_codes_ok THEN '[]'::jsonb ELSE COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', d.id, 'code', d.code, 'name', d.name,
               'valueType', d.value_type, 'valueBps', d.value_bps, 'valueMinor', d.value_minor,
               'currency', d.currency) ORDER BY d.code)
        FROM public.brand_discounts d
       WHERE d.brand_id = v_brand AND d.kind = 'code' AND d.status = 'active' AND d.deleted_at IS NULL
         AND d.code IS NOT NULL AND (d.ends_at IS NULL OR d.ends_at > now())
         AND public.unfinished_checkout_code_fits_event(d.id, p_event_id)), '[]'::jsonb) END);
END;
$fn$;

-- p: {brandId, eventId?, enabled, firstAfterMin, secondAfterMin, reminder2DiscountId?}.
-- With eventId it writes the event's row (event_manager); without, the brand default (brand_admin).
CREATE OR REPLACE FUNCTION public.biz_checkout_reminder_settings_set(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_brand uuid; v_event uuid; v_disc uuid;
  v_enabled boolean; v_first integer; v_second integer;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_brand := (p->>'brandId')::uuid;
    v_event := NULLIF(p->>'eventId', '')::uuid;
    v_disc := NULLIF(p->>'reminder2DiscountId', '')::uuid;
    v_enabled := (p->>'enabled')::boolean;
    v_first := (p->>'firstAfterMin')::integer;
    v_second := (p->>'secondAfterMin')::integer;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END;
  IF v_brand IS NULL OR v_enabled IS NULL OR v_first NOT IN (60, 120, 240)
     OR v_second NOT IN (720, 1440, 2880) THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  IF v_uid IS NULL THEN RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501'; END IF;
  IF v_event IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.events ev WHERE ev.id = v_event AND ev.brand_id = v_brand
                    AND ev.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'event_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF public.biz_brand_effective_rank(v_brand, v_uid) < public.biz_role_rank('event_manager') THEN
      RAISE EXCEPTION 'insufficient_event_permission' USING ERRCODE = '42501';
    END IF;
    -- D4-B: only this brand's live code that applies to this event, while its discounts are on.
    IF v_disc IS NOT NULL AND (NOT public.issue_3872_discounts_on(v_brand) OR NOT EXISTS (
         SELECT 1 FROM public.brand_discounts d
          WHERE d.id = v_disc AND d.brand_id = v_brand AND d.kind = 'code' AND d.status = 'active'
            AND d.deleted_at IS NULL AND d.code IS NOT NULL AND (d.ends_at IS NULL OR d.ends_at > now())
            AND public.unfinished_checkout_code_fits_event(d.id, v_event))) THEN
      RAISE EXCEPTION 'discount_not_allowed' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.event_checkout_reminder_settings AS s
      (event_id, enabled, first_after_min, second_after_min, reminder2_discount_id, updated_by, updated_at)
    VALUES (v_event, v_enabled, v_first, v_second, v_disc, v_uid, now())
    ON CONFLICT (event_id) DO UPDATE
      SET enabled = EXCLUDED.enabled, first_after_min = EXCLUDED.first_after_min,
          second_after_min = EXCLUDED.second_after_min,
          reminder2_discount_id = EXCLUDED.reminder2_discount_id,
          updated_by = v_uid, updated_at = now();
    -- Turning reminders off stops the ones already booked for this event.
    IF NOT v_enabled THEN
      UPDATE public.unfinished_checkout_messages m SET state = 'cancelled', skip_reason = 'host_off'
        FROM public.unfinished_checkouts u
       WHERE m.unfinished_id = u.id AND u.event_id = v_event AND m.state = 'scheduled'
         AND m.kind IN ('reminder_1','reminder_2');
    END IF;
  ELSE
    IF v_disc IS NOT NULL THEN RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023'; END IF;
    IF public.biz_brand_effective_rank(v_brand, v_uid) < public.biz_role_rank('brand_admin') THEN
      RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501';
    END IF;
    INSERT INTO public.brand_checkout_reminder_settings AS s
      (brand_id, enabled, first_after_min, second_after_min, updated_by, updated_at)
    VALUES (v_brand, v_enabled, v_first, v_second, v_uid, now())
    ON CONFLICT (brand_id) DO UPDATE
      SET enabled = EXCLUDED.enabled, first_after_min = EXCLUDED.first_after_min,
          second_after_min = EXCLUDED.second_after_min, updated_by = v_uid, updated_at = now();
  END IF;
  RETURN public.biz_checkout_reminder_settings_get(v_brand, v_event);
END;
$fn$;

REVOKE ALL ON FUNCTION public.unfinished_checkout_occurrence_start(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_send_context(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_claim_due(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_begin_send(uuid, text, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_mark_message(uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_code_fits_event(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.biz_checkout_reminder_settings_get(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.biz_checkout_reminder_settings_set(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_occurrence_start(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_send_context(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_claim_due(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_begin_send(uuid, text, timestamptz, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_mark_message(uuid, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_code_fits_event(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.biz_checkout_reminder_settings_get(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.biz_checkout_reminder_settings_set(jsonb) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3c. (S3) The host's Unfinished tile, page and person sheet, and Orders' "After reminder".
--
-- I-4928-HOST-NO-CONTACT: every function here answers with an explicit key list that holds no
-- email, phone, contact or wa key and no contact value. `reachableBy` is method names only.
-- Reads need the rank that opens the event's Orders from the tile page, marketing_manager (20)
-- and up: scanners (10) and non-members are refused. Stop reminders needs the rank that edits
-- the event (event_manager, 40). With the checkout_recovery flag off nobody is listed or counted.
-- ---------------------------------------------------------------------------

-- One waiting person as the host sees them. (Internal: not executable by anon or authenticated.)
-- status: unsubscribed > stopped > reminded > waiting. `reachableBy` is the Message reach itself
-- (unfinished_checkout_reach: unsubscribes AND email/SMS suppressions such as a STOP reply), and
-- 'unsubscribed' is exactly the people the Message quote counts in its k: they left a contact and
-- no method reaches them any more. So the sheet never offers Message to someone who replied STOP,
-- and the page's "{k} unsubscribed" and the rows' chips agree (S4 test P2-2).
CREATE OR REPLACE FUNCTION public.unfinished_checkout_host_row(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  u public.unfinished_checkouts%ROWTYPE;
  v_unsub boolean;
  v_email_unsub boolean;
  v_reach text[];
  v_sent_any boolean;
BEGIN
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Best method first (D11): push, email, SMS. Method names only, never the contact itself.
  v_reach := public.unfinished_checkout_reach(u.id);
  v_unsub := (u.email IS NOT NULL OR u.phone_e164 IS NOT NULL) AND cardinality(v_reach) = 0;
  -- The timeline's "Unsubscribed" line: when they unsubscribed from email.
  v_email_unsub := u.email IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.marketing_unsubscribes mu
     WHERE lower(mu.contact_email) = u.email AND mu.channel IN ('email','all')
       AND (mu.scope = 'global' OR (mu.scope = 'brand' AND mu.brand_id = u.brand_id)
            OR (mu.scope = 'account' AND mu.account_id IN (
                  SELECT b.account_id FROM public.brands b WHERE b.id = u.brand_id))));
  v_sent_any := EXISTS (SELECT 1 FROM public.unfinished_checkout_messages m
                         WHERE m.unfinished_id = u.id AND m.state = 'sent');
  RETURN jsonb_build_object(
    'id', u.id,
    'name', NULLIF(btrim(COALESCE(u.name, '')), ''),
    'cartLines', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'label', COALESCE(tt.name, 'Ticket'),
               'qty', GREATEST(COALESCE((x.elem->>'qty')::int, 1), 1)) ORDER BY x.ord)
        FROM jsonb_array_elements(COALESCE(u.cart->'lines', '[]'::jsonb)) WITH ORDINALITY AS x(elem, ord)
        LEFT JOIN public.ticket_types tt
          ON tt.event_id = u.event_id AND tt.id::text = x.elem->>'ticket_type_id'), '[]'::jsonb),
    'totalMinor', u.cart_total_minor,
    'currency', u.currency,
    'step', u.step,
    'leftAt', u.last_activity_at,
    'status', CASE WHEN v_unsub THEN 'unsubscribed'
                   WHEN NOT u.reminders_on THEN 'stopped'
                   WHEN v_sent_any THEN 'reminded'
                   ELSE 'waiting' END,
    'reachableBy', to_jsonb(v_reach),
    'nextReminder', (SELECT jsonb_build_object('kind', m.kind, 'dueAt', m.due_at)
                       FROM public.unfinished_checkout_messages m
                      WHERE m.unfinished_id = u.id AND m.state = 'scheduled'
                        AND m.kind IN ('reminder_1','reminder_2')
                      ORDER BY m.due_at LIMIT 1),
    'lastReminder', (SELECT jsonb_build_object('kind', m.kind, 'sentAt', m.sent_at)
                       FROM public.unfinished_checkout_messages m
                      WHERE m.unfinished_id = u.id AND m.state = 'sent'
                        AND m.kind IN ('reminder_1','reminder_2')
                      ORDER BY m.sent_at DESC LIMIT 1),
    'timeline', (
      SELECT COALESCE(jsonb_agg(t.item ORDER BY t.ts, t.ord), '[]'::jsonb) FROM (
        SELECT u.created_at AS ts, 1 AS ord,
               jsonb_build_object('at', u.created_at, 'kind', 'started') AS item
        UNION ALL
        SELECT u.last_activity_at, 2,
               jsonb_build_object('at', u.last_activity_at, 'kind', 'left', 'step', u.step)
        UNION ALL
        SELECT COALESCE(m.sent_at, m.due_at), 3,
               jsonb_build_object('at', COALESCE(m.sent_at, m.due_at),
                 'kind', CASE m.kind WHEN 'host_message' THEN 'messaged'
                                     WHEN 'reminder_1' THEN 'reminder_1' ELSE 'reminder_2' END,
                 'state', CASE WHEN m.state = 'sent' THEN 'sent' ELSE 'due' END)
          FROM public.unfinished_checkout_messages m
         WHERE m.unfinished_id = u.id
           AND (m.state = 'sent' OR (m.state = 'scheduled' AND m.kind <> 'host_message'))
           AND COALESCE(m.sent_at, m.due_at) IS NOT NULL
        UNION ALL
        SELECT u.reminders_stopped_at, 4,
               jsonb_build_object('at', u.reminders_stopped_at, 'kind', 'reminders_stopped')
         WHERE u.reminders_stopped_at IS NOT NULL
        UNION ALL
        SELECT y.ts, 5, jsonb_build_object('at', y.ts, 'kind', 'unsubscribed')
          FROM (SELECT min(mu.unsubscribed_at) AS ts FROM public.marketing_unsubscribes mu
                 WHERE v_email_unsub AND lower(mu.contact_email) = u.email
                   AND mu.channel IN ('email','all')) y
         WHERE y.ts IS NOT NULL
      ) t));
END;
$fn$;

-- The event's brand when the caller holds p_min_role on it; otherwise 42501. An unknown or
-- deleted event answers the same, so ids cannot be probed. (Internal.)
CREATE OR REPLACE FUNCTION public.unfinished_checkout_host_brand(p_event_id uuid, p_min_role text)
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_brand uuid;
BEGIN
  SELECT ev.brand_id INTO v_brand FROM public.events ev WHERE ev.id = p_event_id AND ev.deleted_at IS NULL;
  IF v_uid IS NULL OR v_brand IS NULL
     OR COALESCE(public.biz_brand_effective_rank(v_brand, v_uid), 0) < public.biz_role_rank(p_min_role) THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501';
  END IF;
  RETURN v_brand;
END;
$fn$;

-- The tile and the page's top card: {flagOn, waiting, reminded, paidAfterReminder,
-- recoveredMinor, currency, remindersOn}. Counts only: no person, no contact.
CREATE OR REPLACE FUNCTION public.biz_unfinished_checkout_summary(p_event_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_brand uuid;
  v_flag boolean;
  v_on boolean;
  v_waiting integer := 0;
  v_reminded integer := 0;
  v_paid integer := 0;
  v_recovered bigint := 0;
  v_currency text;
BEGIN
  v_brand := public.unfinished_checkout_host_brand(p_event_id, 'marketing_manager');
  v_flag := COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false);
  SELECT COALESCE(es.enabled, bs.enabled, true) INTO v_on
    FROM (SELECT 1) one
    LEFT JOIN public.event_checkout_reminder_settings es ON es.event_id = p_event_id
    LEFT JOIN public.brand_checkout_reminder_settings bs ON bs.brand_id = v_brand;
  IF v_flag THEN
    SELECT count(*), count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM public.unfinished_checkout_messages m WHERE m.unfinished_id = u.id AND m.state = 'sent'))
      INTO v_waiting, v_reminded
      FROM public.unfinished_checkouts u
     WHERE u.event_id = p_event_id AND u.status = 'unfinished' AND NOT u.is_test;
  END IF;
  -- What came back after a reminder stays, whatever the flag: it is history (the top card).
  SELECT count(*), COALESCE(sum(u.recovered_minor), 0), max(u.currency)
    INTO v_paid, v_recovered, v_currency
    FROM public.unfinished_checkouts u
   WHERE u.event_id = p_event_id AND u.status = 'paid' AND u.recovered AND NOT u.is_test;
  RETURN jsonb_build_object(
    'flagOn', v_flag, 'waiting', v_waiting, 'reminded', v_reminded,
    'paidAfterReminder', v_paid, 'recoveredMinor', v_recovered,
    'currency', upper(COALESCE(v_currency, (SELECT ev.currency FROM public.events ev WHERE ev.id = p_event_id))),
    'remindersOn', COALESCE(v_on, true));
END;
$fn$;

-- The page: people still waiting (status 'unfinished', not test), newest first, 50 a page.
-- p_after is the previous page's last id; p_query matches the name (case-insensitive).
-- {rows:[host rows], nextCursor, flagOn}. A paid person is never listed.
CREATE OR REPLACE FUNCTION public.biz_unfinished_checkouts_list(
  p_event_id uuid, p_after uuid DEFAULT NULL, p_query text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_flag boolean;
  v_cursor_at timestamptz;
  v_q text := NULLIF(btrim(COALESCE(p_query, '')), '');
  v_ids uuid[];
  v_more boolean;
BEGIN
  PERFORM public.unfinished_checkout_host_brand(p_event_id, 'marketing_manager');
  IF v_q IS NOT NULL AND length(v_q) > 80 THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  v_flag := COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false);
  IF NOT v_flag THEN
    RETURN jsonb_build_object('rows', '[]'::jsonb, 'nextCursor', NULL, 'flagOn', false);
  END IF;
  IF p_after IS NOT NULL THEN
    SELECT u.last_activity_at INTO v_cursor_at FROM public.unfinished_checkouts u
     WHERE u.id = p_after AND u.event_id = p_event_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023'; END IF;
  END IF;
  SELECT array_agg(z.id ORDER BY z.last_activity_at DESC, z.id DESC) INTO v_ids FROM (
    SELECT u.id, u.last_activity_at FROM public.unfinished_checkouts u
     WHERE u.event_id = p_event_id AND u.status = 'unfinished' AND NOT u.is_test
       AND (v_q IS NULL OR u.name ILIKE
              '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%')
       AND (p_after IS NULL OR (u.last_activity_at, u.id) < (v_cursor_at, p_after))
     ORDER BY u.last_activity_at DESC, u.id DESC
     LIMIT 51) z;
  v_ids := COALESCE(v_ids, ARRAY[]::uuid[]);
  v_more := cardinality(v_ids) > 50;
  IF v_more THEN v_ids := v_ids[1:50]; END IF;
  RETURN jsonb_build_object(
    'rows', COALESCE((SELECT jsonb_agg(public.unfinished_checkout_host_row(i.id) ORDER BY i.ord)
                        FROM unnest(v_ids) WITH ORDINALITY AS i(id, ord)), '[]'::jsonb),
    'nextCursor', CASE WHEN v_more THEN v_ids[50] END,
    'flagOn', true);
END;
$fn$;

-- Stop reminders for one person (the rank that edits the event). Cancels their scheduled
-- automatic reminders; a host Message is not touched. Idempotent. Answers the person's row.
CREATE OR REPLACE FUNCTION public.biz_unfinished_checkout_stop(p_event_id uuid, p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  u public.unfinished_checkouts%ROWTYPE;
BEGIN
  PERFORM public.unfinished_checkout_host_brand(p_event_id, 'event_manager');
  SELECT * INTO u FROM public.unfinished_checkouts
   WHERE id = p_id AND event_id = p_event_id AND status IN ('open','unfinished') AND NOT is_test
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF u.reminders_on THEN
    UPDATE public.unfinished_checkouts
       SET reminders_on = false, reminders_stopped_at = now(), reminders_stopped_by = auth.uid()
     WHERE id = u.id;
  END IF;
  UPDATE public.unfinished_checkout_messages
     SET state = 'cancelled', claimed_at = NULL, skip_reason = 'host_stopped'
   WHERE unfinished_id = u.id AND state = 'scheduled' AND kind IN ('reminder_1','reminder_2');
  RETURN public.unfinished_checkout_host_row(u.id);
END;
$fn$;

-- Orders' "After reminder" label: the event's order ids that count as recovered (D9-A).
CREATE OR REPLACE FUNCTION public.biz_event_recovered_order_ids(p_event_id uuid)
RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
  PERFORM public.unfinished_checkout_host_brand(p_event_id, 'marketing_manager');
  RETURN COALESCE((SELECT array_agg(DISTINCT u.order_id) FROM public.unfinished_checkouts u
                    WHERE u.event_id = p_event_id AND u.status = 'paid' AND u.recovered
                      AND NOT u.is_test AND u.order_id IS NOT NULL), ARRAY[]::uuid[]);
END;
$fn$;

REVOKE ALL ON FUNCTION public.unfinished_checkout_host_row(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_host_brand(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.biz_unfinished_checkout_summary(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.biz_unfinished_checkouts_list(uuid, uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.biz_unfinished_checkout_stop(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.biz_event_recovered_order_ids(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_host_row(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_host_brand(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.biz_unfinished_checkout_summary(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.biz_unfinished_checkouts_list(uuid, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.biz_unfinished_checkout_stop(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.biz_event_recovered_order_ids(uuid) TO authenticated, service_role;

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

-- S2: the reminder sender, invoked the way pg_cron invokes forms-automation-sender (vault
-- supabase_url + service_role_key; no new secret, no new env var). The function sends nothing
-- while the checkout_recovery flag is off.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'unfinished-checkouts-remind') THEN
    PERFORM cron.unschedule('unfinished-checkouts-remind');
  END IF;
  PERFORM cron.schedule('unfinished-checkouts-remind', '*/5 * * * *', $job$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1)
             || '/functions/v1/unfinished-checkout-remind',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets
                                        WHERE name = 'service_role_key' LIMIT 1)),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000)
  $job$);
END
$cron$;

-- ---------------------------------------------------------------------------
-- 5. Hosts no longer receive contact for checkout sessions that never became an order.
--    Paid (and free-completed) sessions carry an order and stay readable; Orders is unchanged.
-- ---------------------------------------------------------------------------
ALTER POLICY "Brand team reads ticket_checkout_sessions" ON public.ticket_checkout_sessions
  USING (order_id IS NOT NULL
         AND public.biz_is_brand_member_for_read(brand_id, (SELECT auth.uid() AS uid)));

-- ---------------------------------------------------------------------------
-- 8. (S4) Message and Message all (D11-A): a host messages people still waiting through Blast.
--    The host never sees an email or phone: the quote is counts only, the recipients are resolved
--    on the service role at send time, and marketing_messages rows for this audience store no
--    contact (recipient_ref = the unfinished record; I-4928-HOST-NO-CONTACT).
-- ---------------------------------------------------------------------------

-- The Blast audience kind (event-scoped). Every earlier kind is kept as 20280405004273 wrote it.
ALTER TABLE public.marketing_audiences
  DROP CONSTRAINT IF EXISTS marketing_audiences_query_kind_valid;
ALTER TABLE public.marketing_audiences
  ADD CONSTRAINT marketing_audiences_query_kind_valid CHECK (
    jsonb_typeof(query_definition)='object' AND (
      (query_definition->>'kind') IN ('brand_buyers','event_buyers','custom_segment','offering_send_group')
      OR (query_definition->>'kind' IN ('all_brand_people','brand_followers','brand_circle_extended')
        AND query_definition-ARRAY['kind','brand_id']='{}'::jsonb
        AND query_definition->>'brand_id'=brand_id::text
        AND is_system_generated)
      OR (query_definition='{"kind":"manual_group"}'::jsonb
        AND brand_id IS NOT NULL AND NOT is_system_generated)
      OR (query_definition->>'kind'='combined_sources'
        AND query_definition-ARRAY['kind','brand_id','sources']='{}'::jsonb
        AND query_definition->>'brand_id'=brand_id::text
        AND jsonb_typeof(query_definition->'sources')='array'
        AND jsonb_array_length(query_definition->'sources')>=1
        AND is_system_generated)
      OR (query_definition->>'kind'='unfinished_checkouts'
        AND query_definition-ARRAY['kind','brand_id','event_id','unfinished_ids']='{}'::jsonb
        AND query_definition->>'brand_id'=brand_id::text
        AND (query_definition->>'event_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND jsonb_typeof(query_definition->'unfinished_ids') IN ('array','null')
        AND is_system_generated)
    )
  ) NOT VALID;
ALTER TABLE public.marketing_audiences VALIDATE CONSTRAINT marketing_audiences_query_kind_valid;

-- marketing_messages rows for this audience carry the unfinished record id, never the contact.
ALTER TABLE public.marketing_messages ADD COLUMN IF NOT EXISTS recipient_ref uuid;
COMMENT ON COLUMN public.marketing_messages.recipient_ref IS
  '#4928 S4: the unfinished checkout a Message went to. Rows with it never hold recipient_email or recipient_phone (D6-B).';
ALTER TABLE public.marketing_messages DROP CONSTRAINT IF EXISTS marketing_messages_recipient_present;
ALTER TABLE public.marketing_messages ADD CONSTRAINT marketing_messages_recipient_present CHECK (
  recipient_email IS NOT NULL OR recipient_phone IS NOT NULL OR recipient_ref IS NOT NULL) NOT VALID;
ALTER TABLE public.marketing_messages VALIDATE CONSTRAINT marketing_messages_recipient_present;
ALTER TABLE public.marketing_messages DROP CONSTRAINT IF EXISTS marketing_messages_ref_has_no_contact;
ALTER TABLE public.marketing_messages ADD CONSTRAINT marketing_messages_ref_has_no_contact CHECK (
  recipient_ref IS NULL OR (recipient_email IS NULL AND recipient_phone IS NULL)) NOT VALID;
ALTER TABLE public.marketing_messages VALIDATE CONSTRAINT marketing_messages_ref_has_no_contact;
CREATE UNIQUE INDEX IF NOT EXISTS issue_4928_one_ref_row_per_campaign
  ON public.marketing_messages (campaign_id, recipient_ref) WHERE recipient_ref IS NOT NULL;

-- The Finish booking short link's click row is link_kind 'finish'. Campaign members read only
-- 'content' rows (marketing_clicks_select), so the resume token in it never reaches a host.
ALTER TABLE public.marketing_clicks DROP CONSTRAINT IF EXISTS marketing_clicks_link_kind_check;
ALTER TABLE public.marketing_clicks
  ADD CONSTRAINT marketing_clicks_link_kind_check CHECK (link_kind IN ('content', 'opt_out', 'finish'));

-- PENDING SETH CONFIRMATION (protective default, #4928 S4): at most one host message per person
-- per event in this window, across every Message and Message all. It is also what stops a send
-- retried under a new request id from reaching anyone twice. Change the window here only; a
-- zero window would remove that guarantee.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_host_message_window()
RETURNS interval
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT interval '24 hours'
$fn$;

-- True when this person (this record, or another record of the same email, phone or account on
-- the same event) got a host message inside the window. (Internal.)
CREATE OR REPLACE FUNCTION public.unfinished_checkout_recently_messaged(p_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT EXISTS (
    SELECT 1
      FROM public.unfinished_checkouts u
      JOIN public.unfinished_checkouts y
        ON y.event_id = u.event_id
       AND (y.id = u.id
         OR (u.email IS NOT NULL AND y.email = u.email)
         OR (u.phone_e164 IS NOT NULL AND y.phone_e164 = u.phone_e164)
         OR (u.buyer_user_id IS NOT NULL AND y.buyer_user_id = u.buyer_user_id))
      JOIN public.unfinished_checkout_messages m ON m.unfinished_id = y.id
     WHERE u.id = p_id AND m.kind = 'host_message' AND m.state = 'sent'
       AND m.sent_at > now() - public.unfinished_checkout_host_message_window())
$fn$;

-- The methods one person can get now, best first (push, email, SMS). Method names only. (Internal.)
-- Email: a valid address, no marketing_unsubscribes (global, the brand or its account) and no
-- marketing/all email suppression. SMS: a phone with no SMS/all unsubscribe and no STOP or other
-- marketing/all SMS suppression. A person who replied STOP and has no email gets nothing.
-- unfinished_checkouts.email is stored lower-case (its CHECK), so only the other side is folded.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_reach(p_id uuid)
RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  u public.unfinished_checkouts%ROWTYPE;
  v_account uuid;
  v_reach text[] := ARRAY[]::text[];
BEGIN
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = p_id;
  IF NOT FOUND THEN RETURN v_reach; END IF;
  SELECT b.account_id INTO v_account FROM public.brands b WHERE b.id = u.brand_id;
  IF u.buyer_user_id IS NOT NULL AND public.brand_form_push_eligible(u.buyer_user_id) THEN
    v_reach := v_reach || 'push'::text;
  END IF;
  IF u.email IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.marketing_unsubscribes mu
                      WHERE lower(btrim(mu.contact_email)) = u.email AND mu.channel IN ('email','all')
                        AND (mu.scope = 'global' OR (mu.scope = 'brand' AND mu.brand_id = u.brand_id)
                             OR (mu.scope = 'account' AND mu.account_id = v_account)))
     AND NOT EXISTS (SELECT 1 FROM public.channel_suppressions cs
                      WHERE cs.channel = 'email' AND lower(btrim(cs.contact)) = u.email
                        AND cs.scope IN ('marketing','all')
                        AND (cs.brand_id IS NULL OR cs.brand_id = u.brand_id)) THEN
    v_reach := v_reach || 'email'::text;
  END IF;
  IF u.phone_e164 IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.marketing_unsubscribes mu
                      WHERE mu.contact_phone = u.phone_e164 AND mu.channel IN ('sms','all')
                        AND (mu.scope = 'global' OR (mu.scope = 'brand' AND mu.brand_id = u.brand_id)
                             OR (mu.scope = 'account' AND mu.account_id = v_account)))
     AND NOT EXISTS (SELECT 1 FROM public.channel_suppressions cs
                      WHERE cs.channel = 'sms' AND cs.contact = u.phone_e164
                        AND cs.scope IN ('marketing','all')
                        AND (cs.brand_id IS NULL OR cs.brand_id = u.brand_id)) THEN
    v_reach := v_reach || 'sms'::text;
  END IF;
  RETURN v_reach;
END;
$fn$;

-- The one method a person gets from the methods the host left on (D11-A), or NULL. (Internal.)
CREATE OR REPLACE FUNCTION public.unfinished_checkout_best_method(p_id uuid, p_methods text[])
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT m FROM unnest(public.unfinished_checkout_reach(p_id)) WITH ORDINALITY AS r(m, ord)
   WHERE m = ANY (COALESCE(p_methods, ARRAY[]::text[]))
   ORDER BY ord LIMIT 1
$fn$;

-- People still waiting on this event: not test, not paid, and (for one person) the ids picked.
-- (Internal.) The Message pool is this minus anyone messaged inside the window.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_waiting_pool(p_event_id uuid, p_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT u.id FROM public.unfinished_checkouts u
   WHERE u.event_id = p_event_id AND u.status = 'unfinished' AND NOT u.is_test
     AND (p_ids IS NULL OR u.id = ANY (p_ids))
     AND public.unfinished_checkout_paid_order_for(u.id) IS NULL
$fn$;

CREATE OR REPLACE FUNCTION public.unfinished_checkout_message_pool(p_event_id uuid, p_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT p.id FROM public.unfinished_checkout_waiting_pool(p_event_id, p_ids) AS p(id)
   WHERE NOT public.unfinished_checkout_recently_messaged(p.id)
$fn$;

-- The composer's header and the page's Message all: counts only, never a person's contact
-- (marketing_manager+, the Blast rank).
--   waiting           still waiting (not paid, not test)
--   recentlyMessaged  of those, messaged by the host inside the window (left out)
--   byPush/byEmail/bySms  the rest, by the one best method each would get
--   reachable         byPush + byEmail + bySms (the n of "Message all {n}")
--   unsubscribed      left a contact but every one is unsubscribed, STOP or suppressed (the k);
--                     the same people the page's rows mark 'unsubscribed' (S4 test P2-2), so it
--                     is counted before the window
--   leftOut           everyone else left out (unsubscribed plus nothing to reach them by)
--   personName        only when exactly one person was asked for (names show as typed, Seth 16 Dec)
--   reachBy           the reachable people (byPush + byEmail + bySms) by EVERY method each can
--                     get, keyed 'push+email', 'sms', ... (best first): the composer's Review
--                     counts only the people the methods left on reach (S4 test P2-3)
CREATE OR REPLACE FUNCTION public.biz_marketing_unfinished_quote_v1(
  p_event_id uuid, p_unfinished_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_flag boolean;
  v_waiting integer := 0;
  v_recent integer := 0;
  v_push integer := 0;
  v_email integer := 0;
  v_sms integer := 0;
  v_unsub integer := 0;
  v_none integer := 0;
  v_name text;
  v_reach_by jsonb := '{}'::jsonb;
BEGIN
  PERFORM public.unfinished_checkout_host_brand(p_event_id, 'marketing_manager');
  IF p_unfinished_ids IS NOT NULL AND cardinality(p_unfinished_ids) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  v_flag := COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false);
  IF v_flag THEN
    -- Everyone waiting falls in exactly one bucket: unsubscribed or nothing to reach them by
    -- (whatever the window), else messaged inside the window, else their best method.
    WITH b AS MATERIALIZED (
      SELECT public.unfinished_checkout_reach(u.id) AS r,
             public.unfinished_checkout_recently_messaged(u.id) AS recent,
             (u.email IS NOT NULL OR u.phone_e164 IS NOT NULL) AS has_contact
        FROM public.unfinished_checkout_waiting_pool(p_event_id, p_unfinished_ids) AS p(id)
        JOIN public.unfinished_checkouts u ON u.id = p.id),
    k AS (
      SELECT array_to_string(b.r, '+') AS combo, count(*) AS n
        FROM b WHERE cardinality(b.r) > 0 AND NOT b.recent GROUP BY 1)
    SELECT (SELECT count(*) FROM b),
           (SELECT count(*) FROM b WHERE cardinality(b.r) > 0 AND b.recent),
           (SELECT count(*) FROM b WHERE cardinality(b.r) > 0 AND NOT b.recent AND b.r[1] = 'push'),
           (SELECT count(*) FROM b WHERE cardinality(b.r) > 0 AND NOT b.recent AND b.r[1] = 'email'),
           (SELECT count(*) FROM b WHERE cardinality(b.r) > 0 AND NOT b.recent AND b.r[1] = 'sms'),
           (SELECT count(*) FROM b WHERE cardinality(b.r) = 0 AND b.has_contact),
           (SELECT count(*) FROM b WHERE cardinality(b.r) = 0 AND NOT b.has_contact),
           (SELECT COALESCE(jsonb_object_agg(k.combo, k.n), '{}'::jsonb) FROM k)
      INTO v_waiting, v_recent, v_push, v_email, v_sms, v_unsub, v_none, v_reach_by;
    IF p_unfinished_ids IS NOT NULL AND cardinality(p_unfinished_ids) = 1 THEN
      SELECT NULLIF(btrim(COALESCE(u.name, '')), '') INTO v_name
        FROM public.unfinished_checkouts u
       WHERE u.id = p_unfinished_ids[1] AND u.event_id = p_event_id AND u.status = 'unfinished' AND NOT u.is_test;
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'flagOn', v_flag,
    'eventTitle', (SELECT ev.title FROM public.events ev WHERE ev.id = p_event_id),
    'waiting', v_waiting, 'recentlyMessaged', v_recent,
    'byPush', v_push, 'byEmail', v_email, 'bySms', v_sms,
    'reachable', v_push + v_email + v_sms,
    'unsubscribed', v_unsub, 'leftOut', v_unsub + v_none,
    'personName', v_name, 'reachBy', v_reach_by);
END;
$fn$;

-- Host Messages that used a method this calendar month (UTC), for the brand's one monthly
-- allowance per method. A send in flight is already 'sent' (marked before the provider call);
-- a provider failure turns it 'failed' and frees the slot. (Internal.)
CREATE OR REPLACE FUNCTION public.unfinished_checkout_host_sends_this_month(p_brand_id uuid, p_channel text)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT count(*)::integer FROM public.unfinished_checkout_messages m
    JOIN public.unfinished_checkouts u ON u.id = m.unfinished_id
   WHERE u.brand_id = p_brand_id AND m.kind = 'host_message' AND m.channel = p_channel
     AND m.state = 'sent' AND m.sent_at >= date_trunc('month', timezone('utc', now()))
$fn$;

-- Message groups that reached someone in the last 7 days: each counts as one Blast this week.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_host_groups_this_week(p_brand_id uuid)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT count(DISTINCT m.campaign_group_id)::integer FROM public.unfinished_checkout_messages m
    JOIN public.unfinished_checkouts u ON u.id = m.unfinished_id
   WHERE u.brand_id = p_brand_id AND m.kind = 'host_message' AND m.state = 'sent'
     AND m.campaign_group_id IS NOT NULL
     AND m.sent_at >= timezone('utc', now()) - interval '7 days'
$fn$;

-- True while the brand has one more of this method left this month. It goes through the Blast
-- allowance itself (biz_assert_brand_blast_allowance_v1), so it takes the same
-- blast_cap:<brand>:<channel> advisory lock as every Blast, form and subscribe send, and counts
-- exactly what they count. The lock is held to the end of the caller's transaction. (Internal.)
CREATE OR REPLACE FUNCTION public.unfinished_checkout_budget_ok(p_brand_id uuid, p_channel text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
  PERFORM public.biz_assert_brand_blast_allowance_v1(p_brand_id, p_channel, 1);
  RETURN true;
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM = 'book_blast_monthly_cap_exceeded' THEN RETURN false; END IF;
  RAISE;
END;
$fn$;

-- The campaigns of one Message group, for a replay of the same request id: only when every
-- campaign is this actor's, on this brand, aimed at this event's unfinished checkouts. NULL when
-- the id is unknown. (Internal.)
CREATE OR REPLACE FUNCTION public.unfinished_checkout_message_replay(
  p_actor_id uuid, p_brand_id uuid, p_event_id uuid, p_group_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.marketing_campaigns c
                  WHERE c.id = p_group_id OR c.campaign_group_id = p_group_id) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.marketing_campaigns c
               LEFT JOIN public.marketing_audiences a ON a.id = c.audience_id
              WHERE (c.id = p_group_id OR c.campaign_group_id = p_group_id)
                AND (c.account_id IS DISTINCT FROM p_actor_id OR c.brand_id IS DISTINCT FROM p_brand_id
                     OR a.query_definition->>'kind' IS DISTINCT FROM 'unfinished_checkouts'
                     OR a.query_definition->>'event_id' IS DISTINCT FROM p_event_id::text)) THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object('replay', true, 'groupId', p_group_id,
    -- 'payload' is each method's stored words: a replay sends them, never the new request's
    -- (S4 test P3-5).
    'campaigns', (SELECT jsonb_agg(jsonb_build_object('id', c.id, 'channel', c.channel, 'status', c.status,
                                                      'payload', c.channel_payload)
                                   ORDER BY array_position(ARRAY['push','email','sms'], c.channel))
                    FROM public.marketing_campaigns c
                   WHERE c.id = p_group_id OR c.campaign_group_id = p_group_id));
END;
$fn$;

-- The Blast dispatcher's claim never takes a Message campaign (body as 20280405004273, the latest
-- on main; 'unfinished_checkouts' added to the kinds that need a sealed execution, which a Message
-- never has). Without it, a Message all still running after 10 minutes, or one the host left part
-- way, would be reclaimed by the cron, its queued rows fenced as failed, and sent through the
-- generic resolver (which refuses the kind, so the campaign would end failed).
CREATE OR REPLACE FUNCTION public.mkt_claim_campaigns(p_limit integer DEFAULT 10,p_campaign_id uuid DEFAULT NULL)
RETURNS TABLE(id uuid,account_id uuid,brand_id uuid,audience_id uuid,channel text,channel_payload jsonb,name text,scheduled_for timestamptz)
LANGUAGE plpgsql SET search_path=public,pg_temp AS $function$
DECLARE
  -- 10 minutes: ~3x the observed ~196s death point (#2509).
  v_stale interval := interval '10 minutes';
BEGIN
  -- A reclaimed run's in-flight row may already be with the provider, and only some
  -- edge versions know to leave it. Fencing it here makes a repeat impossible from
  -- any edge: at most once per recipient, in the same statement as the claim.
  RETURN QUERY WITH picked AS MATERIALIZED (
    SELECT c.id, c.status AS was FROM public.marketing_campaigns c
    WHERE ((c.status='scheduled' AND c.scheduled_for<=now())
           OR (c.status='sending' AND c.updated_at<now()-v_stale))
      AND (p_campaign_id IS NULL OR c.id=p_campaign_id)
      AND EXISTS(SELECT 1 FROM public.marketing_audiences a WHERE a.id=c.audience_id AND (
        a.query_definition->>'kind' NOT IN('all_brand_people','manual_group','brand_followers','brand_circle_extended','combined_sources','unfinished_checkouts')
        OR EXISTS(SELECT 1 FROM public.marketing_book_send_executions e WHERE e.campaign_id=c.id)))
    ORDER BY c.scheduled_for ASC NULLS LAST LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), fenced AS (
    UPDATE public.marketing_messages m SET status='failed',failure_reason='interrupted_send_unconfirmed'
     WHERE m.campaign_id IN (SELECT p.id FROM picked p WHERE p.was='sending')
       AND m.status='queued' AND m.provider_message_id IS NULL AND m.channel IN('email','sms')
    RETURNING 1
  )
  UPDATE public.marketing_campaigns mc SET status='sending',updated_at=now()
    FROM picked p WHERE mc.id=p.id
  RETURNING mc.id,mc.account_id,mc.brand_id,mc.audience_id,mc.channel,mc.channel_payload,mc.name,mc.scheduled_for;
END;
$function$;

-- Creates the Blast for a Message / Message all (service role: marketing-send, action
-- send_unfinished_v1). One campaign per method left on, one campaign group whose id is the
-- client request id. The same id again is a replay: it answers the existing group (with each
-- campaign's status, so a send still 'sending' is continued), including when two requests race
-- and the second one hits the unique id (23505). The actor must hold the Blast rank on the
-- event's brand and the switch must be on.
-- p_methods: {email:{subject, body}, sms:{body}, push:{title, body}} (at least one).
CREATE OR REPLACE FUNCTION public.unfinished_checkout_message_prepare(
  p_actor_id uuid, p_event_id uuid, p_unfinished_ids uuid[], p_client_request_id uuid, p_methods jsonb)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_brand uuid;
  v_title text;
  v_definition jsonb;
  v_audience uuid;
  v_channel text;
  v_payload jsonb;
  v_first boolean := true;
  v_ids uuid[];
  v_replay jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_event_id IS NULL OR p_client_request_id IS NULL
     OR jsonb_typeof(p_methods) IS DISTINCT FROM 'object'
     OR p_methods - ARRAY['email','sms','push'] <> '{}'::jsonb
     OR NOT (p_methods ?| ARRAY['email','sms','push'])
     OR (p_unfinished_ids IS NOT NULL AND cardinality(p_unfinished_ids) NOT BETWEEN 1 AND 500) THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  SELECT ev.brand_id, ev.title INTO v_brand, v_title
    FROM public.events ev WHERE ev.id = p_event_id AND ev.deleted_at IS NULL;
  IF v_brand IS NULL
     OR COALESCE(public.biz_brand_effective_rank(v_brand, p_actor_id), 0) < public.biz_role_rank('marketing_manager') THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = '42501';
  END IF;
  IF NOT COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false) THEN
    RAISE EXCEPTION 'checkout_recovery_off' USING ERRCODE = '55000';
  END IF;
  -- A Message the host left part way (nothing claimed for 15 minutes) is closed now, so it does
  -- not read "Sending now" for ever. Its own replay continues no further.
  PERFORM public.unfinished_checkout_message_finalize(c.id)
     FROM public.marketing_campaigns c
     JOIN public.marketing_audiences a ON a.id = c.audience_id
    WHERE c.brand_id = v_brand AND c.status = 'sending' AND c.updated_at < now() - interval '15 minutes'
      AND a.query_definition->>'kind' = 'unfinished_checkouts';
  v_replay := public.unfinished_checkout_message_replay(p_actor_id, v_brand, p_event_id, p_client_request_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;

  -- Validate every method before writing anything.
  FOREACH v_channel IN ARRAY ARRAY['push','email','sms'] LOOP
    CONTINUE WHEN NOT (p_methods ? v_channel);
    v_payload := p_methods -> v_channel;
    IF jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
       OR btrim(COALESCE(v_payload->>'body', '')) = ''
       OR length(v_payload->>'body') > (CASE v_channel WHEN 'email' THEN 5000 WHEN 'sms' THEN 320 ELSE 240 END)
       OR (v_channel = 'email' AND (btrim(COALESCE(v_payload->>'subject', '')) = '' OR length(v_payload->>'subject') > 200))
       OR (v_channel = 'push' AND length(COALESCE(v_payload->>'title', '')) > 80) THEN
      RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  BEGIN
    SELECT array_agg(DISTINCT x ORDER BY x) INTO v_ids FROM unnest(p_unfinished_ids) x;
    v_definition := jsonb_build_object('kind', 'unfinished_checkouts', 'brand_id', v_brand::text,
      'event_id', p_event_id::text, 'unfinished_ids', to_jsonb(v_ids));
    SELECT a.id INTO v_audience FROM public.marketing_audiences a
     WHERE a.brand_id = v_brand AND a.is_system_generated AND a.deleted_at IS NULL
       AND a.query_definition = v_definition
     LIMIT 1;
    IF v_audience IS NULL THEN
      INSERT INTO public.marketing_audiences(account_id, brand_id, name, query_definition, is_system_generated)
      VALUES (p_actor_id, v_brand, left('Unfinished checkouts · ' || COALESCE(v_title, 'Event'), 200), v_definition, true)
      RETURNING id INTO v_audience;
    END IF;
    FOREACH v_channel IN ARRAY ARRAY['push','email','sms'] LOOP
      CONTINUE WHEN NOT (p_methods ? v_channel);
      v_payload := p_methods -> v_channel;
      INSERT INTO public.marketing_campaigns(id, account_id, brand_id, audience_id, name, channel, channel_payload,
                                             status, campaign_group_id)
      VALUES (CASE WHEN v_first THEN p_client_request_id ELSE gen_random_uuid() END,
              p_actor_id, v_brand, v_audience,
              left('Unfinished checkouts · ' || COALESCE(v_title, 'Event'), 200), v_channel,
              CASE v_channel
                WHEN 'email' THEN jsonb_build_object('kind', 'email', 'subject', v_payload->>'subject',
                                    'body_html', v_payload->>'body', 'body_text', v_payload->>'body')
                WHEN 'sms' THEN jsonb_build_object('kind', 'sms', 'body', v_payload->>'body')
                ELSE jsonb_build_object('kind', 'push', 'title', COALESCE(v_payload->>'title', ''), 'body', v_payload->>'body')
              END,
              'sending', p_client_request_id);
      v_first := false;
    END LOOP;
  EXCEPTION WHEN unique_violation THEN
    -- A concurrent request with the same id created the group first: answer it as a replay.
    v_replay := public.unfinished_checkout_message_replay(p_actor_id, v_brand, p_event_id, p_client_request_id);
    IF v_replay IS NULL THEN RAISE; END IF;
    RETURN v_replay;
  END;
  RETURN jsonb_build_object('replay', false, 'groupId', p_client_request_id,
    'campaigns', (SELECT jsonb_agg(jsonb_build_object('id', c.id, 'channel', c.channel, 'status', c.status,
                                                      'payload', c.channel_payload)
                                   ORDER BY array_position(ARRAY['push','email','sms'], c.channel))
                    FROM public.marketing_campaigns c WHERE c.campaign_group_id = p_client_request_id));
END;
$fn$;

-- Resolves one Message campaign's recipients at send time, a page at a time in id order after
-- p_after (service role only; marketing-send): people in the Message pool whose best method,
-- among the methods of this campaign group, is this campaign's method, and who are not already
-- in this group's ledger. Only the address for this method leaves (the sender needs it); nothing
-- here is host-callable.
CREATE OR REPLACE FUNCTION public.biz_marketing_unfinished_send_audience_v1(
  p_campaign_id uuid, p_after uuid DEFAULT NULL, p_limit integer DEFAULT 100)
RETURNS setof jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  c public.marketing_campaigns%ROWTYPE;
  a public.marketing_audiences%ROWTYPE;
  v_event uuid;
  v_ids uuid[];
  v_methods text[];
  v_group uuid;
BEGIN
  SELECT * INTO c FROM public.marketing_campaigns WHERE id = p_campaign_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO a FROM public.marketing_audiences WHERE id = c.audience_id AND brand_id = c.brand_id;
  IF NOT FOUND OR a.query_definition->>'kind' IS DISTINCT FROM 'unfinished_checkouts' THEN
    RAISE EXCEPTION 'unfinished_audience_required' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false) THEN
    RETURN;
  END IF;
  v_event := (a.query_definition->>'event_id')::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.events ev WHERE ev.id = v_event AND ev.brand_id = c.brand_id) THEN
    RAISE EXCEPTION 'unfinished_audience_required' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(a.query_definition->'unfinished_ids') = 'array' THEN
    SELECT array_agg(x::uuid) INTO v_ids FROM jsonb_array_elements_text(a.query_definition->'unfinished_ids') x;
  END IF;
  v_group := COALESCE(c.campaign_group_id, c.id);
  -- The methods the host left on, whatever each campaign's status: a method whose campaign closed
  -- (an allowance stop closes it 'cancelled') never hands its people to another method of the
  -- group. Only a method the host switched off falls to the next one (spec §4.9; S4 test P2-1).
  SELECT array_agg(g.channel) INTO v_methods FROM public.marketing_campaigns g
   WHERE COALESCE(g.campaign_group_id, g.id) = v_group;
  RETURN QUERY
  SELECT jsonb_build_object(
    'unfinishedId', u.id,
    'channel', c.channel,
    'firstName', NULLIF(split_part(btrim(COALESCE(u.name, '')), ' ', 1), ''),
    'email', CASE WHEN c.channel = 'email' THEN u.email END,
    'phone', CASE WHEN c.channel = 'sms' THEN u.phone_e164 END,
    'userId', CASE WHEN c.channel = 'push' THEN u.buyer_user_id END,
    'clientTz', CASE WHEN c.channel = 'sms' THEN u.client_tz END,
    'eventId', u.event_id, 'eventTitle', ev.title, 'eventTimezone', ev.timezone,
    'eventSlug', ev.slug,
    'startsAt', public.unfinished_checkout_occurrence_start(u.id),
    'cartLabel', COALESCE((
      SELECT string_agg(GREATEST(COALESCE((x.elem->>'qty')::int, 1), 1)::text || ' × ' || COALESCE(tt.name, 'Ticket'),
                        ', ' ORDER BY x.ord)
        FROM jsonb_array_elements(COALESCE(u.cart->'lines', '[]'::jsonb)) WITH ORDINALITY AS x(elem, ord)
        LEFT JOIN public.ticket_types tt ON tt.event_id = u.event_id AND tt.id::text = x.elem->>'ticket_type_id'),
      'your tickets'),
    'totalMinor', u.cart_total_minor, 'currency', u.currency,
    'brandId', u.brand_id, 'brandName', b.name, 'brandSlug', b.slug, 'brandContactEmail', b.contact_email)
    FROM public.unfinished_checkout_message_pool(v_event, v_ids) AS p(id)
    JOIN public.unfinished_checkouts u ON u.id = p.id
    JOIN public.events ev ON ev.id = u.event_id
    JOIN public.brands b ON b.id = u.brand_id
   WHERE (p_after IS NULL OR u.id > p_after)
     AND public.unfinished_checkout_best_method(u.id, v_methods) = c.channel
     AND NOT EXISTS (SELECT 1 FROM public.unfinished_checkout_messages m
                      WHERE m.unfinished_id = u.id AND m.kind = 'host_message' AND m.campaign_group_id = v_group)
   ORDER BY u.id
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
END;
$fn$;

-- Claims one person for one Message just before the provider call. Lock order: the brand's
-- blast_cap:<brand>:<channel> lock first (through the Blast allowance, as every Blast takes it),
-- then the person's record, then one lock per address. Re-checks they are still waiting and unpaid
-- (SC-F3), that nobody messaged them inside the window (any group), that this method is still
-- their best one, and that the group has not messaged them (one per person per group,
-- ucm_one_reminder). Writes the ledger row (sent), the contact-free marketing_messages row (email,
-- SMS) and skips their next automatic reminder (skipped_host_message, D11-A). Email and SMS carry a
-- Finish booking token (its sha256 here), whose link lives 72 hours (never past the start). Push
-- carries no token and extends nothing: it opens the event in the app.
-- Answers {ledgerId, messageId} or {skipped: reason}.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_message_begin(
  p_campaign_id uuid, p_unfinished_id uuid, p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  c public.marketing_campaigns%ROWTYPE;
  u public.unfinished_checkouts%ROWTYPE;
  v_group uuid;
  v_methods text[];
  v_ledger uuid;
  v_msg uuid;
  v_start timestamptz;
  v_expires timestamptz;
BEGIN
  SELECT * INTO c FROM public.marketing_campaigns WHERE id = p_campaign_id;
  IF NOT FOUND OR c.status <> 'sending' THEN RETURN jsonb_build_object('skipped', 'campaign_closed'); END IF;
  -- Heartbeat: a campaign still being worked on is never taken for abandoned (prepare closes
  -- Message campaigns left sending for 15 minutes).
  UPDATE public.marketing_campaigns SET updated_at = now()
   WHERE id = c.id AND updated_at < now() - interval '1 minute';
  IF c.channel = 'push' THEN
    IF p_token_hash IS NOT NULL THEN RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023'; END IF;
  ELSIF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false) THEN
    RETURN jsonb_build_object('skipped', 'flag_off');
  END IF;
  -- The brand's monthly allowance for this method (same lock and count as Blast).
  IF NOT public.unfinished_checkout_budget_ok(c.brand_id, c.channel) THEN
    RETURN jsonb_build_object('skipped', 'allowance');
  END IF;
  -- Row locks in the reminder sender's order (unfinished_checkout_begin_send locks its reminder
  -- row, then the record): this person's reminder rows first, then their record. The other order
  -- deadlocked against a reminder sending at the same moment (40P01; S4 test P3-2).
  PERFORM 1 FROM public.unfinished_checkout_messages x
   WHERE x.unfinished_id = p_unfinished_id AND x.kind IN ('reminder_1','reminder_2')
   ORDER BY x.id
     FOR UPDATE;
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = p_unfinished_id FOR UPDATE;
  IF NOT FOUND OR u.status <> 'unfinished' OR u.is_test OR u.brand_id <> c.brand_id
     OR u.event_id::text IS DISTINCT FROM (SELECT a.query_definition->>'event_id' FROM public.marketing_audiences a
                                           WHERE a.id = c.audience_id
                                             AND a.query_definition->>'kind' = 'unfinished_checkouts') THEN
    RETURN jsonb_build_object('skipped', 'not_waiting');
  END IF;
  IF public.unfinished_checkout_paid_order_for(u.id) IS NOT NULL THEN
    RETURN jsonb_build_object('skipped', 'paid');
  END IF;
  -- One host message per person per window across every group: serialise on each address and on
  -- the app account (email, then phone, then account, always), so two groups cannot both pass the
  -- check below. The account lock is the push identity: two records under one account would
  -- otherwise each get a push when two groups send at once (S4 test P3-1).
  IF u.email IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('unfinished_checkout_host_message:' || u.event_id::text || ':' || u.email, 4928));
  END IF;
  IF u.phone_e164 IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('unfinished_checkout_host_message:' || u.event_id::text || ':' || u.phone_e164, 4928));
  END IF;
  IF u.buyer_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('unfinished_checkout_host_message:' || u.event_id::text || ':user:' || u.buyer_user_id::text, 4928));
  END IF;
  v_group := COALESCE(c.campaign_group_id, c.id);
  IF EXISTS (SELECT 1 FROM public.unfinished_checkout_messages m
              WHERE m.unfinished_id = u.id AND m.kind = 'host_message' AND m.campaign_group_id = v_group) THEN
    RETURN jsonb_build_object('skipped', 'already_in_group');
  END IF;
  IF public.unfinished_checkout_recently_messaged(u.id) THEN
    RETURN jsonb_build_object('skipped', 'recently_messaged');
  END IF;
  -- Every method of the group, whatever its campaign's status (S4 test P2-1, as in the audience).
  SELECT array_agg(g.channel) INTO v_methods FROM public.marketing_campaigns g
   WHERE COALESCE(g.campaign_group_id, g.id) = v_group;
  IF public.unfinished_checkout_best_method(u.id, v_methods) IS DISTINCT FROM c.channel THEN
    RETURN jsonb_build_object('skipped', 'not_reachable');
  END IF;
  INSERT INTO public.unfinished_checkout_messages(unfinished_id, kind, channel, state, sent_at, campaign_id,
                                                  campaign_group_id, resume_token_hash)
  VALUES (u.id, 'host_message', c.channel, 'sent', now(), c.id, v_group, p_token_hash)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_ledger;
  IF v_ledger IS NULL THEN RETURN jsonb_build_object('skipped', 'already_in_group'); END IF;
  IF c.channel IN ('email','sms') THEN
    INSERT INTO public.marketing_messages(campaign_id, recipient_ref, channel, status)
    VALUES (c.id, u.id, c.channel, 'queued')
    RETURNING id INTO v_msg;
  END IF;
  UPDATE public.unfinished_checkout_messages
     SET state = 'skipped_host_message', skip_reason = 'host_message:' || v_ledger::text, claimed_at = NULL
   WHERE id = (SELECT m.id FROM public.unfinished_checkout_messages m
                WHERE m.unfinished_id = u.id AND m.state = 'scheduled' AND m.kind IN ('reminder_1','reminder_2')
                ORDER BY m.due_at LIMIT 1);
  IF p_token_hash IS NOT NULL THEN
    v_start := public.unfinished_checkout_occurrence_start(u.id);
    v_expires := CASE WHEN v_start IS NULL THEN now() + interval '72 hours'
                      ELSE LEAST(now() + interval '72 hours', v_start) END;
    UPDATE public.unfinished_checkouts
       SET resume_expires_at = GREATEST(COALESCE(resume_expires_at, v_expires), v_expires)
     WHERE id = u.id;
  END IF;
  RETURN jsonb_build_object('ledgerId', v_ledger, 'messageId', v_msg);
END;
$fn$;

-- The provider's answer for a claimed Message. A failure frees nothing for this group (one per
-- person per group) but puts back the automatic reminder it skipped, frees the window (only a
-- 'sent' message counts) and its link stops working.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_message_finish(
  p_ledger_id uuid, p_ok boolean, p_reason text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  m public.unfinished_checkout_messages%ROWTYPE;
BEGIN
  SELECT * INTO m FROM public.unfinished_checkout_messages
   WHERE id = p_ledger_id AND kind = 'host_message' AND state = 'sent' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_ok THEN
    UPDATE public.marketing_messages SET status = 'sent', sent_at = now()
     WHERE campaign_id = m.campaign_id AND recipient_ref = m.unfinished_id AND status = 'queued';
    RETURN true;
  END IF;
  UPDATE public.unfinished_checkout_messages
     SET state = 'failed', sent_at = NULL, resume_token_hash = NULL,
         skip_reason = left(COALESCE(p_reason, 'provider_failed'), 60)
   WHERE id = m.id;
  UPDATE public.marketing_messages
     SET status = 'failed', failure_reason = left(COALESCE(p_reason, 'provider_failed'), 60)
   WHERE campaign_id = m.campaign_id AND recipient_ref = m.unfinished_id;
  -- The skipped reminder comes back only while the person is still waiting and unpaid: a record
  -- that paid or closed meanwhile keeps it skipped (S4 test P3-3).
  UPDATE public.unfinished_checkout_messages x
     SET state = 'scheduled', skip_reason = NULL
    FROM public.unfinished_checkouts u
   WHERE x.unfinished_id = m.unfinished_id AND x.state = 'skipped_host_message'
     AND x.skip_reason = 'host_message:' || m.id::text
     AND u.id = x.unfinished_id AND u.status = 'unfinished'
     AND public.unfinished_checkout_paid_order_for(u.id) IS NULL;
  RETURN true;
END;
$fn$;

-- Closes one Message campaign once nobody is left for it:
--   reached someone             -> 'sent' with the count of people reached;
--   tried and every send failed -> 'failed' (all_sends_failed: the host sees "Failed {date}");
--   nobody to try (everyone paid, unsubscribed, was messaged recently or is reached by another
--   method of the group)        -> 'cancelled' (no_one_to_message), never a failed Blast.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_message_finalize(p_campaign_id uuid)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_sent integer;
  v_tried integer;
  v_status text;
BEGIN
  SELECT count(*) FILTER (WHERE state = 'sent'), count(*)
    INTO v_sent, v_tried
    FROM public.unfinished_checkout_messages
   WHERE campaign_id = p_campaign_id AND kind = 'host_message';
  v_status := CASE WHEN v_sent > 0 THEN 'sent' WHEN v_tried > 0 THEN 'failed' ELSE 'cancelled' END;
  UPDATE public.marketing_campaigns
     SET status = v_status, recipient_count = v_sent,
         sent_at = CASE WHEN v_sent > 0 THEN now() ELSE sent_at END,
         failure_reason = CASE v_status WHEN 'sent' THEN NULL WHEN 'failed' THEN 'all_sends_failed'
                                        ELSE 'no_one_to_message' END,
         updated_at = now()
   WHERE id = p_campaign_id AND status = 'sending';
  RETURN v_status;
END;
$fn$;

-- What one Message group has reached so far (any run, any replay): sent and failed, by method.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_message_group_totals(p_group_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT jsonb_build_object(
    'sent', count(*) FILTER (WHERE m.state = 'sent'),
    'failed', count(*) FILTER (WHERE m.state = 'failed'),
    'byMethod', jsonb_build_object(
      'push', count(*) FILTER (WHERE m.state = 'sent' AND m.channel = 'push'),
      'email', count(*) FILTER (WHERE m.state = 'sent' AND m.channel = 'email'),
      'sms', count(*) FILTER (WHERE m.state = 'sent' AND m.channel = 'sms')))
    FROM public.unfinished_checkout_messages m
   WHERE m.campaign_group_id = p_group_id AND m.kind = 'host_message'
$fn$;

REVOKE ALL ON FUNCTION public.unfinished_checkout_host_message_window() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_recently_messaged(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_reach(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_best_method(uuid, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_waiting_pool(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_message_pool(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_host_sends_this_month(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_host_groups_this_week(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_budget_ok(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_message_replay(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_message_prepare(uuid, uuid, uuid[], uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.biz_marketing_unfinished_send_audience_v1(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_message_begin(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_message_finish(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_message_finalize(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_message_group_totals(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.biz_marketing_unfinished_quote_v1(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_host_message_window() TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_recently_messaged(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_reach(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_best_method(uuid, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_waiting_pool(uuid, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_message_pool(uuid, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_host_sends_this_month(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_host_groups_this_week(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_budget_ok(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_message_replay(uuid, uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_message_prepare(uuid, uuid, uuid[], uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.biz_marketing_unfinished_send_audience_v1(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_message_begin(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_message_finish(uuid, boolean, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_message_finalize(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_message_group_totals(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.biz_marketing_unfinished_quote_v1(uuid, uuid[]) TO authenticated, service_role;

-- The Blast allowance counts Message sends (body as 20281230004656, the latest on main; one term
-- added per method). Same lock, same window, same error.
CREATE OR REPLACE FUNCTION public.biz_assert_brand_blast_allowance_v1(
  p_brand_id uuid,
  p_channel text,
  p_additional_reachable integer
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $f$
DECLARE
  v_limits record;
  v_cap integer;
  v_used integer := 0;
  v_month_start timestamptz := date_trunc('month', timezone('utc', now()));
BEGIN
  IF COALESCE(p_additional_reachable, 0) <= 0 THEN
    RETURN;
  END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('sms', 'email', 'push') THEN
    RETURN;
  END IF;

  SELECT * INTO v_limits FROM public.brand_messaging_effective_limits(p_brand_id);
  v_cap := CASE p_channel
    WHEN 'sms' THEN v_limits.sms_monthly
    WHEN 'email' THEN v_limits.email_monthly
    ELSE v_limits.push_monthly
  END;
  -- NULL = no limit for this channel (push, unless an admin sets one).
  IF v_cap IS NULL THEN
    RETURN;
  END IF;

  -- Serialize brand×channel confirm races so two campaigns cannot both pass
  -- the pre-insert read and exceed the monthly aggregate.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('blast_cap:' || p_brand_id::text || ':' || p_channel, 3682)
  );

  SELECT COALESCE(SUM(e.reachable_count + 2 * e.mms_count), 0)::integer
  INTO v_used
  FROM public.marketing_book_send_executions e
  JOIN public.marketing_campaigns c ON c.id = e.campaign_id
  WHERE e.brand_id = p_brand_id
    AND c.channel = p_channel
    AND e.confirmed_at >= v_month_start;
  IF p_channel = 'sms' THEN
    v_used := v_used + public.issue_4111_subscribe_sms_used(p_brand_id)
      -- #4541 R5.1: form-request texts share the brand's one monthly text budget.
      + public.brand_form_request_texts_this_month(p_brand_id);
  ELSIF p_channel = 'email' THEN
    v_used := v_used + private.issue_3682_account_invite_email_used(p_brand_id);
  END IF;
  -- #4928 S4: host Messages to unfinished checkouts use the same allowance per method.
  v_used := v_used + public.unfinished_checkout_host_sends_this_month(p_brand_id, p_channel);

  IF v_used + p_additional_reachable > v_cap THEN
    RAISE EXCEPTION 'book_blast_monthly_cap_exceeded' USING ERRCODE = 'P0001';
  END IF;
END;
$f$;

-- The host's usage counts Message sends and Message groups (body as 20281230004656; one term per
-- method and one for the week's Blasts).
CREATE OR REPLACE FUNCTION public.biz_brand_blast_usage_v1(
  p_actor_id uuid,
  p_brand_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $f$
DECLARE
  v_limits record;
  v_sms_used integer := 0;
  v_email_used integer := 0;
  v_push_used integer := 0;
  v_blasts_week integer := 0;
  v_month_start timestamptz := date_trunc('month', timezone('utc', now()));
  v_week_start timestamptz := timezone('utc', now()) - interval '7 days';
BEGIN
  IF p_actor_id IS NULL OR p_brand_id IS NULL THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.biz_brand_effective_rank(p_brand_id, p_actor_id) < public.biz_role_rank('event_manager') THEN
    RAISE EXCEPTION 'book_blast_forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_limits FROM public.brand_messaging_effective_limits(p_brand_id);

  SELECT
    COALESCE(SUM(e.reachable_count + 2 * e.mms_count) FILTER (WHERE c.channel = 'sms'), 0)::integer,
    COALESCE(SUM(e.reachable_count) FILTER (WHERE c.channel = 'email'), 0)::integer,
    COALESCE(SUM(e.reachable_count) FILTER (WHERE c.channel = 'push'), 0)::integer
  INTO v_sms_used, v_email_used, v_push_used
  FROM public.marketing_book_send_executions e
  JOIN public.marketing_campaigns c ON c.id = e.campaign_id
  WHERE e.brand_id = p_brand_id
    AND e.confirmed_at >= v_month_start;
  v_sms_used := v_sms_used + public.issue_4111_subscribe_sms_used(p_brand_id)
    -- #4541 R5.1: form-request texts share the brand's one monthly text budget.
    + public.brand_form_request_texts_this_month(p_brand_id);
  v_email_used := v_email_used + private.issue_3682_account_invite_email_used(p_brand_id);
  -- #4928 S4: host Messages to unfinished checkouts use the same allowance per method.
  v_sms_used := v_sms_used + public.unfinished_checkout_host_sends_this_month(p_brand_id, 'sms');
  v_email_used := v_email_used + public.unfinished_checkout_host_sends_this_month(p_brand_id, 'email');
  v_push_used := v_push_used + public.unfinished_checkout_host_sends_this_month(p_brand_id, 'push');

  -- #3682 — one campaign sent by push, email and SMS is ONE blast.
  SELECT COUNT(DISTINCT COALESCE(c.campaign_group_id, c.id))::integer
  INTO v_blasts_week
  FROM public.marketing_book_send_executions e
  JOIN public.marketing_campaigns c ON c.id = e.campaign_id
  WHERE e.brand_id = p_brand_id
    AND e.confirmed_at >= v_week_start;
  -- #4928 S4: a Message / Message all that reached someone is one Blast too.
  v_blasts_week := v_blasts_week + public.unfinished_checkout_host_groups_this_week(p_brand_id);

  RETURN jsonb_build_object(
    'smsCap', v_limits.sms_monthly,
    'smsUsed', v_sms_used,
    'smsRemaining', GREATEST(v_limits.sms_monthly - v_sms_used, 0),
    'emailCap', v_limits.email_monthly,
    'emailUsed', v_email_used,
    'emailRemaining', GREATEST(v_limits.email_monthly - v_email_used, 0),
    'pushCap', v_limits.push_monthly,
    'pushUsed', v_push_used,
    'pushRemaining', CASE WHEN v_limits.push_monthly IS NULL THEN NULL
                          ELSE GREATEST(v_limits.push_monthly - v_push_used, 0) END,
    'limitSource', v_limits.source,
    'blastsThisWeek', v_blasts_week,
    'weekWarningAt', v_limits.week_warning_at
  );
END;
$f$;

-- ---------------------------------------------------------------------------
-- 9. (S5) Early checkout start (D8-C, spec §4.6). Counsel-gated: the checkout_recovery switch
--    stays off until counsel signs off, and off means nothing here sends.
--
--    unfinished_checkout_ad_start_claim(event, key, email)  the unfinished-checkout edge function
--        asks it after a save answered adStart.fire. adStart.fire is per attempt and the same for
--        everyone (I-4928-SAVE-UNIFORM), so this is where "live, not a test, not bought" is
--        decided, on the server only: it finds this attempt's live record (by key, else the live
--        record its email merged into) and claims it once (ad_start_sent_at). Nothing it decides
--        reaches the buyer's answer.
--    unfinished_checkout_ad_start_record(id, verdicts)     stores the per-channel verdicts.
--    unfinished_checkout_link_session(..)                  (replaced) also pre-marks, on the new
--        checkout session, every channel the early start sent as skipped/started_early, so the
--        payment step's fireAdCheckoutStart sends only the channels the early start did not
--        (I-4928-ONE-CHECKOUT-START).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.unfinished_checkout_ad_start_claim(p_event uuid, p_key uuid, p_email text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_email text := NULLIF(lower(btrim(COALESCE(p_email, ''))), '');
  r public.unfinished_checkouts%ROWTYPE;
  v_ev record;
  v_claimed uuid;
BEGIN
  IF p_event IS NULL OR p_key IS NULL THEN
    RAISE EXCEPTION 'unfinished_checkout_invalid' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false) THEN
    RETURN jsonb_build_object('send', false, 'reason', 'flag_off');
  END IF;
  SELECT * INTO r FROM public.unfinished_checkouts u
   WHERE u.event_id = p_event AND u.unfinished_key = p_key AND u.status IN ('open','unfinished')
   FOR UPDATE;
  IF r.id IS NULL AND v_email IS NOT NULL THEN
    SELECT * INTO r FROM public.unfinished_checkouts u
     WHERE u.event_id = p_event AND u.email = v_email AND u.status IN ('open','unfinished')
     FOR UPDATE;
  END IF;
  -- A test attempt is never stored and an already-bought one is closed, so both end here.
  IF r.id IS NULL THEN
    RETURN jsonb_build_object('send', false, 'reason', 'no_live_record');
  END IF;
  IF r.is_test OR COALESCE(public.inbound_lead_is_test(r.email, r.name), false) THEN
    RETURN jsonb_build_object('send', false, 'reason', 'test');
  END IF;
  IF r.surface <> 'web' THEN
    RETURN jsonb_build_object('send', false, 'reason', 'native_surface');
  END IF;
  IF r.email IS NULL OR r.cart_total_minor <= 0 THEN
    RETURN jsonb_build_object('send', false, 'reason', 'not_ready');
  END IF;
  IF r.ad_start_sent_at IS NOT NULL THEN
    RETURN jsonb_build_object('send', false, 'reason', 'already_started');
  END IF;
  IF public.unfinished_checkout_paid_order_for(r.id) IS NOT NULL THEN
    RETURN jsonb_build_object('send', false, 'reason', 'already_bought');
  END IF;
  SELECT e.status, e.event_type, e.deleted_at INTO v_ev FROM public.events e WHERE e.id = r.event_id;
  IF NOT FOUND OR v_ev.deleted_at IS NOT NULL OR v_ev.status NOT IN ('scheduled','live') THEN
    RETURN jsonb_build_object('send', false, 'reason', 'event_not_live');
  END IF;
  -- Once per record.
  UPDATE public.unfinished_checkouts SET ad_start_sent_at = now()
   WHERE id = r.id AND ad_start_sent_at IS NULL
   RETURNING id INTO v_claimed;
  IF v_claimed IS NULL THEN
    RETURN jsonb_build_object('send', false, 'reason', 'already_started');
  END IF;
  RETURN jsonb_build_object(
    'send', true,
    'id', r.id,
    'eventId', r.event_id,
    'brandId', r.brand_id,
    'eventType', v_ev.event_type,
    'valueMinor', r.cart_total_minor,
    'currency', r.currency,
    'email', r.email,
    'buyerUserId', r.buyer_user_id,
    'attributionClickId', r.attribution_click_id,
    'fbp', r.fbp,
    'fbc', r.fbc,
    'ttp', r.ttp,
    'scid', r.scid,
    'trackingOptOut', r.ad_tracking_opt_out);
END;
$fn$;

-- Per-channel verdicts, merged (a channel written now replaces only itself).
CREATE OR REPLACE FUNCTION public.unfinished_checkout_ad_start_record(p_id uuid, p_response jsonb)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  UPDATE public.unfinished_checkouts
     SET ad_start_response = COALESCE(ad_start_response, '{}'::jsonb) || COALESCE(p_response, '{}'::jsonb)
   WHERE id = p_id AND jsonb_typeof(COALESCE(p_response, '{}'::jsonb)) = 'object';
$fn$;

-- Replaces the S1 body: the same link, plus the payment-step pre-mark (§4.2, §4.6).
CREATE OR REPLACE FUNCTION public.unfinished_checkout_link_session(p_key uuid, p_event uuid, p_session uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_id uuid;
  v_resp jsonb;
  v_mark jsonb;
  v_marked text[] := ARRAY[]::text[];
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

  -- S5: a channel the early start SENT is terminally skipped for this session. Consent-pending,
  -- failed or unsent channels stay open, so the payment step sends them. A verdict the session
  -- already holds is kept.
  SELECT jsonb_object_agg(e.k, jsonb_build_object('status', 'skipped', 'reason', 'started_early', 'http', NULL)),
         array_agg(e.k ORDER BY e.k)
    INTO v_mark, v_marked
    FROM jsonb_each(CASE WHEN jsonb_typeof(v_resp) = 'object' THEN v_resp ELSE '{}'::jsonb END) AS e(k, v)
   WHERE e.k IN ('meta','tiktok','snap')
     AND jsonb_typeof(e.v) = 'object' AND e.v->>'status' = 'sent';
  IF v_mark IS NOT NULL THEN
    UPDATE public.ticket_checkout_sessions t
       SET ad_checkout_start_provider_response =
             v_mark || CASE WHEN jsonb_typeof(t.ad_checkout_start_provider_response) = 'object'
                            THEN t.ad_checkout_start_provider_response ELSE '{}'::jsonb END
     WHERE t.id = p_session AND t.ad_checkout_start_sent_at IS NULL;
  END IF;
  RETURN jsonb_build_object('linked', true, 'id', v_id, 'adStartResponse', v_resp,
                            'preMarked', to_jsonb(COALESCE(v_marked, ARRAY[]::text[])));
END;
$fn$;

REVOKE ALL ON FUNCTION public.unfinished_checkout_ad_start_claim(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_ad_start_record(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_link_session(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_ad_start_claim(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_ad_start_record(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_link_session(uuid, uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 10. (S6) Admin page and Work cards (spec §4.7, D7-A, SC-G1..SC-G3).
--
--    Traffic: the sweep resolves unfinished_checkouts.traffic when a record becomes unfinished,
--      from the stored click id -> ad_attribution_touches -> ad_campaigns.owner_kind
--      (mingla -> mingla_ad, host -> host_ad, else none). unfinished_checkout_traffic(click_id).
--    Work card (D7-A): the sweep makes ONE card per unfinished person with a valid phone on an
--      event that has a live Mingla-run campaign (owner_kind 'mingla', status ACTIVE, inside
--      starts_at / ends_at), through the existing ops_auto_card_upsert with
--      auto_key 'unfinished_checkout:<record id>' (one key per person per event: a second try
--      merges into the same record, so it keeps the same card). No literal person anywhere: the
--      maker asks for the campaign's creator when that person is on the team, else nobody, and
--      ops_auto_card_upsert places the card under the kind's route as it does every automatic
--      card. The phone appears only in that card's instructions (wa.me link), which only staff
--      read. unfinished_checkout_make_card(id), unfinished_checkout_mingla_campaign(event).
--    The card closes itself "Recovered · {amount}" when the person pays (AFTER UPDATE trigger
--      unfinished_checkout_card_on_paid on unfinished_checkouts, never raising into the paid
--      close), and from the sweep when the record is closed or the event has started.
--    Sweep (replaced): the S1 passes unchanged, plus the traffic on (1), (3) the card pass and
--      (3b) the card close pass. Every row of every pass runs in its own BEGIN ... EXCEPTION
--      block ending with SET CONSTRAINTS ALL IMMEDIATE, so a card whose deferred people check
--      fails is rolled back with that row only and the row gets last_error
--      (I-4928-SWEEP-ROW-ISOLATION). A card is tried at most once an hour per record.
--    Admin (staff only, behind is_admin_user() like every Payments page in Admin):
--      admin_unfinished_checkouts_summary(p_from, p_to, p_brand_id, p_country)  stats + per-event
--        table + filter choices; counts only.
--      admin_unfinished_checkouts_people(p_event_id)  the host's people shape (no contact), plus
--        the outcome and the step they stopped at.
--      admin_checkout_recovery_set_enabled(p_on, p_reason)  flips feature_flags.checkout_recovery
--        through admin_set_feature_flag (reason required, admin_audit_log row). The flag stays
--        OFF at apply.
-- ---------------------------------------------------------------------------

ALTER TABLE public.unfinished_checkouts
  ADD COLUMN IF NOT EXISTS work_card_tried_at timestamptz;   -- S6: the last Work card attempt
CREATE INDEX IF NOT EXISTS unfinished_checkouts_card_idx ON public.unfinished_checkouts (work_card_id)
  WHERE work_card_id IS NOT NULL;

-- "₦47,250", "$47.25": the card's amount words (one owner here; the lane-safe twin of the money
-- words other notices use). Whole amounts show no decimals.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_money_words(p_minor bigint, p_currency text)
RETURNS text
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT CASE WHEN p_minor IS NULL THEN NULL ELSE
    CASE upper(COALESCE(p_currency, '')) WHEN 'NGN' THEN '₦' WHEN 'USD' THEN '$' WHEN 'GBP' THEN '£'
      WHEN 'EUR' THEN '€' WHEN 'GHS' THEN 'GH₵' WHEN 'KES' THEN 'KSh ' WHEN 'ZAR' THEN 'R'
      ELSE upper(COALESCE(NULLIF(p_currency, ''), '')) || ' ' END
    || CASE WHEN p_minor < 0 THEN '-' ELSE '' END
    || to_char(abs(p_minor) / 100, 'FM999,999,999,990')
    || CASE WHEN abs(p_minor) % 100 = 0 THEN '' ELSE '.' || lpad((abs(p_minor) % 100)::text, 2, '0') END
  END
$fn$;

-- Click id -> the campaign that brought the click -> who runs it.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_traffic(p_click_id text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT COALESCE((
    SELECT CASE c.owner_kind WHEN 'mingla' THEN 'mingla_ad' WHEN 'host' THEN 'host_ad' END
      FROM public.ad_attribution_touches t
      JOIN public.ad_campaigns c ON c.id = t.campaign_id
     WHERE p_click_id IS NOT NULL AND t.click_id = p_click_id
     LIMIT 1), 'none')
$fn$;

-- The live Mingla-run campaign for an event (newest first), if any.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_mingla_campaign(p_event_id uuid)
RETURNS TABLE (id uuid, platform text, created_by uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT c.id, c.platform, c.created_by
    FROM public.ad_campaigns c
   WHERE c.owner_kind = 'mingla' AND c.dest_event_id = p_event_id AND c.status = 'ACTIVE'
     AND (c.starts_at IS NULL OR c.starts_at <= now())
     AND (c.ends_at IS NULL OR c.ends_at > now())
   ORDER BY c.created_at DESC, c.id
   LIMIT 1
$fn$;

-- "Recovered · ₦47,250": the paid order's total (the recovered amount when it counted).
CREATE OR REPLACE FUNCTION public.unfinished_checkout_recovered_words(p_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT 'Recovered · ' || COALESCE(public.unfinished_checkout_money_words(
           COALESCE(u.recovered_minor, (SELECT COALESCE(o.buyer_total_cents, o.total_cents::bigint)
                                          FROM public.orders o WHERE o.id = u.order_id), u.cart_total_minor),
           u.currency), '')
    FROM public.unfinished_checkouts u WHERE u.id = p_id
$fn$;

-- Closes the record's open Work card with p_reason. False when there is no open card.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_card_close(p_id uuid, p_reason text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_card uuid;
BEGIN
  SELECT u.work_card_id INTO v_card FROM public.unfinished_checkouts u WHERE u.id = p_id;
  IF v_card IS NULL OR NOT EXISTS (SELECT 1 FROM public.ops_work_cards w
                                    WHERE w.id = v_card AND w.status <> 'done' AND w.archived_at IS NULL) THEN
    RETURN false;
  END IF;
  PERFORM public.ops_auto_card_close(v_card, p_reason,
    jsonb_build_array(jsonb_build_object('kind', 'text', 'text', p_reason)));
  RETURN true;
END;
$fn$;

-- The person's Work card (D7-A). Answers {status, id?, reason?}; never raises for a rule that
-- says no card (skipped), and records a refused card in last_error.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_make_card(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  u public.unfinished_checkouts%ROWTYPE;
  v_ev record;
  v_brand text;
  v_camp record;
  v_owner text;
  v_tz text;
  v_r1 timestamptz;
  v_digits text;
  v_platform text;
  v_title text;
  v_instr text;
  v_item jsonb;
  v_res jsonb;
  v_key text;
BEGIN
  SELECT * INTO u FROM public.unfinished_checkouts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR u.status <> 'unfinished' OR u.is_test OR u.phone_e164 IS NULL OR u.work_card_id IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'skipped', 'reason', 'not_eligible');
  END IF;
  SELECT * INTO v_camp FROM public.unfinished_checkout_mingla_campaign(u.event_id);
  IF v_camp.id IS NULL THEN
    RETURN jsonb_build_object('status', 'skipped', 'reason', 'no_mingla_campaign');
  END IF;
  SELECT ev.title, COALESCE(NULLIF(ev.timezone, ''), 'UTC') AS tz INTO v_ev
    FROM public.events ev WHERE ev.id = u.event_id;
  SELECT b.name INTO v_brand FROM public.brands b WHERE b.id = u.brand_id;
  v_tz := CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = v_ev.tz) THEN v_ev.tz ELSE 'UTC' END;

  -- Owner asked for: the campaign's creator when they are on the team; otherwise nobody (Up for
  -- grabs). ops_auto_card_upsert then applies its route rule for automatic cards (#4398 / #4571).
  SELECT lower(au.email) INTO v_owner FROM auth.users au WHERE au.id = v_camp.created_by;
  IF v_owner IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.admin_team_directory() d
                                          WHERE lower(d.email) = v_owner AND d.status = 'active') THEN
    v_owner := NULL;
  END IF;

  SELECT m.due_at INTO v_r1 FROM public.unfinished_checkout_messages m
   WHERE m.unfinished_id = u.id AND m.kind = 'reminder_1' AND m.state = 'scheduled';
  v_digits := regexp_replace(u.phone_e164, '[^0-9]', '', 'g');
  v_platform := CASE lower(COALESCE(v_camp.platform, '')) WHEN 'meta' THEN 'Meta' WHEN 'tiktok' THEN 'TikTok'
                  WHEN 'snapchat' THEN 'Snap' WHEN 'google' THEN 'Google' WHEN 'reddit' THEN 'Reddit'
                  ELSE 'ad' END;
  v_title := format('Follow up: %s left %s checkout · %s',
               COALESCE(NULLIF(btrim(COALESCE(u.name, '')), ''), 'Someone'),
               left(COALESCE(v_ev.title, 'the event'), 70),
               public.unfinished_checkout_money_words(u.cart_total_minor, u.currency));
  v_instr := format('%s · Mingla-run %s campaign · left on %s %s · %s',
               COALESCE(v_brand, 'Host'), v_platform,
               CASE u.step WHEN 'payment' THEN 'Payment' ELSE 'Your details' END,
               to_char(u.last_activity_at AT TIME ZONE v_tz, 'Dy DD Mon, HH24:MI') || ' (' || v_tz || ')',
               CASE WHEN v_r1 IS NOT NULL
                    THEN 'reminder 1 due ' || to_char(v_r1 AT TIME ZONE v_tz, 'Dy DD Mon, HH24:MI') || ' (' || v_tz || ')'
                    ELSE 'no reminder email (no email address, or reminders are off)' END)
             || E'\n\nWhatsApp: https://wa.me/' || v_digits
             || E'\n\nThey left a ticket cart unpaid. Mingla sends the reminder emails; this card is the WhatsApp follow-up.';
  v_item := jsonb_build_object(
    'title', v_title,
    'instructions', v_instr,
    'done_means', 'They bought, or their reply is logged on this card.',
    'due_on', to_char((now() + interval '3 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
    'owners', CASE WHEN v_owner IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_owner) END,
    'plan', jsonb_build_array(
      jsonb_build_object('n', 1, 'text', 'Wait for reminder 1 (automatic)', 'tool', 'person'),
      jsonb_build_object('n', 2, 'text', 'If not bought in 3 hours, send a WhatsApp from the card', 'tool', 'person'),
      jsonb_build_object('n', 3, 'text', 'Log the reply on the card', 'tool', 'person'),
      jsonb_build_object('n', 4, 'text', 'Card closes itself if they buy, or when the event starts', 'tool', 'person')));
  v_key := 'unfinished_checkout:' || u.id::text;

  UPDATE public.unfinished_checkouts SET work_card_tried_at = now() WHERE id = u.id;
  v_res := public.ops_auto_card_upsert(v_key, v_item, 'task', NULL);
  -- A route card two levels down takes no plan: the same card without one (the steps stay in words).
  IF v_res->>'status' = 'refused' AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v_res->'fixes', '[]'::jsonb)) f
                                               WHERE f->>'field' = 'plan') THEN
    v_item := (v_item - 'plan') || jsonb_build_object('instructions', v_instr
      || E'\n\nSteps: 1. Wait for reminder 1 (automatic). 2. If not bought in 3 hours, send a WhatsApp from the card. '
      || '3. Log the reply on the card. 4. Card closes itself if they buy, or when the event starts.');
    v_res := public.ops_auto_card_upsert(v_key, v_item, 'task', NULL);
  END IF;
  -- Another open card with the same title (two people with no name, same event and amount).
  IF v_res->>'status' = 'duplicate' THEN
    v_item := v_item || jsonb_build_object('title', v_title || ' · ' || left(u.id::text, 4));
    v_res := public.ops_auto_card_upsert(v_key, v_item, 'task', NULL);
  END IF;
  IF v_res->>'status' IN ('added', 'kept') AND NULLIF(v_res->>'id', '') IS NOT NULL THEN
    UPDATE public.unfinished_checkouts SET work_card_id = (v_res->>'id')::uuid, last_error = NULL WHERE id = u.id;
  ELSE
    UPDATE public.unfinished_checkouts
       SET last_error = left('work_card: ' || COALESCE(v_res->>'status', 'no answer') || ' '
                             || COALESCE((SELECT string_agg(f->>'message', ' ')
                                            FROM jsonb_array_elements(COALESCE(v_res->'fixes', '[]'::jsonb)) f), ''), 300)
     WHERE id = u.id;
  END IF;
  RETURN v_res;
END;
$fn$;

-- The card closes itself the moment the record is paid (the orders trigger's paid close).
-- Never raises into that write: a failure is a WARNING and the record's last_error.
CREATE OR REPLACE FUNCTION public.unfinished_checkout_card_on_paid()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
  BEGIN
    PERFORM public.unfinished_checkout_card_close(NEW.id, public.unfinished_checkout_recovered_words(NEW.id));
  EXCEPTION WHEN others THEN
    RAISE WARNING '#4928 unfinished_checkout_card_on_paid record=% failed: % %', NEW.id, SQLSTATE, SQLERRM;
    UPDATE public.unfinished_checkouts SET last_error = left('work_card_close: ' || SQLSTATE || ': ' || SQLERRM, 300)
     WHERE id = NEW.id;
  END;
  RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS unfinished_checkout_card_on_paid ON public.unfinished_checkouts;
CREATE TRIGGER unfinished_checkout_card_on_paid
  AFTER UPDATE OF status ON public.unfinished_checkouts
  FOR EACH ROW
  WHEN (NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid' AND NEW.work_card_id IS NOT NULL)
  EXECUTE FUNCTION public.unfinished_checkout_card_on_paid();

-- Every 5 minutes (replaces S1's). Each row runs in its own sub-block ending with
-- SET CONSTRAINTS ALL IMMEDIATE: a failing row is marked and never rolls back the run
-- (I-4928-SWEEP-ROW-ISOLATION).
CREATE OR REPLACE FUNCTION public.unfinished_checkouts_sweep()
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  r record;
  u public.unfinished_checkouts%ROWTYPE;
  v_flag boolean;
  v_order uuid;
  v_enabled boolean; v_first integer; v_second integer;
  v_res jsonb;
  v_marked integer := 0; v_paid integer := 0; v_tests integer := 0; v_booked integer := 0;
  v_failed integer := 0; v_deleted integer := 0; v_scrubbed integer := 0;
  v_cards integer := 0; v_cards_closed integer := 0;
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
        -- S6: the traffic, from the stored click id (spec §4.7).
        UPDATE public.unfinished_checkouts
           SET status = 'unfinished', unfinished_at = now(), last_error = NULL,
               traffic = public.unfinished_checkout_traffic(u.attribution_click_id)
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

  -- (3) S6 Work cards (D7-A): only with the switch on; one per unfinished person with a phone on
  -- an event in a live Mingla-run campaign; tried at most once an hour per record.
  IF v_flag THEN
    FOR r IN
      SELECT x.id FROM public.unfinished_checkouts x
       WHERE x.status = 'unfinished' AND NOT x.is_test AND x.phone_e164 IS NOT NULL
         AND x.work_card_id IS NULL
         AND (x.work_card_tried_at IS NULL OR x.work_card_tried_at < now() - interval '1 hour')
         AND EXISTS (SELECT 1 FROM public.unfinished_checkout_mingla_campaign(x.event_id))
       ORDER BY x.unfinished_at, x.id
       LIMIT 500
       FOR UPDATE SKIP LOCKED
    LOOP
      BEGIN
        -- An earlier row's SET CONSTRAINTS ALL IMMEDIATE lasts for the rest of the transaction;
        -- ops_auto_card_upsert writes the card before its people, so this row's checks are
        -- deferred again here and fired at the end of this row's own block.
        SET CONSTRAINTS ALL DEFERRED;
        v_res := public.unfinished_checkout_make_card(r.id);
        SET CONSTRAINTS ALL IMMEDIATE;
        IF v_res->>'status' IN ('added', 'kept') AND NULLIF(v_res->>'id', '') IS NOT NULL THEN
          v_cards := v_cards + 1;
        END IF;
      EXCEPTION WHEN others THEN
        v_failed := v_failed + 1;
        UPDATE public.unfinished_checkouts
           SET last_error = left('work_card: ' || SQLSTATE || ': ' || SQLERRM, 300),
               work_card_tried_at = now()
         WHERE id = r.id;
      END;
    END LOOP;
  END IF;

  -- (3b) S6: an open card closes itself when the record was paid (backup for the trigger), was
  -- closed, or its event has started.
  -- The records with an open card are found first (materialized), so the start is read only for them.
  FOR r IN
    WITH carded AS MATERIALIZED (
      SELECT x.id, x.status FROM public.unfinished_checkouts x
       WHERE x.work_card_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.ops_work_cards w
                      WHERE w.id = x.work_card_id AND w.status <> 'done' AND w.archived_at IS NULL)
       LIMIT 5000)
    SELECT c.id, c.status FROM carded c
     WHERE c.status IN ('paid', 'closed')
        OR (c.status = 'unfinished' AND public.unfinished_checkout_occurrence_start(c.id) <= now())
     LIMIT 500
  LOOP
    BEGIN
      PERFORM public.unfinished_checkout_card_close(r.id,
        CASE WHEN r.status = 'paid' THEN public.unfinished_checkout_recovered_words(r.id)
             WHEN r.status = 'closed' THEN 'Closed: they can no longer buy for this event.'
             ELSE 'Closed: the event has started.' END);
      v_cards_closed := v_cards_closed + 1;
      SET CONSTRAINTS ALL IMMEDIATE;
    EXCEPTION WHEN others THEN
      v_failed := v_failed + 1;
      UPDATE public.unfinished_checkouts
         SET last_error = left('work_card_close: ' || SQLSTATE || ': ' || SQLERRM, 300)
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
    'booked', v_booked, 'cards', v_cards, 'cardsClosed', v_cards_closed, 'failed', v_failed,
    'deleted', v_deleted, 'scrubbed', v_scrubbed);
END;
$fn$;

-- Is this address off Mingla emails for the brand (global, the brand, or its account)?
CREATE OR REPLACE FUNCTION public.unfinished_checkout_email_unsubscribed(p_email text, p_brand_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
  SELECT p_email IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.marketing_unsubscribes mu
     WHERE lower(mu.contact_email) = p_email AND mu.channel IN ('email','all')
       AND (mu.scope = 'global' OR (mu.scope = 'brand' AND mu.brand_id = p_brand_id)
            OR (mu.scope = 'account' AND mu.account_id IN (
                  SELECT b.account_id FROM public.brands b WHERE b.id = p_brand_id))))
$fn$;

-- Admin › Payments › Checkout recovery: the stats and the per-event table for the period
-- (records that became unfinished from p_from to p_to, default the last 7 days), with the host and country filters.
-- Counts and amounts only: no person, no contact. Staff only.
CREATE OR REPLACE FUNCTION public.admin_unfinished_checkouts_summary(
  p_from timestamptz DEFAULT NULL, p_to timestamptz DEFAULT NULL,
  p_brand_id uuid DEFAULT NULL, p_country text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_to timestamptz := COALESCE(p_to, now());
  v_from timestamptz := COALESCE(p_from, COALESCE(p_to, now()) - interval '7 days');
  v_country text := NULLIF(upper(btrim(COALESCE(p_country, ''))), '');
  v_stats jsonb;
  v_rows jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF v_to <= v_from OR v_to - v_from > interval '366 days'
     OR (v_country IS NOT NULL AND v_country !~ '^[A-Z]{2}$') THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;

  WITH s AS (
    SELECT u.id, u.event_id, u.brand_id, u.status, u.recovered, u.recovered_minor,
           upper(u.currency::text) AS currency, u.traffic,
           (u.email IS NOT NULL OR EXISTS (SELECT 1 FROM public.unfinished_checkout_messages m
                                            WHERE m.unfinished_id = u.id AND m.kind IN ('reminder_1','reminder_2'))) AS has_email,
           public.unfinished_checkout_email_unsubscribed(u.email, u.brand_id) AS unsubscribed
      FROM public.unfinished_checkouts u
      JOIN public.brands b ON b.id = u.brand_id
     WHERE u.unfinished_at IS NOT NULL AND NOT u.is_test
       AND u.unfinished_at >= v_from AND u.unfinished_at <= v_to
       AND (p_brand_id IS NULL OR u.brand_id = p_brand_id)
       AND (v_country IS NULL OR upper(b.payment_country) = v_country)
  ), stats AS (
    SELECT jsonb_build_object(
             'leftCheckout', count(*),
             'couldBeEmailed', count(*) FILTER (WHERE s.has_email),
             'boughtAfterReminder', count(*) FILTER (WHERE s.recovered),
             'paidLater', count(*) FILTER (WHERE s.status = 'paid'),
             'unsubscribed', count(*) FILTER (WHERE s.unsubscribed),
             'recovered', COALESCE((SELECT jsonb_agg(jsonb_build_object('currency', z.currency, 'minor', z.minor) ORDER BY z.currency)
                                      FROM (SELECT s2.currency, sum(s2.recovered_minor)::bigint AS minor FROM s s2
                                             WHERE s2.recovered GROUP BY s2.currency) z), '[]'::jsonb)) AS v
      FROM s
  ), per_event AS (
    SELECT count(*) AS left_n, ev.title,
           jsonb_build_object(
             'eventId', s.event_id, 'eventTitle', ev.title, 'brandId', s.brand_id, 'brandName', b.name,
             'country', upper(b.payment_country),
             'leftCheckout', count(*),
             'hasEmail', count(*) FILTER (WHERE s.has_email),
             'paidLater', count(*) FILTER (WHERE s.status = 'paid'),
             'boughtAfterReminder', count(*) FILTER (WHERE s.recovered),
             'recoveredMinor', COALESCE(sum(s.recovered_minor) FILTER (WHERE s.recovered), 0),
             'currency', COALESCE(max(s.currency), upper(ev.currency::text)),
             'traffic', CASE WHEN bool_or(s.traffic = 'mingla_ad') THEN 'mingla_ad'
                             WHEN bool_or(s.traffic = 'host_ad') THEN 'host_ad' ELSE 'none' END,
             'trafficCounts', jsonb_build_object(
               'minglaAd', count(*) FILTER (WHERE s.traffic = 'mingla_ad'),
               'hostAd', count(*) FILTER (WHERE s.traffic = 'host_ad'),
               'none', count(*) FILTER (WHERE s.traffic = 'none'))) AS row
      FROM s
      JOIN public.events ev ON ev.id = s.event_id
      JOIN public.brands b ON b.id = s.brand_id
     GROUP BY s.event_id, ev.title, ev.currency, s.brand_id, b.name, b.payment_country
  )
  SELECT (SELECT v FROM stats),
         COALESCE((SELECT jsonb_agg(p.row ORDER BY p.left_n DESC, p.title) FROM (SELECT * FROM per_event ORDER BY left_n DESC, title LIMIT 500) p), '[]'::jsonb)
    INTO v_stats, v_rows;

  RETURN jsonb_build_object(
    'from', v_from, 'to', v_to,
    'flagOn', COALESCE((SELECT f.is_enabled FROM public.feature_flags f WHERE f.flag_key = 'checkout_recovery'), false),
    'stats', v_stats,
    'rows', v_rows,
    -- Filter choices: every host and country that has had an unfinished checkout (kept 90 days).
    'brands', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name) ORDER BY z.name)
                          FROM (SELECT DISTINCT b.id, b.name FROM public.unfinished_checkouts u
                                  JOIN public.brands b ON b.id = u.brand_id
                                 WHERE u.unfinished_at IS NOT NULL AND NOT u.is_test) z), '[]'::jsonb),
    'countries', COALESCE((SELECT jsonb_agg(z.c ORDER BY z.c)
                             FROM (SELECT DISTINCT upper(b.payment_country) AS c FROM public.unfinished_checkouts u
                                     JOIN public.brands b ON b.id = u.brand_id
                                    WHERE u.unfinished_at IS NOT NULL AND NOT u.is_test
                                      AND b.payment_country ~* '^[a-z]{2}$') z), '[]'::jsonb));
END;
$fn$;

-- One event's people who left checkout, newest first (at most 200): the host's row shape (no
-- contact, I-4928-HOST-NO-CONTACT) plus the outcome, the traffic and whether a Work card exists.
CREATE OR REPLACE FUNCTION public.admin_unfinished_checkouts_people(p_event_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_ev record;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT ev.id, ev.title, b.name AS brand_name INTO v_ev
    FROM public.events ev JOIN public.brands b ON b.id = ev.brand_id WHERE ev.id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object(
    'event', jsonb_build_object('id', v_ev.id, 'title', v_ev.title, 'brandName', v_ev.brand_name),
    'rows', COALESCE((
      SELECT jsonb_agg(public.unfinished_checkout_host_row(z.id) || jsonb_build_object(
               'outcome', CASE WHEN z.status = 'unfinished' THEN 'waiting'
                               WHEN z.status = 'paid' AND z.recovered THEN 'recovered'
                               WHEN z.status = 'paid' THEN 'paid_later' ELSE 'closed' END,
               'traffic', z.traffic,
               'leftAt', z.unfinished_at,
               'workCard', CASE WHEN w.id IS NOT NULL THEN jsonb_build_object(
                              'id', w.id, 'number', w.number, 'open', w.status <> 'done' AND w.archived_at IS NULL) END)
             ORDER BY z.unfinished_at DESC, z.id)
        FROM (SELECT u.id, u.status, u.recovered, u.traffic, u.unfinished_at, u.work_card_id
                FROM public.unfinished_checkouts u
               WHERE u.event_id = p_event_id AND u.unfinished_at IS NOT NULL AND NOT u.is_test
               ORDER BY u.unfinished_at DESC, u.id
               LIMIT 200) z
        LEFT JOIN public.ops_work_cards w ON w.id = z.work_card_id), '[]'::jsonb));
END;
$fn$;

-- The Mingla-wide switch (SC-G2). Off = nothing saves, no reminder sends, no early start fires.
-- Goes through admin_set_feature_flag: a reason is required and every change is logged
-- (admin_audit_log, the staff member's email).
CREATE OR REPLACE FUNCTION public.admin_checkout_recovery_set_enabled(p_on boolean, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  RETURN public.admin_set_feature_flag('checkout_recovery', p_on, p_reason);
END;
$fn$;

REVOKE ALL ON FUNCTION public.unfinished_checkout_money_words(bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_traffic(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_mingla_campaign(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_recovered_words(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_card_close(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_make_card(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_card_on_paid() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkouts_sweep() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unfinished_checkout_email_unsubscribed(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_unfinished_checkouts_summary(timestamptz, timestamptz, uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_unfinished_checkouts_people(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_checkout_recovery_set_enabled(boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_money_words(bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_traffic(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_mingla_campaign(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_recovered_words(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_card_close(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_make_card(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkouts_sweep() TO service_role;
GRANT EXECUTE ON FUNCTION public.unfinished_checkout_email_unsubscribed(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_unfinished_checkouts_summary(timestamptz, timestamptz, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_unfinished_checkouts_people(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_checkout_recovery_set_enabled(boolean, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 11. Feature Guide entry (checkout-recovery, planned)
--
--    A new key only: an existing checkout-recovery row is left exactly as it is. The status is
--    'planned' because the switch is off Mingla-wide until legal sign-off; it turns Live only
--    through a complete release record and live check.
-- ---------------------------------------------------------------------------
WITH added AS (
  INSERT INTO public.product_capabilities(
    capability_key, title, outcome_summary, who_can_use, surfaces, how_to,
    limitations, support_wording, claimed_status, required_evidence_kinds, verification_due_at
  )
  SELECT g.capability_key, g.title, g.outcome_summary,
         ARRAY(SELECT jsonb_array_elements_text(g.who_can_use)),
         ARRAY(SELECT jsonb_array_elements_text(g.surfaces)),
         g.how_to, g.limitations, g.support_wording, 'planned',
         ARRAY['source', 'test', 'release_record', 'live_check'], NULL
    FROM jsonb_to_recordset($guide4928$[
      {
        "capability_key": "checkout-recovery",
        "title": "Checkout recovery: unfinished checkouts and reminders",
        "outcome_summary": "When someone types their details at an event's checkout on the web and does not pay, Mingla keeps what they typed. They may get up to two reminder emails, at 1 hour and 24 hours, each with a Finish booking link that restores their cart. Hosts see who is still waiting on an Unfinished page for each event, and can Message them through Mingla. Also called: abandoned cart, abandoned checkout, cart recovery, reminder emails.",
        "how_to": "1. Open an event in the Host app or on host.usemingla.com. Open the Unfinished tile. It shows only while at least one person is waiting.\n2. The Unfinished checkouts page lists each person as they typed their name, with their cart. Their contact shows as \"Hidden · Mingla sends\".\n3. Open a person, then press Message, to write to one person. Press \"Message all\" at the bottom to write to everyone still waiting. Both open Blast. Mingla picks the best way to reach each person.\n4. Press Stop reminders on a person to stop their automatic reminders.\n5. To change the reminder emails, open Checkout reminders in the event settings or the brand settings.\n6. People who pay leave the list. Orders marks people who paid after a reminder.\n7. Mingla staff: in Mingla Admin, open Checkout recovery for totals, the people list and the on/off switch. Staff also get a Work card for each waiting person with a phone number on an event in a live Mingla-run ad campaign.",
        "limitations": "Switched off Mingla-wide until legal sign-off. Until then nothing is kept and no reminder is sent. Hosts never see a buyer's email or phone; only Mingla sends to them. People who unsubscribe, reply STOP or have already paid are left out, and a person who pays before a message sends is dropped. Each person gets at most two reminders, at most one host message per event in 24 hours, and a host Message counts toward the brand's Blast allowance and skips the next automatic reminder. Names show as typed, so they may be wrong or partial. Only marketing managers and above can read the page, and only event managers and above can stop reminders.",
        "support_wording": "If you leave checkout before paying, you may get up to two reminder emails with a Finish booking link that restores your cart. You can unsubscribe from them. Hosts do not see your email or phone number. This is not turned on yet.",
        "who_can_use": ["Brand owner", "Brand admin", "Event manager"],
        "surfaces": ["Mingla Host iOS", "Mingla Host Android", "Mingla Host web", "Email", "Mingla Admin (admin.usemingla.com)"]
      }
    ]$guide4928$::jsonb) AS g(capability_key text, title text, outcome_summary text, how_to text, limitations text,
                             support_wording text, who_can_use jsonb, surfaces jsonb)
   WHERE NOT EXISTS (SELECT 1 FROM public.product_capabilities c WHERE c.capability_key = g.capability_key)
  RETURNING id, revision, claimed_status
)
INSERT INTO public.product_truth_audit(action, capability_id, metadata)
SELECT 'capability_saved', added.id,
       jsonb_build_object('source', 'issue_4928_unfinished_checkouts', 'issue', 4928,
                          'revision', added.revision, 'claimed_status', added.claimed_status, 'status_corrected', false)
  FROM added;

COMMIT;
