-- #4842: creators add their bank first, and their rates use only that bank's currency.
-- Seth approved the spec (S1 to S5) and the payout-matching addendum (M1 to M4) on 10 Dec 2026.
--
-- Function and trigger definitions only. No data is rewritten: existing rates
-- keep their price and currency (no exchange rate is invented), and no open
-- interest, invite or contract is cancelled.
--
-- Invariant (issue 4842): a creator is shown, invited or booked only for money
-- their connected bank can receive. One owner for the rule:
-- issue_4842_creator_can_be_paid(creator, currency). NGN needs a verified
-- Paystack account; any other currency needs an active Stripe account.

-- ---------------------------------------------------------------------------
-- The rule, one owner.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_4842_creator_can_be_paid(p_creator uuid, p_currency text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN p_creator IS NULL OR p_currency IS NULL THEN false
    WHEN upper(p_currency)='NGN' THEN EXISTS(SELECT 1 FROM public.payee_accounts a WHERE a.user_id=p_creator AND a.paystack_status='verified')
    ELSE EXISTS(SELECT 1 FROM public.payee_accounts a WHERE a.user_id=p_creator AND a.stripe_status='active')
  END;
$function$;

-- The payout countries the app offers (app-mobile payoutService PAYOUT_COUNTRIES)
-- and their currencies (countryCurrencyService countryToCurrencyMap). A fixed
-- list, so the bank's currency never depends on a cache table. The parity test
-- issue_4842_payout_country_currency_parity keeps it equal to the app list.
-- ISSUE_4842_PAYOUT_COUNTRY_CURRENCY_BEGIN
CREATE OR REPLACE FUNCTION public.issue_4842_payout_country_currency(p_country text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- orch-strict-grep-allow offering-currency-list: maps a payout country to its bank's currency (parity-tested against the app's PAYOUT_COUNTRIES); it admits or refuses no offering currency
  SELECT c.currency FROM (VALUES
    ('US','USD'),
    ('NG','NGN'),
    ('GB','GBP'),
    ('CA','CAD'),
    ('IE','EUR'),
    ('FR','EUR'),
    ('DE','EUR'),
    ('ES','EUR'),
    ('IT','EUR'),
    ('NL','EUR'),
    ('PT','EUR'),
    ('BE','EUR'),
    ('AT','EUR'),
    ('CH','CHF'),
    ('SE','SEK'),
    ('NO','NOK'),
    ('DK','DKK'),
    ('FI','EUR'),
    ('PL','PLN'),
    ('CZ','CZK'),
    ('GR','EUR'),
    ('HU','HUF'),
    ('RO','RON'),
    ('BG','BGN'),
    ('HR','EUR'),
    ('SI','EUR'),
    ('SK','EUR'),
    ('LT','EUR'),
    ('LV','EUR'),
    ('EE','EUR'),
    ('LU','EUR'),
    ('MT','EUR'),
    ('CY','EUR'),
    ('IS','ISK'),
    ('LI','CHF')
  ) AS c(country, currency)
  WHERE c.country=upper(btrim(p_country));
$function$;
-- ISSUE_4842_PAYOUT_COUNTRY_CURRENCY_END

-- The connected bank's currency: Paystack's when verified, else the payout
-- country's currency (fixed list above) when Stripe is active, else NULL.
CREATE OR REPLACE FUNCTION public.issue_4842_creator_bank_currency(p_creator uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN a.paystack_status='verified' AND a.paystack_currency IS NOT NULL THEN upper(a.paystack_currency)
    WHEN a.stripe_status='active' THEN public.issue_4842_payout_country_currency(a.stripe_country)
    ELSE NULL
  END
  FROM public.payee_accounts a WHERE a.user_id=p_creator;
$function$;

REVOKE ALL ON FUNCTION public.issue_4842_creator_can_be_paid(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4842_creator_can_be_paid(uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4842_payout_country_currency(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4842_payout_country_currency(text) TO service_role;
REVOKE ALL ON FUNCTION public.issue_4842_creator_bank_currency(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_4842_creator_bank_currency(uuid) TO service_role;


-- S3: the server refuses a rate in another currency.
CREATE OR REPLACE FUNCTION public.creator_package_upsert(p_format_key text, p_platforms text[], p_price_minor bigint, p_currency text, p_turnaround_days integer, p_includes_usage_days integer DEFAULT 90, p_extra_usage_price_minor bigint DEFAULT NULL::bigint, p_active boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_id uuid:=auth.uid(); v_row public.creator_packages; v_bank text;
BEGIN
  IF v_id IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='28000'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.creator_profiles WHERE creator_account_id=v_id) THEN
    RAISE EXCEPTION 'creator_profile_required' USING ERRCODE='P0002';
  END IF;
  -- #4842 S3: a rate is priced in the connected bank's currency. Turning a
  -- rate off is always allowed, so a rate in the wrong currency can be stopped.
  IF coalesce(p_active,true) THEN
    v_bank:=public.issue_4842_creator_bank_currency(v_id);
    IF v_bank IS NULL THEN RAISE EXCEPTION 'payout_required' USING ERRCODE='P0001'; END IF;
    IF upper(coalesce(p_currency,''))<>v_bank THEN
      RAISE EXCEPTION 'package_currency_mismatch:%',v_bank USING ERRCODE='P0001';
    END IF;
  END IF;
  INSERT INTO public.creator_packages(creator_account_id,format_key,platforms,price_minor,currency,turnaround_days,includes_usage_days,extra_usage_price_minor,active)
  VALUES(v_id,p_format_key,p_platforms,p_price_minor,upper(p_currency),p_turnaround_days,p_includes_usage_days,p_extra_usage_price_minor,p_active)
  ON CONFLICT(creator_account_id,format_key) DO UPDATE SET platforms=excluded.platforms,
    price_minor=excluded.price_minor,currency=excluded.currency,turnaround_days=excluded.turnaround_days,
    includes_usage_days=excluded.includes_usage_days,extra_usage_price_minor=excluded.extra_usage_price_minor,active=excluded.active
  RETURNING * INTO v_row;
  PERFORM public.issue_3872_recompute_creator_verification(v_id,false);
  RETURN to_jsonb(v_row)-'creator_account_id';
END;
$function$;


-- S1: the bank is step 1. S4: the rates check counts only rates in the bank's currency.
CREATE OR REPLACE FUNCTION public.issue_3872_creator_checks(p_creator_account_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_array(
    jsonb_build_object('key','payout','label','Payout account','done',EXISTS(SELECT 1 FROM public.payee_accounts a WHERE a.user_id=p_creator_account_id AND (a.stripe_status='active' OR a.paystack_status='verified'))),
    jsonb_build_object('key','profile','label','Your profile','done',p.creator_account_id IS NOT NULL),
    -- #4842 S4: only active rates in the bank's currency count.
    jsonb_build_object('key','rates','label','Your rates','done',EXISTS(SELECT 1 FROM public.creator_packages k WHERE k.creator_account_id=p_creator_account_id AND k.active AND k.currency=public.issue_4842_creator_bank_currency(p_creator_account_id))),
    jsonb_build_object('key','showcase','label','Showcase video','done',EXISTS(SELECT 1 FROM public.creator_media_jobs m WHERE m.owner_kind='creator' AND m.owner_id=p_creator_account_id AND m.purpose='showcase' AND m.status='ready' AND m.deleted_at IS NULL)),
    jsonb_build_object('key','socials','label','Verified social account','done',EXISTS(SELECT 1 FROM public.creator_handles h WHERE h.creator_account_id=p_creator_account_id AND h.verified_at IS NOT NULL AND NOT h.review_required)),
    jsonb_build_object('key','agreement','label','Creator agreement','done',coalesce(public.issue_4216_creator_has_current_agreement(p_creator_account_id) AND p.date_of_birth IS NOT NULL AND p.date_of_birth<=(current_date-interval '18 years')::date,false))
  ) FROM (SELECT 1) one LEFT JOIN public.creator_profiles p ON p.creator_account_id=p_creator_account_id;
$function$;


-- S4: each rate says whether it needs repricing.
CREATE OR REPLACE FUNCTION public.creator_setup_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_id uuid:=auth.uid(); v_profile public.creator_profiles;
BEGIN
  IF v_id IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='28000'; END IF;
  SELECT * INTO v_profile FROM public.creator_profiles WHERE creator_account_id=v_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('profile',false,'mode_enabled',false,'verification','incomplete','review_note',NULL,'declined_reason',NULL,
      'checks',public.issue_3872_creator_checks(v_id),'home_city',NULL,
      'suggested_handles',public.issue_4402_suggested_handles(v_id),
      'missing',jsonb_build_array('profile','verified_handle','package','processed_showcase','active_payout','signed_agreement'));
  END IF;
  RETURN jsonb_build_object(
    'profile',true,'mode_enabled',v_profile.mode_enabled,'verification',v_profile.verification,
    'review_note',CASE WHEN v_profile.verification IN ('needs_more','suspended') THEN v_profile.review_note END,
    'declined_reason',CASE WHEN v_profile.verification='declined' THEN v_profile.declined_reason END,
    'checks',public.issue_3872_creator_checks(v_id),
    'display_name',v_profile.display_name,'niches',to_jsonb(v_profile.niches),
    'home_city',public.issue_3872_creator_home_city_json(v_id),
    'missing',to_jsonb(array_replace(v_profile.verification_reasons,'active_package','package')),
    'handles',(SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',h.id,'platform',h.platform,'handle',h.handle,'verify_code',h.verify_code,
        'verified',h.verified_at IS NOT NULL,'review_required',h.review_required,'expires_at',h.verify_expires_at,
        'follower_band',h.follower_band,'follower_source',h.follower_source,
        'last_check_status',h.last_check_status,'last_checked_at',h.last_checked_at,'rejected_note',h.rejected_note
      ) ORDER BY h.platform),'[]'::jsonb) FROM public.creator_handles h WHERE h.creator_account_id=v_id),
    'suggested_handles',public.issue_4402_suggested_handles(v_id),
    -- #4842 S4: needs_reprice when the rate's currency is not the bank's (or there is no bank).
    'packages',(SELECT coalesce(jsonb_agg((to_jsonb(p)-'creator_account_id')||jsonb_build_object('needs_reprice',p.currency IS DISTINCT FROM b.bank) ORDER BY p.format_key),'[]'::jsonb)
      FROM public.creator_packages p CROSS JOIN (SELECT public.issue_4842_creator_bank_currency(v_id) AS bank) b WHERE p.creator_account_id=v_id)
  );
END;
$function$;


-- S4: the host's pre-hire profile leaves out rates in another currency.
CREATE OR REPLACE FUNCTION public.prehire_creator_profile(p_creator_account_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN EXISTS(SELECT 1 FROM public.brands b WHERE public.biz_is_brand_member_for_read(b.id,auth.uid()))
    AND p.mode_enabled AND p.verification='verified' THEN jsonb_build_object(
      'id',p.creator_account_id,'display_name',p.display_name,'city_id',p.home_city_id,'niches',p.niches,'languages',p.languages,
      'follower_bands',(SELECT coalesce(jsonb_agg(jsonb_build_object('platform',h.platform,'band',h.follower_band,'verified',h.verified_at IS NOT NULL,'source',h.follower_source) ORDER BY h.platform),'[]'::jsonb) FROM public.creator_handles h WHERE h.creator_account_id=p.creator_account_id AND h.verified_at IS NOT NULL AND NOT h.review_required AND h.follower_source='admin' AND h.follower_band IS NOT NULL),
      'showcase',(SELECT coalesce(jsonb_agg(jsonb_build_object('media_id',m.id,'thumb',NULL) ORDER BY m.created_at DESC),'[]'::jsonb) FROM public.creator_media_jobs m WHERE m.owner_id=p.creator_account_id AND m.purpose='showcase' AND m.status='ready' AND m.deleted_at IS NULL),
      'rating',CASE WHEN p.rating_count>0 THEN p.rating_avg_x100/100.0 END,'rating_count',p.rating_count,'completed',p.completed_gigs,'reliability',p.reliability_bps,
      'packages',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'format_key',c.format_key,'platforms',c.platforms,'price_minor',c.price_minor,'currency',c.currency,'turnaround_days',c.turnaround_days,'includes_usage_days',c.includes_usage_days,'extra_usage_price_minor',c.extra_usage_price_minor) ORDER BY c.format_key),'[]'::jsonb) FROM public.creator_packages c WHERE c.creator_account_id=p.creator_account_id AND c.active
        -- #4842 S4: hosts never see a rate the creator's bank can't be paid in.
        AND c.currency=public.issue_4842_creator_bank_currency(p.creator_account_id))
    ) ELSE NULL END FROM public.creator_profiles p WHERE p.creator_account_id=p_creator_account_id;
$function$;


-- S4: Admin keeps every rate and marks the ones to reprice.
CREATE OR REPLACE FUNCTION public.admin_creator_detail(p_creator_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_p public.creator_profiles; v_missing jsonb; v_city jsonb; v_payee public.payee_accounts;
  v_local public.locals; v_app public.local_applications; v_email text; v_person public.profiles;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'admin_only' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_p FROM public.creator_profiles WHERE creator_account_id=p_creator_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','creator_not_found'); END IF;
  v_missing:=public.issue_4402_creator_verify_blockers(p_creator_id);
  v_city:=public.issue_3872_creator_home_city_json(p_creator_id);
  SELECT * INTO v_payee FROM public.payee_accounts WHERE user_id=p_creator_id;
  SELECT * INTO v_local FROM public.locals WHERE user_id=p_creator_id;
  SELECT * INTO v_app FROM public.local_applications WHERE user_id=p_creator_id ORDER BY created_at DESC LIMIT 1;
  SELECT * INTO v_person FROM public.profiles WHERE id=p_creator_id;
  SELECT email INTO v_email FROM auth.users WHERE id=p_creator_id;
  RETURN jsonb_build_object(
    'ok',true,
    'creator_id',v_p.creator_account_id,
    'display_name',v_p.display_name,
    'account_name',coalesce(nullif(btrim(v_person.display_name),''),nullif(btrim(v_person.username),''),nullif(btrim(concat_ws(' ',v_person.first_name,v_person.last_name)),'')),
    'verification',v_p.verification,'review_note',v_p.review_note,'declined_reason',v_p.declined_reason,
    'reviewed_at',v_p.reviewed_at,'created_at',v_p.created_at,'updated_at',v_p.updated_at,
    'person',jsonb_build_object(
      'email_masked',CASE WHEN v_email ~ '^[^@]+@.+$' THEN left(v_email,1)||'***@'||split_part(v_email,'@',2) END,
      'country_code',v_person.country,'created_at',v_person.created_at),
    'about',jsonb_build_object(
      'bio',v_p.bio,'niches',to_jsonb(v_p.niches),'languages',to_jsonb(v_p.languages),
      'home_city',CASE WHEN v_city IS NULL THEN NULL ELSE v_city||jsonb_build_object('country_code',
        (SELECT c.country_code FROM public.seeding_cities c WHERE c.id=v_p.home_city_id)) END,
      'date_of_birth_present',v_p.date_of_birth IS NOT NULL,
      'age_18_plus',coalesce(v_p.date_of_birth<=(current_date-interval '18 years')::date,false)),
    'checks',(SELECT coalesce(jsonb_agg(jsonb_build_object('key',c->>'key','done',coalesce((c->>'done')::boolean,false)) ORDER BY ord),'[]'::jsonb)
              FROM jsonb_array_elements(public.issue_3872_creator_checks(p_creator_id)) WITH ORDINALITY t(c,ord)),
    'missing',(SELECT coalesce(jsonb_agg(m),'[]'::jsonb) FROM jsonb_array_elements_text(v_missing) m WHERE m<>'handle_review'),
    'needs_person',(SELECT coalesce(jsonb_agg(jsonb_build_object('kind','handle_review','platform',h.platform) ORDER BY h.platform),'[]'::jsonb)
                    FROM public.creator_handles h WHERE h.creator_account_id=p_creator_id AND h.review_required),
    'can_verify',jsonb_array_length(v_missing)=0,
    'showcase',(SELECT coalesce(jsonb_agg(jsonb_build_object(
        'job_id',m.id,'status',m.status,'duration_s',m.duration_s,'width',m.width,'height',m.height,
        'aspect_warning',m.aspect_warning,'failure_code',m.failure_code,'ready_at',m.ready_at,'created_at',m.created_at
      ) ORDER BY m.created_at DESC),'[]'::jsonb)
      FROM (SELECT * FROM public.creator_media_jobs
             WHERE owner_kind='creator' AND owner_id=p_creator_id AND purpose='showcase' AND deleted_at IS NULL
             ORDER BY created_at DESC LIMIT 6) m),
    'handles',(SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',h.id,'platform',h.platform,'handle',h.handle,'verify_code',h.verify_code,
        'follower_band',h.follower_band,'follower_source',h.follower_source,'self_reported_band',h.self_reported_band,
        'verified_at',h.verified_at,'last_checked_at',h.last_checked_at,'last_check_status',h.last_check_status,
        'review_required',h.review_required,'review_reason',h.review_reason,'rejected_note',h.rejected_note,
        'verify_expires_at',h.verify_expires_at
      ) ORDER BY h.platform),'[]'::jsonb) FROM public.creator_handles h WHERE h.creator_account_id=p_creator_id),
    'packages',(SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',k.id,'format_key',k.format_key,'format_label',f.name,'platforms',to_jsonb(k.platforms),
        'price_minor',k.price_minor,'currency',k.currency,'turnaround_days',k.turnaround_days,
        'includes_usage_days',k.includes_usage_days,'extra_usage_price_minor',k.extra_usage_price_minor,
        'active',k.active,'updated_at',k.updated_at,
        -- #4842 S4: ops still see every rate, marked when the bank pays another currency.
        'needs_reprice',k.currency IS DISTINCT FROM b.bank,'bank_currency',b.bank
      ) ORDER BY k.active DESC,k.updated_at DESC),'[]'::jsonb)
      FROM public.creator_packages k LEFT JOIN public.gig_formats f ON f.key=k.format_key
      CROSS JOIN (SELECT public.issue_4842_creator_bank_currency(p_creator_id) AS bank) b
      WHERE k.creator_account_id=p_creator_id),
    'payout',CASE
      WHEN v_payee.user_id IS NULL THEN jsonb_build_object('provider',NULL,'status','none')
      WHEN v_payee.paystack_status='verified' THEN jsonb_build_object('provider','paystack','status','verified')
      WHEN v_payee.stripe_status='active' THEN jsonb_build_object('provider','stripe','status','active')
      WHEN v_payee.stripe_status<>'none' THEN jsonb_build_object('provider','stripe','status',v_payee.stripe_status)
      WHEN v_payee.paystack_status<>'none' THEN jsonb_build_object('provider','paystack','status',v_payee.paystack_status)
      ELSE jsonb_build_object('provider',NULL,'status','none') END,
    'agreement',jsonb_build_object('signed',public.issue_4216_creator_has_current_agreement(p_creator_id),
      'version',v_p.agreement_version,'signed_at',v_p.agreement_signed_at),
    'local',jsonb_build_object(
      'status',CASE WHEN v_local.id IS NOT NULL THEN v_local.status
                    WHEN v_app.id IS NULL THEN 'none'
                    WHEN v_app.status='agreement_pending' THEN 'invited'
                    ELSE 'applied' END,
      'application_status',v_app.status,
      'city_name',(SELECT c.name FROM public.seeding_cities c WHERE c.id=coalesce(v_local.city_id,v_app.city_id)),
      'seat_started_on',v_local.seat_started_on,
      'application_handles',CASE WHEN v_app.id IS NULL THEN '{}'::jsonb ELSE v_app.handles END),
    'gigs',(SELECT jsonb_build_object('contracts_total',count(*),
        'contracts_active',count(*) FILTER (WHERE g.state NOT IN ('completed','declined','expired','cancelled','resolved_release','resolved_partial','resolved_refund')))
      FROM public.gig_contracts g WHERE g.creator_account_id=p_creator_id),
    'history',(SELECT coalesce(jsonb_agg(jsonb_build_object(
        'at',e.at,'action',e.action,'note',e.note,'platform',e.platform,'handle_id',e.handle_id,'follower_band',e.follower_band,'previous_follower_band',e.previous_follower_band,
        'actor_name',coalesce(nullif(btrim(a.display_name),''),nullif(btrim(a.username),''),nullif(btrim(concat_ws(' ',a.first_name,a.last_name)),''))
      ) ORDER BY e.at,e.id),'[]'::jsonb)
      FROM public.creator_review_events e LEFT JOIN public.profiles a ON a.id=e.actor
      WHERE e.creator_account_id=p_creator_id)
  );
