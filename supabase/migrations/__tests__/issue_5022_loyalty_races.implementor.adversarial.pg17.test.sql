-- #5022: what loyalty does when two sessions meet, shown with two real sessions.
-- Two sweeps at once take their notes in one order; a message waits for an
-- account being deleted; the switch waits for that account before it moves a
-- date, and tries again when something else was saving.
--
-- FAILS-ON-REVERT: sort loyalty_sweep any other way and S-SWEEP fails; drop
-- FOR KEY SHARE OF u from loyalty_say and S-SAY fails; end the switch's tries at
-- the first and S-AGAIN fails; drop its account lock and S-ACCOUNT fails.
--
-- Real PostgreSQL 17 through dblink. The data has to be committed for the
-- second session to see it, so this suite removes everything it made and puts
-- the switch back: at the end, after a failure too, and at the start if a run
-- before it was cut short. What there is to remove is saved with the data.
\set ON_ERROR_STOP on
\getenv issue5022_dblink_password PGPASSWORD
SET issue_5022.dblink_password TO :'issue5022_dblink_password';
CREATE EXTENSION IF NOT EXISTS dblink;
CREATE FUNCTION pg_temp.clean() RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_all text[]; v_cards uuid[]; v_was jsonb; t record;
BEGIN
  -- Nothing the other sessions were in the middle of may land after this.
  PERFORM dblink_disconnect(c) FROM unnest(dblink_get_connections()) c;
  PERFORM pg_terminate_backend(pid, 10000) FROM pg_stat_activity WHERE application_name = 'loyalty_races' AND datname = current_database();
  IF to_regclass('public.loyalty_races_left') IS NULL THEN RETURN; END IF;
  SELECT was INTO v_was FROM public.loyalty_races_left WHERE was IS NOT NULL;
  v_cards := ARRAY(SELECT c.id FROM public.loyalty_cards c JOIN public.loyalty_races_left k ON k.id = c.brand_id);
  -- Any row that names something this suite made: its people, brands, events and
  -- orders, and what their cards hold.
  v_all := ARRAY(SELECT id::text FROM public.loyalty_races_left WHERE id IS NOT NULL UNION SELECT unnest(v_cards)::text
    UNION SELECT id::text FROM public.loyalty_programs WHERE card_id = ANY (v_cards) UNION SELECT id::text FROM public.loyalty_holders WHERE card_id = ANY (v_cards)
    UNION SELECT b.id::text FROM public.loyalty_balances b JOIN public.loyalty_programs g ON g.id = b.program_id WHERE g.card_id = ANY (v_cards));
  DROP TABLE public.loyalty_races_left;
  SET LOCAL session_replication_role = replica;
  FOR t IN SELECT c.table_name, string_agg(format('%I::text = ANY ($1)', c.column_name), ' OR ') AS hit
           FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
           WHERE c.table_schema = 'public' AND c.udt_name IN ('uuid', 'text') AND x.table_type = 'BASE TABLE' GROUP BY c.table_name LOOP
    EXECUTE format('DELETE FROM public.%I WHERE %s', t.table_name, t.hit) USING v_all;
  END LOOP;
  DELETE FROM auth.users WHERE id::text = ANY (v_all);
  DELETE FROM public.ad_conversions a WHERE a.event_id = ANY (SELECT 'host_signup:' || x FROM unnest(v_all) x);
  -- Any alert this suite was raising when it failed.
  DELETE FROM public.loyalty_alerts WHERE id > (v_was->>'alert')::bigint;
  DELETE FROM public.loyalty_off_times WHERE true; INSERT INTO public.loyalty_off_times SELECT * FROM jsonb_populate_recordset(NULL::public.loyalty_off_times, v_was->'off');
  DELETE FROM public.loyalty_job_runs WHERE true; INSERT INTO public.loyalty_job_runs SELECT * FROM jsonb_populate_recordset(NULL::public.loyalty_job_runs, v_was->'runs');
  UPDATE public.feature_flags SET is_enabled = (v_was->>'on')::boolean WHERE flag_key = 'loyalty_enabled';
  SET LOCAL session_replication_role = origin;
