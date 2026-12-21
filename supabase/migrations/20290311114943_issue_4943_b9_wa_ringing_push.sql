-- Issue #4943 step B, slice B9: the Admin WhatsApp ringing bar is pushed, not polled.
--
-- Before: every open Admin tab called whatsapp_ringing_for_me() every 3 s (calls on) or 60 s
-- (calls off), hidden tabs included: about 2,265 calls a day.
-- Now: a change to public.whatsapp_ringing sends one PRIVATE Realtime broadcast on the fixed
-- topic 'wa-ringing'. The browser re-reads through whatsapp_ringing_for_me() when it hears one,
-- so that function stays the only authority on who sees which call (the owner first, everyone
-- else after 10 s, declined_by, the 90 s expiry, calls_live and the person's whatsapp_calls_on).
--
-- What is added or replaced (all idempotent):
--   * public.whatsapp_ringing_for_me() (replaced: same signature, grants and every visibility rule,
--     copied from 20290114154847_issue_4847_m9_whatsapp.sql). When calls are on it also returns
--     server_now (the database clock) and next_check_at: the earliest moment a live call I may not
--     see yet becomes visible to me (started_at + 10 s for a ringing call owned by someone else that
--     I have not declined, still inside 90 s), or null. It names no detail of that call. The
--     browser schedules its next read at next_check_at - server_now from the moment the answer
--     arrives, so its own clock is never trusted, and a ring it missed (a socket rejoin) is still
--     caught.
--   * public.whatsapp_ringing_can_listen() -> boolean. True only for a signed-in person who may
--     use Hosts and Creators (the same rule as crm_ctx(): admin_team_can('crm') and an email on
--     the account), while WhatsApp calls are live (ops_settings whatsapp.calls_live) and the
--     person has WhatsApp calls on (outreach_person_settings.whatsapp_calls_on). It never
--     raises: anyone else gets false.
--   * public.whatsapp_ringing_broadcast() trigger function and trigger
--     whatsapp_ringing_broadcast_trg (AFTER INSERT OR UPDATE OF answered_by, ended_at,
--     declined_by). Event kinds: ring (insert), ended (ended_at set), answered (answered_by
--     changed), declined (declined_by changed). An update that changes none of those sends
--     nothing. Payload: {call_id, started_at, kind} only (Realtime adds its own message id). No
--     number, no name, no card.
--     realtime.send is wrapped so a Realtime error is a WARNING and can never fail the
--     WhatsApp webhook's insert or update.
--   * Policy "wa_ringing_calls_on_can_receive" on realtime.messages (FOR SELECT TO
--     authenticated): extension 'broadcast', topic 'wa-ringing', and
--     whatsapp_ringing_can_listen(). anon, calls-off people and people without Hosts and
--     Creators access cannot join the channel. Guarded like 20260724000001 (orch 0931): where
--     realtime.messages does not exist (bare CI Postgres) the policy step is skipped.
--
-- Rollback (comment only; no down file): drop the trigger, the policy, then both functions, and
-- restore whatsapp_ringing_for_me() from 20290114154847 (CREATE OR REPLACE).
--   DROP TRIGGER IF EXISTS whatsapp_ringing_broadcast_trg ON public.whatsapp_ringing;
--   DROP POLICY IF EXISTS "wa_ringing_calls_on_can_receive" ON realtime.messages;
--   DROP FUNCTION IF EXISTS public.whatsapp_ringing_broadcast();
--   DROP FUNCTION IF EXISTS public.whatsapp_ringing_can_listen();
-- The Admin client then falls back to its 5-minute safety read and focus catch-ups only, so roll
-- the client back first.
--
-- Safe to apply while the current Admin client is live: it still polls the same RPC, which is
-- unchanged.
--
-- MINGLA-INVARIANT: I-WA-RINGING-PUSH-CARRIES-NO-PERSONAL-DATA | issue #4943 | the wa-ringing
--   broadcast payload is only call_id, started_at and kind (plus the message id Realtime adds); who
--   sees a call is decided by whatsapp_ringing_for_me() alone, whose next_check_at names no call. Enforced by
--   supabase/migrations/__tests__/issue_4943_b9_wa_ringing_push.implementor.pg17.test.sql.

BEGIN;

-- Copied from 20290114154847_issue_4847_m9_whatsapp.sql; #4943 B9 adds server_now and next_check_at.
CREATE OR REPLACE FUNCTION public.whatsapp_ringing_for_me() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_on boolean; v_live boolean;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT COALESCE((s.value->>'calls_live')::boolean, false) INTO v_live FROM public.ops_settings s WHERE s.key = 'whatsapp';
  SELECT COALESCE(p.whatsapp_calls_on, false) INTO v_on FROM public.outreach_person_settings p WHERE p.email = v.actor_email;
  IF NOT COALESCE(v_live, false) OR NOT COALESCE(v_on, false) THEN
    RETURN jsonb_build_object('on', false, 'items', '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object('on', true, 'server_now', now(),
    'next_check_at', (
      SELECT min(g.started_at + interval '10 seconds')
        FROM public.whatsapp_ringing g
       WHERE g.ended_at IS NULL AND g.answered_by IS NULL AND NOT (v.actor_email = ANY (g.declined_by))
         AND g.started_at > now() - interval '90 seconds'
         AND g.owner_email IS NOT NULL AND g.owner_email <> v.actor_email
         AND g.started_at > now() - interval '10 seconds'),
    'items', COALESCE((
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('call_id', g.call_id, 'thread_id', g.thread_id, 'number', g.wa_e164,
             'name', (SELECT r.name FROM public.crm_records r WHERE r.id = g.record_id), 'record_id', g.record_id,
             'started_at', g.started_at, 'mine', g.owner_email = v.actor_email)) ORDER BY g.started_at)
      FROM public.whatsapp_ringing g
     WHERE g.ended_at IS NULL AND g.answered_by IS NULL AND NOT (v.actor_email = ANY (g.declined_by))
       AND g.started_at > now() - interval '90 seconds'
       AND (g.owner_email = v.actor_email OR g.owner_email IS NULL OR g.started_at <= now() - interval '10 seconds')), '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_ringing_for_me() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_ringing_for_me() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.whatsapp_ringing_can_listen() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_email text; v_live boolean; v_on boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.admin_team_can('crm'), false) THEN
    RETURN false;
  END IF;
  SELECT lower(btrim(u.email)) INTO v_email FROM auth.users u WHERE u.id = auth.uid();
  IF v_email IS NULL OR v_email = '' THEN
    RETURN false;
  END IF;
  SELECT COALESCE((s.value->>'calls_live')::boolean, false) INTO v_live FROM public.ops_settings s WHERE s.key = 'whatsapp';
  SELECT COALESCE(p.whatsapp_calls_on, false) INTO v_on FROM public.outreach_person_settings p WHERE p.email = v_email;
  RETURN COALESCE(v_live, false) AND COALESCE(v_on, false);
EXCEPTION WHEN OTHERS THEN
  -- A policy check must never error the Realtime join; say no instead.
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_ringing_can_listen() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_ringing_can_listen() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.whatsapp_ringing_broadcast() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_kind text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_kind := 'ring';
  ELSIF NEW.ended_at IS NOT NULL AND OLD.ended_at IS NULL THEN
    v_kind := 'ended';
  ELSIF NEW.answered_by IS DISTINCT FROM OLD.answered_by THEN
    v_kind := 'answered';
  ELSIF NEW.declined_by IS DISTINCT FROM OLD.declined_by THEN
    v_kind := 'declined';
  ELSE
    RETURN NULL;
  END IF;
  BEGIN
    PERFORM realtime.send(
      jsonb_build_object('call_id', NEW.call_id, 'started_at', NEW.started_at, 'kind', v_kind),
      v_kind,
      'wa-ringing',
      true);
  EXCEPTION WHEN OTHERS THEN
    -- Never fail the webhook's write: the client's catch-up and safety reads still find the call.
    RAISE WARNING 'whatsapp_ringing_broadcast: realtime.send failed (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_ringing_broadcast() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS whatsapp_ringing_broadcast_trg ON public.whatsapp_ringing;
CREATE TRIGGER whatsapp_ringing_broadcast_trg
  AFTER INSERT OR UPDATE OF answered_by, ended_at, declined_by ON public.whatsapp_ringing
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_ringing_broadcast();

DO $b9$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'realtime' AND table_name = 'messages') THEN
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'realtime.messages'::regclass) THEN
      EXECUTE 'ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY';
    END IF;
    EXECUTE 'DROP POLICY IF EXISTS "wa_ringing_calls_on_can_receive" ON realtime.messages';
    EXECUTE $policy$
      CREATE POLICY "wa_ringing_calls_on_can_receive"
        ON realtime.messages
        FOR SELECT
        TO authenticated
        USING (
          extension = 'broadcast'
          AND topic = 'wa-ringing'
          AND public.whatsapp_ringing_can_listen()
        )
    $policy$;
    BEGIN
      EXECUTE $comment$
        COMMENT ON POLICY "wa_ringing_calls_on_can_receive" ON realtime.messages IS
          'Issue #4943 B9: only people with Hosts and Creators access and WhatsApp calls on (while calls are live) '
          'may receive the private wa-ringing broadcast. The payload is call_id, started_at and kind only.'
      $comment$;
    EXCEPTION WHEN insufficient_privilege THEN
      -- The comment is documentation only; never abort the migration over it.
      RAISE NOTICE 'Skipping COMMENT ON POLICY wa_ringing_calls_on_can_receive: % (%)', SQLERRM, SQLSTATE;
    END;
  ELSE
    RAISE NOTICE 'Skipping the wa-ringing realtime.messages policy: realtime.messages is not present (CI/baseline env)';
  END IF;
END
$b9$;

COMMIT;
