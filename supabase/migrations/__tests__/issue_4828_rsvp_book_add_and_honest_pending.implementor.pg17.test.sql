-- #4828 — a going guest not yet in the Book is "being added" (the Book job has
-- work queued) or waiting on a REAL duplicate review (an open identity conflict),
-- never a guessed review; and an RSVP that becomes going + approved runs the Book
-- job's own step at once. Consent is never widened. Runs on the fully applied
-- chain and rolls back.
--
-- INVARIANT I-4828-PENDING-REVIEW-IS-A-REAL-REVIEW: an event roster row with role
-- 'pending' and every unit of pendingReviewCount has an open
-- brand_person_identity_conflicts row for that RSVP; a guest the Book job is
-- still adding is role 'adding' / addingCount.
-- MINGLA-INVARIANT: I-4828-PENDING-REVIEW-IS-A-REAL-REVIEW | issue #4828 | biz_marketing_event_roster_v1 role 'pending' and biz_marketing_event_audiences_v1 pendingReviewCount mean an open identity conflict for that RSVP; queued Book work is 'adding' / addingCount.
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE IF NOT EXISTS auth.identities(user_id uuid, provider text, identity_data jsonb);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone text;

CREATE TEMP TABLE t4828_fail(id serial, line text) ON COMMIT DROP;
CREATE FUNCTION pg_temp.chk(p_name text, p_ok boolean, p_detail text DEFAULT '') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_ok IS NOT TRUE THEN INSERT INTO t4828_fail(line) VALUES (p_name || ' :: ' || COALESCE(p_detail, '')); END IF;
END; $f$;
CREATE FUNCTION pg_temp.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT ('48280000-0000-4000-8000-' || lpad(p, 12, '0'))::uuid
$f$;
CREATE FUNCTION pg_temp.ev(p text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $f$
  SELECT jsonb_build_array('event:' || pg_temp.u(p)::text)
$f$;
CREATE FUNCTION pg_temp.role_of(p_rows jsonb, p_rsvp text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT x ->> 'role' FROM jsonb_array_elements(p_rows) x WHERE x ->> 'key' = 'rsvp:' || pg_temp.u(p_rsvp)::text
$f$;
CREATE FUNCTION pg_temp.linked_to(p_rsvp text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT l.brand_person_id FROM public.brand_person_source_links l
   WHERE l.source_kind = 'event_rsvp' AND l.source_id = pg_temp.u(p_rsvp) AND l.detached_at IS NULL
$f$;

-- ── Fixtures (triggers off: the rows below are pinned exactly) ──────────────
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id, email)
SELECT pg_temp.u(x), 't4828-' || x || '@example.test' FROM unnest(ARRAY['01', '07', '09']) x;
INSERT INTO public.creator_accounts(id, email) VALUES (pg_temp.u('01'), 't4828-01@example.test');
INSERT INTO public.brands(id, account_id, name, slug, default_currency, created_at, updated_at) VALUES
  (pg_temp.u('b1'), pg_temp.u('01'), 'Harmattan Test', 'issue-4828-one', 'USD', now(), now());
INSERT INTO public.events(id, brand_id, created_by, title, slug, event_type, status, visibility, timezone, theme) VALUES
  (pg_temp.u('e1'), pg_temp.u('b1'), pg_temp.u('01'), 'Members Table', 't4828-r', 'rsvp', 'scheduled', 'hidden', 'UTC', '{}'::jsonb),
  (pg_temp.u('e2'), pg_temp.u('b1'), pg_temp.u('01'), 'Supper Club', 't4828-s', 'rsvp', 'scheduled', 'public', 'UTC', '{}'::jsonb);
INSERT INTO public.brand_team_members(brand_id, user_id, role, accepted_at) VALUES
  (pg_temp.u('b1'), pg_temp.u('07'), 'event_manager', now());

-- Book people already in the Book: Ada (returning guest), Bo (whose email a
-- differently named guest will reuse: a real duplicate).
INSERT INTO public.brand_people(id, brand_id, display_name, record_status) VALUES
  (pg_temp.u('a01'), pg_temp.u('b1'), 'Ada Guest', 'active'),
  (pg_temp.u('a06'), pg_temp.u('b1'), 'Bo Real', 'active');
INSERT INTO public.brand_person_names(brand_person_id, display_name, normalized_name, name_kind) VALUES
  (pg_temp.u('a01'), 'Ada Guest', 'ada guest', 'primary'),
  (pg_temp.u('a06'), 'Bo Real', 'bo real', 'primary');
INSERT INTO public.brand_person_contact_methods(brand_id, brand_person_id, channel, normalized_value, provenance_scope, is_exportable, is_primary, record_state, marketing_consent_state) VALUES
  (pg_temp.u('b1'), pg_temp.u('a01'), 'email', 'g01@example.test', 'brand_owned', true, true, 'active', 'unknown'),
  (pg_temp.u('b1'), pg_temp.u('a06'), 'email', 'g06@example.test', 'brand_owned', true, true, 'active', 'unknown');

-- Unlinked going guests on e1, one per state:
--   r11 the Book job has a pending outbox row          -> adding
--   r12 an open identity conflict (and a done row)    -> review
--   r13 neither (the job finished; e.g. a dead row)   -> outside
--   r14 a retryable row due in 4 hours                 -> outside (not "a few minutes")
INSERT INTO public.event_rsvps(id, event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status) VALUES
  (pg_temp.u('ee11'), pg_temp.u('e1'), 'Adding Guest', 'g11@example.test', '+2348031248211', 'going', 'approved'),
  (pg_temp.u('ee12'), pg_temp.u('e1'), 'Review Guest', 'g12@example.test', '+2348031248212', 'going', 'approved'),
  (pg_temp.u('ee13'), pg_temp.u('e1'), 'Outside Guest', 'g13@example.test', '+2348031248213', 'going', 'approved'),
  (pg_temp.u('ee14'), pg_temp.u('e1'), 'Backoff Guest', 'g14@example.test', '+2348031248214', 'going', 'approved');
INSERT INTO public.brand_person_ingest_outbox(source_kind, source_id, operation, revision_key, status, next_attempt_at, attempt_count) VALUES
  ('event_rsvp', pg_temp.u('ee11'), 'upsert', 't4828-11', 'pending', now(), 0),
  ('event_rsvp', pg_temp.u('ee12'), 'upsert', 't4828-12', 'done', now(), 1),
  ('event_rsvp', pg_temp.u('ee13'), 'upsert', 't4828-13', 'done', now(), 1),
  ('event_rsvp', pg_temp.u('ee14'), 'upsert', 't4828-14', 'retryable', now() + interval '4 hours', 5);
INSERT INTO public.brand_person_identity_conflicts(brand_id, source_kind, source_id, candidate_person_ids, reason) VALUES
  (pg_temp.u('b1'), 'event_rsvp', pg_temp.u('ee12'), ARRAY[pg_temp.u('a06')], 'different_nonempty_names');

-- Opt-outs for the adversarial leg: g21 brand email unsubscribe, g22 global
-- unsubscribe on every channel, g23's phone STOPped.
INSERT INTO public.marketing_unsubscribes(contact_email, channel, scope, brand_id, reason) VALUES
  ('g21@example.test', 'email', 'brand', pg_temp.u('b1'), 't'),
  ('g22@example.test', 'all', 'global', NULL, 't');
INSERT INTO public.channel_suppressions(user_id, contact, channel, scope, reason)
VALUES (NULL, '+2348031248233', 'sms', 'all', 'stop_keyword');

SET LOCAL session_replication_role = origin;
UPDATE public.feature_flags SET is_enabled = true
WHERE flag_key IN ('contact_import_v1', 'brand_book_blast_v1', 'manual_contact_groups_v1');
SELECT set_config('request.jwt.claim.sub', pg_temp.u('01')::text, true);

-- ── State: adding vs real review vs outside ─────────────────────────────────
DO $t$
DECLARE b uuid := pg_temp.u('b1'); r jsonb; d jsonb; rows jsonb;
BEGIN
  PERFORM pg_temp.chk('S1 a queued Book job is adding',
    public.issue_4828_rsvp_book_state(b, pg_temp.u('ee11')) = 'adding', '');
  PERFORM pg_temp.chk('S1 an open conflict is a real review',
    public.issue_4828_rsvp_book_state(b, pg_temp.u('ee12')) = 'review', '');
  PERFORM pg_temp.chk('S1 nothing queued and no conflict is outside',
    public.issue_4828_rsvp_book_state(b, pg_temp.u('ee13')) = 'outside', '');
  PERFORM pg_temp.chk('S1 a retry hours away is not "a few minutes"',
    public.issue_4828_rsvp_book_state(b, pg_temp.u('ee14')) = 'outside', '');

  d := public.biz_marketing_event_audiences_v1(pg_temp.u('01'), b);
  SELECT x INTO r FROM jsonb_array_elements(d) x WHERE x ->> 'eventId' = pg_temp.u('e1')::text;
  PERFORM pg_temp.chk('S2 pendingReviewCount counts only the real review',
    (r ->> 'pendingReviewCount')::integer = 1, COALESCE(r::text, d::text));
  PERFORM pg_temp.chk('S2 addingCount counts the guest being added',
    (r ->> 'addingCount')::integer = 1, COALESCE(r::text, ''));

  PERFORM set_config('request.jwt.claim.sub', pg_temp.u('07')::text, true);
  rows := public.biz_marketing_event_roster_v1(pg_temp.u('07'), b, pg_temp.u('e1')) -> 'rows';
  PERFORM pg_temp.chk('S3 roster: adding, pending (real review), outside',
    pg_temp.role_of(rows, 'ee11') = 'adding' AND pg_temp.role_of(rows, 'ee12') = 'pending'
    AND pg_temp.role_of(rows, 'ee13') = 'outside' AND pg_temp.role_of(rows, 'ee14') = 'outside', rows::text);
  PERFORM pg_temp.chk('S3 no unlinked guest is ever marketing OK',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rows) x
                 WHERE x ->> 'role' IN ('adding', 'pending', 'outside')
                   AND ((x ->> 'emailOk')::boolean OR (x ->> 'smsOk')::boolean)), rows::text);
  PERFORM pg_temp.chk('I-4828-PENDING-REVIEW-IS-A-REAL-REVIEW: every pending row has an open conflict',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rows) x
                 WHERE x ->> 'role' = 'pending'
                   AND NOT EXISTS (SELECT 1 FROM public.brand_person_identity_conflicts c
                                    WHERE c.status = 'open' AND c.source_kind = 'event_rsvp'
                                      AND 'rsvp:' || c.source_id::text = x ->> 'key')), rows::text);
  PERFORM set_config('request.jwt.claim.sub', pg_temp.u('01')::text, true);

  -- A conflict for another brand's RSVP id never counts here, and once this
  -- brand's review is gone the guest stops being "pending".
  DELETE FROM public.brand_person_identity_conflicts
   WHERE source_kind = 'event_rsvp' AND source_id = pg_temp.u('ee12');
  PERFORM pg_temp.chk('S4 no open review means no review',
    public.issue_4828_rsvp_book_state(b, pg_temp.u('ee12')) = 'outside', '');
  INSERT INTO public.brand_person_identity_conflicts(brand_id, source_kind, source_id, candidate_person_ids, reason)
  VALUES (b, 'event_rsvp', pg_temp.u('ee12'), ARRAY[pg_temp.u('a06')], 'different_nonempty_names');
