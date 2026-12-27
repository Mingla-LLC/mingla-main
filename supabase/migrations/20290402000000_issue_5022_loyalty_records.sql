-- Issue #5022: loyalty cards, step 2. Part 1: the records and the switch.
--
-- Everything here is off for every brand: the flag is seeded off and no brand
-- has a 'loyalty' row in program_brand_rollouts. Phones never touch these
-- tables. They are reached only through the loyalty_* calls in the next files.
--
-- Read-only probe before apply (must be true, then 0):
--   SELECT to_regclass('public.loyalty_cards') IS NULL;
--   SELECT count(*) FROM public.program_brand_rollouts
--    WHERE program NOT IN ('discounts','referrals','creator_gigs');
--
-- I-5022-LOYALTY-CLOSED (declared in earning test): every loyalty_* table has RLS on, no policies, and no privilege for anon or authenticated
-- I-5022-LOYALTY-OFF-BY-DEFAULT (declared in earning test): loyalty_on(brand) is false unless the loyalty_enabled flag is on AND the brand has a loyalty rollout row in pilot or ga
-- I-5022-LOYALTY-APPEND-ONLY (declared in earning test): loyalty_entries, loyalty_reward_events and published loyalty_program_versions cannot be edited, and entries leave only after they are counted in an opening total or with the guest's own card
-- I-5022-LOYALTY-COUNTED-ONCE (declared in rules test): a ticket or RSVP counts once on a program, ever: an account deletion leaves its id (never the person) in loyalty_counted, and a head start marks every night it stood for
-- I-5022-LOYALTY-NO-DELETE-WITH-HOLDERS (declared in programs test): a loyalty program or card that anyone holds cannot be deleted, by any caller

BEGIN;

-- ── The switch ──────────────────────────────────────────────────────────────
ALTER TABLE public.program_brand_rollouts
  DROP CONSTRAINT IF EXISTS program_brand_rollouts_program_check;
ALTER TABLE public.program_brand_rollouts
  ADD CONSTRAINT program_brand_rollouts_program_check
  CHECK (program IN ('discounts','referrals','creator_gigs','loyalty'));

INSERT INTO public.feature_flags(flag_key, is_enabled, description)
VALUES ('loyalty_enabled', false,
  'Loyalty cards (#5022). Off hides loyalty everywhere. A brand also needs its own loyalty row in program_brand_rollouts.')
ON CONFLICT (flag_key) DO NOTHING;

-- ── Tables ──────────────────────────────────────────────────────────────────
-- brand_id has no foreign key on purpose: the card outlives the brand row.
CREATE TABLE public.loyalty_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id uuid NOT NULL UNIQUE,
  brand_name text NOT NULL,
  currency text NOT NULL REFERENCES public.supported_brand_currencies(code),
  look jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(look) = 'object'),
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  clock_stopped_since timestamptz NULL,
  host_left_at timestamptz NULL,
  -- Refusals before this were looked at by Mingla and no longer count.
  refusals_from timestamptz NULL,
  -- The host asked for the head start. The 15-minute job gives it, in batches.
  head_start_asked_at timestamptz NULL,
  head_start_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  head_start_people integer NOT NULL DEFAULT 0 CHECK (head_start_people >= 0),
  head_start_given integer NOT NULL DEFAULT 0 CHECK (head_start_given >= 0),
  head_start_done_at timestamptz NULL,
  total_people bigint NOT NULL DEFAULT 0 CHECK (total_people >= 0),
  total_visits bigint NOT NULL DEFAULT 0 CHECK (total_visits >= 0),
  total_points_given bigint NOT NULL DEFAULT 0,
  total_rewards_given bigint NOT NULL DEFAULT 0 CHECK (total_rewards_given >= 0),
  total_worth_given_minor bigint NOT NULL DEFAULT 0 CHECK (total_worth_given_minor >= 0),
  total_people_erased bigint NOT NULL DEFAULT 0 CHECK (total_people_erased >= 0)
);

