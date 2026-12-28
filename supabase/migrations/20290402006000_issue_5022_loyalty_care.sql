-- Issue #5022: loyalty cards, step 2. Part 7: what time does to a card, the
-- nightly check, a stopped clock, a host who leaves, and what the senders read.
--
-- Runs from the 15-minute job that already exists (discount-maintenance-sweep),
-- after its own work and unable to stop it. No new timer.
--
-- I-5022-LOYALTY-CHECK-NEVER-CORRECTS (declared in earning test): loyalty_nightly_check only reads and raises an alert; it never changes a balance, a visit or a reward
-- I-5022-LOYALTY-BRAND-WAITS-FOR-CARDS (declared in programs test): a brand people are collecting with, or hold a usable reward from, is not deleted until its card's last day to use; the refused attempt starts the closing in the same commit
-- I-5022-LOYALTY-ACCOUNT-NEVER-BLOCKED (declared in programs test): a host deleting their account succeeds even when every loyalty function fails, and so does deleting a brand with nobody collecting

BEGIN;

-- ── A stopped clock ─────────────────────────────────────────────────────────
CREATE FUNCTION public.loyalty_stop_clock(p_card_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE;
BEGIN
  PERFORM public.loyalty_lock_card(p_card_id);
  -- A change whose day has already come is in force before everything stands still.
  PERFORM public.loyalty_promote_waiting(g.id) FROM public.loyalty_programs g
    WHERE g.card_id = p_card_id AND g.stage IN ('live','stopped') AND EXISTS (SELECT 1 FROM public.loyalty_cards k WHERE k.id = p_card_id AND k.clock_stopped_since IS NULL);
  -- Never before the last stop ended, even if this call began a moment earlier.
  UPDATE public.loyalty_cards SET clock_stopped_since = GREATEST(now(), (SELECT max(p.to_at) FROM public.loyalty_pauses p WHERE p.card_id = p_card_id)), updated_at = now() WHERE id = p_card_id AND clock_stopped_since IS NULL RETURNING * INTO c;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM public.loyalty_say(h.account_id, c.id, 'paused', c.id::text || ':' || c.clock_stopped_since::date, 'Your card is paused',
    format('%s is paused for now. You keep everything, and no dates run out until it’s back.', c.brand_name), 'One of your loyalty cards is paused.')
    FROM public.loyalty_holders h WHERE h.card_id = c.id;
END $fn$;

-- Every date still to come at p_from moves on by p_gap. One that had already
-- passed by then stays where it is. What was left of a last day is kept: it
-- moves from the end of the day, and the day it lands on is whole too.
CREATE FUNCTION public.loyalty_move_dates(p_card_id uuid, p_from timestamptz, p_gap interval) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_brand uuid := (SELECT c.brand_id FROM public.loyalty_cards c WHERE c.id = p_card_id); v_zone text := public.loyalty_timezone(v_brand); v_from timestamptz := public.loyalty_open_from(v_brand, p_at => p_from);
BEGIN
  PERFORM 1 FROM public.loyalty_holders h JOIN auth.users u ON u.id = h.account_id WHERE h.card_id = p_card_id ORDER BY h.id FOR KEY SHARE OF u FOR UPDATE OF h;
  UPDATE public.loyalty_programs SET last_earn_at = CASE WHEN last_earn_at >= v_from THEN public.loyalty_day_end(last_earn_at, v_zone) + p_gap ELSE last_earn_at END,
         last_use_at = public.loyalty_day_end(last_use_at, v_zone) + p_gap, updated_at = now()
   WHERE card_id = p_card_id AND stage = 'closing' AND last_use_at >= v_from;
  -- A change still starts at midnight, never sooner than the notice it was given.
  UPDATE public.loyalty_program_versions v SET starts_at = public.loyalty_day_end(v.starts_at + p_gap - interval '1 microsecond', v_zone) + interval '1 microsecond' FROM public.loyalty_programs g WHERE g.id = v.program_id AND g.card_id = p_card_id AND v.status = 'waiting' AND v.starts_at > p_from;
  UPDATE public.loyalty_rewards r SET expires_at = public.loyalty_day_end(r.expires_at, v_zone) + p_gap, first_ends_at = public.loyalty_day_end(r.first_ends_at, v_zone) + p_gap
   WHERE (SELECT h.card_id FROM public.loyalty_holders h WHERE h.id = r.holder_id) = p_card_id AND r.state IN ('ready','held') AND r.expires_at >= v_from;
  UPDATE public.loyalty_holders SET quiet_extra_days = quiet_extra_days + ceil(extract(epoch FROM p_gap) / 86400)::integer WHERE card_id = p_card_id;
END $fn$;

CREATE FUNCTION public.loyalty_start_clock(p_card_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; v_to timestamptz;
BEGIN
  PERFORM public.loyalty_lock_card(p_card_id);
  SELECT * INTO c FROM public.loyalty_cards WHERE id = p_card_id AND clock_stopped_since IS NOT NULL;
  IF NOT FOUND THEN RETURN; END IF;
  -- Never before it stopped, even if this call began a moment earlier.
  v_to := GREATEST(now(), c.clock_stopped_since);
  -- If loyalty was already off for all of Mingla, nothing has run out since then.
  PERFORM public.loyalty_move_dates(c.id, LEAST(c.clock_stopped_since, (SELECT o.off_at FROM public.loyalty_off_times o WHERE o.on_at IS NULL)), v_to - c.clock_stopped_since);
  INSERT INTO public.loyalty_pauses(card_id, from_at, to_at) VALUES (c.id, c.clock_stopped_since, v_to) ON CONFLICT (card_id, from_at) DO UPDATE SET to_at = GREATEST(public.loyalty_pauses.to_at, EXCLUDED.to_at);
  UPDATE public.loyalty_cards SET clock_stopped_since = NULL, updated_at = now() WHERE id = c.id;
END $fn$;

-- ── Loyalty off for all of Mingla ───────────────────────────────────────────
-- While it is off nobody can use a reward, so none runs out. The moment it is
-- back on, in the same save, every date moves on by as long as it was off,
-- leaving out any time the card's own clock was stopped. Check-ins made
-- meanwhile still count: every card is compared from its first day on the
-- next round.
CREATE FUNCTION public.loyalty_flag_moved() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '2s' AS $fn$
DECLARE v_off timestamptz; v_gap interval; v_stopped timestamptz; c record; x record;
BEGIN
  IF NOT NEW.is_enabled THEN
    IF NOT EXISTS (SELECT 1 FROM public.loyalty_off_times WHERE on_at IS NULL) THEN
      INSERT INTO public.loyalty_off_times(off_at) VALUES (now()) ON CONFLICT (off_at) DO UPDATE SET on_at = NULL;
    END IF;
    RETURN NULL;
  END IF;
  UPDATE public.loyalty_off_times SET on_at = GREATEST(now(), off_at) WHERE on_at IS NULL RETURNING off_at INTO v_off;
  -- Someone deleting their account, or a call that got there first, can still be
  -- in the way. Then it lets go of everything and starts again.
  FOR i IN 1..3 LOOP
  BEGIN
    -- The rounds before the cards: the daily look takes a card's round, then the
    -- card, so neither is ever waiting for the other.
    PERFORM 1 FROM public.loyalty_card_rounds ORDER BY card_id FOR UPDATE;
    -- Then every card with its programs, then everyone's account, so nothing is
    -- still to be waited for once the first date moves.
    PERFORM public.loyalty_lock_card(q.id) FROM (SELECT k.id FROM public.loyalty_cards k ORDER BY k.id) q WHERE v_off < now();
    PERFORM 1 FROM auth.users u WHERE v_off < now() AND EXISTS (SELECT 1 FROM public.loyalty_holders h WHERE h.account_id = u.id) ORDER BY u.id FOR KEY SHARE;
    FOR c IN SELECT k.id FROM public.loyalty_cards k WHERE v_off < now()
        AND (EXISTS (SELECT 1 FROM public.loyalty_holders h WHERE h.card_id = k.id) OR EXISTS (SELECT 1 FROM public.loyalty_programs g WHERE g.card_id = k.id AND g.stage IN ('live','stopped','closing'))) ORDER BY k.id LOOP
      -- Read now that the card is ours: its clock may have moved while we waited.
      SELECT k.clock_stopped_since INTO v_stopped FROM public.loyalty_cards k WHERE k.id = c.id;
      -- A change whose day came before loyalty went off was already in force.
      FOR x IN SELECT g.id FROM public.loyalty_programs g JOIN public.loyalty_program_versions v ON v.program_id = g.id AND v.status = 'waiting' AND v.starts_at <= v_off WHERE g.card_id = c.id ORDER BY g.id LOOP
        PERFORM public.loyalty_promote_waiting(x.id);
      END LOOP;
      v_gap := CASE WHEN v_stopped IS NULL THEN now() ELSE GREATEST(v_stopped, v_off) END - v_off
        - COALESCE((SELECT sum(LEAST(p.to_at, now()) - GREATEST(p.from_at, v_off)) FROM public.loyalty_pauses p WHERE p.card_id = c.id AND p.to_at > v_off), interval '0');
      IF v_gap > interval '0' THEN PERFORM public.loyalty_move_dates(c.id, v_off, v_gap); END IF;
    END LOOP;
    UPDATE public.loyalty_card_rounds SET checked_on = NULL WHERE checked_on IS NOT NULL;
    RETURN NULL;
  EXCEPTION WHEN lock_not_available OR deadlock_detected OR serialization_failure OR SQLSTATE 'PT409' THEN
    IF i = 3 THEN RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = public.loyalty_refusal_words('busy'); END IF;
  END;
  END LOOP;
END $fn$;
CREATE TRIGGER loyalty_flag_moved AFTER UPDATE OF is_enabled ON public.feature_flags
  FOR EACH ROW WHEN (NEW.flag_key = 'loyalty_enabled' AND OLD.is_enabled IS DISTINCT FROM NEW.is_enabled) EXECUTE FUNCTION public.loyalty_flag_moved();

-- ── A host who leaves ───────────────────────────────────────────────────────
CREATE FUNCTION public.loyalty_host_leaves(p_card_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; x record;
BEGIN
  PERFORM public.loyalty_lock_card(p_card_id);
  UPDATE public.loyalty_cards SET host_left_at = now(), updated_at = now() WHERE id = p_card_id AND host_left_at IS NULL RETURNING * INTO c;
  IF NOT FOUND THEN RETURN; END IF;
  FOR x IN SELECT id FROM public.loyalty_programs WHERE card_id = c.id AND stage IN ('live','stopped') ORDER BY id LOOP
    PERFORM public.loyalty_close_program(x.id, false);
  END LOOP;
  PERFORM public.loyalty_end_requests(c.id);
  PERFORM public.loyalty_say(h.account_id, c.id, 'host_left', c.id::text || ':' || c.host_left_at::date, 'This host has left Mingla',
    format('%s has left Mingla, so your card there can’t be used any more.', c.brand_name), 'A host you have a loyalty card with has left Mingla.', ARRAY['push','email'])
    FROM public.loyalty_holders h WHERE h.card_id = c.id;
END $fn$;

-- ── A brand people are still collecting with ────────────────────────────────
-- What is in the way of deleting this brand, in the words the host reads, or
-- null. Nothing is once the card's last day to use has passed.
CREATE FUNCTION public.loyalty_delete_blocker(p_brand_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_people integer; v_last timestamptz; v_open boolean; v_day date; v_from timestamptz := public.loyalty_open_from(p_brand_id, p_nights => false);
BEGIN
  SELECT count(DISTINCT h.id), max(COALESCE(g.last_use_at, now() + interval '180 days')), bool_or(g.stage <> 'closing')
    INTO v_people, v_last, v_open
    FROM public.loyalty_cards c JOIN public.loyalty_programs g ON g.card_id = c.id JOIN public.loyalty_holders h ON h.card_id = c.id
   WHERE c.brand_id = p_brand_id AND c.host_left_at IS NULL AND g.stage IN ('live','stopped','closing')
     AND (g.last_use_at IS NULL OR g.last_use_at >= v_from)
     AND (EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.holder_id = h.id AND b.program_id = g.id AND b.amount > 0 OFFSET 0)
       OR EXISTS (SELECT 1 FROM public.loyalty_rewards r WHERE r.holder_id = h.id AND r.program_id = g.id AND r.state IN ('ready','held')
                     AND r.expires_at >= v_from OFFSET 0));
  IF COALESCE(v_people, 0) = 0 THEN RETURN NULL; END IF;
  v_day := public.loyalty_last_on(p_brand_id, v_last);
  RETURN jsonb_build_object('code', 'loyalty_collecting', 'count', v_people, 'last_use_on', v_day, 'closing', NOT v_open,
    'message', format(CASE WHEN v_open THEN 'People are collecting on your loyalty card. Deleting the brand closes the card first, and you can delete the brand after %s.'
      ELSE 'People are collecting on your loyalty card. It’s closing now, and you can delete the brand after %s.' END, public.loyalty_day_words(v_day) || to_char(v_day, ', YYYY')));
END $fn$;

-- An attempt to delete the brand: closes the card and says when the brand can
-- go. Null when nobody is collecting. The caller hands the answer back rather
-- than raising it, so the closing is kept.
CREATE FUNCTION public.loyalty_close_for_delete(p_brand_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_card uuid; x record; v jsonb;
BEGIN
  SELECT id INTO v_card FROM public.loyalty_cards WHERE brand_id = p_brand_id;
  PERFORM public.loyalty_lock_card(v_card);
  IF v_card IS NULL OR public.loyalty_delete_blocker(p_brand_id) IS NULL THEN RETURN NULL; END IF;
  FOR x IN SELECT id FROM public.loyalty_programs WHERE card_id = v_card AND stage IN ('live','stopped') ORDER BY id LOOP
    PERFORM public.loyalty_close_program(x.id);
  END LOOP;
  v := public.loyalty_delete_blocker(p_brand_id);
  -- Also as a message: an installed app can't show words it has never seen.
  PERFORM public.loyalty_say_host(v_card, 'brand_delete_waits', v_card::text || ':' || (v->>'last_use_on'), 'Your brand can’t be deleted yet', v->>'message');
  RETURN v;
END $fn$;

-- The same answer for a database call: an error to the app, while everything
-- written so far is kept (the API reads response.status; nothing is raised).
CREATE FUNCTION public.loyalty_delete_refusal(p_blocker jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  PERFORM set_config('response.status', '409', true);
  RETURN jsonb_build_object('code', 'loyalty_collecting', 'message', p_blocker->>'message', 'details', p_blocker->>'last_use_on', 'hint', NULL);
END $fn$;

-- Every way a brand is deleted ends in this one write, old app versions'
-- included. A host closing their account (biz_delete_host_account) is let by.
CREATE FUNCTION public.loyalty_guard_brand_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v jsonb;
BEGIN
  IF COALESCE(current_setting('mingla.brand_delete_via', true), '') = 'issue_3660' THEN RETURN NEW; END IF;
  v := public.loyalty_delete_blocker(NEW.id);
  IF v IS NULL THEN RETURN NEW; END IF;
  -- Only someone who may delete the brand can start its closing.
  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM NEW.account_id AND NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- The brand-delete service has more to undo, so it is told with an error
  -- and starts the closing itself.
  IF COALESCE(current_setting('mingla.brand_delete_via', true), '') = 'issue_4389' THEN
    RAISE EXCEPTION 'delete_blocked' USING ERRCODE = 'PT409', DETAIL = jsonb_build_array(v)::text;
  END IF;
  PERFORM public.loyalty_delete_refusal(public.loyalty_close_for_delete(NEW.id));
  RETURN NULL;
END $fn$;
CREATE TRIGGER loyalty_guard_brand_delete BEFORE UPDATE OF deleted_at ON public.brands
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION public.loyalty_guard_brand_delete();

-- One fragment of a function's live text, found exactly once, is replaced.
-- Signatures, owners, search_path and grants stay as they are.
CREATE FUNCTION pg_temp.issue_5022_patch(p_signature text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $patch$
DECLARE v_def text := pg_get_functiondef(p_signature::regprocedure); v_found integer;
BEGIN
  v_found := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
  IF v_found <> 1 THEN RAISE EXCEPTION 'issue #5022 shape mismatch: % expected 1 match, found % for [%]', p_signature, v_found, left(p_old, 60); END IF;
  EXECUTE replace(v_def, p_old, p_new);
END $patch$;

-- The app and Ari: one more reason in the list the brand-delete service reads.
SELECT pg_temp.issue_5022_patch('public.issue_4389_brand_deletion_blockers_internal(uuid,uuid)',
$o$  SELECT * INTO v_sca FROM public.stripe_connect_accounts
$o$, $n$  -- #5022: people are collecting on the brand's loyalty card.
  IF public.loyalty_delete_blocker(p_brand_id) IS NOT NULL THEN
    v_blockers := v_blockers || jsonb_build_array(public.loyalty_delete_blocker(p_brand_id));
  END IF;
  SELECT * INTO v_sca FROM public.stripe_connect_accounts
$n$);
-- A host's own account always closes.
SELECT pg_temp.issue_5022_patch('public.biz_delete_host_account(uuid)',
$o$  UPDATE public.brands
     SET deleted_at = v_now,
         paystack_subaccount_code = NULL
   WHERE id = ANY (v_brand_ids);
$o$, $n$  -- #5022: loyalty cards close with the account; they never hold it back.
  PERFORM set_config('mingla.brand_delete_via', 'issue_3660', true);
  UPDATE public.brands
     SET deleted_at = v_now,
         paystack_subaccount_code = NULL
   WHERE id = ANY (v_brand_ids);
  PERFORM set_config('mingla.brand_delete_via', '', true);
$n$);
-- Mingla's admin.
SELECT pg_temp.issue_5022_patch('public.admin_set_brand_deleted(uuid,boolean,text)',
$o$   WHERE id = p_brand_id RETURNING to_jsonb(brands) INTO v_after;
$o$, $n$   WHERE id = p_brand_id RETURNING to_jsonb(brands) INTO v_after;
  -- #5022: people are collecting; the card is closing and the brand stays.
  IF v_after IS NULL THEN
    PERFORM public.admin_write_audit('brand.delete_refused', 'brand', p_brand_id::text, p_reason, public.loyalty_delete_blocker(p_brand_id));
    RETURN public.loyalty_delete_refusal(public.loyalty_delete_blocker(p_brand_id));
  END IF;
$n$);
-- A partner taking back a brand its new owner has not accepted yet.
SELECT pg_temp.issue_5022_patch('public.partner_cancel_pending_link(uuid)',
$o$  -- 6. Stamp the link BEFORE touching the invitation$o$, $n$  -- #5022: people are collecting on the brand's loyalty card. Nothing has been
  -- written yet, so the answer goes back while the closing is kept.
  IF EXISTS (SELECT 1 FROM public.brands b WHERE b.id = v_link.brand_id AND b.deleted_at IS NULL AND b.account_id = v_caller)
     AND public.loyalty_delete_blocker(v_link.brand_id) IS NOT NULL THEN
    RETURN public.loyalty_delete_refusal(public.loyalty_close_for_delete(v_link.brand_id));
  END IF;

  -- 6. Stamp the link BEFORE touching the invitation$n$);
-- Ari's database call.
SELECT pg_temp.issue_5022_patch('public.ari_execute_brand_operation(uuid,text,jsonb)',
$o$    v_deleted_at := statement_timestamp();
$o$, $n$    -- #5022: as above; no receipt is written, so nothing counts as done.
    IF public.loyalty_delete_blocker(v_brand_id) IS NOT NULL THEN
      RETURN public.loyalty_delete_refusal(public.loyalty_close_for_delete(v_brand_id));
    END IF;

    v_deleted_at := statement_timestamp();
$n$);
DROP FUNCTION pg_temp.issue_5022_patch(text, text, text);

-- After a brand is gone. Never stands in the way. If it fails, the 15-minute job finds the card.
CREATE FUNCTION public.loyalty_note_brand() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '500ms' AS $fn$
DECLARE v_card uuid;
BEGIN
  SELECT id INTO v_card FROM public.loyalty_cards WHERE brand_id = NEW.id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NEW.deleted_at IS NULL THEN UPDATE public.loyalty_cards SET host_left_at = NULL, updated_at = now() WHERE id = v_card;
  ELSE PERFORM public.loyalty_host_leaves(v_card); END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END $fn$;
CREATE TRIGGER loyalty_note_brand_left AFTER UPDATE OF deleted_at ON public.brands
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)) EXECUTE FUNCTION public.loyalty_note_brand();

-- ── What time does ──────────────────────────────────────────────────────────
-- Is anything on, between two moments, that this program would count? With
-- p_last_day, also anything whose own day is that day or before. With p_running,
-- also what began before then and isn't over.
CREATE FUNCTION public.loyalty_anything_on(p_brand_id uuid, p_counts jsonb, p_from timestamptz, p_to timestamptz, p_last_day date DEFAULT NULL, p_running boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.events e JOIN public.event_dates d ON d.event_id = e.id
    WHERE e.brand_id = p_brand_id AND e.event_type <> 'trip' AND e.deleted_at IS NULL AND e.status NOT IN ('draft','cancelled') AND d.status <> 'cancelled'
      AND (d.start_at >= p_from OR p_running AND d.end_at > p_from) AND d.start_at < p_to + CASE WHEN p_last_day IS NULL THEN interval '0' ELSE interval '3 days' END
      AND (d.start_at < p_to OR public.loyalty_host_day(e.id, d.id, NULL, d.start_at) <= p_last_day)
      AND (public.loyalty_counts(p_counts, e.id, NULL) OR EXISTS (SELECT 1 FROM public.ticket_types t WHERE t.event_id = e.id AND p_counts->'ticketTypeIds' ? t.id::text)))
$fn$;

-- One card. Every step can run again without doing anything twice.
CREATE FUNCTION public.loyalty_care_card(p_card_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE c public.loyalty_cards%ROWTYPE; g public.loyalty_programs%ROWTYPE; x record; v_low bigint; v_counts jsonb; v_zone text; v_owed jsonb; v_today date; v_day timestamptz; v_from timestamptz; v_ends date; v_keeps boolean;
BEGIN
  PERFORM public.loyalty_lock_card(p_card_id);
  SELECT * INTO c FROM public.loyalty_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF c.host_left_at IS NULL AND NOT EXISTS (SELECT 1 FROM public.brands b WHERE b.id = c.brand_id AND b.deleted_at IS NULL) THEN
    PERFORM public.loyalty_host_leaves(c.id);
    SELECT * INTO c FROM public.loyalty_cards WHERE id = c.id;
  END IF;
  -- Nothing runs out while the clock is stopped.
  IF c.clock_stopped_since IS NOT NULL THEN RETURN; END IF;
  v_zone := public.loyalty_timezone(c.brand_id);
  -- Today, and the earliest day still running: while an event that began
  -- yesterday is on, nothing with yesterday as its last day has ended.
  v_today := (now() AT TIME ZONE v_zone)::date;
  v_day := v_today::timestamp AT TIME ZONE v_zone;
  v_from := public.loyalty_open_from(c.brand_id);

  FOR g IN SELECT * FROM public.loyalty_programs WHERE card_id = c.id AND stage IN ('live','stopped','closing') ORDER BY id LOOP
    IF g.stage <> 'closing' THEN
      PERFORM public.loyalty_promote_waiting(g.id);
      -- The brand was switched off, or its money changed under a points program.
      IF NOT public.loyalty_on(c.brand_id) OR g.kind = 'points' AND public.loyalty_brand_currency(c.brand_id) IS DISTINCT FROM g.currency THEN
        PERFORM public.loyalty_close_program(g.id);
        CONTINUE;
      END IF;
      FOR x IN SELECT id FROM public.loyalty_program_versions WHERE program_id = g.id AND status = 'waiting' AND starts_at <= now() + interval '7 days' LOOP
        PERFORM public.loyalty_tell_holders(g.id, 'deal_worse_soon', x.id::text, 'Your deal changes soon', public.loyalty_worse_words(x.id), 'A deal on one of your loyalty cards changes soon.');
      END LOOP;
      CONTINUE;
    END IF;

    -- Closed while a check-in was still waiting, and nobody turned out to be on it.
    IF NOT EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.program_id = g.id) AND NOT EXISTS (SELECT 1 FROM public.loyalty_unanswered(c.brand_id, g.started_at)) THEN
      UPDATE public.loyalty_programs SET stage = 'closed', last_earn_at = LEAST(last_earn_at, now()), last_use_at = LEAST(last_use_at, now()), lock_version = lock_version + 1, updated_at = now() WHERE id = g.id;
      PERFORM public.loyalty_end_requests(c.id);
      CONTINUE;
    END IF;
    IF c.host_left_at IS NULL AND g.last_earn_at >= v_day THEN
      -- Anyone whose first check-in was worked out after it began closing.
      IF EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.program_id = g.id AND b.created_at >= g.closing_at) THEN PERFORM public.loyalty_tell_closing(g.id, 'closing'); END IF;
      IF (g.last_earn_at AT TIME ZONE v_zone)::date <= v_today + 7 THEN PERFORM public.loyalty_tell_closing(g.id, 'closing_7_days');
      ELSIF (g.last_earn_at AT TIME ZONE v_zone)::date <= v_today + 30 THEN PERFORM public.loyalty_tell_closing(g.id, 'closing_30_days'); END IF;
    END IF;
    -- Earning is over. If nothing was on that could have earned, anyone
    -- halfway or more gets the reward.
    IF g.last_earn_at < v_day AND g.halfway_checked_at IS NULL THEN
      UPDATE public.loyalty_programs SET halfway_checked_at = now() WHERE id = g.id;
      IF c.host_left_at IS NULL AND g.last_use_at >= v_from THEN
        v_low := public.loyalty_low_price((SELECT v.rewards FROM public.loyalty_program_versions v WHERE v.id = g.live_version_id));
        v_counts := public.loyalty_deal(g.live_version_id)->'counts';
        FOR x IN SELECT b.id, b.amount, b.round, CASE WHEN g.kind = 'visits' THEN (b.promise->>'visitsNeeded')::bigint ELSE v_low END AS need,
                        CASE WHEN g.kind = 'visits' THEN b.promise->'counts' ELSE v_counts END AS counts
                   FROM public.loyalty_holders h JOIN auth.users u ON u.id = h.account_id CROSS JOIN LATERAL (SELECT y.id, y.amount, y.round, y.promise FROM public.loyalty_balances y WHERE y.holder_id = h.id AND y.program_id = g.id OFFSET 0) b
                  WHERE h.id = ANY (ARRAY(SELECT y.holder_id FROM public.loyalty_balances y WHERE y.program_id = g.id)) ORDER BY h.id FOR KEY SHARE OF u FOR UPDATE OF h LOOP
          CONTINUE WHEN x.amount <= 0 OR x.amount >= x.need OR x.amount * 2 < x.need OR public.loyalty_anything_on(c.brand_id, x.counts, g.closing_at, g.last_earn_at, (g.last_earn_at AT TIME ZONE v_zone)::date);
          INSERT INTO public.loyalty_entries(balance_id, amount, kind, round, reason) VALUES (x.id, x.need - x.amount, 'topped_up', x.round, 'Nothing was on before the program ended');
          IF g.kind = 'visits' THEN PERFORM public.loyalty_settle_rounds(x.id); END IF;
        END LOOP;
      END IF;
    END IF;
    IF g.last_use_at < v_from THEN
      UPDATE public.loyalty_programs SET stage = 'closed', lock_version = lock_version + 1, updated_at = now() WHERE id = g.id;
      PERFORM public.loyalty_end_requests(c.id);
    END IF;
  END LOOP;

  -- Holds that ran out, and rewards that ended.
  FOR x IN SELECT h.id FROM public.loyalty_holders h JOIN auth.users u ON u.id = h.account_id WHERE h.card_id = c.id AND EXISTS (SELECT 1 FROM public.loyalty_rewards r WHERE r.holder_id = h.id
      AND (r.state = 'held' AND r.held_until <= now() OR r.state = 'ready' AND r.expires_at < v_from) OFFSET 0) ORDER BY h.id FOR KEY SHARE OF u FOR UPDATE OF h LOOP
    PERFORM public.loyalty_free_holds(x.id);
  END LOOP;
  IF c.host_left_at IS NULL THEN PERFORM public.loyalty_check_refusals(c.id); END IF;
  WITH ended AS (UPDATE public.loyalty_rewards r SET state = 'expired'
                  WHERE (SELECT h.card_id FROM public.loyalty_holders h WHERE h.id = r.holder_id) = c.id AND r.state = 'ready' AND r.expires_at < v_from RETURNING r.id)
  INSERT INTO public.loyalty_reward_events(reward_id, card_id, kind) SELECT id, c.id, 'expired' FROM ended;
  IF c.host_left_at IS NOT NULL THEN RETURN; END IF;
  PERFORM public.loyalty_say(h.account_id, c.id, 'reward_ending', r.id::text, 'Your reward ends soon', format('Ends %s: %s.',
      CASE WHEN n.days = 0 THEN 'today' ELSE 'in ' || public.loyalty_count(n.days, 'day', 'days') END, public.loyalty_mid(r.reward->>'title')),
      'A reward on one of your loyalty cards ends soon.', ARRAY['push','email'], jsonb_build_object('rewardId', r.id), true)
    FROM public.loyalty_rewards r CROSS JOIN LATERAL (SELECT y.id, y.card_id, y.account_id FROM public.loyalty_holders y WHERE y.id = r.holder_id OFFSET 0) h CROSS JOIN LATERAL (SELECT (r.expires_at AT TIME ZONE v_zone)::date - v_today AS days) n
   WHERE h.card_id = c.id AND r.state = 'ready' AND r.expires_at >= v_day AND r.expires_at < (v_today + 8)::timestamp AT TIME ZONE v_zone;

  -- Twelve months without a visit: a warning a month before, then stamps and
  -- points lapse. Rewards already earned keep their own date.
  FOR x IN SELECT h.id, h.account_id, public.loyalty_quiet_end(h) AS ends FROM public.loyalty_holders h JOIN auth.users u ON u.id = h.account_id WHERE h.card_id = c.id AND public.loyalty_quiet_end(h) <= v_today + 31
             AND EXISTS (SELECT 1 FROM public.loyalty_balances b JOIN public.loyalty_programs p ON p.id = b.program_id AND p.stage <> 'closed' WHERE b.holder_id = h.id AND b.amount > 0 OFFSET 0) ORDER BY h.id FOR KEY SHARE OF u FOR UPDATE OF h LOOP
    -- Never before that day is over, nor without a warning at least a week old.
    IF x.ends >= (v_from AT TIME ZONE v_zone)::date OR NOT EXISTS (SELECT 1 FROM public.loyalty_messages m WHERE m.account_id = x.account_id AND m.kind = 'quiet_warning'
        AND m.about = c.id::text || ':' || x.ends AND (m.created_at AT TIME ZONE v_zone)::date + 7 < (v_from AT TIME ZONE v_zone)::date) THEN
      -- One visit that counts on any program keeps the whole card. Where none would, or nothing that counts is on up to that day, only the day is said, and never why.
      -- Someone who had the host blocked when it was due is told late, and it ends no later.
      v_ends := GREATEST(x.ends, COALESCE((SELECT (m.created_at AT TIME ZONE v_zone)::date FROM public.loyalty_messages m WHERE m.account_id = x.account_id AND m.kind = 'quiet_warning' AND m.about = c.id::text || ':' || x.ends), v_today) + 7);
      v_keeps := public.loyalty_may_earn(c.brand_id, NULL, x.account_id) AND EXISTS (SELECT 1 FROM public.loyalty_programs p WHERE p.card_id = c.id
        AND public.loyalty_event_earns(p, c.brand_id, x.id, NULL) AND (p.last_earn_at IS NULL OR public.loyalty_last_on(c.brand_id, p.last_earn_at) >= v_ends)
        AND EXISTS (SELECT 1 FROM (SELECT public.loyalty_deal(public.loyalty_version_now(p.id))->'counts' AS counts) d
          LEFT JOIN public.loyalty_balances b ON b.holder_id = x.id AND b.program_id = p.id AND p.kind = 'visits' CROSS JOIN LATERAL (VALUES (COALESCE(b.promise->'counts', d.counts)), (b.ahead->-1->'counts')) y(counts)
           WHERE (y.counts->>'all')::boolean OR public.loyalty_anything_on(c.brand_id, y.counts, now(), (v_ends + 1)::timestamp AT TIME ZONE v_zone, v_ends, true)));
      PERFORM public.loyalty_say(x.account_id, c.id, 'quiet_warning', c.id::text || ':' || x.ends, CASE WHEN v_keeps THEN 'Come back soon' ELSE 'Your card ends soon' END,
        format('What you’ve collected at %s ends %s.', c.brand_name, public.loyalty_day_words(v_ends)) || CASE WHEN v_keeps THEN ' One visit keeps it.' ELSE '' END, 'What you’ve collected on a loyalty card ends soon.', ARRAY['push','email']);
    -- Not while they are showing a reward at the door: the next round will do.
    ELSIF NOT EXISTS (SELECT 1 FROM public.loyalty_rewards r WHERE r.holder_id = x.id AND r.state = 'held' AND r.held_until > now()) THEN
      INSERT INTO public.loyalty_entries(balance_id, amount, kind, round, reason)
      SELECT b.id, -b.amount, 'lapsed', b.round, '12 months without a visit' FROM public.loyalty_balances b JOIN public.loyalty_programs p ON p.id = b.program_id AND p.stage <> 'closed' WHERE b.holder_id = x.id AND b.amount > 0;
      UPDATE public.loyalty_balances b SET spend_left_minor = 0, promise = CASE WHEN p.kind = 'visits' AND p.stage = 'live' THEN public.loyalty_deal(p.live_version_id) ELSE b.promise END,
             ahead = CASE WHEN p.stage = 'live' THEN '[]' ELSE b.ahead END
        FROM public.loyalty_programs p WHERE p.id = b.program_id AND p.stage <> 'closed' AND b.holder_id = x.id;
    END IF;
  END LOOP;

  -- Rewards are owed and nothing is on for 30 days.
  IF NOT public.loyalty_anything_on(c.brand_id, '{"all":true}', now() - interval '1 day', now() + interval '30 days') THEN
    SELECT jsonb_build_object('rewards', COALESCE(sum((j->>'rewardsOwed')::bigint), 0)) INTO v_owed FROM (
      SELECT public.loyalty_host_program(p.id) AS j FROM public.loyalty_programs p WHERE p.card_id = c.id AND p.stage <> 'draft') q;
    IF (v_owed->>'rewards')::bigint > 0 THEN
      PERFORM public.loyalty_say_host(c.id, 'owed_nothing_on', c.id::text || ':' || to_char(now(), 'YYYY-MM'), 'You owe rewards with nothing on',
        format('You owe %s, but you have nothing on in the next 30 days. Add an event so people can use them.', public.loyalty_count((v_owed->>'rewards')::bigint, 'reward', 'rewards')));
      PERFORM public.loyalty_alert('owed_nothing_on', c.id::text || ':' || to_char(now(), 'YYYY-MM'), c.brand_id, v_owed);
    END IF;
  END IF;
END $fn$;

-- ── Every night ─────────────────────────────────────────────────────────────
-- Entries older than 24 months become an opening total. Oldest first, so what
-- is left always follows on from the total.
CREATE FUNCTION public.loyalty_fold() RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE x record; v_n bigint := 0;
BEGIN
  FOR x IN SELECT DISTINCT e.balance_id, b.holder_id FROM public.loyalty_entries e CROSS JOIN LATERAL (SELECT y.holder_id FROM public.loyalty_balances y WHERE y.id = e.balance_id OFFSET 0) b
            WHERE e.created_at < now() - interval '24 months' ORDER BY b.holder_id, e.balance_id LIMIT 2000 LOOP
    PERFORM public.loyalty_lock_account((SELECT h.account_id FROM public.loyalty_holders h WHERE h.id = x.holder_id));
    -- It goes through many guests, so it never waits for one. The next night will do.
    PERFORM 1 FROM public.loyalty_holders WHERE id = x.holder_id FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    UPDATE public.loyalty_balances b SET opening_amount = b.opening_amount + s.amount, opening_earned = b.opening_earned + s.earned, folded_through = s.last
      FROM (SELECT sum(e.amount)::bigint AS amount, COALESCE(sum(e.amount) FILTER (WHERE e.kind IN ('stamp','stamp_off','points','points_back')), 0)::bigint AS earned, max(e.id) AS last
              FROM public.loyalty_entries e WHERE e.balance_id = x.balance_id AND e.created_at < now() - interval '24 months'
               AND e.id < COALESCE((SELECT min(n.id) FROM public.loyalty_entries n WHERE n.balance_id = x.balance_id AND n.created_at >= now() - interval '24 months'), 9223372036854775807)) s
     WHERE b.id = x.balance_id AND s.last IS NOT NULL;
    DELETE FROM public.loyalty_entries e USING public.loyalty_balances b WHERE b.id = x.balance_id AND e.balance_id = b.id AND e.id <= b.folded_through;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $fn$;

-- Adds up what the day's check-ins and rewards noted on the side.
CREATE FUNCTION public.loyalty_fold_totals(p_card_id uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_card uuid;
BEGIN
  FOR v_card IN SELECT id FROM public.loyalty_cards c WHERE (p_card_id IS NULL OR c.id = p_card_id) AND EXISTS (SELECT 1 FROM public.loyalty_tallies t WHERE t.card_id = c.id)
                 ORDER BY id FOR NO KEY UPDATE SKIP LOCKED LOOP
    WITH gone AS (DELETE FROM public.loyalty_tallies WHERE card_id = v_card RETURNING *),
    t AS (SELECT COALESCE(sum(people), 0) AS people, COALESCE(sum(visits), 0) AS visits, COALESCE(sum(points), 0) AS points, COALESCE(sum(rewards), 0) AS rewards,
                 COALESCE(sum(worth_minor), 0) AS worth, COALESCE(sum(erased), 0) AS erased FROM gone)
    UPDATE public.loyalty_cards c SET total_people = total_people + t.people, total_visits = total_visits + t.visits, total_points_given = total_points_given + t.points,
           total_rewards_given = total_rewards_given + t.rewards, total_worth_given_minor = total_worth_given_minor + t.worth, total_people_erased = total_people_erased + t.erased
      FROM t WHERE c.id = v_card;
  END LOOP;
END $fn$;

-- Compares entries with balances, stamps and points with the check-ins behind
-- them, and check-ins with stamps. It tells us. It never puts anything right.
CREATE FUNCTION public.loyalty_nightly_check(p_card_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE x record; v_n jsonb := '{}'; v_day text := current_date::text;
BEGIN
  FOR x IN
    WITH k AS MATERIALIZED (SELECT * FROM public.loyalty_cards a WHERE p_card_id IS NULL OR a.id = p_card_id),
    -- Read outwards from each balance, whatever the planner believes about how many rows these tables have.
    b AS (SELECT b.id, b.holder_id, b.program_id, b.amount, b.opening_amount + COALESCE(e.amount, 0) AS said, b.opening_earned + COALESCE(e.earned, 0) AS earned
            FROM k JOIN public.loyalty_programs g ON g.card_id = k.id JOIN public.loyalty_balances b ON b.program_id = g.id
            CROSS JOIN LATERAL (SELECT sum(n.amount) AS amount, sum(n.amount) FILTER (WHERE n.kind IN ('stamp','stamp_off','points','points_back')) AS earned FROM public.loyalty_entries n WHERE n.balance_id = b.id) e),
    wrong AS (
      SELECT 'balance_differs' AS kind, c.brand_id, count(*) AS n, min(b.id::text) AS example FROM b JOIN public.loyalty_programs g ON g.id = b.program_id JOIN k c ON c.id = g.card_id
       WHERE b.amount <> b.said GROUP BY c.brand_id
      UNION ALL
      SELECT 'earned_differs', c.brand_id, count(*), min(b.id::text) FROM b JOIN public.loyalty_programs g ON g.id = b.program_id JOIN k c ON c.id = g.card_id
        CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE y.stamp_on) AS stamps, COALESCE(sum((SELECT sum(s.earned - s.taken_back) FROM public.loyalty_sources s WHERE s.visit_id = y.id)), 0) AS points
          FROM public.loyalty_visits y WHERE y.holder_id = b.holder_id AND y.program_id = b.program_id) v
       WHERE b.earned <> CASE WHEN g.kind = 'visits' THEN v.stamps ELSE v.points END GROUP BY c.brand_id
      UNION ALL
      SELECT 'stamp_differs', c.brand_id, count(*), min(y.id::text) FROM public.loyalty_visits y JOIN public.loyalty_programs g ON g.id = y.program_id AND g.kind = 'visits' JOIN k c ON c.id = g.card_id
       WHERE y.stamp_on <> EXISTS (SELECT 1 FROM public.loyalty_sources s WHERE s.visit_id = y.id AND s.stands) GROUP BY c.brand_id
      UNION ALL
      -- A stamp whose check-in is gone, a day later.
      SELECT 'stamp_without_check_in', c.brand_id, count(*), min(s.id::text) FROM public.loyalty_sources s JOIN public.loyalty_programs g ON g.id = s.program_id JOIN k c ON c.id = g.card_id
        LEFT JOIN public.tickets t ON s.kind = 'ticket' AND t.id = s.subject_id LEFT JOIN public.event_rsvps r ON s.kind = 'rsvp' AND r.id = s.subject_id
        LEFT JOIN public.event_rsvp_guests q ON s.kind = 'rsvp_guest' AND q.id = s.subject_id
       WHERE s.stands AND NOT s.by_hand AND s.kind IN ('ticket','rsvp','rsvp_guest') AND s.checked_in_at BETWEEN now() - interval '60 days' AND now() - interval '1 day'
         AND COALESCE(t.id, r.id, q.id) IS NOT NULL AND COALESCE(t.used_at, r.checked_in_at, q.checked_in_at) IS NULL GROUP BY c.brand_id
      UNION ALL
      -- A check-in nobody ever worked out, a day later. One the sweep has only
      -- just found gets a day too.
      SELECT 'check_in_without_answer', u.brand_id, count(*), min(u.id::text) FROM k CROSS JOIN LATERAL public.loyalty_unanswered(k.brand_id) u
       WHERE u.at < now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM public.loyalty_queue q WHERE q.subject_kind = u.kind AND q.subject_id = u.id AND q.done_at IS NULL AND q.created_at > now() - interval '1 day')
       GROUP BY u.brand_id
      UNION ALL
      -- Money that moved a day ago or more: points that should have gone back,
      -- and an instalment that never earned.
      SELECT CASE WHEN m.more THEN 'payment_not_counted' ELSE 'refund_not_taken_back' END, m.brand_id, count(*), min(m.source_id::text) FROM k CROSS JOIN LATERAL public.loyalty_money_moved(k.brand_id) m
       WHERE m.changed_at < now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM public.loyalty_queue q WHERE q.subject_kind = 'ticket' AND q.subject_id = m.ticket_id AND q.done_at IS NULL AND q.created_at > now() - interval '1 day')
       GROUP BY 1, m.brand_id
      UNION ALL
      -- The same from the order's own total, not from loyalty_order_money, so a
      -- mistake in there shows too: a card may not count more of an order than
      -- the buyer has not had back, nor hold a stamp for a paid ticket once all
      -- of it went back.
      SELECT 'refund_not_taken_back', z.brand_id, count(*), min(z.example) FROM (
        SELECT c.brand_id, min(s.id::text) AS example FROM k c JOIN public.loyalty_programs g ON g.card_id = c.id AND g.stage <> 'closed'
          JOIN public.loyalty_sources s ON s.program_id = g.id AND s.kind = 'ticket' AND s.stands JOIN public.tickets t ON t.id = s.subject_id
          JOIN public.orders o ON o.id = t.order_id AND o.refunded_amount_cents > 0 AND NOT o.installment_plan_root
          LEFT JOIN public.order_line_items l ON l.id = t.order_line_item_id
         WHERE public.loyalty_serving(c.brand_id) AND NOT EXISTS (SELECT 1 FROM public.refunds r WHERE r.order_id = o.id AND GREATEST(r.created_at, r.processed_at) > now() - interval '1 day')
           AND NOT EXISTS (SELECT 1 FROM public.loyalty_queue q WHERE q.subject_kind = 'ticket' AND q.subject_id = t.id AND q.done_at IS NULL AND q.created_at > now() - interval '1 day')
         GROUP BY c.brand_id, g.id, o.id
        HAVING sum(s.kept_minor) > COALESCE(o.buyer_total_cents, o.total_cents) - o.refunded_amount_cents
            OR o.refunded_amount_cents >= COALESCE(o.buyer_total_cents, o.total_cents) AND bool_or(l.total_cents > 0)) z
       GROUP BY z.brand_id)
    SELECT w.kind, w.brand_id, max(w.n) AS n, min(w.example) AS example FROM wrong w GROUP BY w.kind, w.brand_id
  LOOP
    PERFORM public.loyalty_alert(x.kind, x.brand_id::text || ':' || v_day, x.brand_id, jsonb_build_object('count', x.n, 'example', x.example));
    v_n := v_n || jsonb_build_object(x.kind, COALESCE((v_n->>x.kind)::bigint, 0) + x.n);
  END LOOP;
  RETURN v_n;
END $fn$;

CREATE FUNCTION public.loyalty_nightly() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_out jsonb;
BEGIN
  INSERT INTO public.loyalty_job_runs(job, day) VALUES ('nightly', current_date) ON CONFLICT (job, day) DO NOTHING;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_out := jsonb_build_object('folded', public.loyalty_fold());
  DELETE FROM public.loyalty_queue WHERE done_at < now() - interval '60 days';
  DELETE FROM public.loyalty_job_runs WHERE day < current_date - 90;
  UPDATE public.loyalty_job_runs SET result = v_out, ran_at = now() WHERE job = 'nightly' AND day = current_date;
  RETURN v_out;
END $fn$;

-- ── The 15-minute round ─────────────────────────────────────────────────────
-- One bad card never stops the others, or the night's work. A call does five
-- cards, so no card is held while the others are worked on. The job asks which
-- cards are next (loyalty_care_next), does them, and when none are left or its
-- time is up it asks for the last step.
CREATE FUNCTION public.loyalty_needs_care(p_card_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.loyalty_programs p WHERE p.card_id = p_card_id AND p.stage IN ('live','stopped','closing'))
      OR EXISTS (SELECT 1 FROM public.loyalty_holders h WHERE h.card_id = p_card_id AND EXISTS (SELECT 1 FROM public.loyalty_rewards r WHERE r.holder_id = h.id AND r.state IN ('ready','held') OFFSET 0))
$fn$;

-- Which cards to take next: the ones that have waited longest. They count as
-- taken from here on, even if the work on them is cut short, so no card can
-- hold up the others. The next round carries on where this one stopped.
-- Read straight from the index, each card once a round: one with nothing to do
-- is marked and passed over, and never looked at again until the next round.
CREATE FUNCTION public.loyalty_care_next(p_round timestamptz DEFAULT NULL, p_limit integer DEFAULT 5) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_round timestamptz := COALESCE(p_round, clock_timestamp()); v_cards uuid[] := '{}'; v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 5), 1), 20); x record;
BEGIN
  IF public.loyalty_flag() THEN
    FOR x IN SELECT r.card_id, r.checked_on FROM public.loyalty_card_rounds r WHERE r.cared_at < v_round ORDER BY r.cared_at, r.card_id FOR UPDATE SKIP LOCKED LOOP
      UPDATE public.loyalty_card_rounds SET cared_at = clock_timestamp() WHERE card_id = x.card_id;
      IF x.checked_on IS DISTINCT FROM current_date OR public.loyalty_needs_care(x.card_id) THEN v_cards := v_cards || x.card_id; END IF;
      EXIT WHEN cardinality(v_cards) >= v_limit;
    END LOOP;
  END IF;
  RETURN jsonb_build_object('ok', true, 'round', v_round, 'cards', to_jsonb(v_cards));