END;
$function$;


-- M: gig_interest_send keeps payout_rail_mismatch, through the one helper.
CREATE OR REPLACE FUNCTION public.gig_interest_send(p_gig_id uuid, p_package_id uuid, p_quoted_minor bigint, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_gig public.gigs; v_hits text[]; v_existing public.gig_interest; v_below jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='28000'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.creator_profiles WHERE creator_account_id=v_actor AND verification='verified' AND mode_enabled) THEN
    RETURN jsonb_build_object('ok',false,'error','creator_not_ready');
  END IF;
  SELECT * INTO v_gig FROM public.gigs WHERE id=p_gig_id;
  IF NOT FOUND OR v_gig.status<>'open' OR v_gig.shoot_window_end<current_date
     OR NOT public.issue_3872_creator_gigs_on(v_gig.brand_id)
     OR (v_gig.visibility='invite_only' AND NOT EXISTS(SELECT 1 FROM public.gig_invites i WHERE i.gig_id=v_gig.id AND i.creator_account_id=v_actor)) THEN
    RETURN jsonb_build_object('ok',false,'error','gig_not_open');
  END IF;
  IF public.issue_3872_gig_slots_left(v_gig.id)=0 THEN RETURN jsonb_build_object('ok',false,'error','gig_full'); END IF;
  IF NOT EXISTS(SELECT 1 FROM public.creator_packages WHERE id=p_package_id AND creator_account_id=v_actor AND active) THEN
    RETURN jsonb_build_object('ok',false,'error','package_not_owned','field','package_id');
  END IF;
  IF p_quoted_minor IS NULL OR p_quoted_minor<=0 THEN RETURN jsonb_build_object('ok',false,'error','quote_invalid','field','quoted_minor'); END IF;
  -- #4402 OQ-8: the interest price is at least the currency minimum.
  v_below:=public.issue_4402_gig_fee_below_minimum(p_quoted_minor,v_gig.currency,'quoted_minor');
  IF v_below IS NOT NULL THEN RETURN v_below; END IF;
  IF char_length(btrim(coalesce(p_note,'')))>300 THEN RETURN jsonb_build_object('ok',false,'error','note_too_long','field','note'); END IF;
  v_hits:=public.issue_3872_brief_lint(v_gig.brand_id,v_gig.listing_kind,v_gig.listing_id,coalesce(p_note,''));
  IF cardinality(v_hits)>0 THEN RETURN jsonb_build_object('ok',false,'error','note_not_anonymous','reasons',to_jsonb(v_hits),'field','note'); END IF;
  -- #4842: the payout rule has one owner.
  IF NOT public.issue_4842_creator_can_be_paid(v_actor,v_gig.currency) THEN
    RETURN jsonb_build_object('ok',false,'error','payout_rail_mismatch','currency',v_gig.currency);
  END IF;
  -- #4842 S4: a rate in another currency than the bank's can't be booked until it is repriced.
  IF NOT EXISTS(SELECT 1 FROM public.creator_packages WHERE id=p_package_id AND currency=public.issue_4842_creator_bank_currency(v_actor)) THEN
    RETURN jsonb_build_object('ok',false,'error','package_currency_mismatch','field','package_id','currency',public.issue_4842_creator_bank_currency(v_actor));
  END IF;
  SELECT * INTO v_existing FROM public.gig_interest WHERE gig_id=p_gig_id AND creator_account_id=v_actor FOR UPDATE;
  -- #4402 E31: an open interest can change its price, package and note; it
  -- keeps its status. Offered or passed interest cannot change.
  IF FOUND AND v_existing.status IN ('sent','shortlisted') THEN
    UPDATE public.gig_interest SET package_id=p_package_id,quoted_minor=p_quoted_minor,note=nullif(btrim(p_note),''),updated_at=now()
     WHERE id=v_existing.id;
    RETURN jsonb_build_object('ok',true,'updated',true,'status',v_existing.status);
  END IF;
  IF FOUND AND v_existing.status<>'withdrawn' THEN RETURN jsonb_build_object('ok',false,'error','already_interested'); END IF;
  INSERT INTO public.gig_interest(gig_id,creator_account_id,package_id,quoted_minor,note) VALUES(p_gig_id,v_actor,p_package_id,p_quoted_minor,nullif(btrim(p_note),''))
  ON CONFLICT(gig_id,creator_account_id) DO UPDATE SET package_id=excluded.package_id,quoted_minor=excluded.quoted_minor,note=excluded.note,status='sent';
  RETURN jsonb_build_object('ok',true);