-- What the totals above have moved by since last night. A check-in or a given
-- reward adds a row here and never touches the card's own row, so nothing at
-- the door waits for a host's save. loyalty_fold_totals adds them up at night.
CREATE TABLE public.loyalty_tallies (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id uuid NOT NULL REFERENCES public.loyalty_cards(id) ON DELETE CASCADE,
  people integer NOT NULL DEFAULT 0,
  visits integer NOT NULL DEFAULT 0,
  points bigint NOT NULL DEFAULT 0,
  rewards integer NOT NULL DEFAULT 0,
  worth_minor bigint NOT NULL DEFAULT 0,
  erased integer NOT NULL DEFAULT 0
);
CREATE INDEX loyalty_tallies_card_idx ON public.loyalty_tallies(card_id);

CREATE TABLE public.loyalty_programs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id uuid NOT NULL REFERENCES public.loyalty_cards(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('visits','points','items','welcome','double_days')),
  stage text NOT NULL DEFAULT 'draft' CHECK (stage IN ('draft','live','stopped','closing','closed')),
  currency text NOT NULL REFERENCES public.supported_brand_currencies(code),
  step_minor bigint NOT NULL CHECK (step_minor > 0),
  live_version_id uuid NULL,
  started_at timestamptz NULL,
  new_people_until timestamptz NULL,
  stopped_by text NULL CHECK (stopped_by IN ('host','refusals','mingla')),
  -- The host had already stopped new people when Mingla did.
  host_stopped boolean NOT NULL DEFAULT false,
  closing_at timestamptz NULL,
  closing_from text NULL CHECK (closing_from IN ('live','stopped')),
  last_earn_at timestamptz NULL,
  last_use_at timestamptz NULL,
  halfway_checked_at timestamptz NULL,
  lock_version integer NOT NULL DEFAULT 1 CHECK (lock_version > 0),
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (stage = 'draft' OR started_at IS NOT NULL),
  CHECK (stage NOT IN ('closing','closed') OR (last_earn_at IS NOT NULL AND last_use_at IS NOT NULL AND closing_at IS NOT NULL)),
  CHECK (last_use_at IS NULL OR last_use_at >= last_earn_at)
);
CREATE UNIQUE INDEX loyalty_programs_one_per_kind ON public.loyalty_programs(card_id, kind)
  WHERE stage <> 'closed' AND kind IN ('visits','points');

