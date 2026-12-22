-- Issue #4943 step B, slice B13, group 4 (door): private Realtime broadcasts for the guest roster
-- and the door pay codes, side by side with postgres_changes.
--
-- Before: the Host app learns about the door through two postgres_changes bindings:
--   * the guest list / door list (mingla-business/src/hooks/useGuestRosterList.ts) watches INSERTs
--     on public.guest_roster_change_events for one event (filter event_id=eq.<id>) and refreshes
--     the roster. Every scan, manual admit, comp, RSVP change, order and ticket change of the
--     event writes one row there (the #0873 invalidation triggers), so check-ins on one door
--     phone show on every other phone;
--   * the "Scan to pay" screen (mingla-business/src/hooks/useDoorPayCodes.ts) watches UPDATEs of
--     one public.door_pay_codes row (filter code=eq.<code>) and turns green when the guest pays.
--   Realtime decodes the whole WAL for each of those subscribers.
-- The Explorer ticket flipping to "used" when it is scanned is already broadcast by B13 group 3
-- (20290315164943): a scan sets tickets.status = 'used' and the orders tickets trigger sends
-- ticket_changed {ticket_id, order_id, event_id, op} to user:<holder, else buyer>; the Explorer
-- re-reads its tickets on that. This group does not send it again.
--
-- Now: every change also sends PRIVATE broadcasts that carry ids only:
--   event:<event_id>:roster  roster_changed {change_id, event_id}
--     one per event per transaction (a bulk import of 5,000 guests is one message; the Host
--     re-reads the roster on it). change_id is the first guest_roster_change_events id the
--     transaction wrote for that event (text: a bigint).
--     Received only by people who can read guest_roster_change_events today (policy
--     guest_roster_change_events_manager_read): biz_brand_effective_rank(e.brand_id, auth.uid())
--     >= biz_role_rank('event_manager') on the event's brand, the event not deleted (the policy's
--     events lookup runs under the caller's events RLS, which hides deleted events from the team).
--     Scanners (brand or event_scanners) and venue staff cannot read the roster today, so they
--     cannot hear it.
--   event:<event_id>:door    door_pay_code_changed {code_id, event_id, op}
--     one per code per transaction, on UPDATE (what the Host listens to today).
--     Received only by people who can read door_pay_codes today (policy "Door payment takers read
--     door pay codes": biz_can_take_door_payment(event_id)): event_manager and up, an
--     event_scanners scanner with canAcceptPayments, or a brand scanner with canAcceptPayments.
--     This is the topic a door scanner listed only in event_scanners can join (event:<id>:host
--     refuses them, correctly: they cannot read the event's orders).
--   No name, email, phone, amount, code or person id is sent: the app re-reads through the RLS'd
--   reads it already uses (the roster RPC, the door pay code row), so a forged or stale id
--   reveals nothing.
--
-- Door speed (top rule: a scan, an admit, a comp, a guest import or a door payment never fails,
-- slows down or changes lock order because of a broadcast):
--   * Statement-level AFTER triggers with transition tables; the #0873 triggers write one
--     guest_roster_change_events row per statement, so the roster trigger runs once per row
--     written, and after the event's first message in a transaction it is a GUC lookup and out.
--   * Every trigger function is SECURITY DEFINER, search_path '', lock_timeout 50ms, and the body
--     after the switch check is wrapped: any error (a lock on realtime.messages or feature_flags
--     held past 50 ms, a missing Realtime partition, anything) is a WARNING, sets
--     mingla.door_broadcast = 'off' for the rest of the transaction, and the door write commits.
--     One 50 ms wait per transaction at most.
--   * No lock on any door row: the triggers read only their transition tables and the
--     kill-switch row (a plain MVCC read). The only write is the insert into realtime.messages.
--     The suite proves a real scan holds the same relation locks with and without the door
--     broadcast, apart from realtime.messages and feature_flags.
--   * At most 500 messages per transaction; past that the rest of the transaction is quiet (the
--     apps' catch-up on rejoin recovers it).
--
-- What is added (all idempotent):
--   * public.door_broadcast_enabled(): false while mingla.door_broadcast = 'off' (set by the first
--     failure in a transaction, by the 500-message cap, or by a bulk or cleanup job that wants
--     quiet), or when feature flag realtime_broadcast_door is explicitly false (read once per
--     transaction, cached in GUC mingla.door_broadcast_flag).
--   * public.door_broadcast_emit(msgs jsonb): writes the messages into realtime.messages exactly
--     as production's realtime.send does (md5 f8a348d03258ab91cfe163840e9f3d2f, pinned by the
--     suite): a generated uuid as row id AND as payload 'id', SET LOCAL realtime.topic, extension
--     'broadcast', private. Dedupes per transaction on (topic, event, key) (GUC
--     mingla.door_broadcast_seen) and caps (GUC mingla.door_broadcast_count). It raises; the
--     callers catch.
--   * Trigger functions door_broadcast_roster (AFTER INSERT on guest_roster_change_events) and
--     door_broadcast_pay_codes (AFTER UPDATE on door_pay_codes), statement level.
--   * public.realtime_event_roster_topic_can_receive(topic) and
--     public.realtime_event_door_topic_can_receive(topic): true only for a topic of the exact
--     shape 'event:<lowercase uuid>:roster' / ':door' and the very test the table's read policy
--     applies (above). Index probes only: events by primary key, brands by primary key,
--     brand_team_members (brand_id, user_id) WHERE removed_at IS NULL, event_scanners
--     (event_id, user_id) WHERE removed_at IS NULL, scanner_invitations (brand_id, status).
--   * Policies "event_roster_topic_managers_can_receive" and
--     "event_door_topic_payment_takers_can_receive" on realtime.messages (SELECT TO
--     authenticated, extension broadcast). There is NO INSERT policy: Realtime checks a write
--     once per socket, on its first send, so any client-writable topic is forgeable; only these
--     triggers write the roster and door topics.
--   * public.realtime_event_door_topics_for_caller(event_id): of 'roster' and 'door', the topics
--     of this event the caller may receive (the same helpers), so the Host joins only those.
--   * public.feature_flags row 'realtime_broadcast_door' = true (ON CONFLICT DO NOTHING).
--
-- Why nothing is widened. realtime.messages policies in production (read 2026-12-22):
--   conv_topic_participant_can_receive (SELECT, ^(conv|typing):<uuid>$)
--   typing_topic_participant_can_send (INSERT, typing:<uuid>)
--   event_host_topic_team_can_receive (SELECT, ^event:<uuid>:host$)
--   session_participants_can_receive_board_session_broadcasts (SELECT, board_session:%)
--   user_topic_owner_can_receive (SELECT, user:<own uid>)
--   wa_ringing_calls_on_can_receive (SELECT, wa-ringing)
-- The new policies match only '^event:<uuid>:roster$' and '^event:<uuid>:door$', which none of
-- those can (the host helper's regex ends in ':host$'), and are permissive SELECT: they add these
-- topics for exactly the readers of the data they announce and change nothing else.
--
-- Not covered here, on purpose: the venue check-in list and the venue guest list (#4490) have no
-- Realtime binding (they poll every 30 s), and the door scanner keeps its own local scan log;
-- there is no postgres_changes path for this group to sit beside or to retire there.
--
-- Cleanup and bulk jobs: nothing in pg_cron deletes guest_roster_change_events or door_pay_codes
-- rows in bulk (read 2026-12-22), and the roster trigger is INSERT only. A future bulk job runs
-- set_config('mingla.door_broadcast', 'off', true) first.
--
-- Rollback (comment only; no down file):
--   DROP TRIGGER IF EXISTS door_broadcast_roster_ins ON public.guest_roster_change_events;
--   DROP TRIGGER IF EXISTS door_broadcast_pay_codes_upd ON public.door_pay_codes;
--   DROP POLICY IF EXISTS "event_roster_topic_managers_can_receive" ON realtime.messages;
--   DROP POLICY IF EXISTS "event_door_topic_payment_takers_can_receive" ON realtime.messages;
--   then the functions. Or, without a deploy: set feature flag realtime_broadcast_door false (the
--   server sends nothing and the Host opens no roster or door channel).
--
-- Safe to apply while today's apps are live: they do not join these topics; postgres_changes and
-- the supabase_realtime publication are unchanged (B12's allowlist untouched).
--
-- MINGLA-INVARIANT: I-EVENT-ROSTER-TOPIC-ROSTER-READERS-ONLY | issue #4943 | a private
--   'event:<id>:roster' topic is received only by someone who can read that event's
--   guest_roster_change_events (event_manager or higher on its brand); a scanner (brand or
--   event-only), venue staff, a lower rank, a pending or removed member, another brand, a buyer
--   and anon cannot, and no client may write it.
--   Enforced by supabase/migrations/__tests__/issue_4943_b13_door_broadcast.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-EVENT-DOOR-TOPIC-PAYMENT-TAKERS-ONLY | issue #4943 | a private
--   'event:<id>:door' topic is received only by someone biz_can_take_door_payment allows for that
--   event; a scanner without canAcceptPayments, venue staff, another brand, a buyer and anon
--   cannot, and no client may write it. Same suite.
-- MINGLA-INVARIANT: I-DOOR-BROADCAST-NEVER-SLOWS-A-SCAN | issue #4943 | a door broadcast never
--   fails a scan, an admit, a comp, an import or a door payment, waits more than 50 ms once per
--   transaction, or takes a lock the door write did not already hold (apart from
--   realtime.messages and feature_flags); a scan commits with Realtime locked or the kill switch
--   unreadable. Same suite.

BEGIN;

CREATE OR REPLACE FUNCTION public.door_broadcast_enabled() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_flag text;
BEGIN
  IF current_setting('mingla.door_broadcast', true) = 'off' THEN
    RETURN false;
  END IF;
  -- Kill switch, read once per transaction.
  v_flag := current_setting('mingla.door_broadcast_flag', true);
  IF v_flag IS NULL OR v_flag = '' THEN
    SELECT CASE WHEN f.is_enabled = false THEN 'off' ELSE 'on' END INTO v_flag
      FROM public.feature_flags f WHERE f.flag_key = 'realtime_broadcast_door';
    v_flag := COALESCE(v_flag, 'on');
    PERFORM set_config('mingla.door_broadcast_flag', v_flag, true);
  END IF;
  RETURN v_flag = 'on';
END;
$$;

-- p_msgs: a jsonb array of {t: topic, e: event, k: dedupe key, p: payload}, in send order.
CREATE OR REPLACE FUNCTION public.door_broadcast_emit(p_msgs jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_seen text := COALESCE(current_setting('mingla.door_broadcast_seen', true), '');
  v_count integer := COALESCE(NULLIF(current_setting('mingla.door_broadcast_count', true), '')::integer, 0);
  v_t text[];
  v_e text[];
  v_p jsonb[];
  v_k text[];
  v_wanted integer;
  v_n integer;
BEGIN
  IF p_msgs IS NULL OR jsonb_typeof(p_msgs) <> 'array' THEN
    RETURN;
  END IF;
  -- One message per (topic, event, key) per transaction: drop what this transaction already sent.
  SELECT array_agg(d.t ORDER BY d.ord), array_agg(d.e ORDER BY d.ord), array_agg(d.p ORDER BY d.ord), array_agg(d.k ORDER BY d.ord)
    INTO v_t, v_e, v_p, v_k
    FROM (SELECT DISTINCT ON (c.k) c.*
            FROM (SELECT x.m->>'t' AS t, x.m->>'e' AS e, x.m->'p' AS p, x.ord,
                         substr(md5((x.m->>'t') || '|' || (x.m->>'e') || '|' || (x.m->>'k')), 1, 16) AS k
                    FROM jsonb_array_elements(p_msgs) WITH ORDINALITY AS x(m, ord)
                   WHERE x.m->>'t' IS NOT NULL AND x.m->>'e' IS NOT NULL AND x.m->>'k' IS NOT NULL) c
           ORDER BY c.k, c.ord) d
   WHERE strpos(v_seen, '|' || d.k || '|') = 0;
  v_wanted := COALESCE(array_length(v_t, 1), 0);
  IF v_wanted = 0 THEN
    RETURN;
  END IF;
  -- At most 500 messages per transaction; the rest of it is quiet (the apps' catch-up recovers).
  v_n := LEAST(v_wanted, 500 - v_count);
  IF v_n > 0 THEN
    -- Production's realtime.send, inline (see header): same id, payload id, topic GUC and columns.
    EXECUTE format('SET LOCAL realtime.topic TO %L', v_t[v_n]);
    INSERT INTO realtime.messages (id, payload, event, topic, private, extension)
    SELECT g.id, v_p[g.i] || jsonb_build_object('id', g.id), v_e[g.i], v_t[g.i], true, 'broadcast'
      FROM (SELECT s.i, gen_random_uuid() AS id FROM generate_series(1, v_n) AS s(i)) g
     ORDER BY g.i;
    PERFORM set_config('mingla.door_broadcast_seen',
      CASE WHEN v_seen = '' THEN '|' ELSE v_seen END || array_to_string(v_k[1:v_n], '|') || '|', true);
    PERFORM set_config('mingla.door_broadcast_count', (v_count + v_n)::text, true);
  END IF;
  IF v_wanted > v_n THEN
    PERFORM set_config('mingla.door_broadcast', 'off', true);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.door_broadcast_enabled() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.door_broadcast_emit(jsonb) FROM PUBLIC, anon, authenticated;

-- ── the guest roster: one roster_changed per event per transaction ──
CREATE OR REPLACE FUNCTION public.door_broadcast_roster() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_msgs jsonb;
BEGIN
  IF current_setting('mingla.door_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.door_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    SELECT jsonb_agg(jsonb_build_object(
             't', 'event:' || g.event_id::text || ':roster',
             'e', 'roster_changed',
             'k', g.event_id::text,
             'p', jsonb_build_object('change_id', g.change_id::text, 'event_id', g.event_id))
           ORDER BY g.change_id)
      INTO v_msgs
      FROM (SELECT n.event_id, min(n.id) AS change_id FROM new_rows n WHERE n.event_id IS NOT NULL GROUP BY n.event_id) g;
    PERFORM public.door_broadcast_emit(v_msgs);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.door_broadcast', 'off', true);
    RAISE WARNING 'door_broadcast_roster: broadcast skipped for the rest of this transaction (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- ── door pay codes: the event's door payment takers; a code moved to another event (never done
-- today) tells the old event deleted and the new one created ──
CREATE OR REPLACE FUNCTION public.door_broadcast_pay_codes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_msgs jsonb;
BEGIN
  IF current_setting('mingla.door_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.door_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    SELECT jsonb_agg(jsonb_build_object(
             't', 'event:' || m.ev::text || ':door',
             'e', 'door_pay_code_changed',
             'k', m.id::text,
             'p', jsonb_build_object('code_id', m.id, 'event_id', m.ev, 'op', m.op))
           ORDER BY m.s, m.id)
      INTO v_msgs
      FROM (SELECT 1 AS s, n.id, n.event_id AS ev,
                   CASE WHEN o.event_id IS NOT DISTINCT FROM n.event_id THEN 'updated' ELSE 'created' END AS op
              FROM new_rows n LEFT JOIN old_rows o ON o.id = n.id
             WHERE n.event_id IS NOT NULL
            UNION ALL
            SELECT 2, o.id, o.event_id, 'deleted'
              FROM old_rows o LEFT JOIN new_rows n ON n.id = o.id
             WHERE o.event_id IS NOT NULL AND (n.id IS NULL OR n.event_id IS DISTINCT FROM o.event_id)) m;
    PERFORM public.door_broadcast_emit(v_msgs);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.door_broadcast', 'off', true);
    RAISE WARNING 'door_broadcast_pay_codes: broadcast skipped for the rest of this transaction (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.door_broadcast_roster() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.door_broadcast_pay_codes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS door_broadcast_roster_ins ON public.guest_roster_change_events;
CREATE TRIGGER door_broadcast_roster_ins AFTER INSERT ON public.guest_roster_change_events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.door_broadcast_roster();
DROP TRIGGER IF EXISTS door_broadcast_pay_codes_upd ON public.door_pay_codes;
CREATE TRIGGER door_broadcast_pay_codes_upd AFTER UPDATE ON public.door_pay_codes
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.door_broadcast_pay_codes();

INSERT INTO public.feature_flags (flag_key, is_enabled, description)
VALUES ('realtime_broadcast_door', true,
        'Issue #4943 B13: guest roster and door pay code changes are also broadcast on private event:<id>:roster and event:<id>:door topics and the Host app listens (side by side with postgres_changes). Set false to stop both without an app update.')
ON CONFLICT (flag_key) DO NOTHING;

-- Who may join event:<id>:roster: whoever can read the event's guest_roster_change_events (policy
-- guest_roster_change_events_manager_read: event_manager rank or higher on the event's brand). That
-- policy's events lookup runs under the caller's own events RLS, which shows a team member only
-- events with deleted_at IS NULL ("Brand team can select events"), so a deleted event's roster is
-- read by nobody on the team; this definer check says so explicitly. (A Mingla admin who is also
-- an event manager could read a deleted event's roster rows through "events admin can read"; the
-- topic leaves that out: narrower, never wider.)
CREATE OR REPLACE FUNCTION public.realtime_event_roster_topic_can_receive(p_topic text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_topic ~ '^event:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:roster$' THEN
      EXISTS (SELECT 1 FROM public.events e
               WHERE e.id = substr(p_topic, 7, 36)::uuid
                 AND e.deleted_at IS NULL
                 AND public.biz_brand_effective_rank(e.brand_id, (SELECT auth.uid()))
                       >= public.biz_role_rank('event_manager'))
    ELSE false
  END
$$;

-- Who may join event:<id>:door: whoever can read the event's door_pay_codes (policy "Door payment
-- takers read door pay codes": biz_can_take_door_payment, the same function).
CREATE OR REPLACE FUNCTION public.realtime_event_door_topic_can_receive(p_topic text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_topic ~ '^event:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:door$' THEN
      COALESCE(public.biz_can_take_door_payment(substr(p_topic, 7, 36)::uuid), false)
    ELSE false
  END
$$;

REVOKE ALL ON FUNCTION public.realtime_event_roster_topic_can_receive(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.realtime_event_roster_topic_can_receive(text) TO authenticated;
REVOKE ALL ON FUNCTION public.realtime_event_door_topic_can_receive(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.realtime_event_door_topic_can_receive(text) TO authenticated;

-- The Host asks once per event which of its door topics it may hear, then joins only those.
CREATE OR REPLACE FUNCTION public.realtime_event_door_topics_for_caller(p_event_id uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN p_event_id IS NULL THEN '{}'::text[] ELSE
    array_remove(array[
      CASE WHEN public.realtime_event_roster_topic_can_receive('event:' || p_event_id::text || ':roster') THEN 'roster' END,
      CASE WHEN public.realtime_event_door_topic_can_receive('event:' || p_event_id::text || ':door') THEN 'door' END
    ], NULL)
  END
$$;

REVOKE ALL ON FUNCTION public.realtime_event_door_topics_for_caller(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.realtime_event_door_topics_for_caller(uuid) TO authenticated;

DO $b13d$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'realtime' AND table_name = 'messages') THEN
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'realtime.messages'::regclass) THEN
      EXECUTE 'ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY';
    END IF;
    EXECUTE 'DROP POLICY IF EXISTS "event_roster_topic_managers_can_receive" ON realtime.messages';
    EXECUTE 'DROP POLICY IF EXISTS "event_door_topic_payment_takers_can_receive" ON realtime.messages';
    -- SELECT only: there is no INSERT policy for either topic (server-written topics).
    EXECUTE $policy$
      CREATE POLICY "event_roster_topic_managers_can_receive"
        ON realtime.messages
        FOR SELECT
        TO authenticated
        USING (
          extension = 'broadcast'
          AND left(topic, 6) = 'event:'
          AND right(topic, 7) = ':roster'
          AND public.realtime_event_roster_topic_can_receive(topic)
        )
    $policy$;
    EXECUTE $policy$
      CREATE POLICY "event_door_topic_payment_takers_can_receive"
        ON realtime.messages
        FOR SELECT
        TO authenticated
        USING (
          extension = 'broadcast'
          AND left(topic, 6) = 'event:'
          AND right(topic, 5) = ':door'
          AND public.realtime_event_door_topic_can_receive(topic)
        )
    $policy$;
    BEGIN
      EXECUTE $comment$
        COMMENT ON POLICY "event_roster_topic_managers_can_receive" ON realtime.messages IS
          'Issue #4943 B13: only someone who can read the event''s guest_roster_change_events (event_manager and up) may receive event:<id>:roster. No INSERT policy: only the server writes it.'
      $comment$;
      EXECUTE $comment$
        COMMENT ON POLICY "event_door_topic_payment_takers_can_receive" ON realtime.messages IS
          'Issue #4943 B13: only someone who can read the event''s door_pay_codes (biz_can_take_door_payment) may receive event:<id>:door. No INSERT policy: only the server writes it.'
      $comment$;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'Skipping COMMENT ON POLICY for the door topics: % (%)', SQLERRM, SQLSTATE;
    END;
  ELSE
    RAISE NOTICE 'Skipping the door-topic realtime.messages policies: realtime.messages is not present (CI/baseline env)';
  END IF;
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL
     AND md5(pg_get_functiondef(to_regprocedure('realtime.send(jsonb,text,text,boolean)'))) <> 'f8a348d03258ab91cfe163840e9f3d2f' THEN
    RAISE WARNING 'issue_4943_b13_door: realtime.send differs from the copy in door_broadcast_emit; re-check its shape';
  END IF;
END
$b13d$;

COMMIT;
