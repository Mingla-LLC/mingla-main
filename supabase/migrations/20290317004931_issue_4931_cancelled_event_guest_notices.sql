-- Issue #4931 — when a host (or Mingla admin) cancels a whole event, or one
-- date of it, every guest is told straight away: email, text, in-app and push.
--
-- WHAT WAS BROKEN. A cancellation told nobody. The refund hold opened, the page
-- said cancelled, and a guest found out by looking (or at the door).
--
-- WHAT THIS DOES. It reuses the live-edit notice rail of #3827, it does not add
-- a second one:
--   - `event_edit_notices.kind`: 'edit' (every row until now), 'event_cancelled'
--     or 'date_cancelled', with the cancelled date's id for the last one.
--   - Two AFTER ROW triggers record the notice, so every path that cancels is
--     covered: business_cancel_event, business_cancel_event_date,
--     admin_cancel_offering, and a plain UPDATE. One notice per cancelled event
--     and per cancelled date, ever (unique indexes).
--   - The people are written down IN the cancelling transaction
--     (`event_cancel_notice_recipients`), so a refund released, an RSVP changed
--     or a ticket voided a minute later cannot drop anyone. The rows are
--     deleted when the notice is fanned out, held or replaced.
--   - Recording never fails the cancellation. A failure is kept as a
--     `held / recorder_error` notice and the worker emails ops about it once.
--   - A cancelled event replaces (supersedes) every unsent edit or date notice.
--   - `event_cancel_notice_fanout`, called by `rsvp-notify` on its every-minute
--     tick, writes one row per person into the existing delivery ledger.
--
-- WHO IS TOLD. Order buyers, ticket holders (the person a ticket was sent to
-- included), and RSVPs that are going, maybe, waitlisted or awaiting approval.
-- Never a denied or a can't-go RSVP. One message per person: same email, then
-- same phone. For one date: only people whose ticket covers it (a ticket with
-- no ticket_event_dates rows covers every date, as business_cancel_event_date
-- counts it) and every RSVP, because an RSVP is not tied to a date.
-- An event (or date) that is already over tells nobody.
--
-- MONEY. Each person carries what is TRUE about their money, decided here:
--   review_email  a card payment Mingla refunds after its review, and the
--                 refund email goes to this buyer (Stripe orders with an email)
--   review        the same review, with no refund email behind it today
--                 (Paystack orders, RSVP chip-ins, a buyer with no email)
--   host          money Mingla does not hand back for this: cash and other
--                 door money, and everything when ONE date is cancelled
--                 (business_cancel_event_date issues no refund)
--   none          nothing paid
--
-- SHIPS SWITCHED OFF. `event_cancel_guest_notice` is false: a cancellation is
-- recorded as `held / feature_off` and is never sent later. With it on, only
-- the brands in `event_cancel_notice_pilot_brands` (Mingla's two demo brands)
-- are live until `event_cancel_guest_notice_all_brands` is on. The switch is
-- read again before every provider call (event_cancel_notice_send_check).
--
-- PRIVACY. A notice holds dates and counts, never an address. The recipient
-- table is service-role only and emptied as notices leave.
--
-- RE-EMITTED BODIES. Three functions of the rail are re-emitted from their
-- latest definitions with only the hunks in
-- supabase/migrations/__tests__/issue_4931_cancel_notice_reemit_hunks.ts, so
-- edit notices keep their audience, timing and words. The drift guard refuses
-- to run over a body it does not know.
--
-- MINGLA-INVARIANT: I-4931-CANCELLATION-TELLS-EVERY-GUEST-ONCE | issue #4931 | A cancelled event or date records exactly one notice for the people it affects, in the same transaction, never fails the cancellation, and never sends for a brand that was switched off when it was cancelled. | proven by supabase/migrations/__tests__/issue_4931_cancelled_event_guest_notices.implementor.pg17.test.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE
  r record;
  v_md5 text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.business_event_record_edit_notice(uuid,uuid,text,jsonb,jsonb,text,boolean)', '9c576d383cecc00f9e9026c7e9e249b6'),
      ('public.event_edit_notice_fanout(integer)', '8293f23f6e2c8681f6eec7cd9e20464b'),
      ('public.business_event_buyer_notice_status(uuid)', '31a3d003a2ecd93adc39f408e9f60a82')
    ) AS v(sig, expected_md5)
  LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = r.sig::regprocedure;
    IF v_md5 IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'issue #4931 cancel notices drift: % expected %, got %',
        r.sig, r.expected_md5, v_md5;
    END IF;
  END LOOP;
END;
$drift$;

-- ---------------------------------------------------------------------------
-- 1. A cancellation is a kind of notice.
-- ---------------------------------------------------------------------------
ALTER TABLE public.event_edit_notices
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'edit',
  -- No foreign key: a date row removed after its cancellation must not take the
  -- notice (and the people waiting on it) with it.
  ADD COLUMN IF NOT EXISTS event_date_id uuid;

ALTER TABLE public.event_edit_notices
  DROP CONSTRAINT IF EXISTS event_edit_notices_kind_check,
  DROP CONSTRAINT IF EXISTS event_edit_notices_kind_date_check,
  DROP CONSTRAINT IF EXISTS event_edit_notices_cancel_shape_check,
  DROP CONSTRAINT IF EXISTS event_edit_notices_hold_code_check,
  DROP CONSTRAINT IF EXISTS event_edit_notices_source_check;
ALTER TABLE public.event_edit_notices
  ADD CONSTRAINT event_edit_notices_kind_check
    CHECK (kind IN ('edit', 'event_cancelled', 'date_cancelled')),
  -- Exactly the one-date cancellation names a date.
  ADD CONSTRAINT event_edit_notices_kind_date_check
    CHECK ((kind = 'date_cancelled') = (event_date_id IS NOT NULL)),
  -- A cancellation has no before and no list of changes.
  ADD CONSTRAINT event_edit_notices_cancel_shape_check
    CHECK (kind = 'edit' OR (base_snapshot IS NULL
      AND changes = '[]'::jsonb AND notice_changes = '[]'::jsonb)),
  ADD CONSTRAINT event_edit_notices_hold_code_check
    CHECK (hold_code IN ('feature_off', 'refund_all', 'event_not_live', 'recorder_error')
           OR (kind <> 'edit' AND hold_code IN ('event_over', 'not_cancelled'))),
  ADD CONSTRAINT event_edit_notices_source_check
    CHECK (source IN ('event', 'rsvp', 'experience', 'direct')
           OR (kind <> 'edit' AND source = 'trip'));

-- One waiting EDIT per event; one cancellation per event and per date, ever.
DROP INDEX IF EXISTS public.event_edit_notices_one_scheduled_per_event;
CREATE UNIQUE INDEX event_edit_notices_one_scheduled_per_event
  ON public.event_edit_notices (event_id) WHERE state = 'scheduled' AND kind = 'edit';
CREATE UNIQUE INDEX IF NOT EXISTS event_edit_notices_one_per_cancelled_event
  ON public.event_edit_notices (event_id) WHERE kind = 'event_cancelled';
CREATE UNIQUE INDEX IF NOT EXISTS event_edit_notices_one_per_cancelled_date
  ON public.event_edit_notices (event_date_id) WHERE kind = 'date_cancelled';