CREATE TABLE public.loyalty_program_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  program_id uuid NOT NULL REFERENCES public.loyalty_programs(id) ON DELETE CASCADE,
  number integer NOT NULL CHECK (number > 0),
  status text NOT NULL CHECK (status IN ('draft','live','waiting','past','replaced')),
  -- {"all":true} or {"all":false,"eventIds":[],"ticketTypeIds":[]}
  counts jsonb NOT NULL CHECK (jsonb_typeof(counts) = 'object'),
  visits_needed integer NULL CHECK (visits_needed BETWEEN 3 AND 12),
  -- [{key,kind,title,worthMinor,price,checkId,swapTitle}]
  rewards jsonb NOT NULL CHECK (jsonb_typeof(rewards) = 'array' AND jsonb_array_length(rewards) BETWEEN 1 AND 24),
  reward_days integer NOT NULL CHECK (reward_days BETWEEN 60 AND 365),
  blackout_days date[] NOT NULL DEFAULT '{}',
  giveback_bps integer NOT NULL CHECK (giveback_bps BETWEEN 0 AND 3000),
  usual_spend_minor bigint NOT NULL CHECK (usual_spend_minor >= 0),
  made_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  starts_at timestamptz NULL,
  UNIQUE (program_id, number),
  CHECK (status = 'draft' OR starts_at IS NOT NULL)
);
CREATE UNIQUE INDEX loyalty_versions_one_live ON public.loyalty_program_versions(program_id) WHERE status = 'live';
CREATE UNIQUE INDEX loyalty_versions_one_waiting ON public.loyalty_program_versions(program_id) WHERE status = 'waiting';
CREATE UNIQUE INDEX loyalty_versions_one_draft ON public.loyalty_program_versions(program_id) WHERE status = 'draft';
ALTER TABLE public.loyalty_programs ADD CONSTRAINT loyalty_programs_live_version_fkey
  FOREIGN KEY (live_version_id) REFERENCES public.loyalty_program_versions(id)
  ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE public.loyalty_holders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id uuid NOT NULL REFERENCES public.loyalty_cards(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  first_visit_on date NULL,
  last_visit_on date NULL,
  head_start_on date NULL,
  -- Days a stopped clock added to the 12 months before a quiet card lapses.
  quiet_extra_days integer NOT NULL DEFAULT 0 CHECK (quiet_extra_days >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (card_id, account_id)
);
CREATE INDEX loyalty_holders_account_idx ON public.loyalty_holders(account_id);
CREATE INDEX loyalty_holders_people_idx ON public.loyalty_holders(card_id, last_visit_on DESC NULLS LAST, id);

CREATE TABLE public.loyalty_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  holder_id uuid NOT NULL REFERENCES public.loyalty_holders(id) ON DELETE CASCADE,
  program_id uuid NOT NULL REFERENCES public.loyalty_programs(id) ON DELETE RESTRICT,
  -- The deal this guest was promised for the round they are on (visits).
  promise jsonb NOT NULL CHECK (jsonb_typeof(promise) = 'object'),
  -- Check-ins that were undone can take a guest back to an earlier round. The
  -- deals of the rounds they had already begun wait here, nearest first, so
  -- filling that round again puts them where they were. The last one is the
  -- round they were on, and a save adds its better parts to that one.
  ahead jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(ahead) = 'array'),
  round integer NOT NULL DEFAULT 1 CHECK (round > 0),
  amount bigint NOT NULL DEFAULT 0,
  spend_left_minor bigint NOT NULL DEFAULT 0 CHECK (spend_left_minor >= 0),
  -- What the clean-up folded away: the whole amount, and the part earned.
  opening_amount bigint NOT NULL DEFAULT 0,
  opening_earned bigint NOT NULL DEFAULT 0,
  folded_through bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (holder_id, program_id)
);
CREATE INDEX loyalty_balances_program_idx ON public.loyalty_balances(program_id, holder_id);

CREATE TABLE public.loyalty_visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  holder_id uuid NOT NULL REFERENCES public.loyalty_holders(id) ON DELETE CASCADE,
  program_id uuid NOT NULL REFERENCES public.loyalty_programs(id) ON DELETE RESTRICT,
  host_day date NOT NULL,
  stamp_on boolean NOT NULL DEFAULT false,
  -- The most points this day can earn, from the prices when its money came in.
  cap_points bigint NULL CHECK (cap_points > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (holder_id, program_id, host_day)
);

CREATE TABLE public.loyalty_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id uuid NOT NULL REFERENCES public.loyalty_visits(id) ON DELETE CASCADE,
  program_id uuid NOT NULL REFERENCES public.loyalty_programs(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('ticket','rsvp','rsvp_guest','hand','head_start')),
  subject_id uuid NOT NULL,
  event_id uuid NULL,
  checked_in_at timestamptz NOT NULL,
  by_hand boolean NOT NULL DEFAULT false,
  by_user uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  reason text NULL,
  removed_at timestamptz NULL,
  stands boolean NOT NULL DEFAULT true,
  -- paid is what has been turned into points; kept is what is left of it after refunds.
  paid_minor bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  kept_minor bigint NOT NULL DEFAULT 0 CHECK (kept_minor >= 0),
  earned bigint NOT NULL DEFAULT 0 CHECK (earned >= 0),
  taken_back bigint NOT NULL DEFAULT 0,
  free_visit boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- A ticket counts once, ever, on each program.
  UNIQUE (program_id, kind, subject_id),
  CONSTRAINT loyalty_sources_never_over_taken CHECK (taken_back BETWEEN 0 AND earned)
);
CREATE INDEX loyalty_sources_visit_idx ON public.loyalty_sources(visit_id);
CREATE INDEX loyalty_sources_subject_idx ON public.loyalty_sources(kind, subject_id);

