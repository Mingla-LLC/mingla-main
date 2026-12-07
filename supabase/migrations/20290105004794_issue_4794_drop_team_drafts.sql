-- #4794 Phase 2: drop team drafts (Seth approved 6 Dec 2026).
--
-- Phase 1 (20290104014794) took every draft screen out of Admin, the four
-- draft tools out of the team-agent connector, and rewrote the nine shared
-- functions so none reads team_drafts. Agents now show a message in chat and
-- log it only after a confirmed send (C-2 in crm_record_log).
--
-- This migration removes what is left:
--   team_draft_save(jsonb,text)          team_draft_update(uuid,jsonb)
--   team_draft_list(jsonb)               team_draft_discard(uuid[])
--   team_draft_restore(uuid)             team_draft_mark_sent(uuid,text)
--   team_draft_unsend(uuid)              team_draft_counts()
--   ops_send_draft_waiting(uuid,jsonb)   no caller in any current body
--   ops_recent_touch_assert(uuid,text,text)
--                                        its only caller was team_draft_save
--   public.team_drafts                   with its 4 indexes, 16 check
--                                        constraints and column defaults. It
--                                        has no policies, triggers, views,
--                                        foreign keys, cron jobs or types of
--                                        its own; its grants go with it.
--
-- Nothing here needs CASCADE: no view, rule, foreign key or BEGIN ATOMIC body
-- depends on these objects (plpgsql and string-bodied sql functions record no
-- dependencies, and no remaining function body names them).
--
-- Guard: the table must hold no waiting draft and nothing written after the
-- private export (2026-12-06 18:45:35 UTC). Otherwise the migration aborts and
-- nothing is dropped. The table is locked first so no row can slip in between
-- the check and the drop. Only SELECT and DROP run here, so safeupdate is not
-- involved.
--
-- Rollback: re-create the table and functions from
-- 20271016003802_issue_3802_wave4_drafts.sql and the newer bodies named on
-- #4794, then restore the rows from the private export.

BEGIN;

LOCK TABLE public.team_drafts IN ACCESS EXCLUSIVE MODE;

DO $guard$
DECLARE
  v_waiting bigint;
  v_late bigint;
BEGIN
  SELECT count(*) FILTER (WHERE d.state = 'waiting'),
         count(*) FILTER (WHERE d.created_at > timestamptz '2026-12-06 18:45:35+00')
    INTO v_waiting, v_late
    FROM public.team_drafts d;
  IF v_waiting > 0 OR v_late > 0 THEN
    RAISE EXCEPTION 'issue_4794_drop_team_drafts: % waiting draft(s) and % draft(s) written after the export; nothing was dropped',
      v_waiting, v_late USING ERRCODE = 'P0001';
  END IF;
END;
$guard$;

DROP FUNCTION public.team_draft_save(jsonb, text);
DROP FUNCTION public.team_draft_update(uuid, jsonb);
DROP FUNCTION public.team_draft_list(jsonb);
DROP FUNCTION public.team_draft_discard(uuid[]);
DROP FUNCTION public.team_draft_restore(uuid);
DROP FUNCTION public.team_draft_mark_sent(uuid, text);
DROP FUNCTION public.team_draft_unsend(uuid);
DROP FUNCTION public.team_draft_counts();
DROP FUNCTION public.ops_send_draft_waiting(uuid, jsonb);
DROP FUNCTION public.ops_recent_touch_assert(uuid, text, text);

DROP TABLE public.team_drafts;

COMMIT;
