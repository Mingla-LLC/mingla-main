-- #4691: a Stay switches Room service on when Mingla first approves it.
-- One owner: every pending_review -> verified writer (biz_review_venue_claim
-- today) passes through this trigger. Restore (suspended/revoked -> verified)
-- and already-verified venues are never touched. A stored room_service row,
-- on or off, is a choice already made and is kept. Room service needs Stays
-- and Menu; a hotel without Menu on stays off. No backfill.
CREATE OR REPLACE FUNCTION public.issue_4691_room_service_on_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('issue_4490_features:' || NEW.id::text, 4490));
  IF EXISTS (SELECT 1 FROM public.venue_features f
             WHERE f.venue_id = NEW.id AND f.feature_key = 'room_service') THEN
    RETURN NULL;
  END IF;
  IF NOT public.issue_4490_venue_feature_on(NEW.id, 'stays')
     OR NOT public.issue_4490_venue_feature_on(NEW.id, 'menu') THEN
    RETURN NULL;
  END IF;
  PERFORM public.issue_4490_write_feature_row(NEW.id, 'room_service', true, NULL, NULL, true);
  PERFORM public.issue_4490_write_legacy_switch(NEW.id, 'room_service', true);
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_4691_room_service_on_approval() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS issue_4691_room_service_on_approval ON public.venue_listings;
CREATE TRIGGER issue_4691_room_service_on_approval
  AFTER UPDATE OF claim_status ON public.venue_listings
  FOR EACH ROW
  WHEN (OLD.claim_status = 'pending_review'
        AND NEW.claim_status = 'verified'
        AND NEW.venue_category = 'stay')
  EXECUTE FUNCTION public.issue_4691_room_service_on_approval();
