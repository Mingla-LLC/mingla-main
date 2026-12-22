-- Issue #4943 step B, slice B13, group 3 (orders): private Realtime broadcasts for orders, tickets
-- and passes, side by side with postgres_changes.
--
-- Before: the Explorer Tickets / Calendar tab watches public.orders (buyer_user_id filter),
-- public.tickets (UPDATE, RLS-gated) and public.event_rsvps (the passes, RLS-gated) through
-- postgres_changes; the Host app's ONE orders feed (#4888, mingla-business/src/realtime/
-- ordersFeed.ts) watches public.orders for the account's scheduled and live events (at most 100)
-- and refreshes the event's orders, the brand detail, the sales KPIs (payout screen) and Recent.
-- Realtime decodes the whole WAL for every one of those subscribers.
-- Now: every change also sends PRIVATE broadcasts that carry ids only:
--   event:<event_id>:host  (only a team member who can read that event's orders; policy below)
--     order_changed  {order_id, event_id, op}
--   user:<uid>  (the B13 group 1 policy user_topic_owner_can_receive: owner only)
--     order_changed  {order_id, event_id, op}            to the order's buyer_user_id
--     ticket_changed {ticket_id, order_id, event_id, op} to whoever may read the ticket: its
--                                                         holder_user_id, or the order's buyer
--                                                         when the ticket has no holder (the
--                                                         tickets read policy)
--     pass_changed   {rsvp_id, event_id, op}             to the RSVP's user_id
--   op is created | updated | deleted. A row that moves (another event, buyer or holder) sends
--   deleted to the old topic and created to the new one. No amount, email, name, phone or person
--   id is ever sent: each app re-reads through the RLS'd reads it already uses, so a forged or
--   stale id reveals nothing.
--
-- Money safety (top rule: a checkout, a webhook or a refund must never fail, slow down or change
-- lock order because of a broadcast):
--   * Statement-level AFTER triggers with transition tables: ONE subtransaction and ONE insert per
--     statement however many rows it touched (no per-row subtransactions, so a bulk refund cannot
--     overflow the subtransaction cache).
--   * Every trigger function is SECURITY DEFINER, search_path '', lock_timeout 50ms, and the whole
--     body after the switch check and an empty-statement check is wrapped: any error (a lock on realtime.messages or
--     feature_flags held past 50 ms, a missing Realtime partition, anything) is a WARNING, sets
--     mingla.orders_broadcast = 'off' for the rest of the transaction, and the money write
--     commits. One 50 ms wait per transaction at most.
--   * No lock on any money row: the triggers never lock, update or read events or brands (the
--     checkout lock order events -> brands, 20290228004943, is untouched). The only reads are the
--     kill-switch row in feature_flags and, for tickets without a holder, the order's
--     buyer_user_id by primary key; both are plain MVCC reads (no row lock, cannot deadlock).
--     The only write is the insert into realtime.messages. The suite proves the relation locks a
--     real checkout and a real refund hold are the same with and without broadcasts, apart from
--     realtime.messages and feature_flags.
--   * At most one message per (topic, event, row) per transaction (a finalize that updates the
--     order three times sends once), and at most 1000 messages per transaction; past that the
--     rest of the transaction is quiet (the apps' catch-up on rejoin recovers it).
--
-- What is added (all idempotent):
--   * public.orders_broadcast_enabled(): false while mingla.orders_broadcast = 'off' (set by the
--     first failure in a transaction, by the 1000-message cap, or by a bulk job that wants
--     quiet), or when feature flag realtime_broadcast_orders is explicitly false (read once per
--     transaction, cached in GUC mingla.orders_broadcast_flag).
--   * public.orders_broadcast_emit(msgs jsonb): writes the messages into realtime.messages exactly
--     as production's realtime.send does (md5 f8a348d03258ab91cfe163840e9f3d2f, pinned by the
--     suite): a generated uuid as row id AND as payload 'id', SET LOCAL realtime.topic, extension
--     'broadcast', private. Dedupes per transaction (GUC mingla.orders_broadcast_seen) and caps
--     (GUC mingla.orders_broadcast_count). It raises; the callers catch.
--   * Trigger functions orders_broadcast_orders / _tickets / _passes and their statement
--     triggers (_ins, _upd, _del) on public.orders, public.tickets and public.event_rsvps.
--   * public.realtime_event_host_topic_can_receive(topic): true only for a topic of the exact
--     shape 'event:<lowercase uuid>:host' whose event is not deleted and whose brand the caller is
--     a reading team member of: public.biz_is_brand_member_for_read(e.brand_id, auth.uid()), the
--     very test the orders read policy "Buyer or brand team can select orders"
--     (biz_can_read_order_for_caller -> biz_can_read_order) applies to brand staff, with the same
--     e.deleted_at IS NULL. Owner or accepted, not removed member with a rank above 0 (scanner and
--     up); venue_staff (rank -1), a pending invite, a removed member, a buyer and anon are refused.
--     Three primary-key / unique-index probes (events, brands, brand_team_members
--     (brand_id, user_id) WHERE removed_at IS NULL).
--   * Policy "event_host_topic_team_can_receive" on realtime.messages (SELECT TO authenticated):
--     extension broadcast, topic starts 'event:' and the helper above. There is NO INSERT policy:
--     Realtime checks a write once per socket, on its first send, so any client-writable topic is
--     forgeable; only these triggers write event:<id>:host.
--   * public.realtime_event_host_topics_for_caller(event_ids uuid[]): of at most 100 event ids,
--     the ones whose host topic the caller may receive (the same helper), so the Host app joins
--     only topics it knows it may read.
--   * public.feature_flags row 'realtime_broadcast_orders' = true (ON CONFLICT DO NOTHING).
--
-- Why nothing is widened. realtime.messages policies in production (read 2026-12-22):
--   conv_topic_participant_can_receive (SELECT, ^(conv|typing):<uuid>$)
--   typing_topic_participant_can_send (INSERT, typing:<uuid>)
--   session_participants_can_receive_board_session_broadcasts (SELECT, board_session:%)
--   user_topic_owner_can_receive (SELECT, user:<own uid>)
--   wa_ringing_calls_on_can_receive (SELECT, wa-ringing)
-- The new policy matches only '^event:<uuid>:host$', which none of those can, and is permissive
-- SELECT: it adds host topics for readers of the event's orders and changes nothing else. The
-- buyer-side events ride user:<uid> under the existing owner-only policy.
--
-- Cleanup and bulk jobs: nothing in pg_cron bulk-deletes these tables (read 2026-12-22); the
-- sweeps that touch them (shared-holder expiry, unfinished checkouts, edge-function backstops)
-- make changes buyers and hosts must see. A future bulk job runs
-- set_config('mingla.orders_broadcast', 'off', true) first.
--
-- Rollback (comment only; no down file):
--   DROP TRIGGER IF EXISTS orders_broadcast_orders_ins ON public.orders; (and _upd, _del)
--   DROP TRIGGER IF EXISTS orders_broadcast_tickets_ins ON public.tickets; (and _upd, _del)
--   DROP TRIGGER IF EXISTS orders_broadcast_passes_ins ON public.event_rsvps; (and _upd, _del)
--   DROP POLICY IF EXISTS "event_host_topic_team_can_receive" ON realtime.messages;
--   then the functions. Or, without a deploy: set feature flag realtime_broadcast_orders false
--   (the server sends nothing and the apps open no orders channel).
--
-- Safe to apply while today's apps are live: they do not join event: topics and ignore events
-- they do not know on user:<uid>; postgres_changes and the supabase_realtime publication are
-- unchanged (B12's allowlist untouched).
--
-- MINGLA-INVARIANT: I-EVENT-HOST-TOPIC-ORDER-READERS-ONLY | issue #4943 | a private
--   'event:<id>:host' topic is received only by a brand team member who can read that event's
--   orders (biz_is_brand_member_for_read on the event's brand, event not deleted); a non-member,
--   venue staff, a pending or removed member, a buyer and anon cannot, and no client may write it.
--   Enforced by supabase/migrations/__tests__/issue_4943_b13_orders_broadcast.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-ORDERS-BROADCAST-IDS-ONLY | issue #4943 | orders, tickets and passes
--   broadcasts carry row, order and event ids and op only: no amount, email, name, phone or
--   person id. Same suite.
-- MINGLA-INVARIANT: I-ORDERS-BROADCAST-NEVER-TOUCHES-MONEY | issue #4943 | an orders broadcast
--   never fails, waits more than 50 ms once per transaction, or takes a lock a checkout or refund
--   did not already hold (apart from realtime.messages and feature_flags); a checkout and a refund
--   commit with Realtime locked or the kill switch unreadable. Same suite.

BEGIN;

CREATE OR REPLACE FUNCTION public.orders_broadcast_enabled() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_flag text;
BEGIN
  IF current_setting('mingla.orders_broadcast', true) = 'off' THEN
    RETURN false;
  END IF;
  -- Kill switch, read once per transaction.
  v_flag := current_setting('mingla.orders_broadcast_flag', true);
  IF v_flag IS NULL OR v_flag = '' THEN
    SELECT CASE WHEN f.is_enabled = false THEN 'off' ELSE 'on' END INTO v_flag
      FROM public.feature_flags f WHERE f.flag_key = 'realtime_broadcast_orders';
    v_flag := COALESCE(v_flag, 'on');
    PERFORM set_config('mingla.orders_broadcast_flag', v_flag, true);
  END IF;
  RETURN v_flag = 'on';
END;
$$;

-- p_msgs: a jsonb array of {t: topic, e: event, k: row id, p: payload}, in send order.
CREATE OR REPLACE FUNCTION public.orders_broadcast_emit(p_msgs jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_seen text := COALESCE(current_setting('mingla.orders_broadcast_seen', true), '');
  v_count integer := COALESCE(NULLIF(current_setting('mingla.orders_broadcast_count', true), '')::integer, 0);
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
  -- One message per (topic, event, row) per transaction: drop what this transaction already sent.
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
  -- At most 1000 messages per transaction; the rest of it is quiet (the apps' catch-up recovers).
  v_n := LEAST(v_wanted, 1000 - v_count);
  IF v_n > 0 THEN
    -- Production's realtime.send, inline (see header): same id, payload id, topic GUC and columns.
    EXECUTE format('SET LOCAL realtime.topic TO %L', v_t[v_n]);
    INSERT INTO realtime.messages (id, payload, event, topic, private, extension)
    SELECT g.id, v_p[g.i] || jsonb_build_object('id', g.id), v_e[g.i], v_t[g.i], true, 'broadcast'
      FROM (SELECT s.i, gen_random_uuid() AS id FROM generate_series(1, v_n) AS s(i)) g
     ORDER BY g.i;
    PERFORM set_config('mingla.orders_broadcast_seen',
      CASE WHEN v_seen = '' THEN '|' ELSE v_seen END || array_to_string(v_k[1:v_n], '|') || '|', true);
    PERFORM set_config('mingla.orders_broadcast_count', (v_count + v_n)::text, true);
  END IF;
  IF v_wanted > v_n THEN
    PERFORM set_config('mingla.orders_broadcast', 'off', true);
  END IF;
END;
$$;

-- The messages for one statement. p_old / p_new: jsonb arrays of {id, ev (event id), who (the
-- person who may read the row), ord (order id, tickets)} for the rows before / after. A row whose
-- reader (or, for orders, event) changed sends deleted to the old topic and created to the new.
CREATE OR REPLACE FUNCTION public.orders_broadcast_messages(p_kind text, p_old jsonb, p_new jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  WITH o AS (
    SELECT * FROM jsonb_to_recordset(COALESCE(p_old, '[]'::jsonb)) AS x(id uuid, ev uuid, who uuid, ord uuid)
  ), n AS (
    SELECT * FROM jsonb_to_recordset(COALESCE(p_new, '[]'::jsonb)) AS x(id uuid, ev uuid, who uuid, ord uuid)
  ), j AS (
    SELECT COALESCE(n.id, o.id) AS id, o.id IS NOT NULL AS had, n.id IS NOT NULL AS has,
           o.ev AS oev, o.who AS owho, o.ord AS oord, n.ev AS nev, n.who AS nwho, n.ord AS nord
      FROM o FULL JOIN n ON n.id = o.id
  ), m AS (
    SELECT 1 AS s, 'user:' || j.nwho::text AS t, j.id AS k, j.nev AS ev, j.nord AS ord,
           CASE WHEN j.had AND j.owho IS NOT DISTINCT FROM j.nwho THEN 'updated' ELSE 'created' END AS op
      FROM j WHERE j.has AND j.nwho IS NOT NULL
    UNION ALL
    SELECT 2, 'user:' || j.owho::text, j.id, j.oev, j.oord, 'deleted'
      FROM j WHERE j.had AND j.owho IS NOT NULL AND (NOT j.has OR j.nwho IS DISTINCT FROM j.owho)
    UNION ALL
    SELECT 3, 'event:' || j.nev::text || ':host', j.id, j.nev, j.nord,
           CASE WHEN j.had AND j.oev IS NOT DISTINCT FROM j.nev THEN 'updated' ELSE 'created' END
      FROM j WHERE p_kind = 'order' AND j.has AND j.nev IS NOT NULL
    UNION ALL
    SELECT 4, 'event:' || j.oev::text || ':host', j.id, j.oev, j.oord, 'deleted'
      FROM j WHERE p_kind = 'order' AND j.had AND j.oev IS NOT NULL AND (NOT j.has OR j.nev IS DISTINCT FROM j.oev)
  )
  SELECT jsonb_agg(jsonb_build_object(
           't', m.t, 'e', p_kind || '_changed', 'k', m.k,
           'p', CASE p_kind
                  WHEN 'order' THEN jsonb_build_object('order_id', m.k, 'event_id', m.ev, 'op', m.op)
                  WHEN 'ticket' THEN jsonb_build_object('ticket_id', m.k, 'order_id', m.ord, 'event_id', m.ev, 'op', m.op)
                  ELSE jsonb_build_object('rsvp_id', m.k, 'event_id', m.ev, 'op', m.op)
                END)
         ORDER BY m.s, m.k)
    FROM m
$$;

REVOKE ALL ON FUNCTION public.orders_broadcast_enabled() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.orders_broadcast_emit(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.orders_broadcast_messages(text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;

-- ── orders: the buyer (user:<buyer_user_id>) and the event's team (event:<event_id>:host) ──
CREATE OR REPLACE FUNCTION public.orders_broadcast_orders() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF current_setting('mingla.orders_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN PERFORM 1 FROM old_rows LIMIT 1; ELSE PERFORM 1 FROM new_rows LIMIT 1; END IF;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.orders_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT jsonb_agg(jsonb_build_object('id', o.id, 'ev', o.event_id, 'who', o.buyer_user_id)) INTO v_old FROM old_rows o;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT jsonb_agg(jsonb_build_object('id', n.id, 'ev', n.event_id, 'who', n.buyer_user_id)) INTO v_new FROM new_rows n;
    END IF;
    PERFORM public.orders_broadcast_emit(public.orders_broadcast_messages('order', v_old, v_new));
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.orders_broadcast', 'off', true);
    RAISE WARNING 'orders_broadcast_orders: broadcast skipped for the rest of this transaction (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- ── tickets: whoever may read the ticket (its holder, else the order's buyer) ──
CREATE OR REPLACE FUNCTION public.orders_broadcast_tickets() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF current_setting('mingla.orders_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN PERFORM 1 FROM old_rows LIMIT 1; ELSE PERFORM 1 FROM new_rows LIMIT 1; END IF;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.orders_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    -- The buyer is read only for tickets with no holder: a plain read by primary key (no row lock).
    IF TG_OP <> 'INSERT' THEN
      SELECT jsonb_agg(jsonb_build_object('id', t.id, 'ev', t.event_id, 'ord', t.order_id,
                                          'who', COALESCE(t.holder_user_id, o.buyer_user_id)))
        INTO v_old
        FROM old_rows t LEFT JOIN public.orders o ON o.id = t.order_id AND t.holder_user_id IS NULL;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT jsonb_agg(jsonb_build_object('id', t.id, 'ev', t.event_id, 'ord', t.order_id,
                                          'who', COALESCE(t.holder_user_id, o.buyer_user_id)))
        INTO v_new
        FROM new_rows t LEFT JOIN public.orders o ON o.id = t.order_id AND t.holder_user_id IS NULL;
    END IF;
    PERFORM public.orders_broadcast_emit(public.orders_broadcast_messages('ticket', v_old, v_new));
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.orders_broadcast', 'off', true);
    RAISE WARNING 'orders_broadcast_tickets: broadcast skipped for the rest of this transaction (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

-- ── passes (event_rsvps): the RSVP's own person ──
CREATE OR REPLACE FUNCTION public.orders_broadcast_passes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '50ms'
AS $$
DECLARE
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF current_setting('mingla.orders_broadcast', true) = 'off' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN PERFORM 1 FROM old_rows LIMIT 1; ELSE PERFORM 1 FROM new_rows LIMIT 1; END IF;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public.orders_broadcast_enabled() THEN
      RETURN NULL;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT jsonb_agg(jsonb_build_object('id', r.id, 'ev', r.event_id, 'who', r.user_id)) INTO v_old FROM old_rows r;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT jsonb_agg(jsonb_build_object('id', r.id, 'ev', r.event_id, 'who', r.user_id)) INTO v_new FROM new_rows r;
    END IF;
    PERFORM public.orders_broadcast_emit(public.orders_broadcast_messages('pass', v_old, v_new));
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('mingla.orders_broadcast', 'off', true);
    RAISE WARNING 'orders_broadcast_passes: broadcast skipped for the rest of this transaction (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.orders_broadcast_orders() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.orders_broadcast_tickets() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.orders_broadcast_passes() FROM PUBLIC, anon, authenticated;

-- One trigger per operation (a trigger with transition tables names one event).
DROP TRIGGER IF EXISTS orders_broadcast_orders_ins ON public.orders;
CREATE TRIGGER orders_broadcast_orders_ins AFTER INSERT ON public.orders
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.orders_broadcast_orders();
DROP TRIGGER IF EXISTS orders_broadcast_orders_upd ON public.orders;
CREATE TRIGGER orders_broadcast_orders_upd AFTER UPDATE ON public.orders
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.orders_broadcast_orders();
DROP TRIGGER IF EXISTS orders_broadcast_orders_del ON public.orders;
CREATE TRIGGER orders_broadcast_orders_del AFTER DELETE ON public.orders
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.orders_broadcast_orders();

DROP TRIGGER IF EXISTS orders_broadcast_tickets_ins ON public.tickets;
CREATE TRIGGER orders_broadcast_tickets_ins AFTER INSERT ON public.tickets
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.orders_broadcast_tickets();
DROP TRIGGER IF EXISTS orders_broadcast_tickets_upd ON public.tickets;
CREATE TRIGGER orders_broadcast_tickets_upd AFTER UPDATE ON public.tickets
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.orders_broadcast_tickets();
DROP TRIGGER IF EXISTS orders_broadcast_tickets_del ON public.tickets;
CREATE TRIGGER orders_broadcast_tickets_del AFTER DELETE ON public.tickets
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.orders_broadcast_tickets();

DROP TRIGGER IF EXISTS orders_broadcast_passes_ins ON public.event_rsvps;
CREATE TRIGGER orders_broadcast_passes_ins AFTER INSERT ON public.event_rsvps
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.orders_broadcast_passes();
DROP TRIGGER IF EXISTS orders_broadcast_passes_upd ON public.event_rsvps;
CREATE TRIGGER orders_broadcast_passes_upd AFTER UPDATE ON public.event_rsvps
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.orders_broadcast_passes();
DROP TRIGGER IF EXISTS orders_broadcast_passes_del ON public.event_rsvps;
CREATE TRIGGER orders_broadcast_passes_del AFTER DELETE ON public.event_rsvps
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.orders_broadcast_passes();

INSERT INTO public.feature_flags (flag_key, is_enabled, description)
VALUES ('realtime_broadcast_orders', true,
        'Issue #4943 B13: order, ticket and pass changes are also broadcast on private user:<uid> and event:<id>:host topics and the Explorer and Host apps listen (side by side with postgres_changes). Set false to stop both without an app update.')
ON CONFLICT (flag_key) DO NOTHING;

-- Who may join event:<id>:host: a brand team member who can read the event's orders (the brand
-- half of biz_can_read_order: event not deleted, biz_is_brand_member_for_read on its brand).
CREATE OR REPLACE FUNCTION public.realtime_event_host_topic_can_receive(p_topic text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_topic ~ '^event:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:host$' THEN
      EXISTS (SELECT 1 FROM public.events e
               WHERE e.id = substr(p_topic, 7, 36)::uuid
                 AND e.deleted_at IS NULL
                 AND public.biz_is_brand_member_for_read(e.brand_id, (SELECT auth.uid())))
    ELSE false
  END
$$;

REVOKE ALL ON FUNCTION public.realtime_event_host_topic_can_receive(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.realtime_event_host_topic_can_receive(text) TO authenticated;

-- The Host app asks once which of its (at most 100) events it may hear, then joins only those.
CREATE OR REPLACE FUNCTION public.realtime_event_host_topics_for_caller(p_event_ids uuid[]) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(x.id ORDER BY x.n), '{}'::uuid[])
    FROM unnest(COALESCE(p_event_ids, '{}'::uuid[])) WITH ORDINALITY AS x(id, n)
   WHERE x.n <= 100
     AND x.id IS NOT NULL
     AND public.realtime_event_host_topic_can_receive('event:' || x.id::text || ':host')
$$;

REVOKE ALL ON FUNCTION public.realtime_event_host_topics_for_caller(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.realtime_event_host_topics_for_caller(uuid[]) TO authenticated;

DO $b13o$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'realtime' AND table_name = 'messages') THEN
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'realtime.messages'::regclass) THEN
      EXECUTE 'ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY';
    END IF;
    EXECUTE 'DROP POLICY IF EXISTS "event_host_topic_team_can_receive" ON realtime.messages';
    -- SELECT only: there is no INSERT policy for event:<id>:host (server-written topic).
    EXECUTE $policy$
      CREATE POLICY "event_host_topic_team_can_receive"
        ON realtime.messages
        FOR SELECT
        TO authenticated
        USING (
          extension = 'broadcast'
          AND left(topic, 6) = 'event:'
          AND public.realtime_event_host_topic_can_receive(topic)
        )
    $policy$;
    BEGIN
      EXECUTE $comment$
        COMMENT ON POLICY "event_host_topic_team_can_receive" ON realtime.messages IS
          'Issue #4943 B13: only a brand team member who can read the event''s orders may receive event:<id>:host. No INSERT policy: only the server writes it.'
      $comment$;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'Skipping COMMENT ON POLICY for the event host topic: % (%)', SQLERRM, SQLSTATE;
    END;
  ELSE
    RAISE NOTICE 'Skipping the event-host-topic realtime.messages policy: realtime.messages is not present (CI/baseline env)';
  END IF;
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL
     AND md5(pg_get_functiondef(to_regprocedure('realtime.send(jsonb,text,text,boolean)'))) <> 'f8a348d03258ab91cfe163840e9f3d2f' THEN
    RAISE WARNING 'issue_4943_b13_orders: realtime.send differs from the copy in orders_broadcast_emit; re-check its shape';
  END IF;
END
$b13o$;

COMMIT;
