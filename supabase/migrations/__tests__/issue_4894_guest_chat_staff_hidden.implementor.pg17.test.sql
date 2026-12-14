-- MINGLA-INVARIANT: I-4894-GUEST-CHAT-STAFF-HIDDEN | issue #4894 | In a brand Guest chat, Mingla staff (issue_4894_is_hidden_staff, which reuses issue_4579_is_mingla_team_member) stay members but are never returned, counted, readable by hosts or guests through conversation_participants, or named as a post author; every chat name comes from issue_4894_chat_display_name, which never returns an email address, the email's first part or the username.
--
-- #4894 (20290119004894_issue_4894_guest_chat_staff_hidden.sql): PostgreSQL 17 proof after the
-- full replay, run as supabase_admin. Everything rolls back.
--
-- Fixture: brand Becky with its owner, 2 automatic Mingla admins (s1, s2), 1 real invited team
-- member (tm) and 3 guests (g1..g3, all "show me as going").
--
-- T-1 host side: the member list is 2 team + 3 guests, total 5, no staff; the Guest chat list
--     member_count is 5.
-- T-2 guest side: the same 2 team + 3 guests and total 5; no staff.
-- T-3 roster RLS: a guest reads its own row and the 2 real team rows only (no staff row, so no
--     staff mention candidate on Explorer); the host reads the 5 non-staff rows; a staff member
--     reads all 7 (support). Staff stay participants and stay brand team.
-- T-4 names: an email display name, a display name equal to the username, and one equal to the
--     email's first part in another case all fall back ("A teammate" / "Guest"); first + last
--     name is used when the display name is refused; no "@" anywhere in either side's list.
-- T-5 post authors: a staff post returns no id, no name and the flag ("As {brand}" only); a
--     teammate's post is named by the builder; the owner's by their name.
-- T-6 the host-only brand team chat is unchanged: its member list still has the 2 staff rows.
-- T-8 share recipients (#1719): a Guest chat is never offered as a share target with a
--     participant_count that includes staff, and no staff id or email appears there.
-- T-7 catalog: the helpers are not callable by clients; every changed reader calls
--     issue_4894_is_hidden_staff.
--
-- FAILS-ON-REVERT: dropping the issue_4894_is_hidden_staff filter from the member list, the
-- list-my-chats count or the roster RLS fails T-1/T-2/T-3; returning the staff author fails T-5;
-- building names from the raw display name fails T-4.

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
    RAISE EXCEPTION 'issue #4894 FAIL: %', p_label;
  END IF;
  RAISE NOTICE 'PASS  %', p_label;
END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.u(p_tag text)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $fn$ SELECT md5('i4894:' || p_tag)::uuid $fn$;

-- Run a query returning one jsonb value as the given user (authenticated, RLS on).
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

CREATE OR REPLACE FUNCTION pg_temp.chat()
RETURNS uuid LANGUAGE sql AS $fn$
  SELECT c.id FROM public.conversations c
   WHERE c.brand_id = pg_temp.u('brand') AND c.linked_entity_type = 'brand_guests'
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.ids(p jsonb)
RETURNS uuid[] LANGUAGE sql AS $fn$
  SELECT COALESCE(array_agg((e->>'userId')::uuid ORDER BY e->>'userId'), ARRAY[]::uuid[])
    FROM jsonb_array_elements(p->'members') e
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.name_of(p jsonb, p_tag text)
RETURNS text LANGUAGE sql AS $fn$
  SELECT e->>'displayName' FROM jsonb_array_elements(p->'members') e WHERE e->>'userId' = pg_temp.u(p_tag)::text
$fn$;

-- ═══ Fixture ═══════════════════════════════════════════════════════════════════
DO $fx$
DECLARE t text; v_event uuid := pg_temp.u('event'); v_i integer := 0;
BEGIN
  FOREACH t IN ARRAY ARRAY['owner','s1','s2','tm','g1','g2','g3'] LOOP
    v_i := v_i + 1;
    INSERT INTO auth.users(id, email) VALUES (pg_temp.u(t), 'i4894-' || t || '@example.test');
    INSERT INTO public.creator_accounts(id, email) VALUES (pg_temp.u(t), 'i4894-' || t || '@example.test');
    INSERT INTO public.profiles(id, email, username, display_name, first_name, last_name)
      VALUES (pg_temp.u(t), 'i4894-' || t || '@example.test', 'i4894_' || t || '_handle',
              CASE t WHEN 'owner' THEN 'Becky'
                     WHEN 's1' THEN 'Kunle'
                     WHEN 's2' THEN 'i4894-s2@example.test'      -- staff whose name is an email
                     WHEN 'tm' THEN 'i4894-tm@example.test'      -- teammate whose name is an email
                     WHEN 'g1' THEN 'Gina'
                     WHEN 'g2' THEN 'I4894_G2_HANDLE'            -- equal to the username, other case
                     WHEN 'g3' THEN 'I4894-G3'                   -- equal to the email's first part
              END,
              CASE t WHEN 'g3' THEN 'Gabe' END,
              CASE t WHEN 'g3' THEN 'Smith' END);
    INSERT INTO public.verified_phone_identities(user_id, phone_e164) VALUES (pg_temp.u(t), '+1555489400' || v_i);
  END LOOP;

  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.admin_users(id, email, role, status) VALUES
    (pg_temp.u('au1'), 'i4894-s1@example.test', 'admin', 'active'),
    (pg_temp.u('au2'), 'i4894-s2@example.test', 'admin', 'active');
  PERFORM set_config('session_replication_role', 'origin', true);

  INSERT INTO public.brands(id, account_id, name, slug, payment_provider)
    VALUES (pg_temp.u('brand'), pg_temp.u('owner'), 'Becky', 'i4894-becky', 'stripe');
  PERFORM public.issue_4579_grant_admin(pg_temp.u('au1'));
  PERFORM public.issue_4579_grant_admin(pg_temp.u('au2'));
  INSERT INTO public.brand_team_members(brand_id, user_id, role, invited_at, accepted_at)
    VALUES (pg_temp.u('brand'), pg_temp.u('tm'), 'event_manager', now(), now());

  INSERT INTO public.events(id, brand_id, title, slug, event_type, status, visibility, timezone, is_multi_date, is_recurring)
    VALUES (v_event, pg_temp.u('brand'), 'Becky night', 'i4894-night', 'event', 'draft', 'draft', 'UTC', false, false);
  FOREACH t IN ARRAY ARRAY['g1','g2','g3'] LOOP
    INSERT INTO public.orders(event_id, buyer_user_id, buyer_email, buyer_phone_e164, payment_status, payment_method,
                              total_cents, source, show_me_as_going)
      VALUES (v_event, pg_temp.u(t), NULL,
              (SELECT phone_e164 FROM public.verified_phone_identities WHERE user_id = pg_temp.u(t)),
              'paid', 'free', 0, 'online_checkout', true);
    PERFORM public.issue_4459_sync_brand_guest(pg_temp.u('brand'), pg_temp.u(t));
  END LOOP;

  PERFORM pg_temp.ok(
    (SELECT count(*) FROM public.conversation_participants WHERE conversation_id = pg_temp.chat()) = 7,
    'F the Guest chat holds 7 members: owner, 2 staff, 1 teammate, 3 guests');
  PERFORM pg_temp.ok(public.issue_4894_is_hidden_staff(pg_temp.u('brand'), pg_temp.u('s1'))
    AND public.issue_4894_is_hidden_staff(pg_temp.u('brand'), pg_temp.u('s2'))
    AND NOT public.issue_4894_is_hidden_staff(pg_temp.u('brand'), pg_temp.u('owner'))
    AND NOT public.issue_4894_is_hidden_staff(pg_temp.u('brand'), pg_temp.u('tm'))
    AND NOT public.issue_4894_is_hidden_staff(pg_temp.u('brand'), pg_temp.u('g1')),
    'F the owner predicate marks the 2 automatic admins only');
END;
$fx$;

-- ═══ T-1 host side ═════════════════════════════════════════════════════════════
DO $t1$
DECLARE v jsonb; v_list jsonb;
BEGIN
  v := pg_temp.json_as(pg_temp.u('owner'), format('SELECT public.issue_4459_list_brand_guest_members(%L)', pg_temp.chat()));
  PERFORM pg_temp.ok((v->>'total')::integer = 5, format('T-1 host total is 5 (got %s)', v->>'total'));
  PERFORM pg_temp.ok(jsonb_array_length(v->'members') = 5, 'T-1 host sees 5 rows');
  PERFORM pg_temp.ok((SELECT count(*) FROM jsonb_array_elements(v->'members') e WHERE (e->>'isTeam')::boolean) = 2
    AND (SELECT count(*) FROM jsonb_array_elements(v->'members') e WHERE NOT (e->>'isTeam')::boolean) = 3,
    'T-1 host sees 2 team + 3 guests');
  PERFORM pg_temp.ok(NOT (pg_temp.ids(v) && ARRAY[pg_temp.u('s1'), pg_temp.u('s2')]),
    'T-1 no staff row on the host side');

  v_list := pg_temp.json_as(pg_temp.u('owner'),
    'SELECT jsonb_agg(to_jsonb(r)) FROM public.issue_4459_list_my_brand_guest_chats() r');
  PERFORM pg_temp.ok((SELECT (e->>'member_count')::integer FROM jsonb_array_elements(v_list) e
                       WHERE e->>'brand_id' = pg_temp.u('brand')::text) = 5,
    'T-1 the Guest chat list counts 5 members');
END;
$t1$;

-- ═══ T-2 guest side ════════════════════════════════════════════════════════════
DO $t2$
DECLARE v jsonb;
BEGIN
  v := pg_temp.json_as(pg_temp.u('g1'), format('SELECT public.issue_4459_list_brand_guest_members(%L)', pg_temp.chat()));
  PERFORM pg_temp.ok((v->>'total')::integer = 5, format('T-2 guest total is 5 (got %s)', v->>'total'));
  PERFORM pg_temp.ok((SELECT count(*) FROM jsonb_array_elements(v->'members') e WHERE (e->>'isTeam')::boolean) = 2
    AND (SELECT count(*) FROM jsonb_array_elements(v->'members') e WHERE NOT (e->>'isTeam')::boolean) = 3,
    'T-2 guest sees 2 team + 3 guests');
  PERFORM pg_temp.ok(NOT (pg_temp.ids(v) && ARRAY[pg_temp.u('s1'), pg_temp.u('s2')]),
    'T-2 no staff row on the guest side');
END;
$t2$;

-- ═══ T-3 roster RLS ════════════════════════════════════════════════════════════
DO $t3$
DECLARE v jsonb; v_sql text;
BEGIN
  v_sql := format('SELECT to_jsonb(array_agg(user_id ORDER BY user_id)) FROM public.conversation_participants WHERE conversation_id = %L', pg_temp.chat());
  v := pg_temp.json_as(pg_temp.u('g1'), v_sql);
  PERFORM pg_temp.ok(jsonb_array_length(v) = 3
    AND v ? pg_temp.u('g1')::text AND v ? pg_temp.u('owner')::text AND v ? pg_temp.u('tm')::text,
    'T-3 a guest reads its own row and the 2 real team rows');
  PERFORM pg_temp.ok(NOT (v ? pg_temp.u('s1')::text) AND NOT (v ? pg_temp.u('s2')::text),
    'T-3 a guest cannot read a staff row (no staff mention candidate)');
  PERFORM pg_temp.ok(NOT (pg_temp.json_as(pg_temp.u('g1'),
      format('SELECT to_jsonb(public.issue_4459_rls_roster_row(%L, %L))', pg_temp.chat(), pg_temp.u('s1'))))::text::boolean,
    'T-3 the roster rule refuses a staff row to a guest');

  v := pg_temp.json_as(pg_temp.u('owner'), v_sql);
  PERFORM pg_temp.ok(jsonb_array_length(v) = 5 AND NOT (v ? pg_temp.u('s1')::text) AND NOT (v ? pg_temp.u('s2')::text),
    'T-3 the host reads the 5 non-staff rows, no staff');
  v := pg_temp.json_as(pg_temp.u('tm'), v_sql);
  PERFORM pg_temp.ok(jsonb_array_length(v) = 5, 'T-3 a real teammate reads the 5 non-staff rows');

  v := pg_temp.json_as(pg_temp.u('s1'), v_sql);
  PERFORM pg_temp.ok(jsonb_array_length(v) = 7, 'T-3 staff read all 7 rows (support can moderate)');
  PERFORM pg_temp.ok(public.issue_4459_is_brand_guest_team(pg_temp.chat(), pg_temp.u('s1'))
    AND public.is_conversation_participant(pg_temp.chat(), pg_temp.u('s1')),
    'T-3 staff stay members and stay brand team');
END;
$t3$;

-- ═══ T-4 names ═════════════════════════════════════════════════════════════════
DO $t4$
DECLARE v_host jsonb; v_guest jsonb;
BEGIN
  v_host := pg_temp.json_as(pg_temp.u('owner'), format('SELECT public.issue_4459_list_brand_guest_members(%L)', pg_temp.chat()));
  v_guest := pg_temp.json_as(pg_temp.u('g1'), format('SELECT public.issue_4459_list_brand_guest_members(%L)', pg_temp.chat()));
  PERFORM pg_temp.ok(pg_temp.name_of(v_host, 'owner') = 'Becky', 'T-4 a real name is kept');
  PERFORM pg_temp.ok(pg_temp.name_of(v_host, 'tm') = 'A teammate' AND pg_temp.name_of(v_guest, 'tm') = 'A teammate',
    'T-4 a teammate whose name is an email shows as "A teammate" on both sides');
  PERFORM pg_temp.ok(pg_temp.name_of(v_host, 'g2') = 'Guest', 'T-4 a name equal to the username (other case) shows as "Guest"');
  PERFORM pg_temp.ok(pg_temp.name_of(v_host, 'g3') = 'Gabe Smith',
    'T-4 a name equal to the email first part is refused; first + last name is used');
  PERFORM pg_temp.ok(position('@' IN v_host::text) = 0 AND position('@' IN v_guest::text) = 0
    AND position('_handle' IN lower(v_host::text)) = 0 AND position('_handle' IN lower(v_guest::text)) = 0,
    'T-4 no email and no handle anywhere in either list');

  PERFORM pg_temp.ok(public.issue_4894_chat_display_name(pg_temp.u('s2'), 'Guest') = 'Guest'
    AND public.issue_4894_chat_display_name(pg_temp.u('g1'), 'Guest') = 'Gina'
    AND public.issue_4894_chat_display_name(gen_random_uuid(), 'A teammate') = 'A teammate',
    'T-4 the builder: email refused, real name kept, unknown person falls back');
END;
$t4$;

-- ═══ T-5 post authors ══════════════════════════════════════════════════════════
DO $t5$
DECLARE v jsonb; v_ids uuid[] := ARRAY[pg_temp.u('m_staff'), pg_temp.u('m_tm'), pg_temp.u('m_owner')];
        t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['staff','tm','owner'] LOOP
    INSERT INTO public.messages(id, conversation_id, sender_id, content, message_type, sender_kind,
                                sender_display_name_snapshot, sender_role_snapshot)
      VALUES (pg_temp.u('m_' || t), pg_temp.chat(), NULL, 'post ' || t, 'text', 'brand', 'Becky', 'brand');
    INSERT INTO public.brand_guest_post_authors(message_id, conversation_id, author_id)
      VALUES (pg_temp.u('m_' || t), pg_temp.chat(), pg_temp.u(CASE t WHEN 'staff' THEN 's2' ELSE t END));
  END LOOP;
  v := pg_temp.json_as(pg_temp.u('owner'), format(
    'SELECT jsonb_agg(to_jsonb(r)) FROM public.issue_4579_brand_guest_post_authors(%L, %L::uuid[]) r', pg_temp.chat(), v_ids));
  PERFORM pg_temp.ok((SELECT e->>'author_id' IS NULL AND e->>'author_name' IS NULL AND (e->>'is_mingla_team')::boolean
                        FROM jsonb_array_elements(v) e WHERE e->>'message_id' = pg_temp.u('m_staff')::text),
    'T-5 a staff post has no author id and no name, flag true ("As {brand}" only)');
  PERFORM pg_temp.ok((SELECT e->>'author_name' = 'A teammate' AND NOT (e->>'is_mingla_team')::boolean
                        FROM jsonb_array_elements(v) e WHERE e->>'message_id' = pg_temp.u('m_tm')::text),
    'T-5 a teammate whose name is an email is "A teammate"');
  PERFORM pg_temp.ok((SELECT e->>'author_name' = 'Becky' AND e->>'author_id' = pg_temp.u('owner')::text
                        FROM jsonb_array_elements(v) e WHERE e->>'message_id' = pg_temp.u('m_owner')::text),
    'T-5 the owner post keeps its name and id');
  PERFORM pg_temp.ok(position(pg_temp.u('s2')::text IN v::text) = 0 AND position('@' IN v::text) = 0,
    'T-5 no staff id and no email in the author reader');
END;
$t5$;

-- ═══ T-6 brand team chat unchanged ═════════════════════════════════════════════
DO $t6$
DECLARE v jsonb; v_conv uuid;
BEGIN
  SELECT c.id INTO v_conv FROM public.conversations c
   WHERE c.brand_id = pg_temp.u('brand') AND c.linked_entity_type = 'brand';
  IF v_conv IS NULL THEN
    RAISE NOTICE 'SKIP  T-6 no brand team chat on this replay';
  ELSE
    v := pg_temp.json_as(pg_temp.u('owner'), format(
      'SELECT jsonb_agg(to_jsonb(r)) FROM public.issue_4173_list_brand_group_members(%L) r', v_conv));
    PERFORM pg_temp.ok((SELECT count(*) FROM jsonb_array_elements(v) e
                         WHERE e->>'user_id' IN (pg_temp.u('s1')::text, pg_temp.u('s2')::text)
                           AND (e->>'is_mingla_team')::boolean) = 2,
      'T-6 the host-only brand team chat still lists the 2 staff as Mingla Team');
  END IF;
END;
$t6$;

-- ═══ T-8 share recipients (#1719) ═══════════════════════════════════════════════
-- list_content_share_recipients returns participant_count for group targets. A
-- Guest chat is never a share target (its eligibility list has no brand_guests
-- branch), so no count that includes staff can reach anyone. If a Guest chat is
-- ever offered, its count must leave staff out: 5 here, never 7.
DO $t8$
DECLARE v jsonb; t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['owner','tm','g1','s1'] LOOP
    v := pg_temp.json_as(pg_temp.u(t), 'SELECT COALESCE(jsonb_agg(to_jsonb(r)), ''[]''::jsonb) FROM public.list_content_share_recipients() r');
    PERFORM pg_temp.ok(NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v) e
         WHERE e->>'conversation_id' = pg_temp.chat()::text
           AND COALESCE((e->>'participant_count')::integer, -1) <> 5),
      format('T-8 share recipients for %s: the Guest chat is not offered with a count that includes staff', t));
    PERFORM pg_temp.ok(position(pg_temp.u('s1')::text IN v::text) = 0 AND position(pg_temp.u('s2')::text IN v::text) = 0
      AND position('i4894-s2@' IN v::text) = 0,
      format('T-8 share recipients for %s: no staff id or email', t));
  END LOOP;