END;
$function$;


-- M1: the board lists only gigs the creator can be paid for.
CREATE OR REPLACE FUNCTION public.creator_gig_board(p_city_id uuid DEFAULT NULL::uuid, p_format_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(public.issue_3872_public_gig_json(g.id,auth.uid()) ORDER BY g.shoot_window_start,g.created_at),'[]'::jsonb)
  FROM public.gigs g
  WHERE (p_city_id IS NULL OR g.city_id=p_city_id) AND (p_format_key IS NULL OR g.format_key=p_format_key)
    AND public.issue_3872_gig_visible_to_creator(g.id,auth.uid())
    -- #4842 M1: only gigs this creator's bank can receive, invite-only included.
    AND public.issue_4842_creator_can_be_paid(auth.uid(),g.currency)
    AND EXISTS(SELECT 1 FROM public.creator_profiles p WHERE p.creator_account_id=auth.uid() AND p.mode_enabled AND p.verification='verified'
      AND (p_city_id IS NOT NULL OR g.visibility<>'board'
           OR p.home_city_pending_name IS NULL));
$function$;


-- M1: saved gigs (gig_creator_home 'saved') follow the board's rule.
CREATE OR REPLACE FUNCTION public.creator_saved_gigs()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(public.issue_3872_public_gig_json(s.gig_id,auth.uid()) ORDER BY s.created_at DESC),'[]'::jsonb)
  FROM public.creator_saved_gigs s
  WHERE s.creator_account_id=auth.uid() AND public.issue_3872_gig_visible_to_creator(s.gig_id,auth.uid())
    -- #4842 M1: gig_creator_home's gig list follows the same rule as the board.
    AND public.issue_4842_creator_can_be_paid(auth.uid(),(SELECT g.currency FROM public.gigs g WHERE g.id=s.gig_id));
