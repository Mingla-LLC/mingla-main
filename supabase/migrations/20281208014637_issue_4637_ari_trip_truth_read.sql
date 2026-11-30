-- Issue #4637 / #4599: Ari's canonical list -> settings truth chain must be
-- able to resolve both events and trips. get_event_settings already reads
-- both kinds, including trip payment-plan metadata; the preceding list RPC
-- was the remaining event-only gap.

CREATE OR REPLACE FUNCTION public.business_list_events_for_ari(
  p_brand_ids uuid[],
  p_limit integer DEFAULT 20,
  p_upcoming_only boolean DEFAULT false
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $fn$
  SELECT COALESCE(jsonb_agg(row_payload ORDER BY updated_at DESC),'[]'::jsonb)
  FROM (
    SELECT e.updated_at, jsonb_build_object(
      'id',e.id,'brand_id',e.brand_id,'event_type',e.event_type,'title',e.title,
      'status',e.status,'visibility',e.visibility,'timezone',e.timezone,'city',e.city,
      'location_text',e.location_text,'is_online',e.is_online,'online_url',e.online_url,
      'cover',jsonb_build_object('url',e.cover_media_url,'poster_url',e.cover_media_poster_url,'type',e.cover_media_type),
      'when',CASE WHEN e.status='draft' THEN COALESCE(e.theme#>'{business_draft,when}','null'::jsonb)
        ELSE dates.rows END,
      'when_mode',CASE WHEN e.status='draft' THEN COALESCE(e.theme#>>'{business_draft,whenMode}','single')
        WHEN e.is_multi_date THEN 'multi_date' WHEN e.is_recurring THEN 'recurring' ELSE 'single' END,
      'tickets',jsonb_build_object('count',tickets.tier_count,'capacity',tickets.capacity,'free',tickets.all_free),
      'client_revision',COALESCE((e.theme#>>'{business_draft,clientRevision}')::integer,
        (e.theme#>>'{business_event,clientRevision}')::integer,0),
      'updated_at',e.updated_at
    ) AS row_payload
    FROM public.events e
    LEFT JOIN LATERAL (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('start_at',ed.start_at,'end_at',ed.end_at,'is_master',ed.is_master) ORDER BY ed.start_at),'[]'::jsonb) rows
      FROM public.event_dates ed WHERE ed.event_id=e.id
    ) dates ON true
    LEFT JOIN LATERAL (
      SELECT count(*)::integer tier_count,
        sum(ticket_summary.capacity)::integer capacity,
        bool_and(ticket_summary.is_free) all_free
      FROM (
        SELECT NULLIF(draft_ticket->>'capacity','')::integer capacity,
          COALESCE((draft_ticket->>'isFree')::boolean,
            COALESCE((draft_ticket->>'priceGbp')::numeric,0)=0) is_free
        FROM jsonb_array_elements(
          CASE WHEN e.status='draft'
            THEN COALESCE(e.theme#>'{business_draft,tickets}','[]'::jsonb)
            ELSE '[]'::jsonb END
        ) draft_ticket
        UNION ALL
        SELECT tt.quantity_total,tt.is_free
        FROM public.ticket_types tt
        WHERE e.status<>'draft' AND tt.event_id=e.id AND tt.deleted_at IS NULL
      ) ticket_summary
    ) tickets ON true
    WHERE e.brand_id=ANY(COALESCE(p_brand_ids,ARRAY[]::uuid[]))
      AND e.event_type IN ('event','trip')
      AND e.deleted_at IS NULL
      AND public.biz_brand_effective_rank(e.brand_id,auth.uid())>=public.biz_role_rank('scanner')
      AND (NOT COALESCE(p_upcoming_only,false) OR e.status='draft' OR EXISTS(
        SELECT 1 FROM public.event_dates upcoming
        WHERE upcoming.event_id=e.id AND upcoming.end_at>now()
      ))
    ORDER BY e.updated_at DESC LIMIT LEAST(GREATEST(COALESCE(p_limit,20),1),50)
  ) scoped;
$fn$;

REVOKE ALL ON FUNCTION public.business_list_events_for_ari(uuid[],integer,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.business_list_events_for_ari(uuid[],integer,boolean) TO authenticated,service_role;

COMMENT ON FUNCTION public.business_list_events_for_ari(uuid[],integer,boolean) IS
  'Caller-scoped Ari listing resolver for events and trips; feeds the bounded list_events -> get_event_settings truth chain.';
