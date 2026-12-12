-- Issue #4764: after replay, the five Feature Guide entries that describe who
-- can see an event or RSVP use the Host app's words ("Anyone can find it",
-- "Only people with the link", "Guest list only" coming soon, "Approve each
-- guest", "Hide who's going"), never the retired control names, and the
-- migration wrote at most one audit row per entry (idempotent). Reverting
-- 20290116034764 makes a block below raise.

\set ON_ERROR_STOP on
BEGIN;

DO $i4764fg$
DECLARE
  v_keys text[] := ARRAY['events-visibility','checkout-hidden-link',
    'events-private','rsvp-approvals','rsvp-create'];
  v_bad text;
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count FROM public.product_capabilities
   WHERE capability_key = ANY(v_keys);
  IF v_count <> 5 THEN
    RAISE EXCEPTION 'i4764fg: expected 5 entries, found %', v_count;
  END IF;

  -- The retired control names are gone from every field of the five rows.
  SELECT string_agg(capability_key, ', ') INTO v_bad
    FROM public.product_capabilities
   WHERE capability_key = ANY(v_keys)
     AND concat_ws(' ', title, outcome_summary, how_to, limitations, support_wording)
         ~ '(Who can find this|"Public"|"Unlisted"|"Private"|Auto-approve|Approve each RSVP|Keep the guest list private|Private guest list|Require approval to buy|choose Unlisted)';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'i4764fg: retired words remain in %', v_bad;
  END IF;

  -- The new words are where hosts and Ari read them.
  SELECT string_agg(capability_key, ', ') INTO v_bad
    FROM public.product_capabilities
   WHERE (capability_key IN ('events-visibility','rsvp-create')
          AND NOT (how_to LIKE '%"Anyone can find it"%'
                   AND how_to LIKE '%"Only people with the link"%'
                   AND how_to LIKE '%"Guest list only" is coming soon%'
                   AND how_to LIKE '%"Hide who''s going"%'
                   AND how_to LIKE '%"Approve each guest"%'))
      OR (capability_key = 'rsvp-approvals'
          AND how_to NOT LIKE '%switch on "Approve each guest"%')
      OR (capability_key = 'checkout-hidden-link'
          AND how_to NOT LIKE '%"Only people with the link"%')
      OR (capability_key = 'events-private'
          AND (title <> 'Guest list only events (coming soon)'
               OR how_to NOT LIKE '%Guest list only isn''t ready yet%'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'i4764fg: new words missing in %', v_bad;
  END IF;

  -- One audit row per changed entry; a re-run changes nothing.
  SELECT count(*) INTO v_count FROM public.product_truth_audit
   WHERE metadata->>'source' = 'issue_4764_feature_guide_visibility_words';
  IF v_count < 1 OR v_count > 5 THEN
    RAISE EXCEPTION 'i4764fg: expected 1..5 audit rows, found %', v_count;
  END IF;
END;
$i4764fg$;

ROLLBACK;