-- Tickets and RSVPs that have already counted on a program and whose card has
-- gone with its owner's account. No person and no date, only "this one is
-- spent", so the same night never counts again on a new account.
CREATE TABLE public.loyalty_counted (
  program_id uuid NOT NULL REFERENCES public.loyalty_programs(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('ticket','rsvp','rsvp_guest')),
  subject_id uuid NOT NULL,
  PRIMARY KEY (program_id, kind, subject_id)
);

CREATE TABLE public.loyalty_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  holder_id uuid NOT NULL REFERENCES public.loyalty_holders(id) ON DELETE CASCADE,
  balance_id uuid NOT NULL REFERENCES public.loyalty_balances(id) ON DELETE CASCADE,
  program_id uuid NOT NULL REFERENCES public.loyalty_programs(id) ON DELETE RESTRICT,
  version_id uuid NULL REFERENCES public.loyalty_program_versions(id) ON DELETE RESTRICT,
  round integer NULL,
  -- The deal this round was filled on, so an undo can put it back exactly.
  promise jsonb NOT NULL,
  reward jsonb NOT NULL CHECK (jsonb_typeof(reward) = 'object'),
  worth_minor bigint NOT NULL CHECK (worth_minor > 0),
  currency text NOT NULL,
  points_price bigint NULL CHECK (points_price > 0),
  state text NOT NULL CHECK (state IN ('ready','held','used','expired','taken_back','released')),
  held_until timestamptz NULL,
  held_event_id uuid NULL,
  expires_at timestamptz NOT NULL,
  -- When it was first due to end. "Can't give" never adds more than 30 days to this.
  first_ends_at timestamptz NOT NULL,
  used_at timestamptz NULL,
  given_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  event_id uuid NULL,
  missing_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (state <> 'held' OR held_until IS NOT NULL),
  CHECK (state <> 'used' OR used_at IS NOT NULL),
  CHECK ((round IS NULL) = (points_price IS NOT NULL)),
  CHECK (points_price IS NULL OR state <> 'ready')
);
CREATE UNIQUE INDEX loyalty_rewards_one_hold ON public.loyalty_rewards(holder_id) WHERE state = 'held';
CREATE UNIQUE INDEX loyalty_rewards_one_per_round ON public.loyalty_rewards(balance_id, round)
  WHERE round IS NOT NULL AND state <> 'taken_back';
CREATE INDEX loyalty_rewards_holder_idx ON public.loyalty_rewards(holder_id, state);
CREATE INDEX loyalty_rewards_due_idx ON public.loyalty_rewards(expires_at) WHERE state = 'ready';

CREATE TABLE public.loyalty_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  balance_id uuid NOT NULL REFERENCES public.loyalty_balances(id) ON DELETE CASCADE,
  amount bigint NOT NULL CHECK (amount <> 0),
  kind text NOT NULL CHECK (kind IN ('stamp','stamp_off','points','points_back','round_filled','round_reopened',
    'spent','spent_back','lapsed','topped_up')),
  source_id uuid NULL,
  reward_id uuid NULL,
  round integer NOT NULL,
  reverses bigint NULL,
  by_user uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  reason text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loyalty_entries_balance_idx ON public.loyalty_entries(balance_id, id);
CREATE INDEX loyalty_entries_age_idx ON public.loyalty_entries(created_at);

CREATE TABLE public.loyalty_reward_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reward_id uuid NOT NULL REFERENCES public.loyalty_rewards(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.loyalty_cards(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('ready','held','given','refused','lapsed','missing','undone','expired','taken_back','upheld','points_taken_back')),
  by_user uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  event_id uuid NULL,
  note text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loyalty_reward_events_card_idx ON public.loyalty_reward_events(card_id, created_at DESC);
CREATE INDEX loyalty_reward_events_reward_idx ON public.loyalty_reward_events(reward_id, id);

CREATE TABLE public.loyalty_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.loyalty_cards(id) ON DELETE CASCADE,
  visit_on date NOT NULL,
  words text NULL CHECK (char_length(words) <= 200),
  answer text NULL CHECK (answer IN ('added','not_found')),
  answered_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  answered_at timestamptz NULL,
  -- Nobody answered: the program closed, or the host left, before anyone did.
  ended_by_closing boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((answer IS NULL) = (answered_at IS NULL)),
  CHECK (NOT ended_by_closing OR answer IS NOT DISTINCT FROM 'not_found' AND answered_by IS NULL)
);
CREATE UNIQUE INDEX loyalty_requests_one_open ON public.loyalty_requests(account_id, card_id, visit_on)
  WHERE answer IS NULL;