END $t$;

-- ── Instant add on approval reuses the job's dedupe ─────────────────────────
DO $t$
DECLARE b uuid := pg_temp.u('b1'); n integer; claimed integer;
BEGIN
  -- A returning guest RSVPs; the host must approve.
  INSERT INTO public.event_rsvps(id, event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status)
  VALUES (pg_temp.u('ee01'), pg_temp.u('e2'), 'Ada Guest', 'g01@example.test', '+2348031248201', 'going', 'pending');
  PERFORM pg_temp.chk('A1 an RSVP waiting for approval is not added yet',
    pg_temp.linked_to('ee01') IS NULL, '');
  PERFORM pg_temp.chk('A1 the enqueue trigger queued Book work',
    EXISTS (SELECT 1 FROM public.brand_person_ingest_outbox
             WHERE source_kind = 'event_rsvp' AND source_id = pg_temp.u('ee01') AND status = 'pending'), '');

  UPDATE public.event_rsvps SET approval_status = 'approved' WHERE id = pg_temp.u('ee01');
  PERFORM pg_temp.chk('A2 approval adds the guest to their existing Book entry at once (no duplicate)',
    pg_temp.linked_to('ee01') = pg_temp.u('a01'), COALESCE(pg_temp.linked_to('ee01')::text, 'no link'));
  SELECT count(*) INTO n FROM public.brand_people WHERE brand_id = b AND display_name = 'Ada Guest';
  PERFORM pg_temp.chk('A2 no second Ada is created', n = 1, n::text);
  PERFORM pg_temp.chk('A2 every outbox row for the RSVP is done once, as the worker leaves them',
    NOT EXISTS (SELECT 1 FROM public.brand_person_ingest_outbox
                 WHERE source_kind = 'event_rsvp' AND source_id = pg_temp.u('ee01')
                   AND (status <> 'done' OR attempt_count <> 1 OR processed_at IS NULL)), '');
  SELECT count(*) INTO claimed FROM public.brand_person_ingest_outbox
   WHERE source_kind = 'event_rsvp' AND source_id = pg_temp.u('ee01')
     AND status IN ('pending', 'retryable', 'processing');
  PERFORM pg_temp.chk('A2 the 5-minute job has nothing left to do for this guest', claimed = 0, claimed::text);
  PERFORM pg_temp.chk('A2 the guest is counted, not pending',
    public.issue_4828_rsvp_book_state(b, pg_temp.u('ee01')) = 'outside'
    AND EXISTS (SELECT 1 FROM public.issue_4273_combined_identities(b, pg_temp.ev('e2')) i
                 WHERE i.brand_person_id = pg_temp.u('a01')), '');

  -- An auto-approved RSVP is added at RSVP time.
  INSERT INTO public.event_rsvps(id, event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status)
  VALUES (pg_temp.u('ee05'), pg_temp.u('e2'), 'New Guest', 'g05@example.test', '+2348031248205', 'going', 'approved');
  PERFORM pg_temp.chk('A3 an auto-approved RSVP is in the Book straight away',
    pg_temp.linked_to('ee05') IS NOT NULL
    AND (SELECT display_name FROM public.brand_people WHERE id = pg_temp.linked_to('ee05')) = 'New Guest', '');

  -- A different name on a Book email: the same conflict the job opens.
  INSERT INTO public.event_rsvps(id, event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status)
  VALUES (pg_temp.u('ee06'), pg_temp.u('e2'), 'Totally Different', 'g06@example.test', '+2348031248206', 'going', 'approved');
  PERFORM pg_temp.chk('A4 a name clash opens the job''s duplicate review, never a guessed link',
    pg_temp.linked_to('ee06') IS NULL
    AND EXISTS (SELECT 1 FROM public.brand_person_identity_conflicts c
                 WHERE c.source_kind = 'event_rsvp' AND c.source_id = pg_temp.u('ee06') AND c.status = 'open'
                   AND c.reason = 'different_nonempty_names' AND c.candidate_person_ids = ARRAY[pg_temp.u('a06')]), '');
  PERFORM pg_temp.chk('A4 and the guest is a real review',
    public.issue_4828_rsvp_book_state(b, pg_temp.u('ee06')) = 'review', '');
  -- Re-running the job's step for the same RSVP is the same answer (idempotent).
  PERFORM pg_temp.chk('A4 the job re-run gives the same conflict',
    public.biz_resolve_brand_person_source_derived('event_rsvp', pg_temp.u('ee06')) ->> 'linkOutcome' = 'conflict', '');
  SELECT count(*) INTO n FROM public.brand_person_identity_conflicts
   WHERE source_kind = 'event_rsvp' AND source_id = pg_temp.u('ee06');
  PERFORM pg_temp.chk('A4 still exactly one conflict row', n = 1, n::text);

  -- Status changes that are not "became going + approved" do nothing.
  PERFORM pg_temp.chk('A5 nothing queued returns nothing_queued',
    public.issue_4828_add_rsvp_to_book_now(pg_temp.u('ee05')) = 'nothing_queued', '');
