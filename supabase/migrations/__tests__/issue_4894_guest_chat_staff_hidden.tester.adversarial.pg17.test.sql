-- #4894 tester adversarial (PostgreSQL 17, after the full replay, run as supabase_admin).
-- Everything rolls back.
--
-- Angles the implementor suite does not cover:
-- A-1 a Mingla staff member who is ALSO a real guest of the brand (approved RSVP and a paid
--     order) is still hidden: not in either side's member list, not in the total, not a roster
--     row a guest can read; the Host chat-list count leaves them out.
-- A-2 the name builder against hostile values: a display name padded with spaces and in a
--     different case from the email, an email-shaped name in capitals, a one-word handle that
--     differs from the email's first part only by punctuation, a name with a control character,
--     a 61-character name, and NULL everywhere. None may leak; real names survive trimming.
-- A-3 a hidden staff member reading the member list sees no staff either (no special client
--     path), and a person who is not in the chat is refused.
-- A-4 the roster rule holds for a guest who later joins: a new guest never reads a staff row.
--
-- FAILS-ON-REVERT: restoring the 20280805004459 body of issue_4459_list_brand_guest_members
-- fails A-1 (total 6, staff named) and A-2 (raw names); restoring issue_4459_rls_roster_row
-- fails A-1/A-4 (guest reads the staff row).

BEGIN;

DO $realtime_stub$
BEGIN
  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    ALTER TABLE public.collaboration_sessions
      DISABLE TRIGGER tr_collaboration_sessions_broadcast_session_updated;
  END IF;
END $realtime_stub$;

CREATE OR REPLACE FUNCTION pg_temp.ok(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT COALESCE(p_ok, false) THEN
    RAISE EXCEPTION 'issue #4894 adversarial FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.u(p_tag text)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $fn$ SELECT md5('i4894adv:' || p_tag)::uuid $fn$;

CREATE OR REPLACE FUNCTION pg_temp.json_as(p_user uuid, p_sql text)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE p_sql INTO v;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.err_as(p_user uuid, p_sql text)
RETURNS text LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    RETURN SQLSTATE || ':' || SQLERRM;
  END;
  EXECUTE 'RESET ROLE';
  RETURN 'ok';
END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.chat()
RETURNS uuid LANGUAGE sql AS $fn$
  SELECT c.id FROM public.conversations c
   WHERE c.brand_id = pg_temp.u('brand') AND c.linked_entity_type = 'brand_guests'
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.has(p jsonb, p_tag text)
RETURNS boolean LANGUAGE sql AS $fn$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(p->'members') e WHERE e->>'userId' = pg_temp.u(p_tag)::text)
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.name_of(p jsonb, p_tag text)
RETURNS text LANGUAGE sql AS $fn$
  SELECT e->>'displayName' FROM jsonb_array_elements(p->'members') e WHERE e->>'userId' = pg_temp.u(p_tag)::text
$fn$;