CREATE INDEX loyalty_requests_card_idx ON public.loyalty_requests(card_id, created_at DESC);

-- Notes left by a check-in, an undo, a refund or a new owner. Each source
-- (the scan, the undo, the refund) writes one, so two check-ins never meet
-- here and a check-in never waits for the worker.
CREATE TABLE public.loyalty_queue (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand_id uuid NOT NULL,
  subject_kind text NOT NULL CHECK (subject_kind IN ('ticket','rsvp','rsvp_guest','order')),
  subject_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('earn','undo','owner','money','sweep')),
  -- Whose ticket it was at that check-in. The stamp is theirs, whoever holds it later.
  account_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  source text NOT NULL,
  tries integer NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  last_error text NULL,
  outcome text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz NULL,
  UNIQUE (subject_kind, subject_id, action, source)
);
CREATE INDEX loyalty_queue_account_idx ON public.loyalty_queue(account_id) WHERE account_id IS NOT NULL;
CREATE INDEX loyalty_queue_waiting_idx ON public.loyalty_queue(next_try_at, id) WHERE done_at IS NULL;
CREATE INDEX loyalty_queue_no_account_idx ON public.loyalty_queue(brand_id) WHERE outcome = 'no_account';

CREATE TABLE public.loyalty_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id uuid NULL REFERENCES public.loyalty_cards(id) ON DELETE CASCADE,
  kind text NOT NULL,
  about text NOT NULL,
  app text NOT NULL CHECK (app IN ('explorer','host')),
  target text NOT NULL,
  channels text[] NOT NULL CHECK (channels <@ ARRAY['push','email'] AND (cardinality(channels) > 0 OR sent_at IS NOT NULL)),  -- none: only noted as due, never sent
  promo boolean NOT NULL DEFAULT false,
  title text NOT NULL,  -- 32 characters at most, so a phone shows all of it
  body text NOT NULL,
  private_body text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  send_after timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz NULL,
  UNIQUE (account_id, kind, about)
);
CREATE INDEX loyalty_messages_waiting_idx ON public.loyalty_messages(send_after) WHERE sent_at IS NULL;

-- Kept as a scrambled fingerprint, so a closed and reopened account cannot
-- collect a second head start.
CREATE TABLE public.loyalty_head_starts (
  card_id uuid NOT NULL REFERENCES public.loyalty_cards(id) ON DELETE CASCADE,
  fingerprint text NOT NULL CHECK (char_length(fingerprint) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (card_id, fingerprint)
);

-- The key for those fingerprints. A row in a locked table, so no new secret.
CREATE TABLE public.loyalty_keys (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  fingerprint_key bytea NOT NULL CHECK (octet_length(fingerprint_key) = 32)
);

-- What the nightly check and the worker found. Alerts are sent from here.
CREATE TABLE public.loyalty_alerts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL,
  about text NOT NULL,
  brand_id uuid NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz NULL,
  UNIQUE (kind, about)
);

-- When a card's clock was stopped, once it is running again. A check-in made
-- in between gets the same answer whenever and however it is found.
CREATE TABLE public.loyalty_pauses (
  card_id uuid NOT NULL REFERENCES public.loyalty_cards(id) ON DELETE CASCADE,
  from_at timestamptz NOT NULL,
  to_at timestamptz NOT NULL,
  PRIMARY KEY (card_id, from_at),
  CHECK (to_at >= from_at)
);