END $f$;
SELECT pg_temp.clean();

BEGIN;
CREATE TABLE public.loyalty_races_left AS SELECT NULL::text AS tag, NULL::uuid AS id, jsonb_build_object(
  'on', (SELECT is_enabled FROM public.feature_flags WHERE flag_key = 'loyalty_enabled'),
  'alert', (SELECT COALESCE(max(id), 0) FROM public.loyalty_alerts),
  'off', (SELECT COALESCE(jsonb_agg(o), '[]') FROM public.loyalty_off_times o),
  'runs', (SELECT COALESCE(jsonb_agg(j), '[]') FROM public.loyalty_job_runs j)) AS was;
REVOKE ALL ON public.loyalty_races_left FROM PUBLIC, anon, authenticated;
\ir issue_5022_loyalty_fixture.sql
DO $made$
DECLARE b text; t record;
BEGIN
  PERFORM pg_temp.person('gia'); PERFORM pg_temp.person('hal'); PERFORM pg_temp.person('ivy');
  FOREACH b IN ARRAY ARRAY['ra', 'rb'] LOOP
    PERFORM pg_temp.brand(b); PERFORM pg_temp.live(b, pg_temp.draft('visits', 3)); PERFORM pg_temp.event(b || 'e', b);
    PERFORM pg_temp.stamps(b, 'ivy', 4, 2);
    PERFORM pg_temp.buy(b || 'o', b || 'e', 'gia', 2);
  END LOOP;
  -- lo and hi: the two brands by their card's id, the order everything takes them in.
  INSERT INTO k SELECT CASE row_number() OVER (ORDER BY c.id) WHEN 1 THEN 'lo' ELSE 'hi' END, c.brand_id FROM public.loyalty_cards c WHERE c.brand_id IN (pg_temp.u('ra'), pg_temp.u('rb'));
  -- Only on the second card, so a switch that went card by card would hold the
  -- first one's rewards by the time it met him.
  PERFORM pg_temp.stamps('hi', 'hal', 4, 2);
  -- What the sweep is for: an undone check-in on the first card, and a new one
  -- on the second, that left no note.
  b := (SELECT tag FROM k WHERE id = pg_temp.u('lo') AND tag IN ('ra', 'rb')); PERFORM pg_temp.come(b || 'o1'); PERFORM pg_temp.work(); PERFORM pg_temp.uncome(b || 'o1');
  b := (SELECT tag FROM k WHERE id = pg_temp.u('hi') AND tag IN ('ra', 'rb')); PERFORM pg_temp.come(b || 'o1');
  DELETE FROM public.loyalty_queue WHERE done_at IS NULL AND brand_id IN (pg_temp.u('ra'), pg_temp.u('rb'));
  DELETE FROM public.loyalty_job_runs WHERE job = 'nightly' AND day = current_date;
  -- The fixture's own changes to the tables are for a suite that rolls back.
  FOR t IN SELECT tgrelid::regclass AS r FROM pg_trigger WHERE tgname = '0_fresh_note' LOOP EXECUTE format('DROP TRIGGER "0_fresh_note" ON %s', t.r); END LOOP;
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    ALTER TABLE public.collaboration_sessions ENABLE TRIGGER tr_collaboration_sessions_broadcast_session_updated;
  END IF;
  INSERT INTO public.loyalty_races_left(tag, id) SELECT tag, id FROM k;
END $made$;
COMMIT;

