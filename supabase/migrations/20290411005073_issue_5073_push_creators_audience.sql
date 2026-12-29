-- #5073: a push can go to creators and Mingla Locals only, in the Explorer app.
--
-- private.push_creators_v1 is the one rule for who that is. The count Admin shows, the schedule and the send
-- all read it, so the number shown is the number sent. Hosts, Explorers and Both are unchanged.
--
-- Every place that read "not explorers" as "hosts too" now names the audiences it means, so a value it
-- does not know reaches nobody.
--
-- Down path: first delete every admin_push_campaigns row with audience 'creators' or change its audience. That
-- includes cancelled pushes and deleted drafts, which keep their row, or the old check is refused. A sent one can
-- become 'explorers'; never change one that is still scheduled, or it goes to every explorer. Then put the
-- audience check back to hosts, explorers and both, and put back private.push_valid_v1 and
-- private.push_test_queue_v1 from 20290325074931, admin_push_schedule_v1 as that file left it,
-- admin_push_sent_v1 from 20290325054931, issue_4383_push_preview from 20280608004383 and
-- issue_4383_fire_push_internal as 20290325044931 left it. Then drop private.push_creators_v1.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.admin_push_campaigns
  DROP CONSTRAINT admin_push_campaigns_audience_check,
  ADD CONSTRAINT admin_push_campaigns_audience_check CHECK (audience IN ('hosts', 'explorers', 'both', 'creators'));

-- Explorers who are creators or active Locals, each once. Creator mode has to be on and the team must not have
-- declined or suspended them. A creator need not have a Host account, but a deleted one leaves them out.
CREATE FUNCTION private.push_creators_v1()
RETURNS TABLE (user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE EXISTS (SELECT 1 FROM public.creator_profiles c
                  WHERE c.creator_account_id = p.id AND c.mode_enabled AND c.verification NOT IN ('declined', 'suspended')
                    AND NOT EXISTS (SELECT 1 FROM public.creator_accounts a WHERE a.id = p.id AND a.deleted_at IS NOT NULL))
      OR EXISTS (SELECT 1 FROM public.locals l WHERE l.user_id = p.id AND l.status = 'active')
$$;
REVOKE ALL ON FUNCTION private.push_creators_v1() FROM PUBLIC, anon, authenticated, service_role;

-- Each function keeps its latest body, settings and access. Only the lines named here change, and the
-- migration stops if one of them is not what it was when this was written.
CREATE FUNCTION pg_temp.issue_5073_edit() RETURNS void LANGUAGE plpgsql AS $edit$
DECLARE
  e record;
  v_def text;
BEGIN
  FOR e IN SELECT v.*, lead(v.sig) OVER (ORDER BY v.step) AS next_sig FROM (VALUES
    (1, 'private.push_valid_v1(public.admin_push_campaigns)',
$was$v.audience NOT IN ('hosts', 'explorers', 'both')$was$,
$new$v.audience NOT IN ('hosts', 'explorers', 'both', 'creators')$new$),
    -- A test of a creators push goes to the Explorer app only, so it never asks for a brand.
    (2, 'private.push_test_queue_v1(public.admin_push_campaigns,uuid)',
$was$IF p.audience <> 'explorers' AND v_host_link IS NULL$was$,
$new$IF p.audience IN ('hosts', 'both') AND v_host_link IS NULL$new$),
    (3, 'private.push_test_queue_v1(public.admin_push_campaigns,uuid)',
$was$v_host_link, p.audience <> 'explorers')$was$,
$new$v_host_link, p.audience IN ('hosts', 'both'))$new$),
    (4, 'private.push_test_queue_v1(public.admin_push_campaigns,uuid)',
$was$p.explorer_target), p.audience <> 'hosts')$was$,
$new$p.explorer_target), p.audience IN ('explorers', 'both', 'creators'))$new$),
    (5, 'public.issue_4383_push_preview()',
$was$'both', v_people);$was$,
$new$'both', v_people,
    'creators', (SELECT count(*)::integer FROM private.push_creators_v1()));$new$),
    (6, 'public.issue_4383_fire_push_internal(uuid)',
$was$(v_push.audience IN ('explorers', 'both') AND v_explorer_link IS NULL)$was$,
$new$(v_push.audience IN ('explorers', 'both', 'creators') AND v_explorer_link IS NULL)$new$),
    (7, 'public.issue_4383_fire_push_internal(uuid)',
$was$    WHERE v_push.audience IN ('explorers', 'both')
$was$,
$new$    WHERE v_push.audience IN ('explorers', 'both')
    UNION
    SELECT c.user_id, 'mingla_updates'::text, v_explorer_link
    FROM private.push_creators_v1() c
    WHERE v_push.audience = 'creators'
$new$),
    (8, 'public.admin_push_schedule_v1(integer,text)',
$was$CASE WHEN p.audience <> 'explorers' THEN (v_size->>'hosts')::integer ELSE 0 END + CASE WHEN p.audience <> 'hosts' THEN (v_size->>'explorers')::integer ELSE 0 END;$was$,
$new$CASE WHEN p.audience IN ('hosts', 'both') THEN (v_size->>'hosts')::integer ELSE 0 END + CASE WHEN p.audience IN ('explorers', 'both') THEN (v_size->>'explorers')::integer ELSE 0 END
      + CASE WHEN p.audience = 'creators' THEN (v_size->>'creators')::integer ELSE 0 END;$new$),
    -- Sent under Explorers lists it too: it went to people in the Explorer app, and its row says which ones.
    (9, 'public.admin_push_sent_v1(timestamp with time zone,uuid,text,text)',
$was$p.audience IN (p_audience, 'both'))$was$,
$new$p.audience IN (p_audience, 'both') OR (p_audience = 'explorers' AND p.audience = 'creators'))$new$)
  ) AS v(step, sig, was, new) ORDER BY v.step LOOP
    v_def := COALESCE(v_def, pg_get_functiondef(e.sig::regprocedure));
    IF length(v_def) - length(replace(v_def, e.was, '')) <> length(e.was) THEN
      RAISE EXCEPTION '#5073: % changed since this was written (step %)', e.sig, e.step;
    END IF;
    v_def := replace(v_def, e.was, e.new);
    -- A function is replaced once, with all its edits in.
    IF e.next_sig IS DISTINCT FROM e.sig THEN
      EXECUTE v_def;
      v_def := NULL;
    END IF;
  END LOOP;
END
$edit$;
SELECT pg_temp.issue_5073_edit();
DROP FUNCTION pg_temp.issue_5073_edit();

COMMIT;