-- When loyalty was off for all of Mingla. No reward runs out meanwhile.
CREATE TABLE public.loyalty_off_times (
  off_at timestamptz PRIMARY KEY,
  on_at timestamptz NULL CHECK (on_at >= off_at)
);
CREATE UNIQUE INDEX loyalty_off_times_one_open ON public.loyalty_off_times((true)) WHERE on_at IS NULL;

-- When the 15-minute job last took each card, so the one that has waited
-- longest goes first. Apart from the card, so it never waits for a save.
-- Every card has its row from the start, so the next ones are read straight
-- from the index.
CREATE TABLE public.loyalty_card_rounds (
  card_id uuid PRIMARY KEY REFERENCES public.loyalty_cards(id) ON DELETE CASCADE,
  cared_at timestamptz NOT NULL,
  -- The last day its records were compared.
  checked_on date NULL
);
CREATE INDEX loyalty_card_rounds_oldest_idx ON public.loyalty_card_rounds(cared_at, card_id);
CREATE FUNCTION public.loyalty_first_round() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  INSERT INTO public.loyalty_card_rounds(card_id, cared_at) VALUES (NEW.id, '-infinity');
  RETURN NULL;
END $fn$;
CREATE TRIGGER loyalty_cards_first_round AFTER INSERT ON public.loyalty_cards
  FOR EACH ROW EXECUTE FUNCTION public.loyalty_first_round();

CREATE TABLE public.loyalty_job_runs (
  job text NOT NULL,
  day date NOT NULL,
  ran_at timestamptz NOT NULL DEFAULT now(),
  result jsonb NULL,
  PRIMARY KEY (job, day)
);

-- Closed to phones before anything else: the database grants new tables to
-- everyone by default.
REVOKE ALL ON TABLE public.loyalty_cards, public.loyalty_tallies, public.loyalty_programs, public.loyalty_program_versions,
  public.loyalty_holders, public.loyalty_balances, public.loyalty_visits, public.loyalty_sources, public.loyalty_counted,
  public.loyalty_rewards, public.loyalty_entries, public.loyalty_reward_events, public.loyalty_requests,
  public.loyalty_queue, public.loyalty_messages, public.loyalty_head_starts, public.loyalty_keys,
  public.loyalty_alerts, public.loyalty_pauses, public.loyalty_off_times, public.loyalty_card_rounds, public.loyalty_job_runs FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.loyalty_entries_id_seq, public.loyalty_reward_events_id_seq,
  public.loyalty_queue_id_seq, public.loyalty_alerts_id_seq, public.loyalty_tallies_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.loyalty_cards, public.loyalty_tallies, public.loyalty_programs, public.loyalty_program_versions,
  public.loyalty_holders, public.loyalty_balances, public.loyalty_visits, public.loyalty_sources, public.loyalty_counted,
  public.loyalty_rewards, public.loyalty_entries, public.loyalty_reward_events, public.loyalty_requests,
  public.loyalty_queue, public.loyalty_messages, public.loyalty_alerts, public.loyalty_pauses, public.loyalty_off_times, public.loyalty_card_rounds, public.loyalty_job_runs TO service_role;
ALTER TABLE public.loyalty_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_tallies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_program_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_holders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_counted ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_reward_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_head_starts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_pauses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_off_times ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_card_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_job_runs ENABLE ROW LEVEL SECURITY;

INSERT INTO public.loyalty_keys(fingerprint_key) VALUES (extensions.gen_random_bytes(32));

COMMENT ON TABLE public.loyalty_cards IS 'Issue #5022: one loyalty card per brand. Stays when the brand goes.';
COMMENT ON TABLE public.loyalty_keys IS 'Issue #5022: the key that scrambles head start fingerprints. No role can read it; only loyalty_fingerprints() does.';

-- ── Guards ──────────────────────────────────────────────────────────────────
-- True when two rows differ only in "who did it" columns that an account
-- deletion has just emptied.
CREATE FUNCTION public.loyalty_only_forgot_person(p_old jsonb, p_new jsonb, p_columns text[])
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO '' AS $fn$
  SELECT (p_old - p_columns) = (p_new - p_columns)
     AND NOT EXISTS (SELECT 1 FROM unnest(p_columns) c
                      WHERE p_new->c IS DISTINCT FROM p_old->c AND p_new->>c IS NOT NULL)
