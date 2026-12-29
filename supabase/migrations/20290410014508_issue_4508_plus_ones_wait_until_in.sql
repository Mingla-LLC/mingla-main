-- #4508: a plus-one hears nothing until they are in.
--
-- The answer message (request sent, waitlisted, maybe saved) goes only to the
-- person who answered. A plus-one's first message is their pass, which
-- enqueue_rsvp_pass sends once the RSVP is going and approved. The person who
-- answered gets exactly the message they got before.
--
-- Invariant and proof:
-- supabase/migrations/__tests__/issue_4508_plus_ones_wait.implementor.pg17.test.sql
BEGIN;

CREATE OR REPLACE FUNCTION public.enqueue_rsvp_acknowledgement(p_rsvp_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_rsvp public.event_rsvps%ROWTYPE; v_event public.events%ROWTYPE;
  v_brand record; v_count integer := 0;
BEGIN
  SELECT * INTO v_rsvp FROM public.event_rsvps WHERE id = p_rsvp_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT * INTO v_event FROM public.events WHERE id = v_rsvp.event_id;
  SELECT name, slug INTO v_brand FROM public.brands WHERE id = v_event.brand_id;
  INSERT INTO public.rsvp_notifications(
    event_id,rsvp_id,recipient,status,template_key,payload,idempotency_key,attempt_count
  ) VALUES (
    v_event.id,v_rsvp.id,v_rsvp.guest_email,'pending','rsvp_acknowledgement',
    jsonb_build_object('template_key','rsvp_acknowledgement','role','primary',
      'entityId',v_rsvp.id,'primaryUserId',v_rsvp.user_id,
      'recipientName',v_rsvp.guest_name,'recipientEmail',v_rsvp.guest_email,
      'recipientPhone',v_rsvp.guest_phone,'eventName',COALESCE(v_event.title,'your event'),
      'brandName',COALESCE(v_brand.name,'Mingla'),'eventId',v_event.id,
      'rsvpId',v_rsvp.id,'status',v_rsvp.rsvp_status,
      'approvalStatus',v_rsvp.approval_status),
    'rsvp_ack:'||v_rsvp.id::text||':primary:'||v_rsvp.updated_at::text,0
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  IF FOUND THEN v_count := v_count + 1; END IF;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.enqueue_rsvp_acknowledgement(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_rsvp_acknowledgement(uuid) TO service_role;

COMMIT;
