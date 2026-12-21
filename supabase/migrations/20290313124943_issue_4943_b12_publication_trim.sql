-- Issue #4943 step B, slice B12 (server part): take the tables nobody listens
-- to out of the supabase_realtime publication.
--
-- Realtime decodes the write-ahead log for every published table, whether or
-- not any client subscribes. These ten tables have no postgres_changes
-- binding in any client tree (app-mobile, mingla-business app and web,
-- mingla-admin, mingla-marketing, mingla-sites, mingla-site-cms,
-- supabase/functions, tools), none in the shipped OTA branches, no live
-- subscription in production's realtime.subscription, and no server trigger or
-- function that relies on the publication for them. The evidence per table is
-- on issue #4943.
--
--   team_mentions               read through RPCs and the team push lookup only
--   pending_pair_invites        read and written by queries and edge functions only
--   support_product_signals     Admin's binding was removed with #4420 (web, Nov 2026)
--   venue_order_sessions        written by the venue order edge functions only
--   brand_guest_brand_reactions read by queries only
--   board_message_reactions     binding removed in #152 (May 2026)
--   community_posts             never bound
--   community_post_comments     never bound
--
-- leaderboard_presence and tag_along_requests are in the list too: #4943's
-- dead-features migration (20290311014943, applied in production, not yet on
-- main) already took them out of production's publication. Listing them here
-- makes the replayed publication match production whichever lands first; on a
-- database where they are already gone or unpublished they are skipped.
--
-- Every drop is guarded: a table that does not exist, or is not a member, is
-- skipped, so the file is safe to replay and safe on a database whose
-- publication was already trimmed by hand. A publication that does not exist
-- (a bare Postgres without the platform's realtime setup) is a no-op.
--
-- Rollback: ALTER PUBLICATION supabase_realtime ADD TABLE public.<table> for the
-- table that needs live updates again (no data is touched).
--
-- The resulting publication is pinned by
-- supabase/migrations/__tests__/issue_4943_b12_publication_pin.implementor.pg17.test.sql
-- and the client side by
-- .github/scripts/strict-grep/orch-0854-tickets-realtime-publication-paired.mjs.

BEGIN;

-- ALTER PUBLICATION ... DROP TABLE takes a lock on each table; fail fast rather
-- than queue behind a long-running lock (vacuum class) and stall writers.
SET LOCAL lock_timeout = '5s';

DO $b12$
DECLARE
  v_table text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE NOTICE 'issue_4943_b12: supabase_realtime does not exist; nothing to trim';
    RETURN;
  END IF;

  FOREACH v_table IN ARRAY ARRAY[
    'team_mentions',
    'pending_pair_invites',
    'support_product_signals',
    'venue_order_sessions',
    'brand_guest_brand_reactions',
    'board_message_reactions',
    'community_posts',
    'community_post_comments',
    'leaderboard_presence',
    'tag_along_requests'
  ] LOOP
    IF to_regclass(format('public.%I', v_table)) IS NULL THEN
      RAISE NOTICE 'issue_4943_b12: public.% does not exist; skipped', v_table;
    ELSIF EXISTS (
      SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = v_table
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', v_table);
      RAISE NOTICE 'issue_4943_b12: public.% removed from supabase_realtime', v_table;
    ELSE
      RAISE NOTICE 'issue_4943_b12: public.% is not published; skipped', v_table;
    END IF;
  END LOOP;
END
$b12$;

COMMIT;