$fn$;

CREATE FUNCTION public.loyalty_guard_entries() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF public.loyalty_only_forgot_person(to_jsonb(OLD), to_jsonb(NEW), ARRAY['by_user']) THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'loyalty_entries_are_final' USING ERRCODE = '55000';
  END IF;
  -- Leaves only once the balance has counted it in its opening total, or with
  -- the whole balance (the guest's own account is going).
  IF EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.id = OLD.balance_id AND b.folded_through < OLD.id) THEN
    RAISE EXCEPTION 'loyalty_entries_are_final' USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END $fn$;
CREATE TRIGGER loyalty_entries_final BEFORE UPDATE OR DELETE ON public.loyalty_entries
  FOR EACH ROW EXECUTE FUNCTION public.loyalty_guard_entries();

-- A balance is what its entries say. It moves only here.
CREATE FUNCTION public.loyalty_apply_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE v_amount bigint;
BEGIN
  UPDATE public.loyalty_balances SET amount = amount + NEW.amount WHERE id = NEW.balance_id RETURNING amount INTO v_amount;
  IF v_amount < 0 AND NEW.amount < 0 AND NEW.kind NOT IN ('stamp_off','points_back') THEN
    RAISE EXCEPTION 'loyalty_balance_below_zero' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $fn$;
CREATE TRIGGER loyalty_entries_apply AFTER INSERT ON public.loyalty_entries
  FOR EACH ROW EXECUTE FUNCTION public.loyalty_apply_entry();

CREATE FUNCTION public.loyalty_guard_reward_events() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF public.loyalty_only_forgot_person(to_jsonb(OLD), to_jsonb(NEW), ARRAY['by_user']) THEN RETURN NEW; END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.loyalty_rewards r WHERE r.id = OLD.reward_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'loyalty_reward_events_are_final' USING ERRCODE = '55000';
END $fn$;
CREATE TRIGGER loyalty_reward_events_final BEFORE UPDATE OR DELETE ON public.loyalty_reward_events
  FOR EACH ROW EXECUTE FUNCTION public.loyalty_guard_reward_events();

-- A version is free to change only while it is a draft. After that only its
-- place (waiting, live, past, replaced) moves, and a stopped clock can push a
-- waiting start later, never earlier.
CREATE FUNCTION public.loyalty_guard_versions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'draft' OR NOT EXISTS (SELECT 1 FROM public.loyalty_programs p WHERE p.id = OLD.program_id) THEN
      RETURN OLD;
    END IF;
  ELSIF OLD.status = 'draft' THEN
    RETURN NEW;
  ELSIF public.loyalty_only_forgot_person(to_jsonb(OLD) - 'status' - 'starts_at', to_jsonb(NEW) - 'status' - 'starts_at', ARRAY['made_by'])
    AND (NEW.starts_at = OLD.starts_at OR (OLD.status = 'waiting' AND NEW.starts_at > OLD.starts_at))
    AND ((OLD.status, NEW.status) IN (('waiting','live'),('waiting','replaced'),('live','past')) OR OLD.status = NEW.status) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'loyalty_versions_are_final' USING ERRCODE = '55000';
END $fn$;
CREATE TRIGGER loyalty_versions_final BEFORE UPDATE OR DELETE ON public.loyalty_program_versions
  FOR EACH ROW EXECUTE FUNCTION public.loyalty_guard_versions();

CREATE FUNCTION public.loyalty_guard_program_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM public.loyalty_balances b WHERE b.program_id = OLD.id) THEN
    RAISE EXCEPTION 'loyalty_program_has_holders' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END $fn$;
CREATE TRIGGER loyalty_programs_keep_holders BEFORE DELETE ON public.loyalty_programs
  FOR EACH ROW EXECUTE FUNCTION public.loyalty_guard_program_delete();

CREATE FUNCTION public.loyalty_guard_card_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM public.loyalty_holders h WHERE h.card_id = OLD.id) THEN
    RAISE EXCEPTION 'loyalty_card_has_holders' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END $fn$;