-- ═══ Fixture: owner, staff s1 (also a guest), 6 guests with hostile names ══════════
DO $fx$
DECLARE t text; v_event uuid := pg_temp.u('event'); v_i integer := 0; v_rsvp uuid;
BEGIN
  FOREACH t IN ARRAY ARRAY['owner','s1','pad','caps','punct','ctrl','long','nul'] LOOP
    v_i := v_i + 1;
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(t), 'adv-' || t || '.x@example.test');
    INSERT INTO public.creator_accounts(id, email) VALUES (pg_temp.u(t), 'adv-' || t || '.x@example.test');
    INSERT INTO public.profiles(id, email, username, display_name, first_name, last_name)
      VALUES (pg_temp.u(t), 'adv-' || t || '.x@example.test', 'adv_' || t,
              CASE t WHEN 'owner' THEN 'Harmattan Owner'
                     WHEN 's1'    THEN 'Staff Who Rsvps'
                     WHEN 'pad'   THEN '   Ada Real   '                      -- real name, padded
                     WHEN 'caps'  THEN 'ADV-CAPS.X@EXAMPLE.TEST'             -- the email in capitals
                     WHEN 'punct' THEN 'adv_punct_x'                         -- handle by punctuation only
                     WHEN 'ctrl'  THEN 'Bad' || chr(7) || 'Name'             -- control character
                     WHEN 'long'  THEN repeat('L', 61)                        -- over 60 characters
                     WHEN 'nul'   THEN NULL
              END,
              CASE t WHEN 'ctrl' THEN 'Cara' WHEN 'long' THEN 'Lola' END,
              CASE t WHEN 'ctrl' THEN 'Okon' WHEN 'long' THEN 'Ade' END);
    INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (pg_temp.u(t), '+1555489600' || v_i);
  END LOOP;

  INSERT INTO public.brands(id, account_id, name, slug, payment_provider)
    VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'Harmattan Adv', 'i4894-adv-harmattan', 'stripe');
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.admin_users(id, email, role, status) VALUES (pg_temp.u('au1'), 'adv-s1.x@example.test', 'admin', 'active');
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM public.issue_4579_grant_admin(pg_temp.u('au1'));

  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, is_multi_date, is_recurring)
    VALUES (v_event, pg_temp.u('brand'), 'Adv night', 'i4894-adv-night', 'event', 'draft', 'draft', 'UTC', false, false);

  -- The staff member is ALSO a real guest: an approved RSVP and a paid order.
  INSERT INTO public.event_rsvps(id, event_id, user_id, guest_name, rsvp_status, approval_status, show_me_as_going)
    VALUES (pg_temp.u('s1-rsvp'), v_event, pg_temp.u('s1'), 'Staff Who Rsvps', 'going', 'approved', true);
  INSERT INTO public.issue_4459_rsvp_server_approvals(rsvp_id) VALUES (pg_temp.u('s1-rsvp')) ON CONFLICT DO NOTHING;
  INSERT INTO public.orders(event_id, buyer_user_id, buyer_email, buyer_phone_e164, payment_status, payment_method,
                            total_cents, source, show_me_as_going)
    VALUES (v_event, pg_temp.u('s1'), NULL,
            (SELECT phone_e164 FROM public.verified_phone_identities WHERE user_id = pg_temp.u('s1')),
            'paid', 'free', 0, 'online_checkout', true);
  PERFORM public.issue_4459_sync_brand_guest(pg_temp.u('brand'), pg_temp.u('s1'));

  FOREACH t IN ARRAY ARRAY['pad','caps','punct','ctrl','long','nul'] LOOP
    INSERT INTO public.orders(event_id, buyer_user_id, buyer_email, buyer_phone_e164, payment_status, payment_method,
                              total_cents, source, show_me_as_going)
      VALUES (v_event, pg_temp.u(t), NULL,
              (SELECT phone_e164 FROM public.verified_phone_identities WHERE user_id = pg_temp.u(t)),
              'paid', 'free', 0, 'online_checkout', true);
    PERFORM public.issue_4459_sync_brand_guest(pg_temp.u('brand'), pg_temp.u(t));
  END LOOP;

  PERFORM pg_temp.ok(
    (SELECT count(*) FROM public.conversation_participants WHERE conversation_id = pg_temp.chat()
        AND user_id IN (SELECT pg_temp.u(x) FROM unnest(ARRAY['owner','s1','pad','caps','punct','ctrl','long','nul']) x)) = 8,
    'F the Guest chat holds the 8 fixture members (owner, staff-guest, 6 guests)');
  PERFORM pg_temp.ok(public.issue_4459_brand_guest_eligible(pg_temp.u('brand'), pg_temp.u('s1')),
    'F the staff member really is an eligible guest too');
  PERFORM pg_temp.ok(public.issue_4894_is_hidden_staff(pg_temp.u('brand'), pg_temp.u('s1')),
    'F the staff member is hidden staff');
END;
$fx$;

-- ═══ A-1 staff who is also a guest stays hidden ═════════════════════════════════
DO $a1$
DECLARE v jsonb; v_rows jsonb; v_cnt integer;
BEGIN
  v := pg_temp.json_as(pg_temp.u('owner'), format('SELECT public.issue_4459_list_brand_guest_members(%L)', pg_temp.chat()));
  PERFORM pg_temp.ok((v->>'total')::integer = 7, format('A-1 host total is 7, staff-guest left out (got %s)', v->>'total'));
  PERFORM pg_temp.ok(NOT pg_temp.has(v, 's1'), 'A-1 host list has no staff-guest row');
  v := pg_temp.json_as(pg_temp.u('pad'), format('SELECT public.issue_4459_list_brand_guest_members(%L)', pg_temp.chat()));
  PERFORM pg_temp.ok((v->>'total')::integer = 7, format('A-1 guest total is 7 (got %s)', v->>'total'));
  PERFORM pg_temp.ok(NOT pg_temp.has(v, 's1'), 'A-1 guest list has no staff-guest row');
  v_rows := pg_temp.json_as(pg_temp.u('pad'), format(
    'SELECT COALESCE(jsonb_agg(user_id), ''[]''::jsonb) FROM public.conversation_participants WHERE conversation_id = %L AND user_id = %L',
    pg_temp.chat(), pg_temp.u('s1')));
  PERFORM pg_temp.ok(jsonb_array_length(v_rows) = 0, 'A-1 a guest cannot read the staff-guest roster row');
  v_cnt := (pg_temp.json_as(pg_temp.u('owner'),
    'SELECT to_jsonb(member_count) FROM public.issue_4459_list_my_brand_guest_chats() LIMIT 1'))::text::integer;
  PERFORM pg_temp.ok(v_cnt = 7, format('A-1 Host chat-list count is 7 (got %s)', v_cnt));