$function$;


-- M2: every gig a creator opens says whether their bank can receive it.
CREATE OR REPLACE FUNCTION public.issue_3872_public_gig_json(p_gig_id uuid, p_viewer uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'id',g.id,'title_public',g.title_public,'brief_public',g.brief_public,'format_key',g.format_key,
    'deliverables',g.deliverables,'city_name',c.name,'category',g.category,
    'shoot_window',jsonb_build_object('start',g.shoot_window_start,'end',g.shoot_window_end),
    'post_by',g.post_by,'video_due_at',g.video_due_at,'shoot_at',g.shoot_at,
    'usage_days',g.usage_days,'pay_up_to_minor',g.pay_up_to_minor,'currency',g.currency,
    'rights_model',g.rights_model,'agreement_version',g.agreement_version,
    'agreement_url',g.agreement_document_url,
    'sales_share_bps',g.sales_share_bps,'slots_left',public.issue_3872_gig_slots_left(g.id),
    'timezone',public.issue_3872_gig_timezone(g.id),
    'saved',EXISTS(SELECT 1 FROM public.creator_saved_gigs s WHERE s.gig_id=g.id AND s.creator_account_id=p_viewer),
    -- #4842 M2: an old link can still open a gig this bank can't receive; the screen says why.
    'can_be_paid',public.issue_4842_creator_can_be_paid(p_viewer,g.currency)
  )
  FROM public.gigs g JOIN public.seeding_cities c ON c.id=g.city_id
  WHERE g.id=p_gig_id;