-- What the second session's call came to: its answer, or its error in full. Read
-- on its own line, so what is looked at next is what that session left.
CREATE FUNCTION pg_temp.answer(p_conn text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  BEGIN
    SELECT r INTO v FROM dblink_get_result(p_conn) t(r text);
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE || ' ' || SQLERRM;
  END;
  PERFORM * FROM dblink_get_result(p_conn) t(r text);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.ends(p_person text) RETURNS timestamptz LANGUAGE sql AS $f$
  SELECT min(r.expires_at) FROM public.loyalty_rewards r JOIN public.loyalty_holders h ON h.id = r.holder_id WHERE h.account_id = pg_temp.u(p_person) AND r.state = 'ready' $f$;

-- A failure here is held until everything is cleaned up, then fails the suite.
\set ON_ERROR_STOP off
DO $race$
DECLARE
  v_conn text := format('application_name=loyalty_races dbname=%L user=%L password=%L host=%L port=%L', current_database(), current_user,
    current_setting('issue_5022.dblink_password'), host(inet_server_addr()), current_setting('port'));
  v_card uuid := (SELECT id FROM public.loyalty_cards WHERE brand_id = pg_temp.u('lo'));
  v_press text := $q$UPDATE public.feature_flags SET is_enabled = true WHERE flag_key = 'loyalty_enabled' RETURNING 'on'$q$;
  v_off text := $q$UPDATE public.feature_flags SET is_enabled = false WHERE flag_key = 'loyalty_enabled'$q$;
  v_since text := $q$UPDATE public.loyalty_off_times SET off_at = now() - interval '3 days' WHERE on_at IS NULL$q$;
  v text; v_ends timestamptz;
BEGIN
  PERFORM dblink_connect('one', v_conn); PERFORM dblink_connect('two', v_conn);

  -- 1. One session sweeps the cards in turn while another sweeps them all.
  PERFORM dblink_exec('one', 'BEGIN');
  SELECT r INTO v FROM dblink('one', format('SELECT public.loyalty_sweep(%L)::text', pg_temp.u('lo'))) t(r text);
  PERFORM pg_temp.eq('S-SWEEP the first card has an undo to find', v, '1');
  PERFORM dblink_send_query('two', 'SELECT public.loyalty_care()::text');
  PERFORM pg_sleep(0.5);
  PERFORM pg_temp.eq('S-SWEEP the other round waits for it', dblink_is_busy('two')::text, '1');
  BEGIN
    SELECT r INTO v FROM dblink('one', format('SELECT public.loyalty_sweep(%L)::text', pg_temp.u('hi'))) t(r text);
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE || ' ' || SQLERRM;
  END;
  PERFORM pg_temp.eq('S-SWEEP the second card is not held by whoever waits for the first', v, '1');
  PERFORM dblink_exec('one', 'COMMIT');
  v := pg_temp.answer('two');
  PERFORM pg_temp.ok('S-SWEEP both finish, and the night''s work is done: ' || v, v::jsonb @> '{"failed": 0, "found": 0}' AND jsonb_typeof(v::jsonb->'nightly') = 'object');
  PERFORM pg_temp.eq('S-SWEEP each note once', (SELECT string_agg(action, ' ' ORDER BY action) FROM public.loyalty_queue WHERE done_at IS NULL AND brand_id IN (pg_temp.u('lo'), pg_temp.u('hi'))), 'earn undo');

  -- 2. A message to somebody whose account is being deleted.
  PERFORM dblink_exec('one', 'BEGIN'); PERFORM dblink_exec('one', format('DELETE FROM auth.users WHERE id = %L', pg_temp.u('gia')));
  PERFORM dblink_send_query('two', format('SELECT public.loyalty_say(%L, %L, ''paused'', ''race'', ''Your card is paused'', ''Paused for now.'', ''One of your loyalty cards is paused.'')::text', pg_temp.u('gia'), v_card));
  PERFORM pg_sleep(0.5);
  PERFORM pg_temp.eq('S-SAY it waits', dblink_is_busy('two')::text, '1');
  PERFORM dblink_exec('one', 'COMMIT');
  v := pg_temp.answer('two');
  PERFORM pg_temp.eq('S-SAY then says nothing, and nothing fails', v || (SELECT count(*) FROM public.loyalty_messages WHERE card_id = v_card AND about = 'race'), '0');

  -- 3. The switch while a card is held: three goes, then the usual words, and
  -- still off. If the card is let go after the first, the next go does it.
  v_ends := pg_temp.ends('ivy');
  PERFORM dblink_exec('two', v_off); PERFORM dblink_exec('two', v_since);
  PERFORM dblink_exec('one', 'BEGIN'); PERFORM * FROM dblink('one', format('SELECT id::text FROM public.loyalty_cards WHERE id = %L FOR UPDATE', v_card)) t(r text);
  PERFORM dblink_send_query('two', v_press);
  v := pg_temp.answer('two');
  PERFORM pg_temp.eq('S-BUSY', v || ' ' || (SELECT is_enabled FROM public.feature_flags WHERE flag_key = 'loyalty_enabled'), 'PT409 Something else was saving. Try again. false');
  PERFORM dblink_send_query('two', v_press);
  PERFORM pg_sleep(3);
  PERFORM dblink_exec('one', 'COMMIT');
  v := pg_temp.answer('two');
  PERFORM pg_temp.eq('S-AGAIN let go after the first go, it is on', v || ' ' || (SELECT is_enabled FROM public.feature_flags WHERE flag_key = 'loyalty_enabled'), 'on true');
  -- Off for three days and a moment, and a last day is never cut short: the day after.
  PERFORM pg_temp.eq('S-AGAIN and the dates moved once', ((pg_temp.ends('ivy') AT TIME ZONE 'UTC')::date - (v_ends AT TIME ZONE 'UTC')::date)::text, '4');

  -- 4. The switch while an account is on its way out: deleting one takes the
  -- account first and its card after. The switch waits before it moves a date.
  v_ends := pg_temp.ends('ivy');
  PERFORM dblink_exec('two', v_off); PERFORM dblink_exec('two', v_since);
  PERFORM dblink_exec('one', 'BEGIN'); PERFORM * FROM dblink('one', format('SELECT id::text FROM auth.users WHERE id = %L FOR UPDATE', pg_temp.u('hal'))) t(r text);
  PERFORM dblink_send_query('two', v_press);
  PERFORM pg_sleep(1);
  PERFORM pg_temp.eq('S-ACCOUNT it waits for the account', dblink_is_busy('two')::text, '1');
  SELECT r INTO v FROM dblink('one', format('SELECT count(*)::text FROM (SELECT 1 FROM public.loyalty_rewards r JOIN public.loyalty_holders h ON h.id = r.holder_id WHERE h.account_id IN (%L, %L) FOR UPDATE OF r, h SKIP LOCKED) z', pg_temp.u('hal'), pg_temp.u('ivy'))) t(r text);
  PERFORM pg_temp.eq('S-ACCOUNT and holds nobody''s card or reward while it waits', v, '3');
  PERFORM dblink_exec('one', format('DELETE FROM auth.users WHERE id = %L', pg_temp.u('hal')));
  PERFORM dblink_exec('one', 'COMMIT');
  v := pg_temp.answer('two');
  PERFORM pg_temp.eq('S-ACCOUNT then it is on', v || ' ' || (SELECT count(*) FROM public.loyalty_holders WHERE account_id = pg_temp.u('hal')), 'on 0');
  PERFORM pg_temp.eq('S-ACCOUNT and everyone else''s dates moved', ((pg_temp.ends('ivy') AT TIME ZONE 'UTC')::date - (v_ends AT TIME ZONE 'UTC')::date)::text, '4');
  PERFORM pg_temp.eq('S-QUIET no alert from any of it', (SELECT string_agg(kind || ' ' || detail, ', ') FROM public.loyalty_alerts WHERE created_at > now() - interval '1 hour'), NULL);

  PERFORM dblink_disconnect('one'); PERFORM dblink_disconnect('two');
END $race$;

\set race_failed :ERROR
\set ON_ERROR_STOP on
SELECT pg_temp.clean();
\if :race_failed
DO $f$ BEGIN RAISE EXCEPTION 'issue #5022 loyalty races: FAILED (the reason is above)'; END $f$;
\endif
\echo 'issue #5022 loyalty races: PASS'
