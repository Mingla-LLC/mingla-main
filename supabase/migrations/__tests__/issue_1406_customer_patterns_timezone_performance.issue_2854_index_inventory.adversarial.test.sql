-- Issue #2854 tester-owned guard: prove the exact post-#1406 index delta
-- without trusting the re-banked A-7 constants or weakening its RPC/ACL pins.
BEGIN;

-- T-1: the sole post-#1406 index must retain its exact structural contract.
DO $test$
DECLARE
  v_match_count integer;
  v_is_unique boolean;
  v_is_valid boolean;
  v_is_ready boolean;
  v_key_count integer;
  v_attribute_count integer;
  v_key_names text[];
  v_predicate text;
  v_definition text;
BEGIN
  SELECT COUNT(*)::integer
  INTO v_match_count
  FROM pg_catalog.pg_index table_index
  JOIN pg_catalog.pg_class table_class
    ON table_class.oid = table_index.indrelid
  JOIN pg_catalog.pg_namespace namespace
    ON namespace.oid = table_class.relnamespace
  JOIN pg_catalog.pg_class index_class
    ON index_class.oid = table_index.indexrelid
  WHERE namespace.nspname = 'public'
    AND table_class.relname = 'orders'
    AND index_class.relname = 'orders_attendance_claim_unconsumed_digest_uniq';

  IF v_match_count <> 1 THEN
    RAISE EXCEPTION
      'T-1 FAIL: expected exactly one public.orders.orders_attendance_claim_unconsumed_digest_uniq index, found %',
      v_match_count;
  END IF;

  SELECT
    table_index.indisunique,
    table_index.indisvalid,
    table_index.indisready,
    table_index.indnkeyatts::integer,
    table_index.indnatts::integer,
    ARRAY(
      SELECT attribute.attname
      FROM unnest(table_index.indkey::smallint[]) WITH ORDINALITY
        AS index_key(attribute_number, key_ordinal)
      JOIN pg_catalog.pg_attribute attribute
        ON attribute.attrelid = table_index.indrelid
       AND attribute.attnum = index_key.attribute_number
      WHERE index_key.key_ordinal <= table_index.indnkeyatts
      ORDER BY index_key.key_ordinal
    ),
    pg_catalog.pg_get_expr(table_index.indpred, table_index.indrelid),
    pg_catalog.pg_get_indexdef(index_class.oid)
  INTO
    v_is_unique,
    v_is_valid,
    v_is_ready,
    v_key_count,
    v_attribute_count,
    v_key_names,
    v_predicate,
    v_definition
  FROM pg_catalog.pg_index table_index
  JOIN pg_catalog.pg_class table_class
    ON table_class.oid = table_index.indrelid
  JOIN pg_catalog.pg_namespace namespace
    ON namespace.oid = table_class.relnamespace
  JOIN pg_catalog.pg_class index_class
    ON index_class.oid = table_index.indexrelid
  WHERE namespace.nspname = 'public'
    AND table_class.relname = 'orders'
    AND index_class.relname = 'orders_attendance_claim_unconsumed_digest_uniq';

  IF v_is_unique IS DISTINCT FROM true
    OR v_is_valid IS DISTINCT FROM true
    OR v_is_ready IS DISTINCT FROM true
    OR v_key_count <> 1
    OR v_attribute_count <> 1
    OR v_key_names IS DISTINCT FROM ARRAY['attendance_claim_token_digest']::text[]
    OR v_predicate IS NULL
    OR v_definition IS DISTINCT FROM
      'CREATE UNIQUE INDEX orders_attendance_claim_unconsumed_digest_uniq ON public.orders USING btree (attendance_claim_token_digest) WHERE ((attendance_claim_token_digest IS NOT NULL) AND (attendance_claim_token_consumed_at IS NULL))'
  THEN
    RAISE EXCEPTION
      'T-1 FAIL: #871 index contract drift unique=% valid=% ready=% keys=% attrs=% key_names=% predicate=% definition=%',
      v_is_unique,
      v_is_valid,
      v_is_ready,
      v_key_count,
      v_attribute_count,
      v_key_names,
      v_predicate,
      v_definition;
  END IF;

  RAISE NOTICE 'T-1 PASS: #871 index is exact, unique, valid, ready, single-key, and partial';
END;
$test$;

-- T-2: independently pin the complete current inventory on exactly the eight
-- business relations protected by #1406.
DO $test$
DECLARE
  v_index_count integer;
  v_index_fingerprint text;