END;
$a1$;

-- ═══ A-2 hostile names never leak; real names survive ═══════════════════════════
DO $a2$
DECLARE v jsonb; e jsonb;
BEGIN
  v := pg_temp.json_as(pg_temp.u('owner'), format('SELECT public.issue_4459_list_brand_guest_members(%L)', pg_temp.chat()));
  PERFORM pg_temp.ok(pg_temp.name_of(v, 'pad') = 'Ada Real', format('A-2 a padded real name is trimmed, kept (got %s)', pg_temp.name_of(v, 'pad')));
  PERFORM pg_temp.ok(pg_temp.name_of(v, 'caps') = 'Guest', format('A-2 the email in capitals falls back (got %s)', pg_temp.name_of(v, 'caps')));
  PERFORM pg_temp.ok(pg_temp.name_of(v, 'punct') = 'Guest', format('A-2 a punctuation-only handle falls back (got %s)', pg_temp.name_of(v, 'punct')));
  PERFORM pg_temp.ok(pg_temp.name_of(v, 'ctrl') = 'Cara Okon', format('A-2 a control-character name falls back to first+last (got %s)', pg_temp.name_of(v, 'ctrl')));
  PERFORM pg_temp.ok(pg_temp.name_of(v, 'long') = 'Lola Ade', format('A-2 a 61-character name falls back to first+last (got %s)', pg_temp.name_of(v, 'long')));
  PERFORM pg_temp.ok(pg_temp.name_of(v, 'nul') = 'Guest', format('A-2 no name at all falls back (got %s)', pg_temp.name_of(v, 'nul')));
  FOR e IN SELECT x FROM jsonb_array_elements(v->'members') x LOOP
    PERFORM pg_temp.ok(position('@' IN e->>'displayName') = 0 AND (e->>'displayName') !~ '[[:cntrl:]]',
      format('A-2 no @ and no control character in %s', e->>'displayName'));
  END LOOP;
END;
$a2$;

-- ═══ A-3 staff see no staff in the list; outsiders refused ═══════════════════════
DO $a3$
DECLARE v jsonb; v_err text;
BEGIN
  v := pg_temp.json_as(pg_temp.u('s1'), format('SELECT public.issue_4459_list_brand_guest_members(%L)', pg_temp.chat()));
  PERFORM pg_temp.ok(NOT pg_temp.has(v, 's1') AND (v->>'total')::integer = 7,
    'A-3 the staff member''s own list hides staff too (no client special case)');
  INSERT INTO auth.users(id, email) VALUES (pg_temp.u('outsider'), 'adv-outsider@example.test');
  v_err := pg_temp.err_as(pg_temp.u('outsider'), format('SELECT public.issue_4459_list_brand_guest_members(%L)', pg_temp.chat()));
  PERFORM pg_temp.ok(v_err LIKE '42501%', format('A-3 a non-member is refused (got %s)', v_err));
END;
$a3$;

-- ═══ A-4 a guest who joins later never reads a staff row ════════════════════════
DO $a4$
DECLARE v_rows jsonb;
BEGIN
  INSERT INTO auth.users(id, email) VALUES (pg_temp.u('late'), 'adv-late@example.test');
  INSERT INTO public.profiles(id, email, username, display_name) VALUES (pg_temp.u('late'), 'adv-late@example.test', 'adv_late', 'Late Guest');
  INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (pg_temp.u('late'), '+15554896099');
  INSERT INTO public.orders(event_id, buyer_user_id, buyer_email, buyer_phone_e164, payment_status, payment_method,
                            total_cents, source, show_me_as_going)
    VALUES (pg_temp.u('event'), pg_temp.u('late'), NULL, '+15554896099', 'paid', 'free', 0, 'online_checkout', true);
  PERFORM public.issue_4459_sync_brand_guest(pg_temp.u('brand'), pg_temp.u('late'));
  v_rows := pg_temp.json_as(pg_temp.u('late'), format(
    'SELECT COALESCE(jsonb_agg(user_id), ''[]''::jsonb) FROM public.conversation_participants WHERE conversation_id = %L',
    pg_temp.chat()));
  PERFORM pg_temp.ok(NOT (v_rows ? pg_temp.u('s1')::text), 'A-4 a late guest reads no staff row');
  PERFORM pg_temp.ok(v_rows ? pg_temp.u('owner')::text AND v_rows ? pg_temp.u('late')::text,
    'A-4 the late guest still reads the owner and themselves');
END;
$a4$;

ROLLBACK;