END $t$;

-- ── The job owns a guest it is processing right now ─────────────────────────
DO $t$
DECLARE v text;
BEGIN
  UPDATE public.brand_person_ingest_outbox SET status = 'processing', locked_at = now()
   WHERE source_kind = 'event_rsvp' AND source_id = pg_temp.u('ee11');
  v := public.issue_4828_add_rsvp_to_book_now(pg_temp.u('ee11'));
  PERFORM pg_temp.chk('J1 a guest the job holds is left to the job', v = 'in_flight', v);
  PERFORM pg_temp.chk('J1 and stays adding', public.issue_4828_rsvp_book_state(pg_temp.u('b1'), pg_temp.u('ee11')) = 'adding', '');
  PERFORM pg_temp.chk('J1 nothing was linked', pg_temp.linked_to('ee11') IS NULL, '');
END $t$;

-- ── A failed instant add never fails the RSVP and leaves the job its work ───
CREATE FUNCTION pg_temp.t4828_boom() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.source_id = ('48280000-0000-4000-8000-' || lpad('ee07', 12, '0'))::uuid THEN
    RAISE EXCEPTION 't4828_forced_resolver_failure';
  END IF;
  RETURN NEW;
END; $f$;
CREATE TRIGGER t4828_boom BEFORE INSERT ON public.brand_person_source_links
  FOR EACH ROW EXECUTE FUNCTION pg_temp.t4828_boom();
