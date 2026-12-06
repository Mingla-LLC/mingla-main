-- MINGLA-INVARIANT: I-4718-STAY-CHECK-NAMES | issue #4718 | Every check constraint manage-stay-inventory maps to an editor field exists under that exact name, on that table, and stay_offerings_check is the max_guests range.
--
-- manage-stay-inventory (STAY_CHECK_FIELDS) turns a Postgres check violation
-- into a 422 that names the field the host must fix. It matches on Postgres's
-- generated constraint names, so a migration that renames or rewrites one of
-- these checks silently turns "The description is too long" back into a
-- field-less refusal. This suite fails first.
-- Runs after the full replay. Read-only: BEGIN … ROLLBACK.
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  v_missing text;
  v_def text;
BEGIN
  SELECT string_agg(e.tbl || '.' || e.conname, ', ' ORDER BY e.conname)
  INTO v_missing
  FROM (VALUES
    ('stay_offerings', 'stay_offerings_name_check'),
    ('stay_offerings', 'stay_offerings_description_check'),
    ('stay_offerings', 'stay_offerings_summary_check'),
    ('stay_offerings', 'stay_offerings_quantity_check'),
    ('stay_offerings', 'stay_offerings_capacity_check'),
    ('stay_offerings', 'stay_offerings_min_guests_check'),
    ('stay_offerings', 'stay_offerings_check'),
    ('stay_units', 'stay_units_name_check'),
    ('stay_fee_versions', 'stay_fee_versions_label_check'),
    ('stay_policy_versions', 'stay_policy_versions_cancellation_policy_check')
  ) AS e(tbl, conname)
  WHERE NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = e.tbl
      AND c.conname = e.conname
      AND c.contype = 'c'
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION '#4718 stay check constraints renamed or gone: %', v_missing;
  END IF;

  -- The one two-column check on stay_offerings is the guests range; if a new
  -- unnamed multi-column check took the name, the mapping would lie.
  SELECT pg_catalog.pg_get_constraintdef(c.oid)
  INTO v_def
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'stay_offerings'
    AND c.conname = 'stay_offerings_check';
  IF v_def NOT LIKE '%max_guests%' OR v_def NOT LIKE '%min_guests%' THEN
    RAISE EXCEPTION '#4718 stay_offerings_check is no longer the guests range: %', v_def;
  END IF;

  -- The text limits the editor enforces before sending (STAY_TEXT_LIMITS
  -- in mingla-business/src/components/stay/stayOfferingDraft.ts).
  SELECT string_agg(e.conname || ' (expected ' || e.lim || ')', ', ')
  INTO v_missing
  FROM (VALUES
    ('stay_offerings_name_check', '120'),
    ('stay_offerings_description_check', '5000'),
    ('stay_units_name_check', '120'),
    ('stay_fee_versions_label_check', '80')
  ) AS e(conname, lim)
  JOIN pg_catalog.pg_constraint c ON c.conname = e.conname
  WHERE pg_catalog.pg_get_constraintdef(c.oid) !~ ('\m' || e.lim || '\M');
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION '#4718 a stay text limit changed; update STAY_TEXT_LIMITS: %', v_missing;
  END IF;
END $$;

ROLLBACK;