CREATE TRIGGER loyalty_cards_keep_holders BEFORE DELETE ON public.loyalty_cards
  FOR EACH ROW EXECUTE FUNCTION public.loyalty_guard_card_delete();

-- A holder leaves only with their account, and the card keeps the count.
CREATE FUNCTION public.loyalty_guard_holder_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.account_id) THEN
    RAISE EXCEPTION 'loyalty_holder_is_kept' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.loyalty_tallies(card_id, erased) VALUES (OLD.card_id, 1);
  RETURN OLD;
END $fn$;
CREATE TRIGGER loyalty_holders_kept BEFORE DELETE ON public.loyalty_holders
  FOR EACH ROW EXECUTE FUNCTION public.loyalty_guard_holder_delete();

-- A check-in leaves only with the whole card. What it was for stays spent.
CREATE FUNCTION public.loyalty_remember_counted() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
BEGIN
  INSERT INTO public.loyalty_counted(program_id, kind, subject_id) VALUES (OLD.program_id, OLD.kind, OLD.subject_id) ON CONFLICT DO NOTHING;
  RETURN NULL;
END $fn$;
CREATE TRIGGER loyalty_sources_counted AFTER DELETE ON public.loyalty_sources
  FOR EACH ROW WHEN (OLD.kind IN ('ticket','rsvp','rsvp_guest') AND (OLD.stands OR OLD.removed_at IS NOT NULL))
  EXECUTE FUNCTION public.loyalty_remember_counted();

-- Has this ticket or RSVP already counted on this card, for a card that is gone
-- or as part of a head start?
CREATE FUNCTION public.loyalty_spent(p_card_id uuid, p_kind text, p_subject_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.loyalty_programs g JOIN public.loyalty_counted k ON k.program_id = g.id AND k.kind = p_kind AND k.subject_id = p_subject_id WHERE g.card_id = p_card_id)
$fn$;

-- ── loyalty_on and loyalty_serving ──────────────────────────────────────────
-- May this brand start and grow loyalty? No row means no.
CREATE FUNCTION public.loyalty_on(p_brand_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.feature_flags f
      JOIN public.program_brand_rollouts r ON r.brand_id = p_brand_id AND r.program = 'loyalty' AND r.phase IN ('pilot','ga')
     WHERE f.flag_key = 'loyalty_enabled' AND f.is_enabled)
$fn$;

-- Does this brand still have promises to keep? True when it is on, and stays
-- true after a brand is switched off until its programs have closed and the
-- last earned reward is used or ends. The flag itself is the full stop.
CREATE FUNCTION public.loyalty_serving(p_brand_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.feature_flags f
     WHERE f.flag_key = 'loyalty_enabled' AND f.is_enabled
       AND (EXISTS (SELECT 1 FROM public.program_brand_rollouts r
                     WHERE r.brand_id = p_brand_id AND r.program = 'loyalty' AND r.phase IN ('pilot','ga'))
         OR EXISTS (SELECT 1 FROM public.loyalty_cards c JOIN public.loyalty_programs p ON p.card_id = c.id
                     WHERE c.brand_id = p_brand_id AND p.stage IN ('live','stopped','closing'))
         OR EXISTS (SELECT 1 FROM public.loyalty_cards c JOIN public.loyalty_holders h ON h.card_id = c.id
                     WHERE c.brand_id = p_brand_id AND EXISTS (SELECT 1 FROM public.loyalty_rewards w WHERE w.holder_id = h.id AND w.state IN ('ready','held') OFFSET 0))))
$fn$;

REVOKE ALL ON FUNCTION public.loyalty_only_forgot_person(jsonb, jsonb, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_guard_entries() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_apply_entry() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_guard_reward_events() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_guard_versions() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_guard_program_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_guard_card_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_guard_holder_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_first_round() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_remember_counted() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_spent(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_on(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.loyalty_serving(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loyalty_on(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.loyalty_serving(uuid) TO service_role;

COMMIT;
