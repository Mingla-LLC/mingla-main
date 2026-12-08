-- #4814: a shared place or curated plan opens as the card in the app.
--
-- The full card the sender saw is stored for every place or curated share in
-- content_share_native_snapshots (written by
-- upsert_content_share_version_with_native_snapshot). Until now the only read
-- of it was resolve_native_content_card_snapshots, which is limited to chat
-- messages. This read lets a signed-in person who opened the share link (not a
-- chat message) load that same card by its short code.
--
-- Safety: the snapshot is the card the sender chose to share publicly by link,
-- and the public /s/<code> page already serves most of it. Signed-in callers
-- only (D4: only signed-in people open the card). Only the CURRENT version of
-- an ACTIVE, PUBLIC, UNEXPIRED place or curated link resolves; every other case
-- returns 0 rows. The active predicate is the same one the public reads use
-- (resolve_content_share_code in 20270226011615 and public_content_share_sharer
-- in 20271223003872): state='active' AND (expires_at IS NULL OR expires_at>now()).
--
-- viewer_is_sharer tells the app to hide the "From <name>" row when the person
-- opening the link is the person who shared it (Seth, 8 Dec 2026). It is a
-- boolean about the caller only; no user id crosses this boundary.

BEGIN;

DROP FUNCTION IF EXISTS public.resolve_content_share_native_card(text);

CREATE FUNCTION public.resolve_content_share_native_card(p_short_code text)
RETURNS TABLE(
  version integer,
  kind text,
  snapshot jsonb,
  snapshot_fingerprint text,
  viewer_is_sharer boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;
  IF p_short_code IS NULL OR p_short_code !~ '^[0-9A-Za-z]{16}$' THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT n.version, n.kind, n.snapshot, n.snapshot_fingerprint,
         (l.sharer_user_id IS NOT DISTINCT FROM v_user
           OR l.creator_principal IS NOT DISTINCT FROM v_user)
  FROM public.content_share_links l
  JOIN public.content_share_native_snapshots n
    ON n.link_id = l.id AND n.version = l.current_version
  WHERE l.short_code = p_short_code
    AND l.state = 'active'
    -- #4814 rework (P3-1): the shared-card edge read also treats a set
    -- revoked_at or deleted_at as gone.
    AND l.revoked_at IS NULL
    AND l.deleted_at IS NULL
    AND l.access_policy = 'public'
    AND (l.expires_at IS NULL OR l.expires_at > now())
    AND l.entity_kind IN ('place', 'curated')
  LIMIT 1;
END;
$function$;

REVOKE ALL ON FUNCTION public.resolve_content_share_native_card(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_content_share_native_card(text) TO authenticated, service_role;

COMMENT ON FUNCTION public.resolve_content_share_native_card(text) IS
  '#4814 signed-in read of the stored native card for the current version of an active public place or curated content share. 0 rows when gone.';

COMMIT;
