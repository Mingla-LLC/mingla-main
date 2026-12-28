-- Issue #5022: loyalty cards, step 2. Part 2: who may do what, how a call says
-- no, and the sums. loyalty_quote and saving a program use the same sums.
--
-- I-5022-LOYALTY-DOOR-RIGHTS (declared in rules test): opening a guest's card and giving a reward need scan rights for this event, a current seat the brand gave (or an accepted invitation to this event by name), and the event to be on now
-- I-5022-LOYALTY-ONE-LOCK-ORDER (declared in rules test): locks are taken card, then programs by id, then guests by id, and whatever takes several cards takes them by id; nothing that holds a guest waits for a card or a program
-- I-5022-LOYALTY-SUMS (declared in calls test): visits needed, points prices and give-back are worked out in one place, loyalty_work_out, in whole numbers, always rounding in the host's favour, and the 30% limit is measured in one place, loyalty_card_share: the richest deal any guest can hold on every program that can still earn, at what people really spend
-- I-5022-LOYALTY-OWN-SEATS (declared in rules test): a team seat Mingla granted itself (granted_via = 'mingla_admin') never counts as the brand's own seat in a loyalty call

BEGIN;

-- ── Saying no ───────────────────────────────────────────────────────────────
CREATE FUNCTION public.loyalty_refusal_words(p_code text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$
  SELECT words FROM (VALUES
    ('not_signed_in', 'Sign in to see your loyalty cards.'),
    ('not_available', 'This card isn’t available.'),
    ('not_allowed', 'You don’t have permission to do this.'),
    ('off', 'Loyalty isn’t on for this brand yet.'),
    ('bad_request', 'Something in this isn’t right. Check it and try again.'),
    ('changed_elsewhere', 'Someone else saved first. Look at their change, then try again.'),
    ('over_thirty', 'This gives back more than 30% of sales. Lower it to carry on.'),
    ('not_free', 'People paid for your recent events, so this can’t count as free.'),
    ('too_far', 'The first reward is too many visits away. Pick a smaller one or give back more.'),
    ('too_many_rewards', 'You’ve swapped rewards too many times in 90 days. Keep some of the ones you have, or try again later.'),
    ('too_many_days_off', 'You can block 60 days a year, and not the same weekday every week.'),
    ('has_holders', 'People are collecting on this, so it can’t be deleted. You can close it instead.'),
    ('wrong_stage', 'This program can’t do that right now.'),
    ('stopped_for_refusals', 'New people are paused because rewards were refused. Contact Mingla to start again.'),
    ('no_reason', 'Add a reason first.'),
    ('own_card', 'You can’t do this on your own card.'),
    ('day_taken', 'That day already has a stamp.'),
    ('nothing_that_day', 'There’s no stamp on that day.'),
    ('before_start', 'That was before this program started.'),
    ('too_late', 'It’s too late to do this.'),
    ('already_asked', 'You’ve already asked about that day.'),
    ('already_answered', 'This one has been answered.'),
    ('not_on_now', 'Rewards can only be given while the event is on.'),
    ('not_here', 'This guest isn’t on the list for this event.'),
    ('expired', 'This reward has ended.'),
    ('blackout', 'This reward can’t be used today.'),
    ('not_enough_points', 'You don’t have enough points yet.'),
    ('already_held', 'You’re already using a reward. Finish that one first.'),
    ('already_used', 'Already used.'),
    ('not_waiting', 'This reward isn’t waiting any more. Some points were taken back.'),
    ('nothing_to_undo', 'There’s nothing to undo.'),
    ('busy', 'Something else was saving. Try again.'),
    ('clock_stopped', 'This host is paused, so nothing can be used right now. Your card is safe.')
  ) AS r(code, words) WHERE code = p_code
$fn$;

CREATE FUNCTION public.loyalty_refuse(p_code text, p_more jsonb DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path TO '' AS $fn$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'LY001', MESSAGE = p_code, DETAIL = COALESCE(p_more::text, '');
END $fn$;

CREATE FUNCTION public.loyalty_refusal(p_code text, p_more text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$
  SELECT jsonb_build_object('ok', false, 'code', p_code, 'message', public.loyalty_refusal_words(p_code))
      || COALESCE(NULLIF(p_more, '')::jsonb, '{}'::jsonb)
$fn$;

-- ── Taking turns ────────────────────────────────────────────────────────────
-- Everything takes its locks in one order: the card, its programs by id, then
-- guests by id. Hosts, the tidy-up and the queue start at the card, and anything
-- that takes several cards takes them by id. A stamp added by hand starts at the
-- programs (shared) and the door at the guest, so neither waits for the card.
-- Never a full row lock: rows pointing at the card can still be added.
CREATE FUNCTION public.loyalty_lock_card(p_card_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  PERFORM 1 FROM public.loyalty_cards WHERE id = p_card_id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.loyalty_programs WHERE card_id = p_card_id ORDER BY id FOR NO KEY UPDATE;
END $fn$;

-- The guest's account, before the guest. Deleting an account takes them in that
-- order too, and a message to a guest needs the account, so nobody ever waits
-- for someone who is waiting for them.
CREATE FUNCTION public.loyalty_lock_account(p_account_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  PERFORM 1 FROM auth.users WHERE id = p_account_id FOR KEY SHARE;
END $fn$;

-- ── Who may ─────────────────────────────────────────────────────────────────
-- owner, brand_admin, event_manager, marketing_manager, finance_manager or
-- null. Only seats the brand gave out itself.
CREATE FUNCTION public.loyalty_role(p_brand_id uuid, p_user_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT CASE WHEN b.account_id = p_user_id THEN 'brand_owner' ELSE (
      SELECT m.role FROM public.brand_team_members m
       WHERE m.brand_id = b.id AND m.user_id = p_user_id AND m.removed_at IS NULL AND m.accepted_at IS NOT NULL
         AND m.granted_via IS DISTINCT FROM 'mingla_admin'
       ORDER BY public.biz_role_rank(m.role) DESC LIMIT 1) END
    FROM public.brands b
   WHERE b.id = p_brand_id AND b.deleted_at IS NULL AND p_user_id IS NOT NULL
$fn$;

-- edit: owner, admin. fix: and manager. see: and marketing, finance.
CREATE FUNCTION public.loyalty_may(p_brand_id uuid, p_user_id uuid, p_what text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT COALESCE(public.loyalty_role(p_brand_id, p_user_id) = ANY (CASE p_what
    WHEN 'edit' THEN ARRAY['brand_owner','brand_admin']
    WHEN 'fix' THEN ARRAY['brand_owner','brand_admin','event_manager']
    WHEN 'see' THEN ARRAY['brand_owner','brand_admin','event_manager','marketing_manager','finance_manager']
    ELSE '{}'::text[] END), false)
$fn$;

-- The day of the night that is on at an event, or null when nothing is. A night
-- is on from the start of the day it begins, in its own time zone, until 12
-- hours after it ends, and keeps that day past midnight. A booked experience
-- goes by its bookings. With two on at once, the one that began first. With
-- p_begun false, also one whose day has not begun there yet.
CREATE FUNCTION public.loyalty_night_on(p_event_id uuid, p_at timestamptz DEFAULT now(), p_begun boolean DEFAULT true) RETURNS date
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE e record; v_zone text; d record; v_day date; v_night date;
BEGIN
  SELECT x.brand_id, NULLIF(btrim(x.timezone), '') AS zone INTO e FROM public.events x WHERE x.id = p_event_id AND x.deleted_at IS NULL AND x.status NOT IN ('draft','cancelled');
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Two days either side is more than any zone can move a day by.
  FOR d IN SELECT y.start_at, NULLIF(btrim(y.timezone), '') AS zone FROM public.event_dates y
            WHERE y.event_id = p_event_id AND y.status <> 'cancelled' AND y.start_at < p_at + interval '2 days' AND y.end_at >= p_at - interval '12 hours'
           UNION ALL
           (SELECT o.booked_start_at, NULL FROM public.orders o WHERE o.event_id = p_event_id AND o.booked_start_at BETWEEN p_at - interval '30 days' AND p_at + interval '2 days'
              AND COALESCE(o.booked_end_at, o.booked_start_at) + interval '12 hours' >= p_at AND public.issue_3281_order_admits(o.payment_status, o.cancelled_at) ORDER BY 1 LIMIT 1) LOOP
    v_zone := COALESCE(d.zone, e.zone, public.loyalty_timezone(e.brand_id));
    BEGIN PERFORM p_at AT TIME ZONE v_zone;
    EXCEPTION WHEN invalid_parameter_value THEN v_zone := 'UTC';
    END;
    v_day := (d.start_at AT TIME ZONE v_zone)::date;
    IF NOT p_begun OR v_day <= (p_at AT TIME ZONE v_zone)::date THEN v_night := LEAST(v_night, v_day); END IF;
  END LOOP;
  RETURN v_night;
END $fn$;
CREATE FUNCTION public.loyalty_on_now(p_event_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$ SELECT public.loyalty_night_on(p_event_id) IS NOT NULL $fn$;

-- May this person open a guest's card and give a reward here? They need scan
-- rights for this event, and a seat the brand gave them that they still hold,
-- or an invitation to this event in their own name. A leftover row in
-- event_scanners is never enough. When it is on is asked separately.
CREATE FUNCTION public.loyalty_may_give(p_event_id uuid, p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT public.issue_4931_can_check_in(p_event_id, p_user_id)
     AND (EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event_id
                   AND (public.loyalty_role(e.brand_id, p_user_id) IN ('brand_owner','brand_admin','event_manager','scanner')
                     -- Finance and marketing people who were made scanners for the night.
                     OR public.loyalty_role(e.brand_id, p_user_id) IS NOT NULL AND EXISTS (SELECT 1 FROM public.event_scanners s
                          WHERE s.event_id = e.id AND s.user_id = p_user_id AND s.removed_at IS NULL)))
       OR EXISTS (SELECT 1 FROM public.scanner_invitations i JOIN public.event_scanners s ON s.event_id = i.event_id AND s.user_id = i.accepted_by_account_id AND s.removed_at IS NULL
                   WHERE i.event_id = p_event_id AND i.scope = 'event' AND i.status = 'accepted' AND i.accepted_by_account_id = p_user_id AND i.invited_by <> p_user_id))
$fn$;

-- The one check behind loyalty_door_card and loyalty_reward_give.
CREATE FUNCTION public.loyalty_must_give(p_event_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF NOT public.loyalty_may_give(p_event_id, auth.uid()) THEN PERFORM public.loyalty_refuse('not_allowed'); END IF;
  IF NOT public.loyalty_on_now(p_event_id) THEN PERFORM public.loyalty_refuse('not_on_now'); END IF;
END $fn$;

-- ── Money and words ─────────────────────────────────────────────────────────
-- One point for every $1, £1, €1, CA$1 or ₦100.
CREATE FUNCTION public.loyalty_step(p_currency text) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$
  -- orch-strict-grep-allow offering-currency-list: how much one point costs in each currency, not a list of allowed ones
  SELECT CASE WHEN p_currency IN ('USD','GBP','EUR','CAD') THEN 100 WHEN p_currency = 'NGN' THEN 10000 END::bigint
$fn$;

CREATE FUNCTION public.loyalty_brand_currency(p_brand_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT upper(btrim(COALESCE(NULLIF(btrim(b.pricing_currency), ''), b.default_currency::text))) FROM public.brands b WHERE b.id = p_brand_id
$fn$;

CREATE FUNCTION public.loyalty_money(p_minor bigint, p_currency text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$
  SELECT CASE p_currency WHEN 'USD' THEN '$' WHEN 'GBP' THEN '£' WHEN 'EUR' THEN '€' WHEN 'CAD' THEN 'CA$' WHEN 'NGN' THEN '₦' ELSE p_currency || ' ' END
      || CASE WHEN p_minor % 100 = 0 THEN to_char(p_minor / 100, 'FM999,999,999,990') ELSE to_char(p_minor / 100.0, 'FM999,999,999,990.00') END
$fn$;

-- "A free cocktail" inside a sentence is "a free cocktail", and "Two free
-- drinks" is "two free drinks". Messages put it after a colon, so one thing
-- and several both read right.
CREATE FUNCTION public.loyalty_mid(p_title text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$
  SELECT CASE WHEN p_title ~ '^(A|An|The|Your|Any|One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten|Half|Free|Double|Extra|Some) ' THEN lower(left(p_title, 1)) || substr(p_title, 2) ELSE p_title END
$fn$;
CREATE FUNCTION public.loyalty_day_words(p_day date) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$ SELECT to_char(p_day, 'FMMon FMDD') $fn$;
CREATE FUNCTION public.loyalty_count(p_n bigint, p_one text, p_many text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$ SELECT to_char(p_n, 'FM999,999,999,990') || ' ' || CASE WHEN p_n = 1 THEN p_one ELSE p_many END $fn$;
CREATE FUNCTION public.loyalty_nth(p_n bigint) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$
  SELECT p_n || CASE WHEN p_n % 100 IN (11,12,13) THEN 'th' WHEN p_n % 10 = 1 THEN 'st' WHEN p_n % 10 = 2 THEN 'nd' WHEN p_n % 10 = 3 THEN 'rd' ELSE 'th' END
$fn$;

CREATE FUNCTION public.loyalty_timezone(p_brand_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_zone text;
BEGIN
  SELECT NULLIF(btrim(b.default_timezone), '') INTO v_zone FROM public.brands b WHERE b.id = p_brand_id;
  PERFORM now() AT TIME ZONE v_zone;
  RETURN COALESCE(v_zone, 'UTC');
EXCEPTION WHEN invalid_parameter_value THEN RETURN 'UTC';
END $fn$;

-- ── Last days ───────────────────────────────────────────────────────────────
-- Every date a person reads as a last day includes the whole of that day, where
-- the host is. The records keep the exact moment; these five say what day that
-- is and whether it is over. Nothing else compares one with the clock.
--
-- The rule is declared beside its tests, in issue_5022_loyalty_last_days.

-- The last moment of the day this falls on.
CREATE FUNCTION public.loyalty_day_end(p_at timestamptz, p_zone text) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path TO '' AS $fn$ SELECT ((p_at AT TIME ZONE p_zone)::date + 1)::timestamp AT TIME ZONE p_zone - interval '1 microsecond' $fn$;

-- The start of the earliest day that is still running for this host. A last day
-- that falls before it is over. That is today, or the own day of an event that
-- is not over: at p_event_id, or at any the host has that p_account_id is on
-- the list for (anyone, without one). Further west an event can still have
-- yesterday's date and not have begun, so one still to come counts from the
-- start: as time passes this only ever moves on, and nothing that ended opens
-- again. p_nights false leaves events out. While the host's clock is stopped it
-- stays at the day it stopped.
CREATE FUNCTION public.loyalty_open_from(p_brand_id uuid, p_event_id uuid DEFAULT NULL, p_account_id uuid DEFAULT NULL, p_nights boolean DEFAULT true, p_at timestamptz DEFAULT NULL) RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_zone text := public.loyalty_timezone(p_brand_id); v_at timestamptz; v_day date; v_night date;
BEGIN
  v_at := COALESCE(p_at, (SELECT c.clock_stopped_since FROM public.loyalty_cards c WHERE c.brand_id = p_brand_id), now());
  v_day := (v_at AT TIME ZONE v_zone)::date;
  IF p_event_id IS NOT NULL THEN v_night := public.loyalty_night_on(p_event_id, v_at, false);
  ELSIF p_nights THEN
    -- An event with an earlier date than the host's today starts within 26 hours at most.
    WITH n AS MATERIALIZED (SELECT e.id, public.loyalty_night_on(e.id, v_at, false) AS day FROM public.events e WHERE e.brand_id = p_brand_id AND e.deleted_at IS NULL
        AND (EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = e.id AND d.end_at >= v_at - interval '12 hours' AND d.start_at < v_at + interval '2 days')
          OR EXISTS (SELECT 1 FROM public.orders o WHERE o.event_id = e.id AND o.booked_start_at BETWEEN v_at - interval '30 days' AND v_at + interval '2 days')))
    SELECT min(n.day) INTO v_night FROM n WHERE n.day < v_day AND (p_account_id IS NULL OR public.loyalty_is_here(n.id, p_account_id));
  END IF;
  RETURN LEAST(v_day, v_night)::timestamp AT TIME ZONE v_zone;
END $fn$;

-- Is this last day still running? Asks about events only once the exact moment has passed.
CREATE FUNCTION public.loyalty_still_open(p_ends timestamptz, p_brand_id uuid, p_event_id uuid DEFAULT NULL, p_account_id uuid DEFAULT NULL, p_nights boolean DEFAULT true) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF p_ends IS NULL OR p_ends >= now() THEN RETURN true; END IF;
  RETURN p_ends >= public.loyalty_open_from(p_brand_id, p_event_id, p_account_id, p_nights);
END $fn$;

-- The day a person reads. While the clock is stopped a day still to come keeps moving on.
CREATE FUNCTION public.loyalty_last_on(p_brand_id uuid, p_ends timestamptz) RETURNS date
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_zone text; v_stopped timestamptz;
BEGIN
  IF p_ends IS NULL THEN RETURN NULL; END IF;
  v_zone := public.loyalty_timezone(p_brand_id);
  SELECT c.clock_stopped_since INTO v_stopped FROM public.loyalty_cards c WHERE c.brand_id = p_brand_id;
  IF v_stopped < now() AND public.loyalty_day_end(p_ends, v_zone) > v_stopped THEN p_ends := public.loyalty_day_end(p_ends, v_zone) + (now() - v_stopped); END IF;
  RETURN (p_ends AT TIME ZONE v_zone)::date;
END $fn$;

-- Can a visit on this day still be added, going by the last day to earn? The
-- day is the event's own, so one that began on the last day counts all night,
-- and one worked out later still counts. p_marked is when it was checked in, or
-- now for one added by hand, or when the guest asked, if they asked in time.
-- Once the last day has passed, that can be up to 30 days after the visit.
CREATE FUNCTION public.loyalty_earns_on(p_brand_id uuid, p_last timestamptz, p_day date, p_at timestamptz, p_marked timestamptz DEFAULT now()) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_zone text; v_last date;
BEGIN
  IF p_last IS NULL THEN RETURN true; END IF;
  v_zone := public.loyalty_timezone(p_brand_id);
  v_last := (p_last AT TIME ZONE v_zone)::date;
  IF p_at >= p_last AND p_day > v_last THEN RETURN false; END IF;
  RETURN p_marked < p_last OR (p_marked AT TIME ZONE v_zone)::date - LEAST(p_day, v_last) <= 30
      OR p_last >= public.loyalty_open_from(p_brand_id, p_at => p_marked);
END $fn$;

-- ── The sums ────────────────────────────────────────────────────────────────
-- Whole numbers only: divide and round up.
CREATE FUNCTION public.loyalty_up(p_a numeric, p_b numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE STRICT SET search_path TO '' AS $fn$ SELECT div(p_a + p_b - 1, p_b) $fn$;

-- One program. The give-back is halved when Visits and Points are both on.
-- num / den is the exact share of sales it gives back.
CREATE FUNCTION public.loyalty_work_out(p_step bigint, p_spend bigint, p_giveback_bps integer, p_shared boolean,
  p_program jsonb, p_events_per_month integer) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path TO '' AS $fn$
DECLARE
  c_min constant integer := 3;
  c_max constant integer := 12;
  m constant numeric := CASE WHEN p_shared THEN 2 ELSE 1 END;
  v_kind text := p_program->>'kind';
  v_free boolean := COALESCE((p_program->>'freeEvents')::boolean, false);
  r jsonb; v_worth numeric; v_price numeric; v_per bigint; v_visits numeric; v_want numeric; v_n numeric;
  v_num numeric := 0; v_den numeric := 1; v_rewards jsonb := '[]'; v_low numeric; v_high numeric; v_low_visits numeric;
  v_dear numeric := 0; v_free_points numeric; v_free_cost numeric := 0; v_far boolean := false;
BEGIN
  IF v_kind = 'visits' THEN
    r := p_program->'rewards'->0;
    v_worth := (r->>'worthMinor')::numeric;
    v_n := NULLIF(p_program->>'visitsNeeded', '')::numeric;
    IF v_free THEN
      v_want := v_n;
    ELSE
      v_want := public.loyalty_up(v_worth * 10000 * m, p_giveback_bps::numeric * p_spend);
      v_far := v_want > c_max;
      v_n := COALESCE(v_n, LEAST(c_max, GREATEST(c_min, v_want)));
      v_num := v_worth; v_den := v_n * p_spend;
    END IF;
    v_dear := v_worth;
    v_low_visits := v_n;
    v_rewards := jsonb_build_array(jsonb_build_object('title', r->>'title', 'worthMinor', v_worth, 'price', NULL, 'visits', v_n));
  ELSE
    v_per := p_spend / p_step;
    FOR r IN SELECT value FROM jsonb_array_elements(p_program->'rewards') LOOP
      v_worth := (r->>'worthMinor')::numeric;
      v_price := COALESCE(NULLIF(r->>'price', '')::numeric,
        public.loyalty_up(v_worth * 1000 * m, p_giveback_bps::numeric * p_step) * 10);
      v_visits := CASE WHEN v_per > 0 THEN public.loyalty_up(v_price, v_per) END;
      IF v_low IS NULL OR v_price < v_low THEN v_low := v_price; v_low_visits := v_visits; END IF;
      v_high := GREATEST(COALESCE(v_high, 0), v_price);
      v_dear := GREATEST(v_dear, v_worth);
      IF v_worth * v_den > v_num * v_price * p_step THEN v_num := v_worth; v_den := v_price * p_step; END IF;
      v_rewards := v_rewards || jsonb_build_object('title', r->>'title', 'worthMinor', v_worth, 'price', v_price, 'visits', v_visits);
    END LOOP;
    v_far := v_low_visits IS NULL OR v_low_visits > c_max;
    v_free_points := GREATEST(1, div(v_low, 10));
    v_free_cost := public.loyalty_up(v_free_points * p_step * v_num, v_den);
  END IF;
  RETURN jsonb_build_object('kind', v_kind,
    'visitsNeeded', CASE WHEN v_kind = 'visits' THEN v_n END,
    'visitsWanted', CASE WHEN v_kind = 'visits' THEN v_want END,
    'rewards', v_rewards, 'freeVisitPoints', v_free_points, 'dayCapPoints', v_high,
    'freeVisitCostMinor', v_free_cost,
    'backBps', div(20000 * v_num + v_den, 2 * v_den), 'costMinor', v_dear,
    'months', CASE WHEN p_events_per_month > 0 AND v_low_visits IS NOT NULL THEN public.loyalty_up(v_low_visits, p_events_per_month) END,
    'tooFar', v_far, 'num', v_num, 'den', v_den);
END $fn$;

-- What people usually spend: everyone checked in during the last 90 days,
-- free guests included. Each ticket is its share of what was paid for its line
-- after discounts, without tax, tip or fees.
CREATE FUNCTION public.loyalty_usual_spend(p_brand_id uuid, p_currency text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  WITH came AS (
    SELECT CASE WHEN o.payment_status IN ('paid','partial_refund') AND upper(o.currency::text) = p_currency
      THEN COALESCE(li.unit_price_cents, 0) ELSE 0 END::numeric AS paid
      FROM public.events e
      JOIN public.tickets t ON t.event_id = e.id AND t.used_at > now() - interval '90 days'
      JOIN public.orders o ON o.id = t.order_id
      LEFT JOIN LATERAL (SELECT l.unit_price_cents FROM public.order_line_items l
        WHERE l.id = t.order_line_item_id OR (t.order_line_item_id IS NULL AND l.order_id = o.id AND l.ticket_type_id = t.ticket_type_id)
        ORDER BY l.id LIMIT 1) li ON true
     WHERE e.brand_id = p_brand_id AND e.event_type <> 'trip'
    UNION ALL
    SELECT 0 FROM public.events e JOIN public.event_rsvps r ON r.event_id = e.id AND r.checked_in_at > now() - interval '90 days'
     WHERE e.brand_id = p_brand_id
    UNION ALL
    SELECT 0 FROM public.events e JOIN public.event_rsvps r ON r.event_id = e.id
      JOIN public.event_rsvp_guests g ON g.rsvp_id = r.id AND g.checked_in_at > now() - interval '90 days'
     WHERE e.brand_id = p_brand_id)
  SELECT jsonb_build_object('minor', COALESCE(div(sum(paid), NULLIF(count(*), 0)), 0), 'checkIns', count(*), 'enough', count(*) >= 20) FROM came
$fn$;

-- Days with something on, a month, from the next 90 days. The last 90 if
-- nothing is planned.
CREATE FUNCTION public.loyalty_events_per_month(p_brand_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  WITH days AS (
    SELECT DISTINCT d.start_at::date AS day, d.start_at > now() AS ahead
      FROM public.events e JOIN public.event_dates d ON d.event_id = e.id AND d.status <> 'cancelled'
     WHERE e.brand_id = p_brand_id AND e.event_type <> 'trip' AND e.deleted_at IS NULL AND e.status IN ('scheduled','live','ended')
       AND d.start_at BETWEEN now() - interval '90 days' AND now() + interval '90 days')
  SELECT ceil(COALESCE(NULLIF(count(*) FILTER (WHERE ahead), 0), count(*) FILTER (WHERE NOT ahead)) / 3.0)::integer FROM days
$fn$;

-- What one program gives back at its richest, as an exact share of sales: what
-- new people get, a change that is waiting, and every deal a guest still
-- holds or could be handed back, whichever is the most. p_new is a deal about to replace it (visits
-- needed, rewards with prices, spendMinor); guests keep the better parts of
-- both. The spend is what people really spend once 20 have been checked in,
-- and until then what the host typed. A program made for free events goes by
-- the lowest number the card has once money is involved.
CREATE FUNCTION public.loyalty_program_share(p_program_id uuid, p_usual jsonb, p_new jsonb DEFAULT NULL, p_typed bigint DEFAULT NULL, OUT num numeric, OUT den numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE g record; v_spend bigint; v_now jsonb; v_new jsonb; d record; m jsonb; w jsonb;
BEGIN
  num := 0; den := 1;
  SELECT p.id, p.card_id, p.kind, p.stage, p.currency, p.step_minor, v.id AS version_id, COALESCE((p_new->>'spendMinor')::bigint, v.usual_spend_minor) AS typed,
         p.currency = public.loyalty_brand_currency(c.brand_id) AS same_money
    INTO g FROM public.loyalty_programs p JOIN public.loyalty_cards c ON c.id = p.card_id
    JOIN public.loyalty_program_versions v ON v.id = COALESCE(public.loyalty_version_now(p.id),
      (SELECT y.id FROM public.loyalty_program_versions y WHERE y.program_id = p.id AND y.status = 'draft')) WHERE p.id = p_program_id;
  IF NOT FOUND THEN RETURN; END IF;
  v_spend := CASE WHEN g.same_money AND (p_usual->>'enough')::boolean THEN (p_usual->>'minor')::bigint WHEN g.typed > 0 THEN g.typed END;
  IF v_spend IS NULL THEN
    SELECT COALESCE(LEAST(NULLIF(p_typed, 0), min(NULLIF(v.usual_spend_minor, 0))), CASE WHEN g.same_money THEN (p_usual->>'minor')::bigint END, 0) INTO v_spend
      FROM public.loyalty_programs p JOIN public.loyalty_program_versions v ON v.id = public.loyalty_version_now(p.id)
     WHERE p.card_id = g.card_id AND public.loyalty_can_earn(p.id);
  END IF;
  v_now := public.loyalty_deal(g.version_id);
  v_new := v_now || (p_new - 'spendMinor');
  FOR d IN
    SELECT COALESCE(v_new, v_now) AS deal, false AS held
    UNION ALL
    SELECT v_now, true WHERE v_new IS NOT NULL AND g.kind = 'points'
    UNION ALL
    SELECT public.loyalty_deal(x.id), false FROM public.loyalty_program_versions x WHERE x.program_id = g.id AND x.status = 'waiting' AND v_new IS NULL
    UNION ALL
    -- The newest round each guest has begun. A save adds its better parts here.
    SELECT v_now || q.promise, true
      FROM (SELECT DISTINCT jsonb_build_object('visitsNeeded', y.promise->'visitsNeeded', 'rewards', y.promise->'rewards') AS promise
              FROM (SELECT COALESCE(b.ahead->-1, b.promise) AS promise FROM public.loyalty_balances b WHERE b.program_id = g.id AND g.kind = 'visits' AND g.stage <> 'closed') y) q
    UNION ALL
    -- Every other round a guest is on or can be back on, each on the deal it
    -- ran on, which no save changes: one that undone check-ins opened again, the
    -- ones between that and the newest, and the filled ones behind it that can
    -- still open. Those have a reward that is ready or on hold, or one that was
    -- used and can still be put back: by staff within 10 minutes, or because the
    -- guest said within 7 days that they never got it. That report counts for 30
    -- days. A round opens again only once every round after it has.
    SELECT v_now || q.promise, false
      FROM (SELECT DISTINCT jsonb_build_object('visitsNeeded', y.promise->'visitsNeeded', 'rewards', y.promise->'rewards') AS promise
              FROM (SELECT b.promise FROM public.loyalty_balances b WHERE b.program_id = g.id AND b.ahead <> '[]'
                    UNION ALL
                    SELECT a.value FROM public.loyalty_balances b CROSS JOIN LATERAL jsonb_array_elements(b.ahead - -1) a WHERE b.program_id = g.id AND b.ahead <> '[]'
                    UNION ALL
                    SELECT z.promise FROM (SELECT r.promise, r.round, b.round - row_number() OVER (PARTITION BY r.balance_id ORDER BY r.round DESC) AS due
                              FROM public.loyalty_rewards r CROSS JOIN LATERAL (SELECT y.round FROM public.loyalty_balances y WHERE y.id = r.balance_id OFFSET 0) b
                             WHERE r.program_id = g.id AND r.round IS NOT NULL AND (r.state IN ('ready','held')
                                OR r.state = 'used' AND (r.missing_at > now() - interval '30 days' OR r.used_at > now() - interval '7 days 1 minute'))) z
                     WHERE z.round = z.due) y
             WHERE g.kind = 'visits' AND g.stage <> 'closed') q
  LOOP
    m := CASE WHEN d.held AND v_new IS NOT NULL THEN public.loyalty_compare(d.deal, v_new, g.currency)->'merged' ELSE d.deal END;
    w := public.loyalty_work_out(g.step_minor, v_spend, 1000, false, m || jsonb_build_object('freeEvents', v_spend = 0), 0);
    IF (w->>'num')::numeric * den > num * (w->>'den')::numeric THEN num := (w->>'num')::numeric; den := (w->>'den')::numeric; END IF;
  END LOOP;
END $fn$;

-- Did a guest ask about this visit within 30 days of it? Then the answer can come
-- later: what counts is when they asked.
CREATE FUNCTION public.loyalty_asked_in_time(p_brand_id uuid, p_day date, p_asked timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$ SELECT COALESCE((p_asked AT TIME ZONE public.loyalty_timezone(p_brand_id))::date - p_day <= 30, false) $fn$;

-- Can a visit still count on this program? Live, stopped to new people, or
-- closing with its last day to earn not over, or so recent that a visit on it
-- can still be added, or with a guest's question that came in time and is still
-- to be answered.
CREATE FUNCTION public.loyalty_can_earn(p_program_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.loyalty_programs g WHERE g.id = p_program_id AND (g.stage IN ('live','stopped')
    OR g.stage = 'closing' AND EXISTS (SELECT 1 FROM public.loyalty_cards c WHERE c.id = g.card_id AND (public.loyalty_still_open(g.last_earn_at, c.brand_id)
      OR (public.loyalty_open_from(c.brand_id, p_nights => false) AT TIME ZONE public.loyalty_timezone(c.brand_id))::date
         - (g.last_earn_at AT TIME ZONE public.loyalty_timezone(c.brand_id))::date <= 30
      OR EXISTS (SELECT 1 FROM public.loyalty_requests q CROSS JOIN LATERAL (SELECT y.id, y.card_id FROM public.loyalty_holders y WHERE y.account_id = q.account_id OFFSET 0) h
                  WHERE q.card_id = c.id AND h.card_id = c.id AND EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.holder_id = h.id AND b.program_id = g.id OFFSET 0) AND q.answer IS NULL AND public.loyalty_asked_in_time(c.brand_id, q.visit_on, q.created_at)
                    AND q.visit_on >= (g.started_at AT TIME ZONE public.loyalty_timezone(c.brand_id))::date
                    AND public.loyalty_earns_on(c.brand_id, g.last_earn_at, q.visit_on, (q.visit_on + time '20:00') AT TIME ZONE public.loyalty_timezone(c.brand_id), q.created_at)
                    AND NOT public.loyalty_day_has_stamp(h.id, q.visit_on))))));
END $fn$;

-- What the whole card can give back on one visit. This is the only place the
-- 30% limit is measured, and the number the host sees. p_new holds deals about
-- to be saved, by kind: each takes the place of its program, or joins the card.
CREATE FUNCTION public.loyalty_card_share(p_brand_id uuid, p_new jsonb DEFAULT '{}', p_usual jsonb DEFAULT NULL, OUT num numeric, OUT den numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE r record; x record; w jsonb; v_currency text := public.loyalty_brand_currency(p_brand_id); v_left jsonb := COALESCE(p_new, '{}'); v_typed bigint;
BEGIN
  num := 0; den := 1;
  p_usual := COALESCE(p_usual, public.loyalty_usual_spend(p_brand_id, v_currency));
  SELECT min(NULLIF((value->>'spendMinor')::bigint, 0)) INTO v_typed FROM jsonb_each(v_left);
  FOR r IN SELECT g.id, g.kind, g.stage FROM public.loyalty_cards c JOIN public.loyalty_programs g ON g.card_id = c.id
            WHERE c.brand_id = p_brand_id AND public.loyalty_can_earn(g.id) LOOP
    SELECT * INTO x FROM public.loyalty_program_share(r.id, p_usual, CASE WHEN r.stage <> 'closing' THEN p_new->r.kind END, v_typed);
    IF r.stage <> 'closing' THEN v_left := v_left - r.kind; END IF;
    num := num * x.den + x.num * den; den := den * x.den;
  END LOOP;
  FOR r IN SELECT key AS kind, value AS deal FROM jsonb_each(v_left) LOOP
    w := public.loyalty_work_out(public.loyalty_step(v_currency), (r.deal->>'spendMinor')::bigint, 1000, false,
      r.deal || jsonb_build_object('kind', r.kind, 'freeEvents', (r.deal->>'spendMinor')::bigint = 0), 0);
    num := num * (w->>'den')::numeric + (w->>'num')::numeric * den; den := den * (w->>'den')::numeric;
  END LOOP;
END $fn$;

-- The card's sums: the programs asked about, plus whatever else is already on
-- the card, which stays exactly as it is.
CREATE FUNCTION public.loyalty_sums(p_brand_id uuid, p_programs jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE
  v_currency text := public.loyalty_brand_currency(p_brand_id);
  v_step bigint; v_spend bigint; v_from text; v_usual jsonb; v_giveback integer; v_month integer; v_free boolean;
  v_kinds text[]; v_shared boolean; p jsonb; w jsonb; v_out jsonb := '[]'; v_far boolean := false; v_new jsonb := '{}';
  a numeric; b numeric; ba numeric; bb numeric;
BEGIN
  v_step := public.loyalty_step(v_currency);
  IF v_step IS NULL OR jsonb_typeof(p_programs) IS DISTINCT FROM 'array' OR jsonb_array_length(p_programs) NOT BETWEEN 1 AND 2 THEN
    PERFORM public.loyalty_refuse('bad_request');
  END IF;
  SELECT array_agg(DISTINCT value->>'kind') INTO v_kinds FROM jsonb_array_elements(p_programs);
  IF cardinality(v_kinds) <> jsonb_array_length(p_programs) THEN PERFORM public.loyalty_refuse('bad_request'); END IF;

  SELECT count(*) = 2 INTO v_shared FROM (
    SELECT unnest(v_kinds) UNION
    SELECT g.kind FROM public.loyalty_cards c JOIN public.loyalty_programs g ON g.card_id = c.id AND g.stage IN ('draft','live','stopped')
     WHERE c.brand_id = p_brand_id AND g.kind IN ('visits','points')) k;
  v_month := public.loyalty_events_per_month(p_brand_id);

  FOR p IN SELECT value FROM jsonb_array_elements(p_programs) LOOP
    v_giveback := (p->>'givebackBps')::integer;
    v_free := COALESCE((p->>'freeEvents')::boolean, false);
    v_usual := COALESCE(v_usual, public.loyalty_usual_spend(p_brand_id, v_currency));
    -- Free events are only free while nobody has paid for one.
    IF v_free AND (v_usual->>'minor')::bigint > 0 THEN PERFORM public.loyalty_refuse('not_free'); END IF;
    IF (v_usual->>'enough')::boolean AND (v_usual->>'minor')::bigint > 0 THEN
      -- Twenty check-ins say it better than anyone can type it.
      v_spend := (v_usual->>'minor')::bigint; v_from := 'orders';
    ELSIF v_free OR (v_usual->>'enough')::boolean AND p->>'kind' = 'visits' THEN
      v_free := true; v_spend := 0; v_from := 'free';
    ELSIF NULLIF(p->>'usualSpendMinor', '') IS NOT NULL THEN
      v_spend := (p->>'usualSpendMinor')::bigint; v_from := 'typed';
    ELSE PERFORM public.loyalty_refuse('bad_request');
    END IF;
    IF NOT COALESCE(p->>'kind' IN ('visits','points') AND v_giveback BETWEEN 100 AND 3000
      AND jsonb_typeof(p->'rewards') = 'array' AND jsonb_array_length(p->'rewards') BETWEEN 1 AND CASE WHEN p->>'kind' = 'visits' THEN 1 ELSE 6 END
      AND (v_free AND p->>'kind' = 'visits' AND NULLIF(p->>'visitsNeeded', '') IS NOT NULL OR NOT v_free AND v_spend BETWEEN 1 AND 100000000000)
      AND (NULLIF(p->>'visitsNeeded', '') IS NULL OR p->>'kind' = 'visits' AND (p->>'visitsNeeded')::integer BETWEEN 3 AND 12)
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p->'rewards') x
           WHERE NOT COALESCE((x->>'worthMinor')::bigint BETWEEN 1 AND 100000000000
             AND char_length(btrim(x->>'title')) BETWEEN 2 AND 60, false)
              OR NULLIF(x->>'price', '') IS NOT NULL AND NOT ((x->>'price')::bigint BETWEEN 10 AND 100000000 AND (x->>'price')::bigint % 10 = 0)), false)
    THEN PERFORM public.loyalty_refuse('bad_request'); END IF;
    w := public.loyalty_work_out(v_step, v_spend, v_giveback, v_shared, p || jsonb_build_object('freeEvents', v_free), v_month);
    v_new := v_new || jsonb_build_object(p->>'kind', jsonb_build_object('spendMinor', v_spend, 'visitsNeeded', w->'visitsNeeded', 'rewards',
      (SELECT jsonb_agg(x.value || jsonb_build_object('title', btrim(x.value->>'title'), 'worthMinor', (x.value->>'worthMinor')::bigint, 'price', w->'rewards'->(x.n::integer - 1)->'price') ORDER BY x.n)
         FROM jsonb_array_elements(p->'rewards') WITH ORDINALITY x(value, n))));
    v_far := v_far OR (w->>'tooFar')::boolean;
    v_out := v_out || (w - 'num' - 'den');
  END LOOP;

  -- The card as it is, and as it would be, guests' own deals included. A card
  -- that is already past 30%, because people spend less than they did, can
  -- still be changed in any way that does not give more. A new program always
  -- adds, so one that is past 30% by itself is always refused.
  SELECT num, den INTO ba, bb FROM public.loyalty_card_share(p_brand_id, '{}', v_usual);
  SELECT num, den INTO a, b FROM public.loyalty_card_share(p_brand_id, v_new, v_usual);
  RETURN jsonb_build_object('currency', v_currency, 'stepMinor', v_step, 'givebackBps', v_giveback,
    'shareBps', CASE WHEN v_shared THEN v_giveback / 2 ELSE v_giveback END,
    'usualSpendMinor', v_spend, 'usualSpendFrom', v_from, 'programs', v_out,
    'beforeBps', div(20000 * ba + bb, 2 * bb), 'totalBps', div(20000 * a + b, 2 * b),
    'warn', a * 20 > b * 3,
    'blocked', CASE WHEN v_far THEN 'too_far' WHEN a * 10 > b * 3 AND a * bb > ba * b THEN 'over_thirty' END);
END $fn$;

-- The one 30% rule. Everything that changes a card measures it, makes its
-- change and asks this one: saving, starting, starting again, calling off a
-- closing, and Mingla letting new people in again. A change is refused only if
-- the card then gives back more than 30% and more than it did just before
-- (p_num / p_den). Both are measured on the same usual spend (p_usual), so a
-- check-in in between never counts against the host.
CREATE FUNCTION public.loyalty_must_fit(p_brand_id uuid, p_usual jsonb, p_num numeric, p_den numeric, p_quote jsonb DEFAULT NULL) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE a numeric; b numeric;
BEGIN
  SELECT num, den INTO a, b FROM public.loyalty_card_share(p_brand_id, '{}', p_usual);
  IF a * 10 > b * 3 AND a * p_den > p_num * b THEN
    PERFORM public.loyalty_refuse('over_thirty', CASE WHEN p_quote IS NOT NULL THEN jsonb_build_object('quote', p_quote) END);
  END IF;
END $fn$;

CREATE FUNCTION public.loyalty_quote(p_brand_id uuid, p_programs jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_quote jsonb; v_code text; v_more text;
BEGIN
  IF NOT public.loyalty_may(p_brand_id, auth.uid(), 'edit') THEN PERFORM public.loyalty_refuse('not_allowed'); END IF;
  IF NOT public.loyalty_on(p_brand_id) THEN PERFORM public.loyalty_refuse('off'); END IF;
  v_quote := public.loyalty_sums(p_brand_id, p_programs);
  IF v_quote->>'blocked' IS NOT NULL THEN
    PERFORM public.loyalty_refuse(v_quote->>'blocked', jsonb_build_object('quote', v_quote));
  END IF;
  RETURN jsonb_build_object('ok', true, 'quote', v_quote);
EXCEPTION
  WHEN SQLSTATE 'LY001' THEN
    GET STACKED DIAGNOSTICS v_code = MESSAGE_TEXT, v_more = PG_EXCEPTION_DETAIL;
    RETURN public.loyalty_refusal(v_code, v_more);
  WHEN data_exception THEN RETURN public.loyalty_refusal('bad_request');
END $fn$;

-- Closed to phones: the database lets everyone run a new function by default.
DO $close$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_catalog.pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'loyalty\_%' OR p.proname = 'my_loyalty_cards')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.proname IN ('my_loyalty_cards','loyalty_card','loyalty_offer','loyalty_host_card','loyalty_quote',
      'loyalty_program_save','loyalty_program_stage','loyalty_people','loyalty_entry_by_hand','loyalty_attendance',
      'loyalty_request','loyalty_door_card','loyalty_reward_use','loyalty_reward_give','loyalty_reward_missing',
      'loyalty_admin') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
    IF f.proname = 'loyalty_offer' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon', f.sig);
    END IF;
  END LOOP;
END
$close$;

COMMIT;