DO $t$
BEGIN
  INSERT INTO public.event_rsvps(id, event_id, guest_name, guest_email, guest_phone, rsvp_status, approval_status)
  VALUES (pg_temp.u('ee07'), pg_temp.u('e2'), 'Unlucky Guest', 'g07@example.test', '+2348031248207', 'going', 'approved');
  PERFORM pg_temp.chk('F1 the RSVP is saved even though the instant add failed',
    EXISTS (SELECT 1 FROM public.event_rsvps WHERE id = pg_temp.u('ee07')), '');
  PERFORM pg_temp.chk('F1 nothing half-written: no link, no new person',
    pg_temp.linked_to('ee07') IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.brand_people WHERE brand_id = pg_temp.u('b1') AND display_name = 'Unlucky Guest'), '');
  PERFORM pg_temp.chk('F1 the outbox row is still queued for the job, untouched',
    EXISTS (SELECT 1 FROM public.brand_person_ingest_outbox
             WHERE source_kind = 'event_rsvp' AND source_id = pg_temp.u('ee07')
               AND status = 'pending' AND attempt_count = 0 AND locked_at IS NULL), '');
  PERFORM pg_temp.chk('F1 so the host sees the guest being added',
    public.issue_4828_rsvp_book_state(pg_temp.u('b1'), pg_temp.u('ee07')) = 'adding', '');