COMMENT ON COLUMN public.event_edit_notices.kind IS
  '#4931 edit = a live edit (#3827); event_cancelled = the whole event; date_cancelled = the date in event_date_id.';

-- The people a cancellation is for, as they were when it was cancelled.
CREATE TABLE IF NOT EXISTS public.event_cancel_notice_recipients (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notice_id  uuid NOT NULL REFERENCES public.event_edit_notices(id) ON DELETE CASCADE,
  person_key text NOT NULL,
  email      text,
  phone      text CHECK (phone ~ '^\+[1-9][0-9]{1,14}$'),
  user_id    uuid,
  name       text,
  money      text NOT NULL CHECK (money IN ('review_email', 'review', 'host', 'none')),
  -- Where this person's own order, RSVP or ticket is, for a page that no
  -- longer opens.
  link_kind  text CHECK (link_kind IN ('order', 'rsvp', 'ticket')),
  link_id    uuid,
  CHECK ((link_kind IS NULL) = (link_id IS NULL)),
  CHECK (email IS NOT NULL OR phone IS NOT NULL OR user_id IS NOT NULL),
  UNIQUE (notice_id, person_key)
);
ALTER TABLE public.event_cancel_notice_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.event_cancel_notice_recipients FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.event_cancel_notice_recipients TO service_role;
COMMENT ON TABLE public.event_cancel_notice_recipients IS
  '#4931 who a cancellation is for, written in the cancelling transaction and deleted when the notice is fanned out, held or superseded. Service role only.';

