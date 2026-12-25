-- Issue #5022: the loyalty-card Feature Guide entry says what is true, in the
-- words the screens use, and adding it twice changes nothing.
-- MINGLA-INVARIANT: I-5022-LOYALTY-GUIDE | issue #5022 | the loyalty-card entry never claims loyalty is live, says it is switched off, and names the 30% limit and what does not work yet
\set ON_ERROR_STOP on

-- The migration again, over a row someone has since reworded: nothing moves.
UPDATE public.product_capabilities SET title = title || ' (reworded)' WHERE capability_key = 'loyalty-card';
\ir ../20290402007000_issue_5022_loyalty_feature_guide.sql

BEGIN;
DO $again$
BEGIN
  IF (SELECT count(*) FROM public.product_capabilities WHERE capability_key = 'loyalty-card' AND title LIKE '% (reworded)') <> 1 THEN
    RAISE EXCEPTION 'i5022fg: a second run did not leave the one entry as it was';
  END IF;
  UPDATE public.product_capabilities SET title = replace(title, ' (reworded)', '') WHERE capability_key = 'loyalty-card';
END;
$again$;
COMMIT;

BEGIN;
DO $proof$
DECLARE
  e public.product_capabilities%ROWTYPE;
  v_all text;
  v_bad text;
BEGIN
  SELECT * INTO STRICT e FROM public.product_capabilities WHERE capability_key = 'loyalty-card';
  v_all := concat_ws(E'\n', e.title, e.outcome_summary, e.how_to, e.limitations, e.support_wording);

  -- One entry for loyalty, not a second under another key.
  SELECT string_agg(capability_key, ', ') INTO v_bad FROM public.product_capabilities
   WHERE capability_key <> 'loyalty-card' AND (capability_key ~ 'loyal|stamp' OR title ~* 'loyalty|stamp card');
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'i5022fg: loyalty has a second entry: %', v_bad; END IF;

  -- Planned, with nothing recorded as proof that it is live.
  IF e.claimed_status <> 'planned' OR public.issue_3720_feature_guide_effective_status(e.id) <> 'Planned'
     OR e.last_verified_at IS NOT NULL OR EXISTS (SELECT 1 FROM public.product_capability_evidence WHERE capability_id = e.id) THEN
    RAISE EXCEPTION 'i5022fg: the entry must be planned and carry no proof';
  END IF;
  IF NOT e.required_evidence_kinds @> ARRAY['source', 'test', 'release_record', 'live_check'] THEN
    RAISE EXCEPTION 'i5022fg: proof kinds are missing';
  END IF;
  IF (SELECT count(*) FROM public.product_truth_audit WHERE capability_id = e.id AND action = 'capability_saved'
       AND metadata->>'source' = 'issue_5022_loyalty_feature_guide') <> 1 THEN
    RAISE EXCEPTION 'i5022fg: expected one history line';
  END IF;

  -- Steps someone can follow: numbered in order, with the buttons' own names.
  SELECT string_agg(n::text, ', ') INTO v_bad
    FROM (SELECT (m)[1]::integer AS n, row_number() OVER () AS place FROM regexp_matches(e.how_to, '^(\d+)\. ', 'gn') m) s
   WHERE n <> place;
  IF v_bad IS NOT NULL OR (SELECT count(*) FROM regexp_matches(e.how_to, '^\d+\. ', 'gn')) < 10 THEN
    RAISE EXCEPTION 'i5022fg: the steps are missing or out of order: %', v_bad;
  END IF;
  SELECT string_agg(word, ', ') INTO v_bad FROM unnest(ARRAY[
    'Blast, then Loyalty', '"Add a program"', '"Add a reward"', '"Use this reward"', '"Save"', '"Start it"', '"Edit"',
    '"See what changes"', '"Stop new people"', '"Close this program"', '"Close and tell them"', '"Delete"', '"Loyalty card"',
    '"Given"', '"Can''t give it now"', '"Regulars"', '"Add a visit"', '"Loyalty cards"', '"Use it now"',
    '"Missing a stamp?"', '"I didn''t get it"', '"Change who has loyalty"']) word
   WHERE position(word IN e.how_to) = 0;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'i5022fg: the steps do not name: %', v_bad; END IF;

  -- The limits people must be told.
  SELECT string_agg(word, ', ') INTO v_bad FROM unnest(ARRAY[
    'Switched off Mingla-wide', 'past 30% of sales can''t start, and no change can push it higher',
    'can still drift above 30%', 'Guests keep what they''ve been promised', 'does not work yet',
    'checkout', 'tills and menus', 'venue check-in', 'trips and stays', 'only the brand owner and brand admins']) word
   WHERE position(word IN e.limitations) = 0;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'i5022fg: the limits do not say: %', v_bad; END IF;
  IF e.support_wording NOT LIKE '%aren''t turned on yet%' THEN
    RAISE EXCEPTION 'i5022fg: support is not told it is off';
  END IF;

  -- No claim that it is on, no filler, no links, no names from inside the system.
  IF v_all ~* '(now live|is live|are live|available now|now available|rolling out|coming soon|follow the on-screen|TODO|TBD|lorem)' THEN
    RAISE EXCEPTION 'i5022fg: the entry claims a status or carries filler';
  END IF;
  IF v_all ~* '(https?://|[a-z]+_[a-z]+|\.sql|\.tsx?|supabase|postgres|database|edge function|—)' THEN
    RAISE EXCEPTION 'i5022fg: the entry carries a link, a dash or an inside detail';
  END IF;
END;
$proof$;
ROLLBACK;