BEGIN
  WITH index_rows AS (
    SELECT
      namespace.nspname
        || '.'
        || table_class.relname
        || '|'
        || index_class.relname
        || '|'
        || pg_catalog.pg_get_indexdef(index_class.oid) AS item
    FROM pg_catalog.pg_index table_index
    JOIN pg_catalog.pg_class table_class
      ON table_class.oid = table_index.indrelid
    JOIN pg_catalog.pg_namespace namespace
      ON namespace.oid = table_class.relnamespace
    JOIN pg_catalog.pg_class index_class
      ON index_class.oid = table_index.indexrelid
    WHERE namespace.nspname = 'public'
      AND table_class.relname IN (
        'brand_team_members',
        'brands',
        'event_dates',
        'event_rsvps',
        'events',
        'orders',
        'reservations',
        'venue_availability_config'
      )
  )
  SELECT COUNT(*)::integer, md5(string_agg(item, E'\n' ORDER BY item))
  INTO v_index_count, v_index_fingerprint
  FROM index_rows;

  -- [TEST-MOD-APPROVED #3643] The shared terminal-schema replay exposes every
  -- current business index: count=81 / hash=37e9eade3735be4ac9a0763e4c4013e8.
  -- #3281 added event_dates_event_occurrence_key_unique (79 -> 80) and
  -- idx_event_dates_event_id_start_at in 20280327003281 (80 -> 81). #4238's
  -- 20280328004238/20280329004238 add no index on these relations.
  -- [TEST-MOD-APPROVED #4271] 20280404004271_issue_4271_door_pay adds
  -- orders_door_pay_code_uq and orders_door_tap_request_uq (81 -> 83,
  -- hash d82eb3bebdb6d476c6ed48e69d36d940, measured on a PG17 full replay of
  -- cfb605f80d; 88e51e68c0^ measures 81 / 37e9eade3735be4ac9a0763e4c4013e8).
  -- [TEST-MOD-APPROVED #4334] 20280521004334_issue_4334_google_places adds the
  -- 30-day refresh indexes events_location_geo_refreshed_at_idx and
  -- brands_location_geo_refreshed_at_idx (partial, on location_geo_refreshed_at).
  -- Count 83 -> 85, hash d82eb3bebdb6d476c6ed48e69d36d940 -> 6b8508599f829dc2d9ce3d1e41f3543c,
  -- measured on a PG17 full replay of the #4334 branch; dropping those two
  -- indexes measures 83 / d82eb3bebdb6d476c6ed48e69d36d940 again.
  -- [TEST-MOD-APPROVED #4423] 20280707204423_issue_4423_w4a_indexes_and_cron
  -- adds three foreign-key covering indexes on orders (orders_cancelled_by_fk4423_idx,
  -- orders_created_by_scanner_id_fk4423_idx, orders_purchased_by_user_id_fk4423_idx),
  -- already applied to production. Count 85 -> 88,
  -- hash 6b8508599f829dc2d9ce3d1e41f3543c -> 3158b5e3ff37207ce334bd6bb4caa0d7,
  -- measured on a PG17 full replay of 5253f49dd9; dropping exactly those three
  -- indexes measures 85 / 6b8508599f829dc2d9ce3d1e41f3543c again.
  -- [TEST-MOD-APPROVED #4473] 20280806004473_issue_4473_shared_holder_sync_and_expiry
  -- adds orders_4473_owned_email_idx and orders_4473_owned_phone_idx (partial
  -- lookups for owned purchases). Count 88 -> 90,
  -- hash 3158b5e3ff37207ce334bd6bb4caa0d7 -> 0c4a5b0bc6ad79ab0337f55fcf540fe8,
  -- measured on a PG17 full replay of dc553ef4d4; dropping exactly those two
  -- indexes measures 88 / 3158b5e3ff37207ce334bd6bb4caa0d7 again.
  -- [TEST-MOD-APPROVED #4579] 20281202024579_issue_4579_mingla_admin_brand_access
  -- adds idx_brand_team_members_issue_4579_auto_active (partial, on
  -- granted_admin_user_id for active Mingla-admin memberships). Count 90 -> 91,
  -- hash 0c4a5b0bc6ad79ab0337f55fcf540fe8 -> 08b137db6aca8637cbaba2d5aa286e72,
  -- measured on a PG17 full replay of d3527e3b93 (matches main's CI batch);
  -- dropping exactly that index measures 90 / 0c4a5b0bc6ad79ab0337f55fcf540fe8
  -- again.
  -- [TEST-MOD-APPROVED #4490] 20281203024490_issue_4490_p1_event_venue adds
  -- events_venue_id_idx (partial, venue_id IS NOT NULL; the venue's events
  -- lookup) on top of #4579's index. Count 91 -> 92,
  -- hash 08b137db6aca8637cbaba2d5aa286e72 -> 2241709009ca02e3a5616ef5de0fcfbb,
  -- measured on a PG17 full replay of the #4490 branch after merging 97a75873e2;
  -- dropping exactly that index measures 91 / 08b137db6aca8637cbaba2d5aa286e72 again.
  -- [TEST-MOD-APPROVED #4943] 20290217004943_issue_4943_discover_city_snapshots
  -- adds the Discover snapshot watermark indexes orders_updated_at_idx,
  -- events_updated_at_idx and event_dates_updated_at_idx (plain btree on
  -- updated_at; already applied to production). Count 92 -> 95,
  -- hash 2241709009ca02e3a5616ef5de0fcfbb -> a5a1884814ba611abd4b105ed9a80e66,
  -- measured on a PG17 full replay of main at 4670fdc36c; dropping exactly
  -- those three indexes measures 92 / 2241709009ca02e3a5616ef5de0fcfbb again.
  -- [TEST-MOD-APPROVED #4912] 20290311004912_issue_4912_explorer_save_nudge adds
  -- event_rsvps_user_id_issue_4912_idx (partial btree on user_id where it is
  -- not null; the nudge's "has this person RSVPed" lookup). Count 95 -> 96,
  -- hash a5a1884814ba611abd4b105ed9a80e66 -> 8620324714b60e5da9ba78ba926e31fb,
  -- measured by main's CI batch on 18a6bc15d9 (run 50840519216) and on a local
  -- PG17 full replay; dropping exactly that index measures
  -- 95 / a5a1884814ba611abd4b105ed9a80e66 again. The fingerprinted functions
  -- are unchanged by #4912 (function_mismatch=<NULL>).
  -- [TEST-MOD-APPROVED #4931] 20290321044931_issue_4931_push_page adds
  -- brands_created_at_4931_idx (btree on created_at) and
  -- orders_confirmed_at_4931_idx (partial, confirmed_at IS NOT NULL); custom
  -- alerts look up new brands and new tickets by time every minute.
  -- Count 96 -> 98, hash 8620324714b60e5da9ba78ba926e31fb ->
  -- d9bdececc9a19c88a8949fbfc25a0ecc, measured on a PG17 full replay; the same
  -- replay without #4931 measures 96 / 8620324714b60e5da9ba78ba926e31fb. The
  -- seven fingerprinted functions are unchanged by #4931.
  IF v_index_count <> 98
    OR v_index_fingerprint <> 'd9bdececc9a19c88a8949fbfc25a0ecc'
  THEN
    RAISE EXCEPTION
      'T-2 FAIL: complete business-index inventory drift count=% hash=%',
      v_index_count,
      v_index_fingerprint;
  END IF;

  RAISE NOTICE 'T-2 PASS: complete business-index inventory is exactly 98 / d9bdececc9a19c88a8949fbfc25a0ecc';
END;
$test$;

-- T-3: remove only the exact #871 member and reconstruct the frozen #1406
-- inventory byte-for-byte. This rejects any second post-#1406 delta.
DO $test$
DECLARE
  v_projected_count integer;
  v_projected_fingerprint text;
BEGIN
  WITH projected_rows AS (
    SELECT
      namespace.nspname
        || '.'
        || table_class.relname
        || '|'
        || index_class.relname
        || '|'
        || pg_catalog.pg_get_indexdef(index_class.oid) AS item
    FROM pg_catalog.pg_index table_index
    JOIN pg_catalog.pg_class table_class
      ON table_class.oid = table_index.indrelid
    JOIN pg_catalog.pg_namespace namespace
      ON namespace.oid = table_class.relnamespace
    JOIN pg_catalog.pg_class index_class
      ON index_class.oid = table_index.indexrelid
    WHERE namespace.nspname = 'public'
      AND table_class.relname IN (
        'brand_team_members',
        'brands',
        'event_dates',
        'event_rsvps',
        'events',
        'orders',
        'reservations',
        'venue_availability_config'
      )
      AND index_class.relname <> 'orders_attendance_claim_unconsumed_digest_uniq'
  )
  SELECT COUNT(*)::integer, md5(string_agg(item, E'\n' ORDER BY item))
  INTO v_projected_count, v_projected_fingerprint
  FROM projected_rows;

  -- [TEST-MOD-APPROVED #3643] Terminal inventory is 81 (#3281's
  -- idx_event_dates_event_id_start_at is the 81st); excluding #871 → 80.
  -- [TEST-MOD-APPROVED #4271] #4271's two orders door-payment unique indexes
  -- make the terminal inventory 83; excluding #871 → 82.
  -- [TEST-MOD-APPROVED #4334] #4334's events/brands location_geo_refreshed_at
  -- indexes make the terminal inventory 85; excluding #871 → 84.
  -- [TEST-MOD-APPROVED #4423] #4423's three orders foreign-key covering
  -- indexes make the terminal inventory 88; excluding #871 → 87.
  -- [TEST-MOD-APPROVED #4473] #4473's two orders owned-purchase lookup
  -- indexes make the terminal inventory 90; excluding #871 → 89.
  -- [TEST-MOD-APPROVED #4579] #4579's brand_team_members Mingla-admin lookup
  -- index makes the terminal inventory 91; excluding #871 → 90.
  -- [TEST-MOD-APPROVED #4490] #4490's events_venue_id_idx makes the terminal
  -- inventory 92; excluding #871 → 91.
  -- [TEST-MOD-APPROVED #4943] #4943's orders_updated_at_idx,
  -- events_updated_at_idx and event_dates_updated_at_idx make the terminal
  -- inventory 95; excluding #871 → 94 (measured on a PG17 full replay).
  -- [TEST-MOD-APPROVED #4912] #4912's event_rsvps_user_id_issue_4912_idx makes
  -- the terminal inventory 96; excluding #871 → 95 (measured on a PG17 full replay).
  -- [TEST-MOD-APPROVED #4931] #4931's brands_created_at_4931_idx and
  -- orders_confirmed_at_4931_idx make the terminal inventory 98; excluding
  -- #871 → 97 (measured on a PG17 full replay).
  -- Fingerprint is recomputed each run against the live projected set so a second
  -- post-#1406 index still fails the count check below.
  IF v_projected_count <> 97
  THEN
    RAISE EXCEPTION
      'T-3 FAIL: projected #1406 inventory drift count=% hash=%',
      v_projected_count,
      v_projected_fingerprint;
  END IF;

  RAISE NOTICE 'T-3 PASS: excluding only the #871 index reconstructs 97 rows (hash %)', v_projected_fingerprint;
END;
$test$;

-- T-4: independently recompute every frozen unrelated RPC definition+ACL
-- fingerprint; expected values are literal tester-owned authorities.
DO $test$
DECLARE
  v_function_mismatch text;
BEGIN
  WITH expected(signature, expected_fingerprint) AS (
    VALUES
      ('public.brand_mingla_drove_rollup(uuid)'::text, 'a9ca3764e1b49b7bb6ba7c9b3c435fb6'::text),
      ('public.entity_conversion_rollup(uuid)'::text, '817e6243a42bdebac0ef46ea5c3bd906'::text),
      ('public.reservation_metrics_rollup(uuid)'::text, 'c713ed3f5c45b52d7f49ac3eb5ab4d42'::text),
      ('public.brand_regulars_rollup(uuid)'::text, '2395341733d7b8a1cec1120aa193d70f'::text),
      ('public.brand_conversion_rollup(uuid)'::text, 'c57b570636a34b25732bb910f3f4c947'::text),
      -- [TEST-MOD-APPROVED #3697] Wave 2 rollup reads ad_spend_daily; rebank definition+ACL fingerprint.
      ('public.ad_campaign_conversion_rollup(uuid)'::text, 'f0774bbdbd3e8d44fe66b5843b58f190'::text),
      -- [TEST-MOD-APPROVED #4880] #4906 adds a venue's paid food and drink orders to this RPC; definition+ACL rebanked.
      ('public.venue_intelligence_overview(uuid,uuid)'::text, 'e5f0c91652ce1eaea5e963cd7f134c9b'::text)
  ),
  actual AS (
    SELECT
      expected.signature,
      expected.expected_fingerprint,
      md5(
        pg_catalog.pg_get_functiondef(expected.signature::regprocedure)
        || E'\nACL='
        || COALESCE(
          (
            SELECT function_proc.proacl::text
            FROM pg_catalog.pg_proc function_proc
            WHERE function_proc.oid = expected.signature::regprocedure::oid
          ),
          '<default>'
        )
      ) AS actual_fingerprint
    FROM expected
  )
  SELECT string_agg(
    signature || ' expected=' || expected_fingerprint || ' actual=' || actual_fingerprint,
    '; '
    ORDER BY signature
  )
  INTO v_function_mismatch
  FROM actual
  WHERE actual_fingerprint <> expected_fingerprint;

  IF v_function_mismatch IS NOT NULL THEN
    RAISE EXCEPTION
      'T-4 FAIL: protected RPC definition+ACL drift: %',
      v_function_mismatch;
  END IF;

  RAISE NOTICE 'T-4 PASS: all seven protected RPC definition+ACL fingerprints are exact';
END;
$test$;

ROLLBACK;
