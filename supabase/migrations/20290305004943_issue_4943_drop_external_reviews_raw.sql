-- #4943: drop place_external_reviews.raw.
--
-- The column held the full third-party review object. Nothing has written it
-- since #4276 (run-place-intelligence-trial stopped), and nothing reads it: no
-- edge function, app, view, function, trigger, index or policy references it
-- (checked against the repository and the live catalog on 19 Dec 2026).
-- DROP COLUMN only changes the catalog; the space comes back when the table is
-- rewritten (pg_repack, see 20290305044943).
ALTER TABLE public.place_external_reviews DROP COLUMN IF EXISTS raw;

COMMENT ON TABLE public.place_external_reviews IS
  'ORCH-0712: third-party reviews (currently Serper Google Maps reviews) for trial-run anchor places. '
  'Dedup via (place_pool_id, source, source_review_id). One row per review with structured fields; '
  'the raw provider object is no longer kept (#4276 stopped writing it, #4943 dropped the column).';
