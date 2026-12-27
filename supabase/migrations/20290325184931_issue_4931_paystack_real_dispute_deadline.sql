-- issue #4931: when Paystack says when a dispute must be answered, that is the deadline.
--
-- Until now the first deadline kept for a dispute stayed for good, and that is usually our own guess of
-- 16 hours. One line changes in each of the three places that keep it: the main and the instalment part of
-- record_paystack_dispute_outcome, and the function it falls back to. The rule is one function,
-- private.paystack_dispute_deadline_v1:
--   * A message with a deadline sets it, earlier or later.
--   * A message without one changes nothing. The first message without one still gets the 16 hours.
--   * A message that is a repeat, or that Paystack wrote before the one we have (its own updated_at), does
--     not bring an older deadline back. When a message does not say when it was written, the last one counts.
--   * A settled dispute's deadline, and the one of the message that settles it, are left alone.
-- Amounts, holds, debts, statuses, payouts, results, owners and grants are as they were.
-- Undo: put coalesce(public.paystack_disputes.response_due_by, excluded.response_due_by) back in the three
-- places, then drop the function.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- It cannot raise an error: it compares the messages' own times as text, and only when both are written the
-- way Paystack writes them.
CREATE FUNCTION private.paystack_dispute_deadline_v1(
  p_kept timestamptz, p_first_seen timestamptz, p_settled boolean, p_kept_message jsonb,
  p_said timestamptz, p_message jsonb, p_guess timestamptz
) RETURNS timestamptz LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN p_kept IS NULL THEN COALESCE(p_said, p_guess)
    WHEN p_said IS NULL OR p_settled THEN p_kept
    WHEN p_kept = p_first_seen + interval '16 hours' THEN p_said  -- our guess
    WHEN p_message = p_kept_message THEN p_kept
    WHEN p_message->>'updated_at' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$'
     AND p_kept_message->>'updated_at' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$'
     AND (p_message->>'updated_at') COLLATE "C" < (p_kept_message->>'updated_at') COLLATE "C" THEN p_kept
    ELSE p_said END
$$;
REVOKE ALL ON FUNCTION private.paystack_dispute_deadline_v1(timestamptz, timestamptz, boolean, jsonb, timestamptz, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

-- Changes one piece of text in a function, and only when it is there exactly once.
CREATE FUNCTION pg_temp.issue_4931_edit(p_fn regprocedure, p_old text, p_new text) RETURNS void LANGUAGE plpgsql AS $edit$
DECLARE v_def text := pg_get_functiondef(p_fn);
BEGIN
  IF length(v_def) - length(replace(v_def, p_old, '')) <> length(p_old) THEN
    RAISE EXCEPTION 'issue_4931: % is not the version this change was written for', p_fn;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END $edit$;

-- instalments
SELECT pg_temp.issue_4931_edit('public.record_paystack_dispute_outcome(text,text,text,text,text,integer,text,text,timestamptz,jsonb,timestamptz)', $old$
        response_due_by = coalesce(
          public.paystack_disputes.response_due_by, excluded.response_due_by
        ),
$old$, $new$
        response_due_by = private.paystack_dispute_deadline_v1(
          public.paystack_disputes.response_due_by, public.paystack_disputes.created_at,
          public.paystack_disputes.is_resolved OR excluded.is_resolved, public.paystack_disputes.raw_event,
          p_due_at, excluded.raw_event, excluded.response_due_by
        ),
$new$);
-- payments with a payout waiting
SELECT pg_temp.issue_4931_edit('public.record_paystack_dispute_outcome(text,text,text,text,text,integer,text,text,timestamptz,jsonb,timestamptz)', $old$
    response_due_by = coalesce(
      public.paystack_disputes.response_due_by, excluded.response_due_by
    ),
$old$, $new$
    response_due_by = private.paystack_dispute_deadline_v1(
      public.paystack_disputes.response_due_by, public.paystack_disputes.created_at,
      public.paystack_disputes.is_resolved OR excluded.is_resolved, public.paystack_disputes.raw_event,
      p_due_at, excluded.raw_event, excluded.response_due_by
    ),
$new$);
-- every other payment
SELECT pg_temp.issue_4931_edit('public.record_paystack_dispute_outcome_pre_3645_append_only_fix(text,text,text,text,text,integer,text,text,timestamptz,jsonb,timestamptz)', $old$
    response_due_by = coalesce(
      public.paystack_disputes.response_due_by, excluded.response_due_by
    ),
$old$, $new$
    response_due_by = private.paystack_dispute_deadline_v1(
      public.paystack_disputes.response_due_by, public.paystack_disputes.created_at,
      public.paystack_disputes.is_resolved OR excluded.is_resolved, public.paystack_disputes.raw_event,
      p_due_at, excluded.raw_event, excluded.response_due_by
    ),
$new$);
DROP FUNCTION pg_temp.issue_4931_edit(regprocedure, text, text);

COMMIT;