END $t$;
DROP TRIGGER t4828_boom ON public.brand_person_source_links;
DO $t$
DECLARE c integer;
BEGIN
  -- The backstop: the job claims and resolves it later, as before.
  SELECT count(*) INTO c FROM public.biz_claim_brand_person_ingest(100) o
   WHERE o.source_kind = 'event_rsvp' AND o.source_id = pg_temp.u('ee07');
  PERFORM pg_temp.chk('F2 the 5-minute job still claims the deferred guest', c = 1, c::text);
  PERFORM pg_temp.chk('F2 and links them',
    public.biz_resolve_brand_person_source_derived('event_rsvp', pg_temp.u('ee07')) ->> 'linkOutcome' = 'linked', '');
END $t$;

-- ── Adversarial: an opted-out guest never becomes reachable ─────────────────
DO $t$
DECLARE b uuid := pg_temp.u('b1'); o uuid := pg_temp.u('01'); em_before integer; em integer; sm integer; d text; rows jsonb;
BEGIN
  em_before := public.biz_marketing_combined_audience_reach_v1(o, b, pg_temp.ev('e2'), 'email');
  INSERT INTO public.event_rsvps(id, event_id, guest_name, guest_email, guest_phone, guest_phone_country_iso, rsvp_status, approval_status) VALUES
    (pg_temp.u('ee21'), pg_temp.u('e2'), 'Unsub Brand', 'g21@example.test', '+2348031248221', 'NG', 'going', 'approved'),
    (pg_temp.u('ee22'), pg_temp.u('e2'), 'Unsub Global', 'g22@example.test', '+2348031248222', 'NG', 'going', 'approved'),
    (pg_temp.u('ee23'), pg_temp.u('e2'), 'Stop Phone', 'g23@example.test', '+2348031248233', 'NG', 'going', 'approved');
  PERFORM pg_temp.chk('C1 the instant add put all three in the Book',
    pg_temp.linked_to('ee21') IS NOT NULL AND pg_temp.linked_to('ee22') IS NOT NULL AND pg_temp.linked_to('ee23') IS NOT NULL, '');
  em := public.biz_marketing_combined_audience_reach_v1(o, b, pg_temp.ev('e2'), 'email');
  sm := public.biz_marketing_combined_audience_reach_v1(o, b, pg_temp.ev('e2'), 'sms');
  SELECT string_agg(x.normalized_contact || '=' || x.allowed, ',' ORDER BY x.normalized_contact) INTO d
    FROM public.issue_4273_decided_people(o, b, pg_temp.ev('e2'), 'email') x;
  -- Of the three, only Stop Phone's email is not opted out: email reach grows by
  -- exactly that one, never by the unsubscribed two.
  PERFORM pg_temp.chk('C2 email reach grows only by the guest whose email is not opted out', em = em_before + 1, em_before || ' -> ' || em || ' ' || COALESCE(d, ''));
  PERFORM pg_temp.chk('C2 the brand and global unsubscribes are decided not allowed',
    d LIKE '%g21@example.test=false%' AND d LIKE '%g22@example.test=false%', COALESCE(d, ''));
  PERFORM pg_temp.chk('C2 the STOPped phone is not SMS reachable',
    NOT EXISTS (SELECT 1 FROM public.issue_4273_decided_people(o, b, pg_temp.ev('e2'), 'sms') x
                 WHERE x.normalized_contact = '+2348031248233' AND x.allowed), sm::text);
  PERFORM pg_temp.chk('C3 the instant add graded no marketing consent for an RSVP',
    NOT EXISTS (SELECT 1 FROM public.brand_person_contact_methods c
                 WHERE c.brand_person_id IN (pg_temp.linked_to('ee21'), pg_temp.linked_to('ee22'), pg_temp.linked_to('ee23'))
                   AND c.marketing_consent_state = 'granted'), '');
  PERFORM set_config('request.jwt.claim.sub', pg_temp.u('07')::text, true);
  rows := public.biz_marketing_event_roster_v1(pg_temp.u('07'), b, pg_temp.u('e2')) -> 'rows';
  PERFORM pg_temp.chk('C4 the roster never shows an opted-out guest as marketing OK',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rows) x
                 WHERE x ->> 'name' IN ('Unsub Brand', 'Unsub Global') AND (x ->> 'emailOk')::boolean)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rows) x
                     WHERE x ->> 'name' = 'Stop Phone' AND (x ->> 'smsOk')::boolean), rows::text);
  PERFORM set_config('request.jwt.claim.sub', o::text, true);
