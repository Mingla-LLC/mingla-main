-- #4844: a creator gig's due time for a venue is saved in UTC, so a Lagos
-- host's 6 PM shows as 7 PM.
--
-- WHY (investigation and spec on #4844; Seth approved the spec and item 5'
-- on 10 Dec 2026, "Fix old gigs too"):
--   1. One owner for a gig's zone. issue_4844_listing_zone(kind, listing,
--      brand) returns the event's zone for an event listing, then the brand's
--      default_timezone, then 'UTC'. issue_3872_gig_timezone(gig) now calls it,
--      and gig_save reads typed times (video_due_at, shoot_at, post_by, the
--      shoot window day) in that same zone. Before this, gig_save alone used
--      the event zone or UTC, so a venue gig's typed clock time was stored as
--      UTC (Constitution rule 2: two rules decided one zone).
--      gig_save is copied from 20280704104402 (its latest body); only the
--      v_tz line changes. Grants, SECURITY DEFINER and search_path are kept.
--   5'. Correct the 3 venue gigs stored with UTC clock times. Each row moves
--      only while its stored values still equal the values read on 10 Dec
--      2026, so a re-run, or a gig edited since, is left alone. Contract terms
--      (gig_terms_versions, the 5 contracts on 87d3f82a) are not rewritten.
--      gig_events needs a contract_id, and two of the gigs have no contract,
--      so the fix is logged here and by RAISE NOTICE when it runs:
--        87d3f82a (venue xyz, "night out")       due 2026-11-26 18:00Z -> 17:00Z, shoot 2026-11-18 19:00Z -> 18:00Z, post_by 2026-11-26
--        c81c4762 (Harmattan Club, "night out")  due 2026-11-19 19:39Z -> 18:39Z, shoot 2026-11-18 18:39Z -> 17:39Z, post_by 2026-11-19
--        1e90416d (the #4842 test gig)           due 2026-12-30 18:00Z -> 17:00Z, no shoot,                             post_by 2026-12-30
--      (all three brands are Africa/Lagos, UTC+1).
--
-- Proof: __tests__/issue_4844_gig_due_time_zone.implementor.pg17.test.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.issue_4844_listing_zone(p_kind text, p_listing uuid, p_brand uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $fn$
  -- Invariant (declared in its test): I-4844-GIG-ZONE-ONE-OWNER | issue #4844 | every gig time writer reads typed times in issue_4844_listing_zone
  -- Event listings use the event's zone, then the brand's default zone, then UTC.
  SELECT coalesce(
    (SELECT nullif(e.timezone,'') FROM public.events e WHERE p_kind='event' AND e.id=p_listing),
    (SELECT nullif(b.default_timezone,'') FROM public.brands b WHERE b.id=p_brand),
    'UTC')
$fn$;
REVOKE ALL ON FUNCTION public.issue_4844_listing_zone(text,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4844_listing_zone(text,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.issue_3872_gig_timezone(p_gig_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $fn$
  -- #4844: one owner for the zone, shared with gig_save.
  SELECT coalesce(
    (SELECT public.issue_4844_listing_zone(g.listing_kind, g.listing_id, g.brand_id) FROM public.gigs g WHERE g.id=p_gig_id),
    'UTC')
$fn$;
REVOKE ALL ON FUNCTION public.issue_3872_gig_timezone(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3872_gig_timezone(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.gig_save(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid:=auth.uid();
  v_uuid constant text:='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_date constant text:='^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
  v_int constant text:='^[0-9]{1,9}$';
  v_brand uuid; v_id uuid; v_existing public.gigs; v_hits text[];
  v_kind text; v_listing uuid; v_title text; v_brief text; v_private text; v_format text;
  v_deliverables jsonb; v_must_tag jsonb; v_city uuid; v_category text;
  v_start date; v_end date; v_post_by date; v_usage integer; v_pay bigint; v_currency text; v_below jsonb;
  v_share integer; v_passes integer; v_slots integer; v_visibility text; v_status text;
  v_hired integer; v_constraint text;
  v_tz text; v_due timestamptz; v_shoot_at timestamptz; v_due_txt text; v_shoot_txt text;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='28000'; END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload)<>'object' THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_payload');
  END IF;
  IF coalesce(p_payload->>'brand_id','')!~v_uuid THEN
    RETURN jsonb_build_object('ok',false,'error','brand_required','field','brand_id');
  END IF;
  v_brand:=(p_payload->>'brand_id')::uuid;
  IF NOT public.issue_3872_gig_host_writer(v_brand,v_actor) THEN RAISE EXCEPTION 'permission_denied' USING ERRCODE='42501'; END IF;
  IF NOT public.issue_3872_creator_gigs_on(v_brand) THEN RAISE EXCEPTION 'creator_gigs_disabled' USING ERRCODE='55000'; END IF;

  IF nullif(p_payload->>'id','') IS NOT NULL THEN
    IF p_payload->>'id'!~v_uuid THEN RETURN jsonb_build_object('ok',false,'error','gig_not_found','field','id'); END IF;
    v_id:=(p_payload->>'id')::uuid;
    SELECT * INTO v_existing FROM public.gigs WHERE id=v_id FOR UPDATE;
    -- Another brand's gig id used to fall through ON CONFLICT ... WHERE and
    -- return ok without saving anything.
    IF NOT FOUND OR v_existing.brand_id<>v_brand THEN RETURN jsonb_build_object('ok',false,'error','gig_not_found','field','id'); END IF;
    IF v_existing.status NOT IN ('draft','open') THEN RETURN jsonb_build_object('ok',false,'error','gig_not_editable'); END IF;
  ELSE
    v_id:=gen_random_uuid();
  END IF;

  v_kind:=p_payload->>'listing_kind';
  IF v_kind NOT IN ('event','venue') OR v_kind IS NULL THEN RETURN jsonb_build_object('ok',false,'error','listing_required','field','listing_kind'); END IF;
  IF coalesce(p_payload->>'listing_id','')!~v_uuid THEN RETURN jsonb_build_object('ok',false,'error','listing_required','field','listing_id'); END IF;
  v_listing:=(p_payload->>'listing_id')::uuid;
  -- The listing must belong to the saving brand (cross-brand ids were accepted).
  IF (v_kind='event' AND NOT EXISTS(SELECT 1 FROM public.events e WHERE e.id=v_listing AND e.brand_id=v_brand AND e.deleted_at IS NULL))
     OR (v_kind='venue' AND NOT EXISTS(SELECT 1 FROM public.venue_listings vl WHERE vl.id=v_listing AND vl.brand_id=v_brand)) THEN
    RETURN jsonb_build_object('ok',false,'error','listing_not_found','field','listing_id');
  END IF;
  IF v_existing.id IS NOT NULL AND (v_existing.listing_kind<>v_kind OR v_existing.listing_id<>v_listing) THEN
    RETURN jsonb_build_object('ok',false,'error','listing_immutable','field','listing_id');
  END IF;

  v_title:=btrim(coalesce(p_payload->>'title_public',''));
  IF char_length(v_title) NOT BETWEEN 8 AND 70 THEN RETURN jsonb_build_object('ok',false,'error','title_length','field','title_public'); END IF;
  v_brief:=btrim(coalesce(p_payload->>'brief_public',''));
  IF char_length(v_brief) NOT BETWEEN 40 AND 800 THEN RETURN jsonb_build_object('ok',false,'error','brief_length','field','brief_public'); END IF;
  v_private:=nullif(btrim(coalesce(p_payload->>'brief_private','')),'');
  IF char_length(coalesce(v_private,''))>2000 THEN RETURN jsonb_build_object('ok',false,'error','private_brief_length','field','brief_private'); END IF;
  v_format:=p_payload->>'format_key';
  IF NOT EXISTS(SELECT 1 FROM public.gig_formats f WHERE f.key=v_format AND f.active) THEN RETURN jsonb_build_object('ok',false,'error','format_invalid','field','format_key'); END IF;
  v_deliverables:=p_payload->'deliverables';
  IF v_deliverables IS NULL OR jsonb_typeof(v_deliverables)<>'array' OR jsonb_array_length(v_deliverables) NOT BETWEEN 1 AND 10 THEN
    RETURN jsonb_build_object('ok',false,'error','deliverables_invalid','field','deliverables');
  END IF;
  v_must_tag:=CASE WHEN p_payload->'must_tag' IS NULL OR jsonb_typeof(p_payload->'must_tag')='null' THEN '{}'::jsonb ELSE p_payload->'must_tag' END;
  IF jsonb_typeof(v_must_tag)<>'object' THEN RETURN jsonb_build_object('ok',false,'error','must_tag_invalid','field','must_tag'); END IF;
  IF coalesce(p_payload->>'city_id','')!~v_uuid OR NOT EXISTS(SELECT 1 FROM public.seeding_cities WHERE id=(p_payload->>'city_id')::uuid) THEN
    RETURN jsonb_build_object('ok',false,'error','city_required','field','city_id');
  END IF;
  v_city:=(p_payload->>'city_id')::uuid;
  v_category:=btrim(coalesce(p_payload->>'category',''));
  IF char_length(v_category) NOT BETWEEN 2 AND 60 THEN RETURN jsonb_build_object('ok',false,'error','category_invalid','field','category'); END IF;
  -- Round 2: exact times. video_due_at is required (old clients may send
  -- post_by only: due at 23:59 that day); shoot_at is optional (null means
  -- the creator proposes a time in Plan the shoot). A time with no offset is
  -- the listing's local time.
  v_tz:=public.issue_4844_listing_zone(v_kind,v_listing,v_brand);
  v_due_txt:=nullif(btrim(coalesce(p_payload->>'video_due_at','')),'');
  v_shoot_txt:=nullif(btrim(coalesce(p_payload->>'shoot_at','')),'');
  IF v_due_txt IS NOT NULL THEN
    v_due:=public.issue_3872_listing_time(v_due_txt,v_tz);
    IF v_due IS NULL THEN RETURN jsonb_build_object('ok',false,'error','video_due_required','field','video_due_at'); END IF;
    v_post_by:=(v_due AT TIME ZONE v_tz)::date;
  ELSIF coalesce(p_payload->>'post_by','')~v_date THEN
    BEGIN v_post_by:=(p_payload->>'post_by')::date;
    EXCEPTION WHEN others THEN RETURN jsonb_build_object('ok',false,'error','date_invalid','field','post_by'); END;
    v_due:=(v_post_by+time '23:59') AT TIME ZONE v_tz;
  ELSE
    RETURN jsonb_build_object('ok',false,'error','video_due_required','field','video_due_at');
  END IF;
  IF v_shoot_txt IS NOT NULL THEN
    v_shoot_at:=public.issue_3872_listing_time(v_shoot_txt,v_tz);
    IF v_shoot_at IS NULL THEN RETURN jsonb_build_object('ok',false,'error','date_invalid','field','shoot_at'); END IF;
  END IF;
  -- A set shoot time with no window shoots on that day.
  IF v_shoot_at IS NOT NULL AND coalesce(p_payload->>'shoot_window_start','')='' AND coalesce(p_payload->>'shoot_window_end','')='' THEN
    v_start:=(v_shoot_at AT TIME ZONE v_tz)::date; v_end:=v_start;
  ELSE
    IF coalesce(p_payload->>'shoot_window_start','')!~v_date THEN RETURN jsonb_build_object('ok',false,'error','date_invalid','field','shoot_window_start'); END IF;
    IF coalesce(p_payload->>'shoot_window_end','')!~v_date THEN RETURN jsonb_build_object('ok',false,'error','date_invalid','field','shoot_window_end'); END IF;
    BEGIN
      v_start:=(p_payload->>'shoot_window_start')::date; v_end:=(p_payload->>'shoot_window_end')::date;
    EXCEPTION WHEN others THEN RETURN jsonb_build_object('ok',false,'error','date_invalid','field','shoot_window_start');
    END;
  END IF;
  -- Past shoot windows were accepted. A new or moved window must start today
  -- or later; every window must still be open.
  IF v_end<current_date THEN RETURN jsonb_build_object('ok',false,'error','shoot_window_in_past','field','shoot_window_end'); END IF;
  IF v_start<current_date AND (v_existing.id IS NULL OR v_existing.shoot_window_start IS DISTINCT FROM v_start) THEN
    RETURN jsonb_build_object('ok',false,'error','shoot_window_in_past','field','shoot_window_start');
  END IF;
  IF v_end<v_start THEN RETURN jsonb_build_object('ok',false,'error','shoot_window_order','field','shoot_window_end'); END IF;
  IF v_shoot_at IS NOT NULL THEN
    IF v_shoot_at<=now() AND (v_existing.id IS NULL OR v_existing.shoot_at IS DISTINCT FROM v_shoot_at) THEN
      RETURN jsonb_build_object('ok',false,'error','shoot_window_in_past','field','shoot_at');
    END IF;
    IF (v_shoot_at AT TIME ZONE v_tz)::date NOT BETWEEN v_start AND v_end THEN
      RETURN jsonb_build_object('ok',false,'error','shoot_outside_window','field','shoot_at');
    END IF;
  END IF;
  -- The video must be due in the future (an unchanged due time on an edit
  -- may stay as it was) and after the shoot.
  IF v_due<=now() AND (v_existing.id IS NULL OR v_existing.video_due_at IS DISTINCT FROM v_due) THEN
    RETURN jsonb_build_object('ok',false,'error','video_due_required','field','video_due_at');
  END IF;
  IF v_shoot_at IS NOT NULL AND v_due<=v_shoot_at THEN
    RETURN jsonb_build_object('ok',false,'error','video_due_before_shoot','field','video_due_at');
  END IF;
  IF v_post_by<v_end THEN RETURN jsonb_build_object('ok',false,'error','post_by_before_shoot','field','post_by'); END IF;
  IF coalesce(nullif(p_payload->>'usage_days',''),'90')!~v_int THEN RETURN jsonb_build_object('ok',false,'error','usage_invalid','field','usage_days'); END IF;
  v_usage:=coalesce(nullif(p_payload->>'usage_days',''),'90')::integer;
  IF v_usage NOT IN (30,90,365) THEN RETURN jsonb_build_object('ok',false,'error','usage_invalid','field','usage_days'); END IF;
  -- The host names the most each creator can be paid, in minor units.
  -- Closing or cancelling a gig saved before pay existed keeps it as stored.
  IF nullif(p_payload->>'pay_up_to_minor','') IS NULL AND v_existing.id IS NOT NULL
     AND v_existing.pay_up_to_minor IS NULL
     AND coalesce(nullif(p_payload->>'status',''),'') IN ('closed','cancelled') THEN
    v_pay:=NULL;
  ELSIF coalesce(p_payload->>'pay_up_to_minor','')!~'^[0-9]{1,15}$' OR (p_payload->>'pay_up_to_minor')::bigint<=0 THEN
    RETURN jsonb_build_object('ok',false,'error','pay_required','field','pay_up_to_minor');
  ELSE
    v_pay:=(p_payload->>'pay_up_to_minor')::bigint;
  END IF;
  v_currency:=upper(btrim(coalesce(p_payload->>'currency','')));
  IF v_currency!~'^[A-Z]{3}$' THEN RETURN jsonb_build_object('ok',false,'error','currency_invalid','field','currency'); END IF;
  IF v_existing.id IS NOT NULL AND v_existing.currency<>v_currency THEN RETURN jsonb_build_object('ok',false,'error','currency_immutable','field','currency'); END IF;
  -- #4402 D2: the budget is at least the currency minimum, except when the
  -- save only closes or cancels the gig.
  IF coalesce(nullif(p_payload->>'status',''),'') NOT IN ('closed','cancelled') THEN
    v_below:=public.issue_4402_gig_fee_below_minimum(v_pay,v_currency,'pay_up_to_minor');
    IF v_below IS NOT NULL THEN RETURN v_below; END IF;
  END IF;
  IF nullif(p_payload->>'sales_share_bps','') IS NOT NULL THEN
    IF p_payload->>'sales_share_bps'!~v_int OR (p_payload->>'sales_share_bps')::integer NOT BETWEEN 100 AND 3000 THEN
      RETURN jsonb_build_object('ok',false,'error','sales_share_invalid','field','sales_share_bps');
    END IF;
    v_share:=(p_payload->>'sales_share_bps')::integer;
  END IF;
  IF coalesce(nullif(p_payload->>'shoot_passes',''),'1')!~v_int OR coalesce(nullif(p_payload->>'shoot_passes',''),'1')::integer NOT BETWEEN 0 AND 4 THEN
    RETURN jsonb_build_object('ok',false,'error','shoot_passes_invalid','field','shoot_passes');
  END IF;
  v_passes:=coalesce(nullif(p_payload->>'shoot_passes',''),'1')::integer;
  IF coalesce(nullif(p_payload->>'slots',''),'1')!~v_int OR coalesce(nullif(p_payload->>'slots',''),'1')::integer NOT BETWEEN 1 AND 10 THEN
    RETURN jsonb_build_object('ok',false,'error','slots_invalid','field','slots');
  END IF;
  v_slots:=coalesce(nullif(p_payload->>'slots',''),'1')::integer;
  IF v_existing.id IS NOT NULL THEN
    SELECT count(*) INTO v_hired FROM public.gig_contracts x WHERE x.gig_id=v_id AND x.state NOT IN ('declined','expired','cancelled','resolved_refund');
    IF v_slots<v_hired THEN RETURN jsonb_build_object('ok',false,'error','slots_below_hired','field','slots'); END IF;
  END IF;
  v_visibility:=coalesce(nullif(p_payload->>'visibility',''),'board');
  IF v_visibility NOT IN ('board','invite_only') THEN RETURN jsonb_build_object('ok',false,'error','visibility_invalid','field','visibility'); END IF;
  v_status:=coalesce(nullif(p_payload->>'status',''),coalesce(v_existing.status,'draft'));
  IF v_status NOT IN ('draft','open','closed','cancelled') OR (v_existing.id IS NULL AND v_status NOT IN ('draft','open')) THEN
    RETURN jsonb_build_object('ok',false,'error','status_invalid','field','status');
  END IF;

  v_hits:=public.issue_3872_brief_lint(v_brand,v_kind,v_listing,v_title)
    || public.issue_3872_brief_lint(v_brand,v_kind,v_listing,v_brief);
  IF cardinality(v_hits)>0 THEN
    RETURN jsonb_build_object('ok',false,'error','public_brief_not_anonymous','reasons',to_jsonb(v_hits),'field','brief_public');
  END IF;

  BEGIN
    IF v_existing.id IS NULL THEN
      INSERT INTO public.gigs(id,brand_id,listing_kind,listing_id,title_public,brief_public,brief_private,format_key,deliverables,must_tag,city_id,category,shoot_window_start,shoot_window_end,post_by,video_due_at,shoot_at,usage_days,pay_up_to_minor,currency,sales_share_bps,shoot_passes,slots,visibility,status,created_by)
      VALUES(v_id,v_brand,v_kind,v_listing,v_title,v_brief,v_private,v_format,v_deliverables,v_must_tag,v_city,v_category,v_start,v_end,v_post_by,v_due,v_shoot_at,v_usage,v_pay,v_currency,v_share,v_passes,v_slots,v_visibility,v_status,v_actor);
    ELSE
      UPDATE public.gigs SET title_public=v_title,brief_public=v_brief,brief_private=v_private,format_key=v_format,
        deliverables=v_deliverables,must_tag=v_must_tag,city_id=v_city,category=v_category,
        shoot_window_start=v_start,shoot_window_end=v_end,post_by=v_post_by,video_due_at=v_due,shoot_at=v_shoot_at,usage_days=v_usage,
        pay_up_to_minor=v_pay,sales_share_bps=v_share,shoot_passes=v_passes,slots=v_slots,
        visibility=v_visibility,status=v_status,version=version+1
      WHERE id=v_id;
    END IF;
  EXCEPTION WHEN check_violation OR not_null_violation OR foreign_key_violation OR invalid_text_representation OR numeric_value_out_of_range THEN
    -- Never surface raw constraint text; name the constraint as the field.
    GET STACKED DIAGNOSTICS v_constraint=CONSTRAINT_NAME;
    RETURN jsonb_build_object('ok',false,'error','invalid_gig','field',coalesce(nullif(v_constraint,''),'gig'));
  END;
  RETURN jsonb_build_object('ok',true,'id',v_id,'status',v_status);
END;
$function$;
REVOKE ALL ON FUNCTION public.gig_save(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gig_save(jsonb) TO authenticated, service_role;

-- 5': the guarded correction of exactly 3 gigs (see the header).
DO $fix$
DECLARE r record; v_n integer:=0;
BEGIN
  FOR r IN
    WITH want(id, due, shoot) AS (VALUES
      ('87d3f82a-7801-46fa-a981-a8c141be4d52'::uuid, '2026-11-26 18:00+00'::timestamptz, '2026-11-18 19:00+00'::timestamptz),
      ('c81c4762-62fd-49d5-9aed-47a6621b2cda'::uuid, '2026-11-19 19:39+00'::timestamptz, '2026-11-18 18:39+00'::timestamptz),
      ('1e90416d-aa7d-4006-a293-fddd70b9234d'::uuid, '2026-12-30 18:00+00'::timestamptz, NULL::timestamptz)),
    fixed AS (
      UPDATE public.gigs g SET
        video_due_at=(g.video_due_at AT TIME ZONE 'UTC') AT TIME ZONE z.tz,
        shoot_at=CASE WHEN g.shoot_at IS NULL THEN NULL ELSE (g.shoot_at AT TIME ZONE 'UTC') AT TIME ZONE z.tz END,
        post_by=(((g.video_due_at AT TIME ZONE 'UTC') AT TIME ZONE z.tz) AT TIME ZONE z.tz)::date
      FROM want w CROSS JOIN LATERAL (SELECT public.issue_3872_gig_timezone(w.id) AS tz) z
      WHERE g.id=w.id AND g.video_due_at=w.due AND g.shoot_at IS NOT DISTINCT FROM w.shoot
      RETURNING g.id, z.tz, w.due AS old_due, w.shoot AS old_shoot, g.video_due_at AS new_due, g.shoot_at AS new_shoot, g.post_by AS new_post_by)
    SELECT * FROM fixed
  LOOP
    v_n:=v_n+1;
    RAISE NOTICE 'issue_4844 gig % (%): due % -> %, shoot % -> %, post_by %',
      r.id, r.tz, r.old_due, r.new_due, r.old_shoot, r.new_shoot, r.new_post_by;
  END LOOP;
  RAISE NOTICE 'issue_4844 corrected % gig(s)', v_n;
END;
$fix$;

COMMIT;