END;
$t8$;

-- ═══ T-7 catalog ═══════════════════════════════════════════════════════════════
DO $t7$
DECLARE r record;
BEGIN
  FOR r IN SELECT unnest(ARRAY['public.issue_4894_is_hidden_staff(uuid,uuid)',
                               'public.issue_4894_chat_display_name(uuid,text)']) AS sig LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated', r.sig, 'EXECUTE')
      AND NOT has_function_privilege('anon', r.sig, 'EXECUTE'),
      'T-7 clients cannot call ' || r.sig);
  END LOOP;
  FOR r IN SELECT unnest(ARRAY[
      'public.issue_4459_list_brand_guest_members(uuid)',
      'public.issue_4459_list_my_brand_guest_chats()',
      'public.issue_4459_rls_roster_row(uuid,uuid)',
      'public.issue_4579_brand_guest_post_authors(uuid,uuid[])']) AS sig LOOP
    PERFORM pg_temp.ok((SELECT prosrc LIKE '%issue_4894_is_hidden_staff%' FROM pg_proc WHERE oid = r.sig::regprocedure),
      'T-7 reader applies the #4894 rule: ' || r.sig);
  END LOOP;
  PERFORM pg_temp.ok((SELECT prosrc LIKE '%issue_4579_is_mingla_team_member%'
                        FROM pg_proc WHERE oid = 'public.issue_4894_is_hidden_staff(uuid,uuid)'::regprocedure),
    'T-7 the owner predicate reuses issue_4579_is_mingla_team_member');
END;
$t7$;

ROLLBACK;