CREATE TABLE IF NOT EXISTS public.event_cancel_notice_pilot_brands (
  brand_id   uuid PRIMARY KEY REFERENCES public.brands(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.event_cancel_notice_pilot_brands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.event_cancel_notice_pilot_brands FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.event_cancel_notice_pilot_brands TO service_role;
COMMENT ON TABLE public.event_cancel_notice_pilot_brands IS
  '#4931 brands whose guests are told about a cancellation while event_cancel_guest_notice_all_brands is off. Ships with Mingla''s two demo brands.';

-- The demo brands, where they exist (a local or test database has neither).
INSERT INTO public.event_cancel_notice_pilot_brands (brand_id)
SELECT b.id FROM public.brands AS b
 WHERE b.id IN ('e79fdb72-c6d6-4a4e-b3b3-4c75580a2b0a',
                '14fee35b-73e6-465f-a50b-6b9517313a83')
ON CONFLICT (brand_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Switches and the category.
-- ---------------------------------------------------------------------------
INSERT INTO public.feature_flags (flag_key, is_enabled, description) VALUES
  ('event_cancel_guest_notice', false,
   '#4931 master switch: tell guests when a host or Mingla cancels an event or one of its dates. Off = cancellations are recorded as held and are never sent later.'),
  ('event_cancel_guest_notice_all_brands', false,
   '#4931 when off, only brands in event_cancel_notice_pilot_brands are live.')
ON CONFLICT (flag_key) DO NOTHING;

INSERT INTO public.notification_categories
  (key, section, is_transactional, urgency, default_channels, reach_mode, active)
VALUES
  ('buyer_event_cancelled', 'Purchases', true, 'high',
   ARRAY['inapp', 'push', 'email', 'sms']::text[], 'reach_once', true)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.event_cancel_notice_brand_live(p_brand_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT COALESCE((SELECT f.is_enabled FROM public.feature_flags AS f
                    WHERE f.flag_key = 'event_cancel_guest_notice'), false)
     AND (COALESCE((SELECT f.is_enabled FROM public.feature_flags AS f
                     WHERE f.flag_key = 'event_cancel_guest_notice_all_brands'), false)
          OR EXISTS (SELECT 1 FROM public.event_cancel_notice_pilot_brands AS p
                      WHERE p.brand_id = p_brand_id))
$fn$;
REVOKE ALL ON FUNCTION public.event_cancel_notice_brand_live(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_cancel_notice_brand_live(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Who a cancellation is for: one row per person.
--   A person is an email address; a row with no email joins the email that
--   shares its account or phone; what is left is one person per phone, then
--   per account. A phone and an account belong to ONE person only, so nobody
--   gets two texts or two inbox rows. `person_key` NULL rows (no way to reach
--   them) are returned so they can be counted, never dropped in silence.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.event_cancel_notice_people(
  p_event_id uuid, p_event_date_id uuid)
RETURNS TABLE (person_key text, email text, phone text, user_id uuid, name text,
               money text, link_kind text, link_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  WITH ticket AS MATERIALIZED (
    SELECT t.*
      FROM public.tickets AS t
     WHERE t.event_id = p_event_id
       AND t.status IN ('valid', 'used', 'transferred', 'refund_pending')
       AND (p_event_date_id IS NULL
            OR EXISTS (SELECT 1 FROM public.ticket_event_dates AS ted
                        WHERE ted.ticket_id = t.id AND ted.event_date_id = p_event_date_id)
            OR NOT EXISTS (SELECT 1 FROM public.ticket_event_dates AS ted
                            WHERE ted.ticket_id = t.id))
  ), paid_order AS MATERIALIZED (
    SELECT o.*,
           CASE
             WHEN COALESCE(o.buyer_total_cents, o.total_cents::bigint, 0)
                    - COALESCE(o.refunded_amount_cents, 0) <= 0
                  AND NOT EXISTS (
                    SELECT 1 FROM public.order_installments AS oi
                     WHERE oi.order_id = o.id AND oi.status = 'collected'
                       AND COALESCE(oi.buyer_total_cents, oi.amount_cents)
                             - oi.refunded_amount_cents > 0) THEN 0
             -- One date: the cancel refunds nothing, it is the host's own step.
             WHEN p_event_date_id IS NOT NULL THEN 1
             -- Cash and other door money: there is no payment for Mingla to
             -- send back.
             WHEN o.stripe_payment_intent_id IS NULL AND o.stripe_charge_id IS NULL THEN 1
             -- Only a Stripe refund is followed by an email to the buyer.
             WHEN b.payment_provider = 'paystack'
                  OR NULLIF(btrim(o.buyer_email), '') IS NULL THEN 3
             ELSE 2
           END AS money_rank
      FROM public.orders AS o
      JOIN public.events AS e ON e.id = o.event_id
      JOIN public.brands AS b ON b.id = e.brand_id
     WHERE o.event_id = p_event_id
       AND o.payment_status IN ('paid', 'partial_refund')
       AND o.cancelled_at IS NULL
       AND (p_event_date_id IS NULL
            OR EXISTS (SELECT 1 FROM ticket AS t WHERE t.order_id = o.id)
            OR NOT EXISTS (SELECT 1 FROM public.tickets AS t WHERE t.order_id = o.id))
  ), raw AS MATERIALIZED (
    SELECT 1 AS pri, NULLIF(lower(btrim(o.buyer_email)), '') AS email,
           btrim(o.buyer_phone_e164) AS phone, o.buyer_user_id AS user_id,
           NULLIF(btrim(o.buyer_name), '') AS name, o.money_rank,
           'order'::text AS link_kind, o.id AS link_id
      FROM paid_order AS o
    UNION ALL
    -- An RSVP is not tied to a date: one date tells every RSVP.
    SELECT 2, NULLIF(lower(btrim(r.guest_email)), ''), btrim(r.guest_phone), r.user_id,
           NULLIF(btrim(r.guest_name), ''),
           CASE
             WHEN NOT EXISTS (SELECT 1 FROM public.event_rsvp_contributions AS c
                               WHERE c.rsvp_id = r.id
                                 AND c.status IN ('paid', 'partially_refunded')
                                 AND c.buyer_total_cents > c.refunded_amount_cents) THEN 0
             WHEN p_event_date_id IS NOT NULL THEN 1
             ELSE 3
           END,
           'rsvp', r.id
      FROM public.event_rsvps AS r
     WHERE r.event_id = p_event_id
       AND r.rsvp_status IN ('going', 'maybe', 'waitlisted')
       AND r.approval_status IN ('approved', 'pending')
    UNION ALL
    -- The person a ticket was sent to (#4063 send to a friend).
    SELECT 3, NULLIF(lower(btrim(t.holder_email)), ''), btrim(t.holder_phone_e164),
           t.holder_user_id, NULLIF(btrim(t.holder_name), ''), 0, 'ticket', t.id
      FROM ticket AS t
     WHERE t.transfer_state IN ('offered', 'claimed')
    UNION ALL
    -- The name on a ticket. With no email and no phone it is the buyer's.
    SELECT 4, NULLIF(lower(btrim(t.attendee_email)), ''), btrim(t.attendee_phone),
           NULL::uuid, NULLIF(btrim(t.attendee_name), ''), 0, NULL, NULL::uuid
      FROM ticket AS t
     WHERE NULLIF(btrim(t.attendee_email), '') IS NOT NULL
        OR NULLIF(btrim(t.attendee_phone), '') IS NOT NULL
        OR t.order_id IS NULL
    UNION ALL
    -- The rail's own audience, so a source added there is never missed here.
    SELECT 5, lower(b.email), NULL, NULL::uuid, b.name, 0, NULL, NULL::uuid
      FROM public.business_event_buyer_rows(p_event_id) AS b
     WHERE p_event_date_id IS NULL AND b.email IS NOT NULL
  ), clean AS MATERIALIZED (
    SELECT r.pri, r.email,
           CASE WHEN r.phone ~ '^\+[1-9][0-9]{1,14}$' THEN r.phone END AS phone,
           r.user_id, r.name, r.money_rank, r.link_kind, r.link_id
      FROM raw AS r
  ), keyed AS MATERIALIZED (
    SELECT c.*,
           COALESCE('e:' || COALESCE(c.email, (
                      SELECT o.email FROM clean AS o
                       WHERE c.email IS NULL AND o.email IS NOT NULL
                         AND (o.user_id = c.user_id OR o.phone = c.phone)
                       ORDER BY (o.user_id = c.user_id) DESC NULLS LAST, o.pri, o.email
                       LIMIT 1)),
                    'p:' || c.phone,
                    'u:' || c.user_id::text) AS person_key
      FROM clean AS c
  ), phone_owner AS (
    SELECT DISTINCT ON (k.phone) k.phone, k.person_key
      FROM keyed AS k WHERE k.phone IS NOT NULL
     ORDER BY k.phone, k.pri, k.person_key
  ), user_owner AS (
    SELECT DISTINCT ON (k.user_id) k.user_id, k.person_key
      FROM keyed AS k WHERE k.user_id IS NOT NULL
     ORDER BY k.user_id, k.pri, k.person_key
  )
  SELECT k.person_key,
         max(k.email),
         (array_agg(k.phone ORDER BY k.pri, k.phone)
            FILTER (WHERE po.phone IS NOT NULL))[1],
         (array_agg(k.user_id ORDER BY k.pri, k.user_id)
            FILTER (WHERE uo.user_id IS NOT NULL))[1],
         (array_agg(k.name ORDER BY k.pri, k.name) FILTER (WHERE k.name IS NOT NULL))[1],
         (ARRAY['none', 'host', 'review_email', 'review'])[max(k.money_rank) + 1],
         (array_agg(k.link_kind ORDER BY (k.user_id IS NULL), k.pri, k.link_id)
            FILTER (WHERE k.link_id IS NOT NULL))[1],
         (array_agg(k.link_id ORDER BY (k.user_id IS NULL), k.pri, k.link_id)
            FILTER (WHERE k.link_id IS NOT NULL))[1]
    FROM keyed AS k
    LEFT JOIN phone_owner AS po ON po.phone = k.phone AND po.person_key = k.person_key
    LEFT JOIN user_owner AS uo ON uo.user_id = k.user_id AND uo.person_key = k.person_key
   GROUP BY k.person_key
$fn$;
REVOKE ALL ON FUNCTION public.event_cancel_notice_people(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_cancel_notice_people(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Record one cancellation. Never raises: whatever goes wrong is kept as a
-- held notice (the worker emails ops) and the cancellation goes through.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.event_cancel_notice_record(
  p_event_id uuid, p_event_date_id uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_kind text := CASE WHEN p_event_date_id IS NULL THEN 'event_cancelled' ELSE 'date_cancelled' END;
  v_id uuid := gen_random_uuid();
  v_event record;
  v_dates jsonb;
  v_n integer;
  v_others integer;
  v_over boolean;
  v_live boolean;
  v_people integer := 0;
  v_no_email integer := 0;
  v_reachable integer := 0;
BEGIN
  BEGIN
    SELECT e.brand_id, e.event_type, e.timezone INTO v_event
      FROM public.events AS e WHERE e.id = p_event_id;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    PERFORM pg_advisory_xact_lock(
      hashtext('issue_3827_event_edit_notice'), hashtext(p_event_id::text));

    -- The dates the message names. Whole event: the dates still to come that
    -- were on. One date: that date.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             's', to_char(d.start_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
             'e', to_char(d.end_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
             'tz', d.timezone) ORDER BY d.start_at, d.id) FILTER (WHERE d.rank = 1), '[]'::jsonb),
           count(*)::integer
      INTO v_dates, v_n
      FROM (SELECT ed.id, ed.start_at, ed.end_at, ed.timezone,
                   row_number() OVER (ORDER BY ed.start_at, ed.id) AS rank
              FROM public.event_dates AS ed
             WHERE ed.event_id = p_event_id
               AND CASE WHEN p_event_date_id IS NULL
                        THEN ed.status = 'active' AND ed.end_at > now()
                        ELSE ed.id = p_event_date_id END) AS d;
    SELECT count(*)::integer INTO v_others
      FROM public.event_dates AS ed
     WHERE ed.event_id = p_event_id AND ed.status = 'active' AND ed.end_at > now()
       AND ed.id IS DISTINCT FROM p_event_date_id;
    -- Over: nothing left to miss. An event whose coming dates were all
    -- cancelled one by one is not over, and one with no dates at all may still
    -- have guests.
    v_over := CASE
      WHEN p_event_date_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM public.event_dates AS ed
         WHERE ed.id = p_event_date_id AND ed.end_at <= now())
      ELSE EXISTS (SELECT 1 FROM public.event_dates AS ed WHERE ed.event_id = p_event_id)
        AND NOT EXISTS (SELECT 1 FROM public.event_dates AS ed
                         WHERE ed.event_id = p_event_id AND ed.end_at > now())
    END;
    v_live := public.event_cancel_notice_brand_live(v_event.brand_id);

    INSERT INTO public.event_edit_notices (
      id, event_id, brand_id, edited_by, source, reason, kind, event_date_id,
      state, hold_code, send_after, first_unsent_at, after_snapshot)
    VALUES (
      v_id, p_event_id, v_event.brand_id, auth.uid(),
      CASE WHEN v_event.event_type IN ('event', 'rsvp', 'experience', 'trip')
           THEN v_event.event_type ELSE 'direct' END,
      -- The Host app sends this fixed sentence for every date: not a reason.
      CASE WHEN btrim(p_reason) <> 'Host cancelled this date for guests and buyers.'
           THEN NULLIF(btrim(p_reason), '') END,
      v_kind, p_event_date_id,
      CASE WHEN v_over OR NOT v_live THEN 'held' ELSE 'scheduled' END,
      CASE WHEN v_over THEN 'event_over' WHEN NOT v_live THEN 'feature_off' END,
      CASE WHEN NOT v_over AND v_live THEN now() END,
      CASE WHEN NOT v_over AND v_live THEN now() END,
      jsonb_build_object('timezone', v_event.timezone, 'dates', v_dates,
                         'dates_n', v_n, 'other_dates_n', v_others))
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
      RETURN; -- this event or date was already recorded once
    END IF;

    IF p_event_date_id IS NULL THEN
      -- The event is off: no waiting edit or date message is still true or
      -- needed, and its people are told about the event instead.
      DELETE FROM public.event_cancel_notice_recipients AS r
       USING public.event_edit_notices AS n
       WHERE n.id = r.notice_id AND n.event_id = p_event_id AND n.id <> v_id;
      UPDATE public.event_edit_notices AS n
         SET state = 'superseded', send_after = NULL, superseded_by = v_id
       WHERE n.event_id = p_event_id AND n.id <> v_id AND n.state = 'scheduled';
    END IF;

    IF v_over OR NOT v_live THEN
      RETURN;
    END IF;

    WITH people AS MATERIALIZED (
      SELECT * FROM public.event_cancel_notice_people(p_event_id, p_event_date_id)
    ), kept AS (
      INSERT INTO public.event_cancel_notice_recipients
        (notice_id, person_key, email, phone, user_id, name, money, link_kind, link_id)
      SELECT v_id, p.person_key, p.email, p.phone, p.user_id, p.name, p.money,
             p.link_kind, p.link_id
        FROM people AS p WHERE p.person_key IS NOT NULL
      RETURNING 1
    )
    SELECT count(*)::integer, (count(*) FILTER (WHERE p.email IS NULL))::integer,
           (SELECT count(*)::integer FROM kept)
      INTO v_people, v_no_email, v_reachable
      FROM people AS p;
    UPDATE public.event_edit_notices
       SET audience_count = v_people,
           no_email_count = v_no_email,
           state = CASE WHEN v_reachable = 0 THEN 'logged' ELSE state END,
           send_after = CASE WHEN v_reachable = 0 THEN NULL ELSE send_after END
     WHERE id = v_id;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'issue_4931: a cancellation notice could not be recorded for event % (%)',
      p_event_id, SQLSTATE;
    BEGIN
      INSERT INTO public.event_edit_notices (
        event_id, brand_id, source, kind, event_date_id, state, hold_code, after_snapshot)
      SELECT e.id, e.brand_id, 'direct', v_kind, p_event_date_id, 'held', 'recorder_error',
             jsonb_build_object('sqlstate', SQLSTATE)
        FROM public.events AS e WHERE e.id = p_event_id
      ON CONFLICT DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'issue_4931: the failed cancellation notice for event % could not be kept (%)',
        p_event_id, SQLSTATE;
    END;
  END;
END;
$fn$;
REVOKE ALL ON FUNCTION public.event_cancel_notice_record(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.event_cancel_notice_event_trg()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  -- No reason: business_cancel_event takes none, and the one an admin gives
  -- admin_cancel_offering is an internal note, never shown to a guest.
  PERFORM public.event_cancel_notice_record(NEW.id, NULL, NULL);
  RETURN NULL;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.event_cancel_notice_date_trg()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM public.events AS e
              WHERE e.id = NEW.event_id AND e.status IN ('scheduled', 'live')
                AND e.deleted_at IS NULL) THEN
    PERFORM public.event_cancel_notice_record(NEW.event_id, NEW.id, NEW.cancel_reason);
  END IF;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.event_cancel_notice_event_trg() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.event_cancel_notice_date_trg() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_4931_event_cancelled_notice ON public.events;
CREATE TRIGGER issue_4931_event_cancelled_notice
  AFTER UPDATE ON public.events
  FOR EACH ROW
  WHEN (OLD.status IN ('scheduled', 'live') AND NEW.status = 'cancelled'
        AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION public.event_cancel_notice_event_trg();

DROP TRIGGER IF EXISTS issue_4931_date_cancelled_notice ON public.event_dates;
CREATE TRIGGER issue_4931_date_cancelled_notice
  AFTER UPDATE ON public.event_dates
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM 'cancelled' AND NEW.status = 'cancelled')
  EXECUTE FUNCTION public.event_cancel_notice_date_trg();

-- ---------------------------------------------------------------------------
-- 5. Turn due cancellations into delivery rows.
--   The worker claims 50 deliveries a minute for every kind of message. At
--   most 40 of them a minute are cancellations, counting the ones already
--   waiting, so a pass or an RSVP answer is never stuck behind a big cancel.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.event_cancel_notice_fanout(p_limit integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_due record;
  v_notice public.event_edit_notices%ROWTYPE;
  v_status text;
  v_hold text;
  v_person public.event_cancel_notice_recipients%ROWTYPE;
  v_notification_id uuid;
  v_queued integer;
  v_added integer;
  v_notices integer := 0;
  v_rows integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.event_edit_notices AS n
                  WHERE n.state = 'scheduled' AND n.kind <> 'edit' AND n.send_after <= now()) THEN
    RETURN jsonb_build_object('notices', 0, 'rows', 0);
  END IF;
  SELECT count(*)::integer INTO v_queued
    FROM public.rsvp_notification_deliveries AS d
    JOIN public.rsvp_notifications AS n ON n.id = d.notification_id
   WHERE n.template_key = 'buyer_event_cancelled' AND d.status = 'pending';

  FOR v_due IN
    SELECT n.id, n.event_id
      FROM public.event_edit_notices AS n
     WHERE n.state = 'scheduled' AND n.kind <> 'edit' AND n.send_after <= now()
     ORDER BY n.send_after, n.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100)
  LOOP
    -- Event row, then the advisory lock, then the notice: the order a cancel
    -- takes them in.
    SELECT e.status INTO v_status
      FROM public.events AS e WHERE e.id = v_due.event_id FOR KEY SHARE;
    PERFORM pg_advisory_xact_lock(
      hashtext('issue_3827_event_edit_notice'), hashtext(v_due.event_id::text));
    SELECT * INTO v_notice FROM public.event_edit_notices AS n
     WHERE n.id = v_due.id AND n.state = 'scheduled'
     FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    v_hold := CASE
      WHEN NOT public.event_cancel_notice_brand_live(v_notice.brand_id) THEN 'feature_off'
      WHEN v_notice.kind = 'event_cancelled' AND v_status IS DISTINCT FROM 'cancelled'
        THEN 'not_cancelled'
      WHEN v_notice.kind = 'date_cancelled' AND EXISTS (
        SELECT 1 FROM public.event_dates AS ed
         WHERE ed.id = v_notice.event_date_id AND ed.status IS DISTINCT FROM 'cancelled')
        THEN 'not_cancelled'
    END;
    IF v_hold IS NOT NULL THEN
      UPDATE public.event_edit_notices
         SET state = 'held', hold_code = v_hold, send_after = NULL
       WHERE id = v_notice.id;
      DELETE FROM public.event_cancel_notice_recipients WHERE notice_id = v_notice.id;
      CONTINUE;
    END IF;

    FOR v_person IN
      SELECT * FROM public.event_cancel_notice_recipients AS r
       WHERE r.notice_id = v_notice.id ORDER BY r.id
    LOOP
      v_notification_id := NULL;
      INSERT INTO public.rsvp_notifications
        (event_id, rsvp_id, channel, recipient, status, template_key, payload,
         idempotency_key, attempt_count)
      VALUES
        (v_notice.event_id, NULL, NULL, NULL, 'pending', 'buyer_event_cancelled',
         jsonb_strip_nulls(jsonb_build_object(
           'template_key', 'buyer_event_cancelled',
           'event_id', v_notice.event_id,
           'noticeId', v_notice.id,
           'recipientEmail', v_person.email,
           'recipientPhone', v_person.phone,
           'recipientName', v_person.name,
           'primaryUserId', v_person.user_id,
           'money', v_person.money,
           'linkKind', v_person.link_kind,
           'linkId', v_person.link_id)),
         'event_cancel:' || v_notice.id::text || ':' || md5(v_person.person_key), 0)
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id INTO v_notification_id;
      IF v_notification_id IS NOT NULL THEN
        UPDATE public.rsvp_notification_deliveries
           SET next_attempt_at = now() + make_interval(mins => v_queued / 40)
         WHERE notification_id = v_notification_id;
        GET DIAGNOSTICS v_added = ROW_COUNT;
        v_queued := v_queued + v_added;
        v_rows := v_rows + 1;
      END IF;
    END LOOP;

    UPDATE public.event_edit_notices
       SET state = 'fanned_out', fanned_out_at = now(), send_after = NULL
     WHERE id = v_notice.id;
    DELETE FROM public.event_cancel_notice_recipients WHERE notice_id = v_notice.id;
    v_notices := v_notices + 1;
  END LOOP;

  RETURN jsonb_build_object('notices', v_notices, 'rows', v_rows);
END;
$fn$;
REVOKE ALL ON FUNCTION public.event_cancel_notice_fanout(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_cancel_notice_fanout(integer) TO service_role;

-- The last word before a provider call.
CREATE OR REPLACE FUNCTION public.event_cancel_notice_send_check(p_notice_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT COALESCE((
    SELECT CASE WHEN public.event_cancel_notice_brand_live(n.brand_id)
                THEN 'ok' ELSE 'held_feature_off' END
      FROM public.event_edit_notices AS n
     WHERE n.id = p_notice_id AND n.kind <> 'edit'), 'notice_missing')
$fn$;
REVOKE ALL ON FUNCTION public.event_cancel_notice_send_check(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_cancel_notice_send_check(uuid) TO service_role;

-- Cancellations whose notice could not be recorded: ids and SQL states only.
-- Marked only after the ops email went.
CREATE OR REPLACE FUNCTION public.event_cancel_notice_list_failures(p_limit integer DEFAULT 50)
RETURNS TABLE (notice_id uuid, event_id uuid, event_date_id uuid, sql_state text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT n.id, n.event_id, n.event_date_id, COALESCE(n.after_snapshot ->> 'sqlstate', 'unknown')
    FROM public.event_edit_notices AS n
   WHERE n.kind <> 'edit' AND n.state = 'held' AND n.hold_code = 'recorder_error'
     AND n.ops_alerted_at IS NULL
   ORDER BY n.created_at, n.id
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
$fn$;
CREATE OR REPLACE FUNCTION public.event_cancel_notice_mark_failures_reported(p_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.event_edit_notices
     SET ops_alerted_at = now()
   WHERE id = ANY (p_ids) AND kind <> 'edit' AND hold_code = 'recorder_error'
     AND ops_alerted_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$fn$;
CREATE INDEX IF NOT EXISTS event_edit_notices_cancel_failures_idx
  ON public.event_edit_notices (created_at)
  WHERE kind <> 'edit' AND hold_code = 'recorder_error' AND ops_alerted_at IS NULL;
CREATE INDEX IF NOT EXISTS rsvp_notifications_cancel_notice_idx
  ON public.rsvp_notifications (id) WHERE template_key = 'buyer_event_cancelled';
REVOKE ALL ON FUNCTION public.event_cancel_notice_list_failures(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.event_cancel_notice_mark_failures_reported(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_cancel_notice_list_failures(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.event_cancel_notice_mark_failures_reported(uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. The edit rail, re-emitted so it only ever reads and moves edits. Grants
-- and comments survive CREATE OR REPLACE.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.business_event_record_edit_notice(
  p_event_id uuid,
  p_actor uuid,
  p_reason text,
  p_before jsonb,
  p_after jsonb,
  p_source text,
  p_ack_sold_impact boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_now timestamptz := now();
  v_brand_id uuid;
  v_status text;
  v_deleted timestamptz;
  v_withheld boolean;
  v_before jsonb;
  v_after jsonb;
  v_changes jsonb;
  v_merged jsonb;
  v_live boolean;
  v_recipients integer := 0;
  v_no_email integer := 0;
  v_audience integer := 0;
  v_state text := 'logged';
  v_hold text;
  v_send_after timestamptz;
  v_first timestamptz;
  v_last_sent timestamptz;
  v_prev public.event_edit_notices%ROWTYPE;
  v_have_prev boolean := false;
  v_id uuid := gen_random_uuid();
BEGIN
  SELECT e.brand_id, e.status, e.deleted_at INTO v_brand_id, v_status, v_deleted
    FROM public.events AS e WHERE e.id = p_event_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'none', 'live', false, 'handled', false,
      'material', false, 'audience', 0);
  END IF;

  v_withheld := COALESCE((p_before ->> 'address_withheld')::boolean, false)
             OR COALESCE((p_after ->> 'address_withheld')::boolean, false);
  v_before := public.event_edit_notice_scrub(p_before, v_withheld);
  v_after := public.event_edit_notice_scrub(p_after, v_withheld);
  v_changes := public.event_edit_notice_diff(v_before, v_after);
  v_merged := v_changes;
  v_live := public.event_edit_notice_brand_live(v_brand_id);

  -- The address is withheld NOW: nothing still waiting to go out may print a
  -- street, whatever it was recorded with.
  IF COALESCE((p_after ->> 'address_withheld')::boolean, false) THEN
    PERFORM pg_advisory_xact_lock(hashtext('issue_3827_event_edit_notice'), hashtext(p_event_id::text));
    PERFORM public.event_edit_notice_withhold_unsent(p_event_id);
  END IF;

  IF jsonb_array_length(v_changes) > 0 THEN
    -- One recorder at a time per event: the waiting notice is read, replaced
    -- and re-timed below.
    PERFORM pg_advisory_xact_lock(hashtext('issue_3827_event_edit_notice'), hashtext(p_event_id::text));
    SELECT a.recipients, a.no_email INTO v_recipients, v_no_email
      FROM public.event_edit_notice_audience(p_event_id) AS a;
    v_audience := v_recipients + v_no_email;

    SELECT * INTO v_prev FROM public.event_edit_notices AS n
     WHERE n.event_id = p_event_id AND n.state = 'scheduled'
       AND n.kind = 'edit' -- issue #4931: a cancellation is never merged
     FOR UPDATE;
    v_have_prev := FOUND;

    IF v_audience = 0 THEN
      v_state := 'logged';
    ELSIF v_status NOT IN ('scheduled', 'live') OR v_deleted IS NOT NULL THEN
      v_state := 'held'; v_hold := 'event_not_live';
    ELSIF COALESCE(p_ack_sold_impact, false) THEN
      v_state := 'held'; v_hold := 'refund_all';
      IF v_have_prev THEN
        UPDATE public.event_edit_notices
           SET state = 'held', hold_code = 'refund_all', send_after = NULL
         WHERE id = v_prev.id;
        v_have_prev := false;
      END IF;
    ELSIF NOT v_live THEN
      v_state := 'held'; v_hold := 'feature_off';
    ELSE
      IF v_have_prev THEN
        v_merged := public.event_edit_notice_diff(
          public.event_edit_notice_scrub(v_prev.base_snapshot, v_withheld), v_after);
        v_first := COALESCE(v_prev.first_unsent_at, v_prev.created_at);
        v_before := public.event_edit_notice_scrub(v_prev.base_snapshot, v_withheld);
      ELSE
        v_first := v_now;
      END IF;
      IF jsonb_array_length(v_merged) = 0 THEN
        -- Put back to what buyers last knew: nothing to say.
        v_state := 'logged';
      ELSE
        SELECT max(n.fanned_out_at) INTO v_last_sent
          FROM public.event_edit_notices AS n
         WHERE n.event_id = p_event_id AND n.state = 'fanned_out'
           AND n.kind = 'edit'; -- issue #4931
        v_send_after := GREATEST(
          LEAST(v_now + interval '5 minutes', v_first + interval '15 minutes'),
          COALESCE(v_last_sent + interval '20 minutes', '-infinity'::timestamptz));
        v_state := 'scheduled';
      END IF;
      IF v_have_prev THEN
        -- Out of the one-scheduled-per-event index before the new row goes in.
        UPDATE public.event_edit_notices
           SET state = 'superseded', send_after = NULL
         WHERE id = v_prev.id;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.event_edit_notices (
    id, event_id, brand_id, edited_by, source, reason, changes, notice_changes,
    state, hold_code, send_after, audience_count, no_email_count,
    base_snapshot, after_snapshot, first_unsent_at)
  VALUES (
    v_id, p_event_id, v_brand_id, p_actor, p_source, p_reason, v_changes,
    CASE WHEN v_state = 'scheduled' THEN v_merged ELSE v_changes END,
    v_state, v_hold, v_send_after, v_audience, v_no_email,
    CASE WHEN jsonb_array_length(v_changes) > 0 THEN v_before END,
    CASE WHEN jsonb_array_length(v_changes) > 0 THEN v_after END,
    CASE WHEN v_state = 'scheduled' THEN v_first END);

  IF v_have_prev AND v_live AND jsonb_array_length(v_changes) > 0 THEN
    UPDATE public.event_edit_notices SET superseded_by = v_id
     WHERE id = v_prev.id AND state = 'superseded';
  END IF;

  RETURN jsonb_build_object(
    'notice_id', v_id,
    'state', v_state,
    'hold_code', v_hold,
    'live', v_live,
    -- The new rail owns this change: live for the brand and something a buyer
    -- acts on changed. biz_update_live_rsvp keeps its own queue otherwise.
    'handled', v_live AND jsonb_array_length(v_changes) > 0,
    'material', jsonb_array_length(v_changes) > 0,
    -- The people an email can reach (distinct addresses); those with no
    -- address are counted apart. While emails are being tested only the
    -- allowlist is emailed, and the host is told so.
    'audience', v_recipients,
    'no_email', v_no_email,
    'allowlist_only', public.event_edit_notice_allowlist_only(),
    'send_after', v_send_after);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.event_edit_notice_fanout(
  p_limit integer DEFAULT 20
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_due record;
  v_notice public.event_edit_notices%ROWTYPE;
  v_event record;
  v_allowlist_only boolean;
  v_recipient record;
  v_notification_id uuid;
  v_key text;
  v_index integer;
  v_held integer;
  v_recipients integer;
  v_no_email integer;
  v_notices integer := 0;
  v_rows integer := 0;
  v_v2 boolean := public.issue_4063_switch_on('messages_v2');
BEGIN
  v_allowlist_only := public.event_edit_notice_allowlist_only();

  DELETE FROM public.event_edit_notice_pending
   WHERE created_at < now() - interval '1 day';

  FOR v_due IN
    SELECT notice.id, notice.event_id
      FROM public.event_edit_notices AS notice
     WHERE notice.state = 'scheduled'
       AND notice.kind = 'edit' -- issue #4931: event_cancel_notice_fanout
       AND notice.send_after <= now()
     ORDER BY notice.send_after
     LIMIT LEAST(GREATEST(coalesce(p_limit, 20), 1), 100)
  LOOP
    PERFORM 1 FROM public.events AS e WHERE e.id = v_due.event_id FOR KEY SHARE;
    PERFORM pg_advisory_xact_lock(
      hashtext('issue_3827_event_edit_notice'),
      hashtext(v_due.event_id::text)
    );
    SELECT * INTO v_notice
      FROM public.event_edit_notices AS notice
     WHERE notice.id = v_due.id
       AND notice.state = 'scheduled'
       AND notice.send_after <= now()
       FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    SELECT event.id, event.status, event.deleted_at, event.brand_id,
           event.event_type
      INTO v_event
      FROM public.events AS event
     WHERE event.id = v_notice.event_id;

    IF NOT public.event_edit_notice_brand_live(v_notice.brand_id) THEN
      UPDATE public.event_edit_notices
         SET state = 'held', hold_code = 'feature_off', send_after = NULL
       WHERE id = v_notice.id;
      IF v_event.event_type = 'rsvp' THEN
        PERFORM public.event_edit_notice_legacy_alert(v_notice.id, rsvp.id)
          FROM public.event_rsvps AS rsvp
         WHERE rsvp.event_id = v_notice.event_id
           AND rsvp.rsvp_status = 'going'
           AND rsvp.approval_status = 'approved';
      END IF;
      CONTINUE;
    END IF;
    IF v_event.id IS NULL
       OR v_event.status NOT IN ('scheduled', 'live')
       OR v_event.deleted_at IS NOT NULL THEN
      UPDATE public.event_edit_notices
         SET state = 'held', hold_code = 'event_not_live', send_after = NULL
       WHERE id = v_notice.id;
      CONTINUE;
    END IF;

    v_index := 0;
    v_held := 0;
    FOR v_recipient IN
      WITH buyer AS (
        SELECT *
          FROM public.business_event_buyer_rows(v_notice.event_id)
      ), order_contact AS (
        SELECT
          'o:' || orders.id::text AS group_key,
          lower(nullif(btrim(orders.buyer_email), '')) AS email,
          nullif(btrim(orders.buyer_name), '') AS name,
          CASE
            WHEN orders.buyer_phone_e164 ~ '^\+[1-9][0-9]{1,14}$'
              THEN orders.buyer_phone_e164
            ELSE NULL
          END AS phone,
          orders.buyer_user_id IS NOT NULL AS claimed
        FROM public.orders AS orders
        WHERE orders.event_id = v_notice.event_id
          AND orders.payment_status IN ('paid', 'partial_refund')
          AND orders.cancelled_at IS NULL
      ), by_email AS (
        SELECT
          lower(buyer.email) AS email,
          (array_agg(buyer.name ORDER BY buyer.source)
            FILTER (WHERE buyer.name IS NOT NULL))[1] AS name,
          (array_agg(buyer.rsvp_id)
            FILTER (WHERE buyer.rsvp_id IS NOT NULL))[1] AS rsvp_id,
          bool_or(coalesce(order_contact.claimed, false)) AS claimed
        FROM buyer
        LEFT JOIN order_contact
          ON order_contact.group_key = buyer.group_key
        WHERE buyer.email IS NOT NULL
        GROUP BY lower(buyer.email)
      ), by_phone AS (
        SELECT
          order_contact.phone,
          min(order_contact.name) AS name,
          min(order_contact.email) AS gate_email,
          bool_or(order_contact.claimed) AS claimed
        FROM order_contact
        WHERE order_contact.phone IS NOT NULL
        GROUP BY order_contact.phone
      )
      SELECT *
        FROM (
          SELECT email.email, email.name, email.rsvp_id,
                 NULL::text AS phone, NULL::boolean AS claimed,
                 NULL::text AS kind, email.email AS gate_email,
                 'email'::text AS delivery_kind
            FROM by_email AS email
           WHERE NOT v_v2
          UNION ALL
          SELECT NULL::text, buyer.name, buyer.rsvp_id,
                 NULL::text, NULL::boolean, NULL::text, NULL::text,
                 'rsvp'::text
            FROM buyer
           WHERE NOT v_v2
             AND buyer.email IS NULL
             AND buyer.rsvp_id IS NOT NULL
          UNION ALL
          SELECT email.email, email.name, email.rsvp_id,
                 NULL::text, email.claimed, v_event.event_type,
                 email.email, 'email'::text
            FROM by_email AS email
           WHERE v_v2
          UNION ALL
          SELECT NULL::text, buyer.name, buyer.rsvp_id,
                 NULL::text, NULL::boolean, NULL::text, NULL::text,
                 'rsvp'::text
            FROM buyer
           WHERE v_v2
             AND buyer.email IS NULL
             AND buyer.rsvp_id IS NOT NULL
          UNION ALL
          SELECT NULL::text, phone.name, NULL::uuid,
                 phone.phone, phone.claimed, v_event.event_type,
                 phone.gate_email, 'sms'::text
            FROM by_phone AS phone
           WHERE v_v2
        ) AS recipient
       ORDER BY recipient.email, recipient.rsvp_id, recipient.phone
    LOOP
      IF v_allowlist_only
         AND NOT public.event_edit_notice_on_allowlist(
           coalesce(v_recipient.email, v_recipient.gate_email)
         ) THEN
        v_held := v_held + 1;
        IF v_recipient.rsvp_id IS NOT NULL THEN
          PERFORM public.event_edit_notice_legacy_alert(
            v_notice.id,
            v_recipient.rsvp_id
          );
        END IF;
        CONTINUE;
      END IF;

      IF v_recipient.rsvp_id IS NOT NULL AND EXISTS (
        SELECT 1
          FROM public.rsvp_notifications AS legacy
         WHERE legacy.event_id = v_notice.event_id
           AND legacy.rsvp_id = v_recipient.rsvp_id
           AND legacy.template_key = 'rsvp_event_updated'
           AND NOT (legacy.payload ? 'noticeId')
           AND legacy.created_at >= v_notice.created_at - interval '1 second'
      ) THEN
        CONTINUE;
      END IF;

      v_notification_id := NULL;
      IF v_recipient.rsvp_id IS NOT NULL THEN
        v_key := 'event_edit:' || v_notice.id::text || ':'
          || coalesce(
            md5(v_recipient.email),
            'rsvp:' || v_recipient.rsvp_id::text
          );
        INSERT INTO public.rsvp_notifications
          (event_id, rsvp_id, channel, recipient, status, template_key,
           payload, idempotency_key, attempt_count)
        VALUES
          (v_notice.event_id, v_recipient.rsvp_id, NULL, NULL, 'pending',
           'rsvp_event_updated',
           jsonb_build_object(
             'template_key', 'rsvp_event_updated',
             'rsvp_id', v_recipient.rsvp_id,
             'event_id', v_notice.event_id,
             'noticeId', v_notice.id
           ),
           v_key, 0)
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id INTO v_notification_id;
      ELSE
        v_key := 'event_edit:' || v_notice.id::text || ':'
          || CASE
            WHEN v_recipient.delivery_kind = 'sms'
              THEN 'phone:' || md5(v_recipient.phone)
            ELSE md5(v_recipient.email)
          END;
        INSERT INTO public.rsvp_notifications
          (event_id, rsvp_id, channel, recipient, status, template_key,
           payload, idempotency_key, attempt_count)
        VALUES
          (v_notice.event_id, NULL, NULL, NULL, 'pending',
           'buyer_event_updated',
           jsonb_strip_nulls(jsonb_build_object(
             'template_key', 'buyer_event_updated',
             'event_id', v_notice.event_id,
             'noticeId', v_notice.id,
             'recipientEmail', v_recipient.email,
             'recipientPhone', v_recipient.phone,
             'recipientName', v_recipient.name,
             'claimed', v_recipient.claimed,
             'kind', v_recipient.kind
           )),
           v_key, 0)
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id INTO v_notification_id;
      END IF;

      IF v_notification_id IS NOT NULL THEN
        UPDATE public.rsvp_notification_deliveries
           SET next_attempt_at = now() + make_interval(mins => v_index / 40)
         WHERE notification_id = v_notification_id;
        v_index := v_index + 1;
        v_rows := v_rows + 1;
      END IF;
    END LOOP;

    SELECT audience.recipients, audience.no_email
      INTO v_recipients, v_no_email
      FROM public.event_edit_notice_audience(v_notice.event_id) AS audience;
    UPDATE public.event_edit_notices
       SET state = 'fanned_out',
           fanned_out_at = now(),
           send_after = NULL,
           audience_count = v_recipients + v_no_email,
           no_email_count = v_no_email,
           held_count = v_held,
           tested_at_fanout = v_allowlist_only
     WHERE id = v_notice.id;
    v_notices := v_notices + 1;
  END LOOP;

  RETURN jsonb_build_object('notices', v_notices, 'rows', v_rows);
END;
$function$;

CREATE OR REPLACE FUNCTION public.business_event_buyer_notice_status(p_event_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_brand_id uuid;
  v_event_type text;
  v_recipients integer;
  v_no_email integer;
  v_testing boolean := public.event_edit_notice_allowlist_only();
  v_test_addresses integer := 0;
  v_last public.event_edit_notices%ROWTYPE;
  v_sent integer := 0;
  v_pending integer := 0;
  v_failed integer := 0;
  v_held_testing integer := 0;
  v_held_off integer := 0;
  v_alerted integer := 0;
  -- Guests with no email address whose copy went by text or the app.
  v_reached_other integer := 0;
  v_last_no_email integer := 0;
  v_last_json jsonb := NULL;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  SELECT e.brand_id, e.event_type INTO v_brand_id, v_event_type
    FROM public.events AS e
   WHERE e.id = p_event_id AND e.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;
  IF public.biz_brand_effective_rank(v_brand_id, v_uid)
       < public.biz_role_rank('event_manager'::text) THEN
    RAISE EXCEPTION 'insufficient_event_permission';
  END IF;

  SELECT a.recipients, a.no_email INTO v_recipients, v_no_email
    FROM public.event_edit_notice_audience(p_event_id) AS a;
  IF v_testing THEN
    SELECT count(DISTINCT lower(b.email))::integer INTO v_test_addresses
      FROM public.business_event_buyer_rows(p_event_id) AS b
     WHERE b.email IS NOT NULL AND public.event_edit_notice_on_allowlist(b.email);
  END IF;

  SELECT * INTO v_last FROM public.event_edit_notices AS n
   WHERE n.event_id = p_event_id AND n.state IN ('scheduled', 'fanned_out', 'held')
     AND n.kind = 'edit' -- issue #4931
   ORDER BY n.created_at DESC, n.id DESC
   LIMIT 1;
  IF FOUND THEN
    v_last_no_email := v_last.no_email_count;
    IF v_last.state = 'fanned_out' THEN
      -- Each person once. Precedence: alerted the usual way (RSVP guests), then
      -- the outcome of their copy of the new email, then held at fan-out.
      WITH alerted AS (
        SELECT DISTINCT legacy.rsvp_id
          FROM public.rsvp_notifications AS legacy
         WHERE legacy.event_id = p_event_id
           AND legacy.template_key = 'rsvp_event_updated'
           AND legacy.rsvp_id IS NOT NULL
           AND NOT (legacy.payload ? 'noticeId')
           AND legacy.created_at >= v_last.created_at - interval '1 second'
      ), copies AS (
        SELECT n.id, n.rsvp_id,
               COALESCE(bool_or(d.channel = 'email' AND d.status = 'sent'), false) AS sent,
               COALESCE(bool_or(d.channel = 'email'), false) AS has_email,
               COALESCE(bool_or(d.channel <> 'email' AND d.status = 'sent'), false) AS sent_other,
               bool_or(d.status IN ('pending', 'processing', 'failed_retryable')) AS pending,
               bool_or(d.status IN ('failed_terminal', 'ambiguous')
                       AND COALESCE(d.safe_error_code, '') NOT LIKE 'held\_%') AS failed,
               COALESCE(bool_or(COALESCE(d.safe_error_code, '') = 'held_feature_off'), false) AS held_off,
               COALESCE(bool_or(COALESCE(d.safe_error_code, '') = 'held_allowlist'), false) AS held_testing
          FROM public.rsvp_notifications AS n
          JOIN public.rsvp_notification_deliveries AS d ON d.notification_id = n.id
         WHERE n.payload ? 'noticeId' AND n.payload ->> 'noticeId' = v_last.id::text
         GROUP BY n.id, n.rsvp_id
      ), per_copy AS (
        SELECT c.*,
               (c.rsvp_id IS NOT NULL AND c.rsvp_id IN (SELECT rsvp_id FROM alerted)) AS was_alerted
          FROM copies AS c
      )
      SELECT count(*) FILTER (WHERE NOT was_alerted AND held_off),
             count(*) FILTER (WHERE NOT was_alerted AND NOT held_off AND held_testing),
             count(*) FILTER (WHERE NOT was_alerted AND NOT held_off AND NOT held_testing AND sent),
             count(*) FILTER (WHERE NOT was_alerted AND NOT held_off AND NOT held_testing AND NOT sent
                                AND NOT has_email AND sent_other),
             count(*) FILTER (WHERE NOT was_alerted AND NOT held_off AND NOT held_testing AND NOT sent
                                AND NOT (NOT has_email AND sent_other) AND pending),
             count(*) FILTER (WHERE NOT was_alerted AND NOT held_off AND NOT held_testing AND NOT sent
                                AND NOT (NOT has_email AND sent_other) AND NOT pending AND failed)
        INTO v_held_off, v_held_testing, v_sent, v_reached_other, v_pending, v_failed
        FROM per_copy;
      SELECT count(*) INTO v_alerted FROM (
        SELECT DISTINCT legacy.rsvp_id
          FROM public.rsvp_notifications AS legacy
         WHERE legacy.event_id = p_event_id
           AND legacy.template_key = 'rsvp_event_updated'
           AND legacy.rsvp_id IS NOT NULL
           AND NOT (legacy.payload ? 'noticeId')
           AND legacy.created_at >= v_last.created_at - interval '1 second') AS a;
      IF v_event_type = 'rsvp' THEN
        -- Guests held at fan-out were given the usual alert: never "held".
        -- "No email address" counts the going guests with none who were
        -- reached by nothing at all: no copy of this notice and no alert.
        SELECT count(*)::integer INTO v_last_no_email
          FROM public.event_rsvps AS r
         WHERE r.event_id = p_event_id
           AND r.rsvp_status = 'going' AND r.approval_status = 'approved'
           AND NULLIF(btrim(r.guest_email), '') IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.rsvp_notifications AS copy
                            WHERE copy.payload ? 'noticeId'
                              AND copy.payload ->> 'noticeId' = v_last.id::text
                              AND copy.rsvp_id = r.id)
           AND NOT EXISTS (SELECT 1 FROM public.rsvp_notifications AS legacy
                            WHERE legacy.event_id = p_event_id AND legacy.rsvp_id = r.id
                              AND legacy.template_key = 'rsvp_event_updated'
                              AND NOT (legacy.payload ? 'noticeId')
                              AND legacy.created_at >= v_last.created_at - interval '1 second');
      ELSE
        v_held_testing := v_held_testing + v_last.held_count;
      END IF;
    END IF;
    v_last_json := jsonb_build_object(
      'state', v_last.state,
      'holdCode', v_last.hold_code,
      'sendAfter', v_last.send_after,
      'audience', v_last.audience_count,
      'sent', v_sent,
      'pending', v_pending,
      'failed', v_failed,
      'noEmail', v_last_no_email,
      'held', v_held_testing + v_held_off,
      'heldTesting', v_held_testing,
      'heldSwitchedOff', v_held_off,
      'alerted', v_alerted,
      'reachedOther', v_reached_other,
      -- A waiting email: who it can reach now, and how many of them are test
      -- addresses while emails are being tested.
      'emailable', v_recipients,
      -- A sent notice reports whether it was being tested when it went out;
      -- a waiting one, whether emails are being tested now.
      'testing', CASE WHEN v_last.state = 'fanned_out'
                      THEN COALESCE(v_last.tested_at_fanout, false) ELSE v_testing END,
      'testAddresses', v_test_addresses);
  END IF;

  RETURN jsonb_build_object(
    'live', public.event_edit_notice_brand_live(v_brand_id),
    -- issue #4931: the cancel screens promise guests a message only on true.
    'cancelLive', public.event_cancel_notice_brand_live(v_brand_id),
    -- Emailable people (distinct addresses); those with none apart.
    'audience', v_recipients,
    'noEmail', v_no_email,
    'allowlistOnly', v_testing,
    'last', v_last_json);
END;
$fn$;

COMMIT;