$function$;


-- M3: the applicant list hides creators the gig can't pay.
CREATE OR REPLACE FUNCTION public.gig_applicants(p_gig_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- FILTER keeps a gig with no interest at [] instead of one all-null row,
  -- which crashed the Host Applicants screen (#6). Creators already hired on
  -- the gig appear only under Hired (round 2).
  SELECT CASE WHEN public.biz_is_brand_member_for_read(g.brand_id,auth.uid()) THEN coalesce(jsonb_agg(jsonb_build_object(
    'interest_id',i.id,'creator_id',i.creator_account_id,'display_name',p.display_name,'niches',p.niches,
    'follower_bands',(SELECT coalesce(jsonb_agg(jsonb_build_object('platform',h.platform,'band',h.follower_band,'verified',true,'source',h.follower_source)),'[]'::jsonb) FROM public.creator_handles h WHERE h.creator_account_id=i.creator_account_id AND h.verified_at IS NOT NULL AND NOT h.review_required AND h.follower_source='admin' AND h.follower_band IS NOT NULL),
    'rating',CASE WHEN p.rating_count>0 THEN p.rating_avg_x100/100.0 END,'completed',p.completed_gigs,'reliability',p.reliability_bps,
    'quote_minor',i.quoted_minor,'currency',g.currency,'package_id',i.package_id,'note',i.note,'status',i.status
  ) ORDER BY i.created_at) FILTER (WHERE i.id IS NOT NULL),'[]'::jsonb) ELSE NULL END
  FROM public.gigs g
  LEFT JOIN public.gig_interest i ON i.gig_id=g.id AND NOT public.issue_3872_creator_hired_on_gig(g.id,i.creator_account_id)
    -- #4842 M3: hosts only see applicants who can be paid in the gig's currency.
    AND public.issue_4842_creator_can_be_paid(i.creator_account_id,g.currency)
  LEFT JOIN public.creator_profiles p ON p.creator_account_id=i.creator_account_id
  WHERE g.id=p_gig_id GROUP BY g.brand_id;
$function$;


-- M3: no invite can be written for a creator the gig can't pay. There is no
-- SQL or edge writer of gig_invites today (service_role only), so the refusal
-- lives on the table and covers every present and future writer.
CREATE OR REPLACE FUNCTION public.issue_4842_gig_invite_payable()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_currency text;
BEGIN
  SELECT g.currency INTO v_currency FROM public.gigs g WHERE g.id=NEW.gig_id;
  IF v_currency IS NOT NULL AND NOT public.issue_4842_creator_can_be_paid(NEW.creator_account_id,v_currency) THEN
    RAISE EXCEPTION 'creator_cannot_be_paid:%',upper(v_currency) USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_4842_gig_invite_payable() FROM PUBLIC,anon,authenticated;

DROP TRIGGER IF EXISTS issue_4842_gig_invite_payable ON public.gig_invites;
CREATE TRIGGER issue_4842_gig_invite_payable BEFORE INSERT OR UPDATE OF gig_id,creator_account_id ON public.gig_invites
  FOR EACH ROW EXECUTE FUNCTION public.issue_4842_gig_invite_payable();

-- Grants restated exactly as they stand on every redefined function.
REVOKE ALL ON FUNCTION public.creator_package_upsert(text,text[],bigint,text,integer,integer,bigint,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.creator_package_upsert(text,text[],bigint,text,integer,integer,bigint,boolean) TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.issue_3872_creator_checks(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3872_creator_checks(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.creator_setup_status() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.creator_setup_status() TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.prehire_creator_profile(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.prehire_creator_profile(uuid) TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.admin_creator_detail(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_creator_detail(uuid) TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.gig_interest_send(uuid,uuid,bigint,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gig_interest_send(uuid,uuid,bigint,text) TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.creator_gig_board(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.creator_gig_board(uuid,text) TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.creator_saved_gigs() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.creator_saved_gigs() TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.issue_3872_public_gig_json(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_3872_public_gig_json(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.gig_applicants(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gig_applicants(uuid) TO authenticated,service_role;