END $t$;

-- ── Grants ──────────────────────────────────────────────────────────────────
DO $t$
BEGIN
  PERFORM pg_temp.chk('G1 the state helper is not callable by clients',
    NOT has_function_privilege('authenticated', 'public.issue_4828_rsvp_book_state(uuid, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_4828_rsvp_book_state(uuid, uuid)', 'EXECUTE'), '');
  PERFORM pg_temp.chk('G1 the instant add is not callable by clients',
    NOT has_function_privilege('authenticated', 'public.issue_4828_add_rsvp_to_book_now(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_4828_add_rsvp_to_book_now(uuid)', 'EXECUTE'), '');
  PERFORM pg_temp.chk('G1 the roster and discovery stay signed-in only',
    has_function_privilege('authenticated', 'public.biz_marketing_event_roster_v1(uuid, uuid, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.biz_marketing_event_roster_v1(uuid, uuid, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.biz_marketing_event_audiences_v1(uuid, uuid)', 'EXECUTE'), '');
END $t$;

DO $t$
DECLARE v text;
BEGIN
  SELECT string_agg(line, E'\n' ORDER BY id) INTO v FROM t4828_fail;
  IF v IS NOT NULL THEN RAISE EXCEPTION E'#4828 failures:\n%', v; END IF;
  RAISE NOTICE '#4828 all checks passed';
END $t$;

ROLLBACK;