END $fn$;

-- The work on those cards. With no cards: the last step of a round, which
-- finds what the notes missed and, once a day, folds old entries.
CREATE FUNCTION public.loyalty_care(p_cards uuid[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '2s' AS $fn$
DECLARE x record; v_ok integer := 0; v_failed integer := 0; v_night jsonb; v_error text; v_found integer := 0;
BEGIN
  IF NOT public.loyalty_flag() THEN RETURN jsonb_build_object('ok', true, 'cards', 0, 'failed', 0, 'found', 0, 'nightly', NULL); END IF;
  IF cardinality(p_cards) > 0 THEN
    -- Once a day each card's records are compared, all the way back. First,
    -- because it only reads and leaves notes, and the work after it locks the card.
    FOR x IN SELECT r.card_id AS id, c.brand_id FROM public.loyalty_card_rounds r JOIN public.loyalty_cards c ON c.id = r.card_id
              WHERE r.card_id = ANY (p_cards) AND r.checked_on IS DISTINCT FROM current_date ORDER BY r.card_id LOOP
      BEGIN
        PERFORM public.loyalty_sweep(x.brand_id);
        PERFORM public.loyalty_nightly_check(x.id);
        UPDATE public.loyalty_card_rounds SET checked_on = current_date WHERE card_id = x.id;
      EXCEPTION
        WHEN lock_not_available OR deadlock_detected OR serialization_failure OR SQLSTATE 'PT409' THEN v_failed := v_failed + 1;
        WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
        v_failed := v_failed + 1;
        PERFORM public.loyalty_alert('nightly_failed', x.id::text || ':' || current_date, x.brand_id, jsonb_build_object('error', left(v_error, 200)));
      END;
    END LOOP;
    FOR x IN SELECT c.id, c.brand_id FROM public.loyalty_cards c WHERE c.id = ANY (p_cards) AND public.loyalty_needs_care(c.id) ORDER BY c.id LOOP
      BEGIN
        PERFORM public.loyalty_care_card(x.id);
        v_ok := v_ok + 1;
      EXCEPTION
        WHEN lock_not_available OR deadlock_detected OR serialization_failure OR SQLSTATE 'PT409' THEN v_failed := v_failed + 1;
        WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
          v_failed := v_failed + 1;
          PERFORM public.loyalty_alert('care_failed', x.id::text || ':' || current_date, x.brand_id, jsonb_build_object('error', left(v_error, 200)));
      END;
    END LOOP;
    -- Last: it holds the cards it adds up, and the work above takes them in turn.
    -- It never waits. One that is busy is added up the next time.
    FOR x IN SELECT r.card_id AS id, c.brand_id FROM public.loyalty_card_rounds r JOIN public.loyalty_cards c ON c.id = r.card_id
              WHERE r.card_id = ANY (p_cards) AND r.checked_on = current_date ORDER BY r.card_id LOOP
      BEGIN
        PERFORM public.loyalty_fold_totals(x.id);
      EXCEPTION
        WHEN lock_not_available OR deadlock_detected OR serialization_failure OR SQLSTATE 'PT409' THEN v_failed := v_failed + 1;
        WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
          v_failed := v_failed + 1;
          PERFORM public.loyalty_alert('nightly_failed', x.id::text || ':' || current_date, x.brand_id, jsonb_build_object('error', left(v_error, 200)));
      END;
    END LOOP;
    RETURN jsonb_build_object('ok', true, 'cards', v_ok, 'failed', v_failed, 'found', 0, 'nightly', NULL);
  END IF;
  BEGIN
    v_found := public.loyalty_sweep();
    v_night := public.loyalty_nightly();
  EXCEPTION
    -- Someone else was saving: the next round does it, so nobody is told, unless
    -- it goes on for too long (loyalty_night_overdue).
    WHEN lock_not_available OR deadlock_detected OR serialization_failure OR SQLSTATE 'PT409' THEN v_failed := v_failed + 1;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
      v_failed := v_failed + 1;
      PERFORM public.loyalty_alert('nightly_failed', current_date::text, NULL, jsonb_build_object('error', left(v_error, 200)));
  END;
  RETURN jsonb_build_object('ok', true, 'cards', 0, 'failed', v_failed, 'found', v_found, 'nightly', v_night);
END $fn$;

-- ── What the senders read ───────────────────────────────────────────────────
-- For the notification sender, which is not connected yet. Give back the ids
-- already sent and get the next ones. Nothing older than two days is ever
-- handed over, so switching the sender on can't send old news. The sender
-- checks each person's opt-outs; "promo" says which kind it is.
CREATE FUNCTION public.loyalty_messages_next(p_sent uuid[] DEFAULT '{}', p_limit integer DEFAULT 100) RETURNS SETOF public.loyalty_messages
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  UPDATE public.loyalty_messages SET sent_at = now() WHERE id = ANY (p_sent) AND sent_at IS NULL;
  RETURN QUERY SELECT * FROM public.loyalty_messages m WHERE m.sent_at IS NULL AND m.send_after <= now() AND m.send_after > now() - interval '2 days' AND public.loyalty_flag()
    ORDER BY m.send_after, m.id LIMIT LEAST(GREATEST(p_limit, 1), 500);
END $fn$;

-- The night's work is due once a day, in the first round after midnight UTC, and
-- is tried again every 15 minutes until it is done. So a day and two hours since
-- it was last done (or since loyalty came back on, or the first card, if later)
-- means about eight rounds in a row have missed it, for whatever reason: always
-- busy, cut short, or never reached. That is told once, until it is done again,
-- and not if a failure since then has been told already.
CREATE FUNCTION public.loyalty_night_overdue() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_since timestamptz;
BEGIN
  IF NOT public.loyalty_flag() THEN RETURN; END IF;
  v_since := GREATEST((SELECT max(j.ran_at) FROM public.loyalty_job_runs j WHERE j.job = 'nightly'),
    (SELECT max(o.on_at) FROM public.loyalty_off_times o), (SELECT min(c.created_at) FROM public.loyalty_cards c));
  IF v_since < now() - interval '26 hours'
     AND NOT EXISTS (SELECT 1 FROM public.loyalty_alerts a WHERE a.kind = 'nightly_failed' AND a.brand_id IS NULL AND a.created_at > v_since) THEN
    PERFORM public.loyalty_alert('nightly_failed', 'overdue:' || current_date, NULL, jsonb_build_object('error', 'not done for over 26 hours', 'since', v_since));
  END IF;
END $fn$;

-- Asked for at the end of every round, after the night's work had its turn, so
-- this is where it is noticed when that work has not been done.
CREATE FUNCTION public.loyalty_alerts_next(p_sent bigint[] DEFAULT '{}', p_limit integer DEFAULT 50) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  UPDATE public.loyalty_alerts SET sent_at = now() WHERE id = ANY (p_sent) AND sent_at IS NULL;
  PERFORM public.loyalty_night_overdue();
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'about', a.about, 'brandId', a.brand_id, 'detail', a.detail, 'at', a.created_at) ORDER BY a.id), '[]')
    FROM (SELECT * FROM public.loyalty_alerts WHERE sent_at IS NULL ORDER BY id LIMIT LEAST(GREATEST(p_limit, 1), 200)) a);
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
