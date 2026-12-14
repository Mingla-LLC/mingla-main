-- #4847 M26: email from a card goes out through Gmail, from an address the person may use.
--
--   outreach_email_senders                 the shared From addresses an admin switched on for everyone (only
--                                          usemingla.com addresses; ships empty: an admin adds info@ in
--                                          Work › Settings › Email senders).
--   outreach_email_senders()               any teammate with the Hosts and Creators area: their own address
--                                          (allowed only on usemingla.com), every shared address and whether
--                                          they may change the list (owners and admins).
--   outreach_email_sender_set(...)         owners and admins (a person, never an agent): add, rename, switch
--                                          on or off, or remove a shared address. Kept in the audit log.
--   outreach_email_claim(...)              service role (admin-send-email card_send): a send key is claimed
--                                          before Gmail is asked, so a retried click never sends twice; a
--                                          refused send releases it.
--   outreach_email_log_gmail(...)          service role: after Gmail accepts it, the send is logged through
--                                          crm_card_email_log (unchanged) and its row carries the From mailbox
--                                          and Gmail's message and thread ids, so gmail-sync's copy of the same
--                                          message (unique mailbox + gmail_id + card) is never logged again.
--
-- MINGLA-INVARIANT: I-CARD-EMAIL-FROM-ALLOWED-ONLY | issue #4847 | a card email goes only from the sender's own
--   usemingla.com address or a shared address an admin switched on; never from another person's address.
--   Tests: issue_4847_email_senders.implementor.pg17.test.sql, admin-send-email/issue_4847_card_email_gmail.implementor.test.ts.
--
-- Probe M26:
--   before: select to_regclass('public.outreach_email_senders');          -- null
--   after:  select count(*) from public.outreach_email_senders;           -- 0 (nothing seeded)
-- Rollback: DROP FUNCTION outreach_email_senders(), outreach_email_sender_set(text, text, boolean, boolean),
--   outreach_email_claim(uuid, uuid, text, boolean), outreach_email_log_gmail(uuid, uuid, text, text, text, text,
--   text, text, text, text); DROP TABLE outreach_email_claims, outreach_email_senders.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.outreach_email_senders (
  address text PRIMARY KEY CHECK (address = lower(btrim(address)) AND address ~ '^[a-z0-9._%+-]+@usemingla\.com$'),
  label text NOT NULL DEFAULT 'Mingla' CHECK (char_length(label) BETWEEN 1 AND 60),
  enabled boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE public.outreach_email_claims (
  id uuid PRIMARY KEY,
  record_id uuid NOT NULL,
  claimed_by text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz);

ALTER TABLE public.outreach_email_senders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outreach_email_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.outreach_email_senders, public.outreach_email_claims FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.outreach_email_senders, public.outreach_email_claims TO service_role;

-- What the caller may send from. Their own address only on usemingla.com; shared ones as an admin set them.
CREATE FUNCTION public.outreach_email_senders() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; v_own text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  v_own := lower(btrim(COALESCE(v.actor_email, '')));
  RETURN jsonb_build_object(
    'own', jsonb_build_object('address', v_own, 'name', public.ops_name(v_own),
                              'allowed', v_own ~ '^[a-z0-9._%+-]+@usemingla\.com$'),
    'shared', COALESCE((SELECT jsonb_agg(jsonb_build_object('address', s.address, 'label', s.label, 'enabled', s.enabled,
                                                            'updated_at', s.updated_at, 'updated_by', COALESCE(s.updated_by, s.created_by))
                                         ORDER BY s.address)
                          FROM public.outreach_email_senders s), '[]'::jsonb),
    'can_manage', COALESCE(public.admin_team_role() IN ('owner','admin'), false),
    'domain', 'usemingla.com');
END;
$$;
REVOKE ALL ON FUNCTION public.outreach_email_senders() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.outreach_email_senders() TO authenticated, service_role;

-- Owners and admins: add (or rename / switch) with p_address and p_label / p_enabled; p_remove takes it off.
CREATE FUNCTION public.outreach_email_sender_set(p_address text, p_label text DEFAULT NULL, p_enabled boolean DEFAULT NULL,
                                                 p_remove boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v record;
  v_box text := lower(btrim(COALESCE(p_address, '')));
  v_label text := NULLIF(btrim(regexp_replace(COALESCE(p_label, ''), '\s+', ' ', 'g')), '');
BEGIN
  SELECT * INTO v FROM public.crm_4847_person();
  IF NOT COALESCE(public.admin_team_role() IN ('owner','admin'), false) THEN
    RAISE EXCEPTION 'forbidden: Only owners and admins change the addresses everyone can send from.' USING ERRCODE = '42501';
  END IF;
  IF v_box !~ '^[a-z0-9._%+-]+@usemingla\.com$' THEN
    RAISE EXCEPTION 'invalid_address: Use an address on usemingla.com, like info@usemingla.com.' USING ERRCODE = '22023';
  END IF;
  IF v_label IS NOT NULL AND char_length(v_label) > 60 THEN
    RAISE EXCEPTION 'invalid_label: Keep the name to 60 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_remove THEN
    DELETE FROM public.outreach_email_senders s WHERE s.address = v_box;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found: That address is not on the list.' USING ERRCODE = 'P0002';
    END IF;
  ELSE
    INSERT INTO public.outreach_email_senders (address, label, enabled, created_by)
    VALUES (v_box, COALESCE(v_label, 'Mingla'), COALESCE(p_enabled, true), v.actor_email)
    ON CONFLICT (address) DO UPDATE SET
      label = COALESCE(v_label, public.outreach_email_senders.label),
      enabled = COALESCE(p_enabled, public.outreach_email_senders.enabled),
      updated_by = v.actor_email, updated_at = now();
  END IF;
  PERFORM public.crm_4847_audit(v.actor_email, CASE WHEN p_remove THEN 'email_sender_remove' ELSE 'email_sender_set' END,
    'email_sender', v_box, jsonb_strip_nulls(jsonb_build_object('label', v_label, 'enabled', p_enabled)), NULL);
  RETURN public.outreach_email_senders();
END;
$$;
REVOKE ALL ON FUNCTION public.outreach_email_sender_set(text, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.outreach_email_sender_set(text, text, boolean, boolean) TO authenticated, service_role;

-- A send key: 'claimed' the first time; 'sending' or 'sent' after that. p_release frees an unsent claim.
CREATE FUNCTION public.outreach_email_claim(p_id uuid, p_record uuid, p_by text, p_release boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE c public.outreach_email_claims;
BEGIN
  IF p_release THEN
    DELETE FROM public.outreach_email_claims x WHERE x.id = p_id AND x.sent_at IS NULL;
    RETURN 'released';
  END IF;
  INSERT INTO public.outreach_email_claims (id, record_id, claimed_by) VALUES (p_id, p_record, lower(btrim(COALESCE(p_by, ''))))
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO c;
  IF c.id IS NOT NULL THEN RETURN 'claimed'; END IF;
  SELECT * INTO c FROM public.outreach_email_claims x WHERE x.id = p_id;
  RETURN CASE WHEN c.sent_at IS NOT NULL THEN 'sent' ELSE 'sending' END;
END;
$$;
REVOKE ALL ON FUNCTION public.outreach_email_claim(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outreach_email_claim(uuid, uuid, text, boolean) TO service_role;

-- After Gmail accepted it: the log row (crm_card_email_log), with the From mailbox and Gmail's ids on it. If
-- gmail-sync already logged the same message on this card (a fast push), its copy gives way to this row, which
-- carries the tracking id.
CREATE FUNCTION public.outreach_email_log_gmail(p_id uuid, p_record uuid, p_pipeline text, p_to text, p_sent_by text,
                                                p_from text, p_subject text, p_body text, p_gmail_id text,
                                                p_thread_id text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_box text := lower(btrim(COALESCE(p_from, ''))); v_out jsonb;
BEGIN
  IF COALESCE(p_gmail_id, '') !~ '^[A-Za-z0-9_-]{1,100}$' THEN
    RAISE EXCEPTION 'invalid_message: Gmail message id' USING ERRCODE = '22023';
  END IF;
  v_out := public.crm_card_email_log(p_id, p_record, p_pipeline, p_to, p_sent_by, p_from, p_subject, p_body, p_gmail_id);
  DELETE FROM public.crm_email_log e
   WHERE e.mailbox = v_box AND e.gmail_id = p_gmail_id AND e.record_id = p_record AND e.source = 'gmail_sync' AND e.id <> p_id;
  UPDATE public.crm_email_log e
     SET mailbox = v_box, gmail_id = p_gmail_id,
         thread_id = CASE WHEN COALESCE(p_thread_id, '') ~ '^[A-Za-z0-9_-]{1,100}$' THEN p_thread_id ELSE e.thread_id END
   WHERE e.id = p_id AND e.source = 'mingla_send';
  UPDATE public.outreach_email_claims x SET sent_at = COALESCE(x.sent_at, now()) WHERE x.id = p_id;
  RETURN v_out || jsonb_build_object('gmail_id', p_gmail_id, 'mailbox', v_box);
END;
$$;
REVOKE ALL ON FUNCTION public.outreach_email_log_gmail(uuid, uuid, text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outreach_email_log_gmail(uuid, uuid, text, text, text, text, text, text, text, text) TO service_role;

COMMIT;
