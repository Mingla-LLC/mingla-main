-- #4842 I3 (spec addendum "interest price currency", Seth approved 10 Dec 2026).
-- The creator's interest list showed a quote in the rate's currency, but
-- gig_interest_send stores and checks quoted_minor in the gig's currency.
-- Function redefinition only; no data is rewritten. Grants restated as they stand.

CREATE OR REPLACE FUNCTION public.gig_creator_home()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'contracts',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',c.id,'state',c.state,'deadline_at',c.state_deadline_at,'title',g.title_public,
        'format_key',g.format_key,'city',sc.name,'post_by',coalesce(tv.post_by,g.post_by),
        'video_due_at',coalesce(tv.video_due_at,g.video_due_at),
        'fee_minor',tv.fee_minor,'currency',tv.currency,'updated_at',c.updated_at,
        'next_action',public.issue_3872_creator_next_action(c.state),
        'due_at',CASE WHEN c.state IN ('approved','posting','posts_failed') THEN ((coalesce(tv.post_by,g.post_by)+1)::timestamp AT TIME ZONE 'UTC') ELSE c.state_deadline_at END,
        'fix_rounds_used',c.fix_rounds_used,'script_rounds_used',c.script_rounds_used,
        'counter_open',EXISTS(SELECT 1 FROM public.gig_change_proposals p WHERE p.contract_id=c.id AND p.status='open' AND p.reason='price')
      ) ORDER BY c.updated_at DESC)
      FROM public.gig_contracts c
      JOIN public.gigs g ON g.id=c.gig_id
      JOIN public.seeding_cities sc ON sc.id=g.city_id
      LEFT JOIN public.gig_terms_versions tv ON tv.contract_id=c.id AND tv.version=c.current_terms_version
      WHERE c.creator_account_id=auth.uid()
        AND (c.state<>'offered' OR public.issue_3872_offer_ready(c.id))
        AND c.cancel_reason IS DISTINCT FROM 'payment_not_completed'
    ),'[]'::jsonb),
    'interests',coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',i.id,'gig_id',i.gig_id,'title',g.title_public,'status',i.status,'quote_minor',i.quoted_minor,
        -- #4842 I3: quoted_minor is in the gig's currency (gig_interest_send checks it there), never the rate's.
        'currency',g.currency,'created_at',i.created_at) ORDER BY i.created_at DESC)
      FROM public.gig_interest i JOIN public.gigs g ON g.id=i.gig_id
      WHERE i.creator_account_id=auth.uid() AND i.status IN ('sent','shortlisted')
    ),'[]'::jsonb),
    'saved',public.creator_saved_gigs()
  );
$function$;

REVOKE ALL ON FUNCTION public.gig_creator_home() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gig_creator_home() TO authenticated,service_role;
