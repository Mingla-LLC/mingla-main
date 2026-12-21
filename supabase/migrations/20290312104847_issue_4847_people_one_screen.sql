-- #4847 (+ #4959 People side): People on one screen, loaded through one fast call; leads in People; Owner-only export.
--
-- Seth approved the design and every default on 2026-12-21 (brief on #4847). Runs after
-- 20290312004959_issue_4959_list_reaches_everyone.sql (lists add leads; this file shows them).
--
-- What it does, in plain words:
--   1. Leads are people. admin_people_directory_rows() (same columns) gains a row for every lead (public.leads) with
--      no account, no ticket and no host-contact entry: person key 'e:'||email, app status 'lead_no_app'
--      ("Lead, no app"), consent from the lead's own answer, 'internal' when the lead is a test or a staff address.
--      The journey (admin_people_journey_rows_live, the old admin_people_journey_rows body) gives them person_kind
--      'lead_no_app' and source 'lead'.
--   2. Each person also gets, in one set-based pass (admin_people_full_live):
--        via / via_label   how they came in: upload (list name, who uploaded it, when), form, flow, book_a_call,
--                          tool, beta, ticket, host_contact, invite or app (the earliest evidence wins: a lead event
--                          before the account counts as how they came in);
--        upload_ids        the live lists they are on;
--        card_*            their pipeline card (the lead's linked card first, else the latest live card holding the
--                          email) as 'hosts:contacted' and "Hosts · Reaching out";
--        email_status      ok, or why a bulk email skips them: no_email, internal, unsubscribed, do_not_contact,
--                          warm_intro_only, bounced (a permanent bounce or a spam complaint), no_consent.
--      emails_ok is true exactly when email_status is ok, so "can receive" also leaves out Do not contact, Warm intro
--      only and past bounces, as admin-send-email now does (#4959).
--   3. The People cache. Working out everyone Mingla can reach takes 1.7 to 3.3 s in production and Admin RPCs are
--      cut at 3 s (#4423), so People's five parallel reads failed with "Couldn't load". public.admin_people_cache keeps
--      the rows (the journey row as one composite column, plus the extras above). pg_cron job
--      issue_4847_people_cache runs admin_people_cache_tick() every minute: it refreshes when anything that shapes
--      People changed since the last refresh (write counters of the people tables, pg_stat_all_tables), when an admin
--      asked for a refresh that could not run at once, or when the last refresh is ten minutes old (activity and stage counts). A refresh writes
--      only rows that changed. Why a table and not a materialized view: a refresh must not block readers, must skip
--      when nothing changed, and must not rewrite 3,000 unchanged rows every minute.
--      admin_people_journey_rows() (one owner of "the People rows", read by People, Email audiences and the person
--      panel) now reads the cache. A transaction that has already written something (it may have just changed a
--      person: a list build, a test fixture) reads the live rows instead, so it always sees its own writes.
--      No Admin request rebuilds everyone (Admin requests are cut at 3 s): the live functions take a scope (account
--      ids, emails; admin_people_scope expands person keys into it) and admin_people_cache_refresh_keys(keys)
--      rebuilds only those people's rows. The person panel calls it for its person after a write;
--      admin_audience_list_finish calls it for the list's people. "Refresh" on People only records a request
--      (admin_people_cache_request); the minutely job answers it. A send (admin_audience_resolve) reads the live
--      rows, never the cache, so it cannot miss people because the cache is stale.
--   4. One filter, now multi-valued. Keys may be a string or an array of strings (track, joined_*, payout_country,
--      bank_connected, brand_id and search stay single). New keys: who (explorer, host, both, signing_up, lead,
--      buyer, contact, internal; staff and test stay out unless 'internal' is ticked), via, upload (list ids) and card
--      ('<pipeline>:<stage>' or 'none'). admin_people_row_fails(row, filter) answers every key; the old scalar
--      admin_people_row_fails_p also reads an array value, and admin_audience_row_extra_fails (#4959's play counts)
--      also tests who / via / upload / card, so a view saved from People counts the same in Email's picker.
--   5. admin_people_page(filters, sort, dir, page, size): ONE call for the People screen: the page of rows, the total,
--      how many can receive, every filter option with its count, the counts of the built-in views and of saved views
--      (plays saved from People), and when the rows were last refreshed. admin_people_filter / _facets /
--      _filter_counts read the same rows and predicate, so Email's counts equal People's.
--   6. Export is the Owner's alone: admin_people_export(filters, sort, dir) refuses anyone whose team role is not
--      owner (admin_team_role()), and writes an admin_audit_log row. admin_leads_export follows the same rule
--      (leads_can_export() = owner).
--
-- Invariants (declared here and pinned by __tests__/issue_4847_people_one_screen.implementor.pg17.test.sql):
--   I-4847-PEOPLE-ONE-CALL      the People screen reads admin_people_page only; its total, view counts and every
--                               facet option count equal admin_people_filter / admin_people_filter_counts for the
--                               same filter.
--   I-4847-PEOPLE-CACHE-OWN-WRITES  a transaction that wrote anything reads admin_people_journey_rows live; a read-only
--                               one reads public.admin_people_cache.
--   I-4847-LEADS-ARE-PEOPLE     every lead with no account, ticket or host-contact entry is exactly one People row,
--                               app_status 'lead_no_app'.
--   I-4847-EXPORT-OWNER-ONLY    admin_people_export and admin_leads_export refuse every caller whose team role is not
--                               owner.
--   I-4847-LIST-FINISH-REFRESHES  admin_audience_list_finish refreshes the cache rows of the list's people directly,
--                               so People shows the list's new leads at once.
--   I-4847-REQUEST-REFRESH-TARGETED  no Admin request path rebuilds the whole cache: the person panel and the list
--                               finish rebuild only their people (admin_people_cache_refresh_keys); Refresh only asks.
--   I-4847-SEND-READS-LIVE      admin_audience_resolve reads the live People rows, never the cache.
--   I-4959-UPLOAD-FILTER-LIST-RULES  a filter naming uploaded lists (upload key) applies list rules to the people on
--                               them: admin_people_can_email lifts only the marketing-agreement gate; People's can
--                               receive, Email's People-filter send (admin_people_filter.from_list) and the list's own
--                               send count the same people.
--   I-4847-EMAIL-ONE-RULE       Email's play counts and sends test each rule with admin_audience_rule_fails (People's
--                               admin_people_mask, Who read whole), so every view counts the same in People and Email.
--
-- Probe (read-only, before applying):
--   select count(*) from public.leads l where not exists (select 1 from public.profiles p where lower(btrim(p.email)) = l.email_key);
--   select jobname from cron.job where jobname = 'issue_4847_people_cache';   -- none
-- After applying:
--   select public.admin_people_cache_tick();                                  -- refreshed or unchanged
--   select public.admin_people_cache_refresh_keys(array['e:someone@example.org']) ->> 'ms';  -- one person
--   select row_count, refresh_ms, refreshed_at from public.admin_people_cache_state;
--   select count(*) from public.admin_people_cache where (r).app_status = 'lead_no_app';
--   select public.issue_4943_cron_registry_drift();                           -- 0 rows for this job
--
-- Rollback (manual, in order): SELECT cron.unschedule('issue_4847_people_cache'); DELETE FROM ops_cron_registry WHERE
--   jobname = 'issue_4847_people_cache'; DROP admin_people_filter (it gained from_list), then re-run the admin_people_* bodies and admin_people_directory_rows /
--   admin_people_journey_rows from 20281118024226 and admin_person_journey / admin_people_segments as they were;
--   restore leads_can_export() from 20280712044452; DROP FUNCTION admin_people_page, admin_people_export,
--   admin_people_full, admin_people_full_live, admin_people_journey_rows_live, admin_people_cache_*,
--   admin_people_scope, admin_people_directory_rows_in, admin_audience_rule_fails (restore admin_people_app_status
--   from 20281118024226 first, then DROP admin_people_app_status_in; restore admin_audience_match_counts,
--   admin_audience_row_extra_fails from 20290302004959 and admin_audience_resolve from 20290312004959),
--   admin_people_mask, admin_people_can_email, admin_people_search_mask, admin_people_fparse, admin_people_fa, admin_people_tv;
--   DROP TABLE admin_people_cache, admin_people_cache_state; DROP TYPE admin_people_fp.
-- Data loss on rollback: only the cache (derived).

BEGIN;
SET LOCAL lock_timeout = '10s';

--------------------------------------------------------------------------------
-- 1. Leads are people: the directory, with a lead arm.
--------------------------------------------------------------------------------
-- The People classifier (the 20281118024226 body), for everyone (NULL) or only these accounts; the targeted refresh
-- reads it for its scope instead of classifying every account. admin_people_app_status() is now this for everyone.
CREATE FUNCTION public.admin_people_app_status_in(p_users uuid[] DEFAULT NULL)
RETURNS TABLE (user_id uuid, segment text, app_status text, has_explorer boolean,
               is_host boolean, is_internal boolean)
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
SET enable_nestloop = off
SET plan_cache_mode = force_custom_plan
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT p.id,
    CASE
      WHEN i.is_internal THEN 'internal'
      WHEN h.is_host AND x.is_explorer THEN 'both'
      WHEN h.is_host THEN 'host'
      WHEN x.is_explorer THEN 'explorer'
      ELSE 'incomplete'
    END,
    CASE
      WHEN h.is_host AND x.is_explorer THEN 'both'
      WHEN h.is_host THEN 'host'
      WHEN x.is_explorer THEN 'explorer'
      ELSE 'incomplete'
    END,
    x.is_explorer,
    h.is_host,
    i.is_internal
  FROM public.profiles p
  LEFT JOIN public.creator_accounts ca ON ca.id = p.id
  LEFT JOIN auth.users u ON u.id = p.id
  LEFT JOIN public.admin_internal_accounts ia ON ia.user_id = p.id
  LEFT JOIN (SELECT DISTINCT m.user_id FROM public.brand_team_members m
              WHERE m.accepted_at IS NOT NULL AND m.removed_at IS NULL
                AND (p_users IS NULL OR m.user_id = ANY (p_users))) tm ON tm.user_id = p.id
  CROSS JOIN LATERAL (
    SELECT (COALESCE(p.has_completed_onboarding, false) AND p.explorer_deleted_at IS NULL) AS is_explorer
  ) x
  CROSS JOIN LATERAL (
    SELECT ((ca.id IS NOT NULL AND ca.deleted_at IS NULL) OR tm.user_id IS NOT NULL) AS is_host
  ) h
  CROSS JOIN LATERAL (
    SELECT COALESCE(
      ia.is_internal,
      public.admin_internal_email_rule(p.email)
        OR public.admin_internal_email_rule(u.email)
        OR public.admin_internal_email_rule(ca.email),
      false) AS is_internal
  ) i
  WHERE COALESCE(p.is_seed, false) = false
    AND (p_users IS NULL OR p.id = ANY (p_users));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_app_status_in(uuid[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_people_app_status()
RETURNS TABLE (user_id uuid, segment text, app_status text, has_explorer boolean,
               is_host boolean, is_internal boolean)
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$ SELECT * FROM public.admin_people_app_status_in(NULL) $$;
REVOKE ALL ON FUNCTION public.admin_people_app_status() FROM PUBLIC, anon, authenticated;

-- admin_people_directory_rows_in(users, emails): the directory, for everyone (both NULL) or only for the people
-- those account ids and emails make up (the targeted refresh; admin_people_scope expands keys into them). Each
-- source table is cut to the scope where it is first read, so a scoped call costs the scope, not everyone. A row
-- for someone outside the scope can come back partial (an order shared with a person in scope); the caller keeps
-- only rows whose key is in the scope.
CREATE FUNCTION public.admin_people_directory_rows_in(p_users uuid[] DEFAULT NULL, p_emails text[] DEFAULT NULL)
RETURNS TABLE (
  person_key               text,
  user_id                  uuid,
  email                    text,
  name                     text,
  first_name               text,
  display_name             text,
  username                 text,
  phone_e164               text,
  segment                  text,
  app_status               text,
  is_internal              boolean,
  has_explorer             boolean,
  is_ticket_holder         boolean,
  in_ticket_buyer_segment  boolean,
  tickets_count            integer,
  orders_count             integer,
  spent                    jsonb,
  last_spent_cents         bigint,
  last_currency            text,
  first_purchase_at        timestamptz,
  last_purchase_at         timestamptz,
  last_event_city          text,
  event_cities             text[],
  country                  text,
  marketing_consent        text,
  brand_ids                uuid[],
  brands                   jsonb,
  created_at               timestamptz,
  preferred_language       text,
  has_completed_onboarding boolean,
  email_verified           boolean,
  active                   boolean,
  is_beta_tester           boolean,
  -- #4226 host contacts (appended).
  is_host_contact          boolean,
  host_brand_ids           uuid[],
  host_brands              jsonb,
  host_city                text,
  host_contact_added_at    timestamptz,
  consent_basis            text
)
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
SET enable_nestloop = off
-- Plan each call with its scope known, so an unscoped call drops every scope test.
SET plan_cache_mode = force_custom_plan
AS $$
#variable_conflict use_column
DECLARE
  v_all boolean := p_users IS NULL AND p_emails IS NULL;
  v_users uuid[] := COALESCE(p_users, '{}'::uuid[]);
  v_emails text[] := COALESCE(p_emails, '{}'::text[]);
BEGIN
  RETURN QUERY
  WITH
  -- Every email that belongs to an account with a profile: the profile email
  -- first, then the sign-in email.
  acct_email AS MATERIALIZED (
    SELECT DISTINCT ON (x.email) x.email, x.user_id
      FROM (
        SELECT lower(btrim(p.email)) AS email, p.id AS user_id, 0 AS pri, p.created_at
          FROM public.profiles p
         WHERE NULLIF(btrim(p.email), '') IS NOT NULL
        UNION ALL
        SELECT lower(btrim(u.email)), u.id, 1, u.created_at
          FROM auth.users u
         WHERE NULLIF(btrim(u.email), '') IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id)
      ) x
     ORDER BY x.email, x.pri, x.created_at
  ),
  paid AS MATERIALIZED (
    SELECT o.id, o.event_id, o.created_at, upper(btrim(o.currency)) AS currency,
           COALESCE(o.buyer_total_cents, o.total_cents, 0) - COALESCE(o.refunded_amount_cents, 0) AS spent_cents,
           NULLIF(lower(btrim(o.buyer_email)), '') AS buyer_email,
           o.buyer_user_id, o.buyer_name, o.buyer_phone_e164,
           o.metadata ->> 'marketing_opt_in' AS opt_in
      FROM public.orders o
     WHERE o.payment_status = 'paid'
       AND (v_all
            OR o.buyer_user_id = ANY (v_users)
            OR lower(btrim(o.buyer_email)) = ANY (v_emails)
            OR o.id IN (SELECT t.order_id FROM public.tickets t
                         WHERE t.holder_user_id = ANY (v_users)
                            OR lower(btrim(COALESCE(NULLIF(btrim(t.holder_email), ''), t.attendee_email))) = ANY (v_emails)))
  ),
  -- One row per (order, role): the buyer of each paid order, and the holder
  -- of each live ticket on it (a ticket with no holder email is the buyer's).
  contacts AS MATERIALIZED (
    SELECT pd.id AS order_id, 'buyer'::text AS role, NULL::uuid AS ticket_id,
           pd.buyer_user_id AS raw_uid, pd.buyer_email AS email,
           pd.buyer_name AS name, pd.buyer_phone_e164 AS phone, pd.created_at AS at
      FROM paid pd
    UNION ALL
    SELECT t.order_id, 'holder', t.id,
           COALESCE(t.holder_user_id, CASE WHEN h.email IS NULL THEN pd.buyer_user_id END),
           COALESCE(h.email, pd.buyer_email),
           COALESCE(NULLIF(btrim(t.holder_name), ''), NULLIF(btrim(t.attendee_name), ''),
                    CASE WHEN h.email IS NULL THEN pd.buyer_name END),
           COALESCE(NULLIF(btrim(t.holder_phone_e164), ''), CASE WHEN h.email IS NULL THEN pd.buyer_phone_e164 END),
           pd.created_at
      FROM public.tickets t
      JOIN paid pd ON pd.id = t.order_id
      CROSS JOIN LATERAL (
        SELECT NULLIF(lower(btrim(COALESCE(NULLIF(btrim(t.holder_email), ''), t.attendee_email))), '') AS email
      ) h
     WHERE t.status <> 'void'
  ),
  keyed AS MATERIALIZED (
    SELECT r.*,
           CASE WHEN r.user_id IS NOT NULL THEN 'u:' || r.user_id::text ELSE 'e:' || r.email END AS person_key
      FROM (
        -- Joins, not a lookup per row: acct_email holds one row per email.
        SELECT c.*, COALESCE(pr.id, ae.user_id) AS user_id
          FROM contacts c
          LEFT JOIN public.profiles pr ON pr.id = c.raw_uid
          LEFT JOIN acct_email ae ON ae.email = c.email
      ) r
     WHERE r.user_id IS NOT NULL OR r.email IS NOT NULL
  ),
  keyed_by_email AS (
    SELECT k.email, max(k.person_key) AS person_key FROM keyed k WHERE k.email IS NOT NULL GROUP BY k.email
  ),
  ticket_agg AS (
    SELECT k.person_key,
           (array_agg(k.user_id) FILTER (WHERE k.user_id IS NOT NULL))[1] AS user_id,
           (array_agg(k.email ORDER BY k.at DESC) FILTER (WHERE k.email IS NOT NULL))[1] AS email,
           (array_agg(btrim(k.name) ORDER BY k.at DESC) FILTER (WHERE NULLIF(btrim(k.name), '') IS NOT NULL))[1] AS name,
           (array_agg(btrim(k.phone) ORDER BY k.at DESC) FILTER (WHERE NULLIF(btrim(k.phone), '') IS NOT NULL))[1] AS phone,
           count(DISTINCT k.ticket_id)::integer AS tickets_count,
           count(DISTINCT k.order_id) FILTER (WHERE k.role = 'buyer')::integer AS orders_count,
           min(k.at) AS first_at,
           max(k.at) AS last_at
      FROM keyed k
     GROUP BY k.person_key
  ),
  spend AS (
    SELECT s.person_key, jsonb_object_agg(s.currency, s.cents ORDER BY s.currency) AS spent
      FROM (
        SELECT k.person_key, pd.currency, sum(pd.spent_cents)::bigint AS cents
          FROM (SELECT DISTINCT person_key, order_id FROM keyed WHERE role = 'buyer') k
          JOIN paid pd ON pd.id = k.order_id
         WHERE pd.currency IS NOT NULL AND pd.spent_cents > 0
         GROUP BY 1, 2
      ) s
     GROUP BY s.person_key
  ),
  last_spend AS (
    SELECT DISTINCT ON (k.person_key) k.person_key, pd.spent_cents::bigint AS cents, pd.currency
      FROM (SELECT DISTINCT person_key, order_id FROM keyed WHERE role = 'buyer') k
      JOIN paid pd ON pd.id = k.order_id
     WHERE pd.currency IS NOT NULL AND pd.spent_cents > 0
     ORDER BY k.person_key, pd.created_at DESC
  ),
  event_agg AS (
    SELECT k.person_key,
           (array_agg(ev.city ORDER BY pd.created_at DESC) FILTER (WHERE ev.city IS NOT NULL))[1] AS last_event_city,
           array_agg(DISTINCT ev.city) FILTER (WHERE ev.city IS NOT NULL) AS event_cities,
           array_agg(DISTINCT e.brand_id) FILTER (WHERE e.brand_id IS NOT NULL) AS brand_ids
      FROM (SELECT DISTINCT person_key, order_id FROM keyed) k
      JOIN paid pd ON pd.id = k.order_id
      LEFT JOIN public.events e ON e.id = pd.event_id
      CROSS JOIN LATERAL (
        SELECT COALESCE(NULLIF(btrim(e.city), ''), NULLIF(btrim(e.destination_city), ''),
                        NULLIF(btrim(e.departure_city), '')) AS city
      ) ev
     GROUP BY k.person_key
  ),
  accounts AS (
    SELECT s.user_id, s.segment, s.app_status, s.has_explorer, s.is_internal,
           p.email AS profile_email, p.first_name, p.display_name, p.username, p.phone,
           p.country AS profile_country, p.created_at, p.preferred_language,
           p.has_completed_onboarding, p.email_verified, p.active, p.is_beta_tester,
           u.email AS auth_email,
           COALESCE(
             NULLIF(btrim(p.display_name), ''),
             NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), ''),
             NULLIF(btrim(ca.display_name), ''),
             NULLIF(btrim(ca.business_name), ''),
             NULLIF(btrim(p.username), '')
           ) AS account_name
      FROM public.admin_people_app_status_in(CASE WHEN v_all THEN NULL ELSE v_users END) s
      JOIN public.profiles p ON p.id = s.user_id
      LEFT JOIN auth.users u ON u.id = s.user_id
      LEFT JOIN public.creator_accounts ca ON ca.id = s.user_id
  ),
  -- #4226 host contacts: one row per (email, brand contact, source).
  hc_src AS MATERIALIZED (
    SELECT lower(btrim(cm.normalized_value)) AS email,
           cm.brand_id,
           cm.brand_person_id,
           NULLIF(btrim(bp.display_name), '') AS name,
           cms.provenance_kind AS source,
           COALESCE(sl.source_occurred_at, cms.created_at) AS added_at,
           ib.attestation_version,
           ib.id AS import_batch_id,
           NULLIF(btrim(br.city), '') AS brand_city,
           NULLIF(upper(btrim(br.country_code)), '') AS brand_country,
           br.name AS brand_name
      FROM public.brand_person_contact_methods cm
      JOIN public.brand_person_contact_method_sources cms
        ON cms.contact_method_id = cm.id
       AND cms.active AND cms.retired_at IS NULL
       AND cms.provenance_kind IN ('import', 'manual')
      JOIN public.brand_person_source_links sl
        ON sl.id = cms.source_link_id AND sl.detached_at IS NULL
      JOIN public.brand_people bp
        ON bp.id = cm.brand_person_id AND bp.record_status = 'active'
      JOIN public.brands br
        ON br.id = cm.brand_id AND br.deleted_at IS NULL
      LEFT JOIN public.brand_contact_import_rows ir
        ON cms.provenance_kind = 'import' AND ir.id = sl.source_id
      LEFT JOIN public.brand_contact_import_batches ib
        ON ib.id = ir.batch_id
     WHERE cm.channel = 'email'
       AND cm.record_state = 'active'
       AND cm.retired_at IS NULL
       AND NULLIF(btrim(cm.normalized_value), '') IS NOT NULL
       AND (v_all OR lower(btrim(cm.normalized_value)) = ANY (v_emails))
  ),
  -- The brand contact's phone, and the country it carries.
  hc_phone AS (
    SELECT DISTINCT ON (pm.brand_person_id)
           pm.brand_person_id,
           pm.normalized_value AS phone,
           COALESCE(
             (SELECT max(ps.phone_country_iso) FROM public.brand_person_contact_method_sources ps
               WHERE ps.contact_method_id = pm.id AND ps.active AND ps.phone_country_iso IS NOT NULL),
             public.admin_country_from_e164(pm.normalized_value)) AS phone_country
      FROM public.brand_person_contact_methods pm
     WHERE pm.channel = 'phone' AND pm.record_state = 'active' AND pm.retired_at IS NULL
       AND pm.brand_person_id IN (SELECT hs.brand_person_id FROM hc_src hs)
     ORDER BY pm.brand_person_id, pm.is_primary DESC, pm.created_at DESC
  ),
  -- Which person a host-contact email belongs to: an account (profile email,
  -- then sign-in email), else a ticket person with that email, else a new
  -- person keyed by the email.
  hc_keyed AS MATERIALIZED (
    SELECT hs.*, ph.phone, ph.phone_country,
           COALESCE(
             'u:' || ae.user_id::text,
             -- An account key (u:) beats an email key (e:) when both exist.
             ke.person_key,
             'e:' || hs.email) AS person_key
      FROM hc_src hs
      LEFT JOIN hc_phone ph ON ph.brand_person_id = hs.brand_person_id
      LEFT JOIN acct_email ae ON ae.email = hs.email
      LEFT JOIN keyed_by_email ke ON ke.email = hs.email
  ),
  hc_agg AS (
    SELECT h.person_key,
           (array_agg(h.email ORDER BY h.added_at DESC))[1] AS email,
           (array_agg(h.name ORDER BY h.added_at DESC) FILTER (WHERE h.name IS NOT NULL))[1] AS name,
           (array_agg(h.phone ORDER BY h.added_at DESC) FILTER (WHERE h.phone IS NOT NULL))[1] AS phone,
           (array_agg(COALESCE(h.phone_country, h.brand_country) ORDER BY h.added_at DESC)
              FILTER (WHERE COALESCE(h.phone_country, h.brand_country) IS NOT NULL))[1] AS host_country,
           (array_agg(h.brand_city ORDER BY h.added_at DESC) FILTER (WHERE h.brand_city IS NOT NULL))[1] AS host_city,
           min(h.added_at) AS added_at,
           array_agg(DISTINCT h.brand_id) AS brand_ids,
           array_agg(DISTINCT h.brand_person_id) AS brand_person_ids,
           CASE WHEN bool_or(h.source = 'import') THEN 'host_import_attestation' ELSE 'host_manual_add' END AS basis
      FROM hc_keyed h
     GROUP BY h.person_key
  ),
  hc_brands AS (
    SELECT b.person_key,
           jsonb_agg(jsonb_build_object(
             'id', b.brand_id, 'name', b.brand_name, 'source', b.source, 'added_at', b.added_at,
             'attestation_version', b.attestation_version, 'import_batch_id', b.import_batch_id)
             ORDER BY b.brand_name, b.brand_id) AS brands
      FROM (
        SELECT DISTINCT ON (h.person_key, h.brand_id)
               h.person_key, h.brand_id, h.brand_name, h.source, h.added_at,
               h.attestation_version, h.import_batch_id
          FROM hc_keyed h
         ORDER BY h.person_key, h.brand_id, (h.source = 'import') DESC, h.added_at
      ) b
     GROUP BY b.person_key
  ),
  -- #4847 / #4959: a lead (website form, flow, book a call, free tool, beta,
  -- or an uploaded list) with no account, no ticket and no host-contact entry
  -- is a person too: "Lead, no app", keyed by its email.
  lead_src AS MATERIALIZED (
    SELECT l.id, l.email_key AS email, NULLIF(btrim(l.name), '') AS name, l.marketing_consent,
           (l.is_test OR public.admin_internal_email_rule(l.email_key)) AS is_internal, l.first_seen_at
      FROM public.leads l
     WHERE (v_all OR l.email_key = ANY (v_emails))
       AND NOT EXISTS (SELECT 1 FROM acct_email ae WHERE ae.email = l.email_key)
       AND NOT EXISTS (SELECT 1 FROM keyed_by_email ke WHERE ke.email = l.email_key)
       AND NOT EXISTS (SELECT 1 FROM hc_keyed h WHERE h.email = l.email_key)
  ),
  universe AS (
    SELECT 'u:' || a.user_id::text AS person_key, a.user_id,
           COALESCE(NULLIF(lower(btrim(a.profile_email)), ''), NULLIF(lower(btrim(a.auth_email)), ''), t.email) AS email,
           COALESCE(a.account_name, t.name) AS name,
           a.first_name, a.display_name, a.username,
           COALESCE(NULLIF(btrim(a.phone), ''), t.phone) AS phone_e164,
           a.segment, a.app_status, a.is_internal, a.has_explorer,
           NULLIF(btrim(a.profile_country), '') AS profile_country,
           a.created_at, a.preferred_language, a.has_completed_onboarding,
           a.email_verified, a.active, a.is_beta_tester
      FROM accounts a
      LEFT JOIN ticket_agg t ON t.person_key = 'u:' || a.user_id::text
    UNION ALL
    SELECT t.person_key, NULL::uuid, t.email, t.name,
           NULL::text, NULL::text, NULL::text,
           t.phone,
           CASE WHEN public.admin_internal_email_rule(t.email) THEN 'internal' ELSE 'ticket_buyer_no_app' END,
           'ticket_buyer_no_app',
           public.admin_internal_email_rule(t.email),
           false,
           NULL::text,
           NULL::timestamptz, NULL::text, NULL::boolean, NULL::boolean, NULL::boolean, NULL::boolean
      FROM ticket_agg t
     WHERE t.user_id IS NULL
    UNION ALL
    -- #4226: a host contact with no account and no ticket.
    SELECT h.person_key, NULL::uuid, h.email, h.name,
           NULL::text, NULL::text, NULL::text,
           h.phone,
           CASE WHEN public.admin_internal_email_rule(h.email) THEN 'internal' ELSE 'host_contact_no_app' END,
           'host_contact_no_app',
           public.admin_internal_email_rule(h.email),
           false,
           NULL::text,
           NULL::timestamptz, NULL::text, NULL::boolean, NULL::boolean, NULL::boolean, NULL::boolean
      FROM hc_agg h
     WHERE h.person_key LIKE 'e:%'
       AND NOT EXISTS (SELECT 1 FROM ticket_agg t WHERE t.person_key = h.person_key)
    UNION ALL
    -- #4847: a lead with no account, no ticket and no host-contact entry.
    SELECT 'e:' || ls.email, NULL::uuid, ls.email, ls.name,
           NULL::text, NULL::text, NULL::text,
           NULL::text,
           CASE WHEN ls.is_internal THEN 'internal' ELSE 'lead_no_app' END,
           'lead_no_app',
           ls.is_internal,
           false,
           NULL::text,
           ls.first_seen_at, NULL::text, NULL::boolean, NULL::boolean, NULL::boolean, NULL::boolean
      FROM lead_src ls
  ),
  -- Every email a person is known by, for consent and suppression.
  person_emails AS (
    SELECT DISTINCT x.person_key, x.email
      FROM (
        SELECT un.person_key, un.email FROM universe un
        UNION ALL
        SELECT k.person_key, k.email FROM keyed k
        UNION ALL
        SELECT 'u:' || a.user_id::text, lower(btrim(a.auth_email)) FROM accounts a
        UNION ALL
        SELECT h.person_key, h.email FROM hc_keyed h
      ) x
     WHERE NULLIF(x.email, '') IS NOT NULL
  ),
  suppressed AS (
    SELECT pe.person_key FROM person_emails pe
     WHERE pe.email IN (SELECT lower(btrim(cs.contact)) FROM public.channel_suppressions cs
                         WHERE cs.channel = 'email' AND cs.scope IN ('marketing', 'all'))
    UNION
    SELECT pe.person_key FROM person_emails pe
     WHERE pe.email IN (SELECT lower(btrim(mu.contact_email)) FROM public.marketing_unsubscribes mu)
    UNION
    SELECT 'u:' || cs.user_id::text
      FROM public.channel_suppressions cs
     WHERE cs.user_id IS NOT NULL AND cs.channel = 'email' AND cs.scope IN ('marketing', 'all')
    UNION
    -- #4226: suppressed by a brand that added them as a host contact.
    SELECT h.person_key
      FROM hc_keyed h
     WHERE h.brand_person_id IN (SELECT bs.brand_person_id FROM public.brand_person_channel_suppressions bs
                                  WHERE bs.channel = 'email' AND bs.scope IN ('marketing', 'all') AND bs.lifted_at IS NULL)
  ),
  consent_latest AS (
    SELECT DISTINCT ON (sig.person_key) sig.person_key, sig.granted, sig.basis
      FROM (
        SELECT pe.person_key, cr.created_at AS at, (cr.action = 'granted') AS granted, 'consent_record'::text AS basis
          FROM person_emails pe
          JOIN public.consent_records cr
            ON cr.scope = 'marketing' AND cr.channel = 'email' AND lower(btrim(cr.contact)) = pe.email
        UNION ALL
        SELECT 'u:' || cr.user_id::text, cr.created_at, (cr.action = 'granted'), 'consent_record'
          FROM public.consent_records cr
         WHERE cr.user_id IS NOT NULL AND cr.scope = 'marketing' AND cr.channel = 'email'
        UNION ALL
        SELECT k.person_key, pd.created_at, (pd.opt_in = 'true'), 'checkout'
          FROM keyed k
          JOIN paid pd ON pd.id = k.order_id
         WHERE k.role = 'buyer' AND pd.opt_in IN ('true', 'false')
      ) sig
     ORDER BY sig.person_key, sig.at DESC, sig.granted ASC
  ),
  joined AS (
    SELECT un.*,
           t.person_key  AS t_key, t.tickets_count, t.orders_count, t.first_at, t.last_at,
           sp.spent, ls.cents AS ls_cents, ls.currency AS ls_currency,
           ea.last_event_city, ea.event_cities, ea.brand_ids AS ea_brand_ids,
           (su.person_key IS NOT NULL) AS is_suppressed,
           cl.person_key AS cl_key, cl.granted AS cl_granted, cl.basis AS cl_basis,
           h.person_key  AS h_key, h.brand_ids AS h_brand_ids, h.host_city AS h_city,
           h.host_country AS h_country, h.added_at AS h_added_at, h.basis AS h_basis,
           hb.brands AS h_brands,
           ld.id AS l_id, ld.marketing_consent AS l_consent
      FROM universe un
      LEFT JOIN ticket_agg t ON t.person_key = un.person_key
      LEFT JOIN spend sp ON sp.person_key = un.person_key
      LEFT JOIN last_spend ls ON ls.person_key = un.person_key
      LEFT JOIN event_agg ea ON ea.person_key = un.person_key
      LEFT JOIN suppressed su ON su.person_key = un.person_key
      LEFT JOIN consent_latest cl ON cl.person_key = un.person_key
      LEFT JOIN hc_agg h ON h.person_key = un.person_key
      LEFT JOIN hc_brands hb ON hb.person_key = un.person_key
      LEFT JOIN lead_src ld ON un.app_status = 'lead_no_app' AND ld.email = un.email
  ),
  graded AS (
    SELECT j.*,
           CASE
             WHEN j.is_suppressed THEN 'unsubscribed'
             WHEN j.cl_key IS NOT NULL THEN CASE WHEN j.cl_granted THEN 'yes' ELSE 'no' END
             WHEN j.h_key IS NOT NULL THEN 'yes'
             -- #4847: a lead's own answer on the form, flow or tool.
             WHEN j.l_id IS NOT NULL THEN CASE WHEN j.l_consent THEN 'yes' ELSE 'no' END
             ELSE 'no'
           END AS consent,
           CASE
             WHEN j.is_suppressed THEN NULL
             WHEN j.cl_key IS NOT NULL THEN CASE WHEN j.cl_granted THEN j.cl_basis END
             WHEN j.h_key IS NOT NULL THEN j.h_basis
             WHEN j.l_id IS NOT NULL AND j.l_consent THEN 'lead_consent'
           END AS basis
      FROM joined j
  )
  SELECT
    g.person_key,
    g.user_id,
    g.email,
    g.name,
    g.first_name,
    g.display_name,
    g.username,
    g.phone_e164,
    g.segment,
    g.app_status,
    g.is_internal,
    g.has_explorer,
    (g.t_key IS NOT NULL) AS is_ticket_holder,
    (g.t_key IS NOT NULL AND NOT g.is_internal AND NOT g.has_explorer) AS in_ticket_buyer_segment,
    COALESCE(g.tickets_count, 0),
    COALESCE(g.orders_count, 0),
    COALESCE(g.spent, '{}'::jsonb),
    g.ls_cents,
    g.ls_currency,
    g.first_at,
    g.last_at,
    g.last_event_city,
    COALESCE(g.event_cities, '{}'::text[]),
    -- A host contact with no account and no ticket: the brand contact's phone
    -- country (phone_country_iso first), else the brand's country.
    COALESCE(g.profile_country,
             CASE WHEN g.user_id IS NULL AND g.t_key IS NULL THEN g.h_country END,
             public.admin_country_from_e164(g.phone_e164), g.h_country),
    g.consent,
    COALESCE(g.ea_brand_ids, '{}'::uuid[]),
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name) ORDER BY b.name)
        FROM public.brands b WHERE b.id = ANY (g.ea_brand_ids)), '[]'::jsonb),
    g.created_at,
    g.preferred_language,
    g.has_completed_onboarding,
    g.email_verified,
    g.active,
    g.is_beta_tester,
    (g.h_key IS NOT NULL) AS is_host_contact,
    COALESCE(g.h_brand_ids, '{}'::uuid[]),
    COALESCE(g.h_brands, '[]'::jsonb),
    g.h_city,
    g.h_added_at,
    g.basis
  FROM graded g;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_directory_rows_in(uuid[], text[]) FROM PUBLIC, anon, authenticated;

-- The directory for everyone: same name, columns and rows as before (#4226 callers and admin_people_segments).
CREATE OR REPLACE FUNCTION public.admin_people_directory_rows()
RETURNS TABLE (
  person_key               text,
  user_id                  uuid,
  email                    text,
  name                     text,
  first_name               text,
  display_name             text,
  username                 text,
  phone_e164               text,
  segment                  text,
  app_status               text,
  is_internal              boolean,
  has_explorer             boolean,
  is_ticket_holder         boolean,
  in_ticket_buyer_segment  boolean,
  tickets_count            integer,
  orders_count             integer,
  spent                    jsonb,
  last_spent_cents         bigint,
  last_currency            text,
  first_purchase_at        timestamptz,
  last_purchase_at         timestamptz,
  last_event_city          text,
  event_cities             text[],
  country                  text,
  marketing_consent        text,
  brand_ids                uuid[],
  brands                   jsonb,
  created_at               timestamptz,
  preferred_language       text,
  has_completed_onboarding boolean,
  email_verified           boolean,
  active                   boolean,
  is_beta_tester           boolean,
  -- #4226 host contacts (appended).
  is_host_contact          boolean,
  host_brand_ids           uuid[],
  host_brands              jsonb,
  host_city                text,
  host_contact_added_at    timestamptz,
  consent_basis            text
)LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY SELECT * FROM public.admin_people_directory_rows_in(NULL, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_directory_rows() FROM PUBLIC, anon, authenticated;

--------------------------------------------------------------------------------
-- 1b. The journey, worked out live (the old admin_people_journey_rows body, with leads).
--------------------------------------------------------------------------------
CREATE FUNCTION public.admin_people_journey_rows_live(p_users uuid[] DEFAULT NULL, p_emails text[] DEFAULT NULL)
RETURNS SETOF public.admin_people_journey_row
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
-- Whole-table passes: with no statistics yet (a fresh or just-restored
-- database) the planner mistakes the tables for tiny and picks nested loops
-- that re-scan them per row (minutes at 6,000 people). Hash and merge joins
-- are right for every pass here.
SET enable_nestloop = off
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH
  d AS MATERIALIZED (SELECT * FROM public.admin_people_directory_rows_in(p_users, p_emails)),
  acct AS MATERIALIZED (SELECT d.user_id FROM d WHERE d.user_id IS NOT NULL),
  -- AppsFlyer conversion data: the first device that carried a media source,
  -- else the first that carried any answer.
  af AS (
    SELECT DISTINCT ON (x.user_id) x.user_id, x.af_status, x.media_source, x.campaign
      FROM public.appsflyer_devices x
     WHERE x.user_id IN (SELECT user_id FROM acct)
       AND (x.af_status IS NOT NULL OR x.media_source IS NOT NULL)
     ORDER BY x.user_id, (x.media_source IS NULL), x.attribution_received_at NULLS LAST, x.created_at
  ),
  saves AS (
    SELECT s.profile_id AS user_id, count(*)::integer AS n, min(s.created_at) AS first_at, max(s.created_at) AS last_at
      FROM public.saved_card s WHERE s.profile_id IN (SELECT user_id FROM acct) GROUP BY 1
  ),
  swipes AS (
    SELECT w.user_id, count(*)::integer AS n
      FROM public.board_user_swipe_states w WHERE w.user_id IN (SELECT user_id FROM acct) GROUP BY 1
  ),
  fr AS (
    SELECT x.user_id, count(DISTINCT x.other)::integer AS n, min(x.created_at) AS first_at
      FROM (
        SELECT f.user_id, f.friend_user_id AS other, f.created_at FROM public.friends f
         WHERE f.status = 'accepted' AND f.deleted_at IS NULL
        UNION ALL
        SELECT f.friend_user_id, f.user_id, f.created_at FROM public.friends f
         WHERE f.status = 'accepted' AND f.deleted_at IS NULL
      ) x
     WHERE x.user_id IN (SELECT user_id FROM acct)
     GROUP BY 1
  ),
  collab AS (
    SELECT sp.user_id, count(DISTINCT sp.session_id)::integer AS n, min(sp.created_at) AS first_at
      FROM public.session_participants sp WHERE sp.user_id IN (SELECT user_id FROM acct) GROUP BY 1
  ),
  chats AS (
    SELECT cp.user_id, count(DISTINCT cp.conversation_id)::integer AS n, min(cp.joined_at) AS first_at
      FROM public.conversation_participants cp
      JOIN public.conversations c ON c.id = cp.conversation_id
     WHERE cp.user_id IN (SELECT user_id FROM acct)
       AND (c.type = 'direct' OR c.session_id IS NOT NULL)
     GROUP BY 1
  ),
  -- Every email an account is known by (profile email first, then sign-in
  -- email), the same match the directory folds ticket people with.
  acct_email AS MATERIALIZED (
    SELECT DISTINCT ON (x.email) x.email, x.user_id
      FROM (
        SELECT lower(btrim(p.email)) AS email, p.id AS user_id, 0 AS pri
          FROM public.profiles p WHERE p.id IN (SELECT user_id FROM acct) AND NULLIF(btrim(p.email), '') IS NOT NULL
        UNION ALL
        SELECT lower(btrim(u.email)), u.id, 1
          FROM auth.users u WHERE u.id IN (SELECT user_id FROM acct) AND NULLIF(btrim(u.email), '') IS NOT NULL
      ) x
     ORDER BY x.email, x.pri
  ),
  -- Going: each paid, non-void ticket an account holds (the holder, else the
  -- buyer when no holder is named; by account or by email), by the
  -- offering's type; each RSVP; each confirmed stay. Every count is one grouped
  -- pass (never a lookup per person), so the cost grows with the rows, not
  -- with people times rows.
  held AS (
    SELECT COALESCE(
             t.holder_user_id,
             aeh.user_id,
             CASE WHEN NULLIF(btrim(COALESCE(t.holder_email, t.attendee_email, '')), '') IS NULL
                  THEN COALESCE(o.buyer_user_id, aeb.user_id) END
           ) AS user_id,
           t.id AS ticket_id, o.event_id, e.event_type, o.created_at
      FROM public.tickets t
      JOIN public.orders o ON o.id = t.order_id AND o.payment_status = 'paid'
      LEFT JOIN public.events e ON e.id = o.event_id
      LEFT JOIN acct_email aeh ON aeh.email = lower(btrim(COALESCE(NULLIF(btrim(t.holder_email), ''), t.attendee_email)))
      LEFT JOIN acct_email aeb ON aeb.email = lower(btrim(o.buyer_email))
     WHERE t.status <> 'void'
  ),
  rs AS (
    SELECT r.user_id, r.event_id, r.created_at
      FROM public.event_rsvps r
     WHERE r.user_id IS NOT NULL AND r.rsvp_status IN ('going', 'maybe')
       AND COALESCE(r.approval_status, '') <> 'denied'
  ),
  stays AS (
    SELECT COALESCE(g.user_id, g.booked_by_user_id) AS user_id, g.id, g.venue_id, g.created_at
      FROM public.stay_reservation_groups g
     WHERE g.state IN ('confirmed', 'partially_cancelled')
  ),
  held_agg AS (
    SELECT h.user_id,
           count(DISTINCT h.ticket_id) FILTER (WHERE COALESCE(h.event_type, 'event') NOT IN ('rsvp', 'experience', 'trip'))::integer AS tickets,
           count(DISTINCT h.ticket_id) FILTER (WHERE h.event_type = 'rsvp')::integer AS rsvp_tickets,
           count(DISTINCT h.ticket_id) FILTER (WHERE h.event_type IN ('experience', 'trip'))::integer AS experience_tickets,
           max(h.created_at) AS last_at
      FROM held h WHERE h.user_id IS NOT NULL GROUP BY h.user_id
  ),
  rs_agg AS (
    SELECT r.user_id, count(DISTINCT r.event_id)::integer AS n, max(r.created_at) AS last_at FROM rs r GROUP BY r.user_id
  ),
  stay_agg AS (
    SELECT s.user_id, count(*)::integer AS n, max(s.created_at) AS last_at FROM stays s WHERE s.user_id IS NOT NULL GROUP BY s.user_id
  ),
  off_agg AS (
    SELECT x.user_id, count(DISTINCT x.k)::integer AS n
      FROM (
        SELECT h.user_id, 'e:' || h.event_id::text AS k FROM held h WHERE h.user_id IS NOT NULL AND h.event_id IS NOT NULL
        UNION ALL SELECT r.user_id, 'e:' || r.event_id::text FROM rs r
        UNION ALL SELECT s.user_id, 'v:' || s.venue_id::text FROM stays s WHERE s.user_id IS NOT NULL
      ) x
     GROUP BY x.user_id
  ),
  going AS (
    SELECT a.user_id,
           COALESCE(ha.tickets, 0) AS tickets,
           (COALESCE(ha.rsvp_tickets, 0) + COALESCE(ra.n, 0))::integer AS rsvps,
           (COALESCE(ha.experience_tickets, 0) + COALESCE(sa.n, 0))::integer AS experiences,
           COALESCE(oa.n, 0) AS offerings,
           GREATEST(ha.last_at, ra.last_at, sa.last_at) AS last_at
      FROM acct a
      LEFT JOIN held_agg ha ON ha.user_id = a.user_id
      LEFT JOIN rs_agg ra ON ra.user_id = a.user_id
      LEFT JOIN stay_agg sa ON sa.user_id = a.user_id
      LEFT JOIN off_agg oa ON oa.user_id = a.user_id
  ),
  -- Host facts over the brands a person owns, each one grouped pass.
  owned AS (
    SELECT b.* FROM public.brands b
     WHERE b.deleted_at IS NULL AND b.account_id IN (SELECT user_id FROM acct)
  ),
  h_brand AS (
    SELECT b.account_id AS user_id, count(*)::integer AS brand_count, min(b.created_at) AS first_brand_at,
           array_agg(DISTINCT upper(btrim(b.payout_country)) ORDER BY upper(btrim(b.payout_country)))
             FILTER (WHERE NULLIF(btrim(b.payout_country), '') IS NOT NULL) AS payout_countries,
           (array_agg(b.city ORDER BY b.created_at DESC) FILTER (WHERE NULLIF(btrim(b.city), '') IS NOT NULL))[1] AS brand_city
      FROM owned b GROUP BY b.account_id
  ),
  h_event AS (
    SELECT b.account_id AS user_id, min(e.created_at) AS first_event_at,
           count(*) FILTER (WHERE e.published_at IS NOT NULL OR e.status IN ('scheduled', 'live'))::integer AS published_events,
           min(COALESCE(e.published_at, e.created_at)) FILTER (WHERE e.published_at IS NOT NULL OR e.status IN ('scheduled', 'live')) AS first_published_at
      FROM public.events e JOIN owned b ON b.id = e.brand_id
     WHERE e.deleted_at IS NULL GROUP BY b.account_id
  ),
  h_stay AS (
    SELECT b.account_id AS user_id, min(so.created_at) AS first_stay_at,
           count(*) FILTER (WHERE so.status = 'live')::integer AS live_stays
      FROM public.stay_offerings so JOIN owned b ON b.id = so.brand_id
     WHERE so.archived_at IS NULL GROUP BY b.account_id
  ),
  h_bank AS (
    SELECT b.account_id AS user_id,
           bool_or(COALESCE(b.stripe_payouts_enabled, false) OR s.id IS NOT NULL OR r.id IS NOT NULL) AS bank_connected,
           min(COALESCE(m.first_bank_added_at, s.created_at, r.created_at))
             FILTER (WHERE m.first_bank_added_at IS NOT NULL OR s.id IS NOT NULL OR r.id IS NOT NULL) AS bank_at
      FROM owned b
      LEFT JOIN public.brand_appsflyer_milestones m ON m.brand_id = b.id
      LEFT JOIN public.stripe_connect_accounts s ON s.brand_id = b.id AND s.detached_at IS NULL AND s.payouts_enabled
      LEFT JOIN public.brand_paystack_recipients r ON r.brand_id = b.id AND r.is_active
     GROUP BY b.account_id
  ),
  h_sales_rows AS (
    SELECT b.account_id AS user_id, o.event_id, o.created_at,
           first_value(o.event_id) OVER (PARTITION BY b.account_id ORDER BY o.created_at) AS first_event
      FROM public.orders o
      JOIN public.events e ON e.id = o.event_id
      JOIN owned b ON b.id = e.brand_id
     WHERE o.payment_status = 'paid'
  ),
  h_sales AS (
    SELECT s.user_id, min(s.created_at) AS first_sale_at, count(DISTINCT s.event_id)::integer AS sold_offerings,
           min(s.created_at) FILTER (WHERE s.event_id <> s.first_event) AS repeat_at
      FROM h_sales_rows s GROUP BY s.user_id
  ),
  h_team AS (
    SELECT m.user_id, min(m.accepted_at) AS team_since
      FROM public.brand_team_members m
     WHERE m.user_id IN (SELECT user_id FROM acct) AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
     GROUP BY m.user_id
  ),
  h_team_brands AS (
    SELECT m.user_id, jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'role', m.role) ORDER BY b.name) AS team_brands
      FROM public.brand_team_members m JOIN public.brands b ON b.id = m.brand_id
     WHERE m.user_id IN (SELECT user_id FROM acct) AND m.accepted_at IS NOT NULL AND m.removed_at IS NULL
       AND b.deleted_at IS NULL AND b.account_id IS DISTINCT FROM m.user_id
     GROUP BY m.user_id
  ),
  host AS (
    SELECT a.user_id,
           COALESCE(hb.brand_count, 0) AS brand_count, hb.first_brand_at, hb.payout_countries, hb.brand_city,
           LEAST(he.first_event_at, hs.first_stay_at) AS first_draft_at,
           (COALESCE(he.published_events, 0) + COALESCE(hs.live_stays, 0))::integer AS published_count,
           he.first_published_at,
           COALESCE(hk.bank_connected, false) AS bank_connected, hk.bank_at,
           hsl.first_sale_at, COALESCE(hsl.sold_offerings, 0) AS sold_offerings, hsl.repeat_at,
           COALESCE(htb.team_brands, '[]'::jsonb) AS team_brands, ht.team_since
      FROM acct a
      LEFT JOIN h_brand hb ON hb.user_id = a.user_id
      LEFT JOIN h_event he ON he.user_id = a.user_id
      LEFT JOIN h_stay hs ON hs.user_id = a.user_id
      LEFT JOIN h_bank hk ON hk.user_id = a.user_id
      LEFT JOIN h_sales hsl ON hsl.user_id = a.user_id
      LEFT JOIN h_team ht ON ht.user_id = a.user_id
      LEFT JOIN h_team_brands htb ON htb.user_id = a.user_id
  ),
  -- The latest ticket an account holds, for an event country.
  ev_country AS (
    SELECT DISTINCT ON (h.user_id) h.user_id,
           upper(btrim(COALESCE(e.destination_country_code::text, b.country_code))) AS country
      FROM held h
      JOIN public.events e ON e.id = h.event_id
      LEFT JOIN public.brands b ON b.id = e.brand_id
     WHERE h.user_id IS NOT NULL
       AND NULLIF(btrim(COALESCE(e.destination_country_code::text, b.country_code)), '') IS NOT NULL
     ORDER BY h.user_id, h.created_at DESC
  ),
  -- Source evidence, one grouped pass each (never a lookup per person).
  s_friend AS (SELECT DISTINCT pi.converted_user_id AS user_id FROM public.pending_invites pi WHERE pi.converted_user_id IS NOT NULL),
  s_collab AS (
    SELECT DISTINCT ci.invited_user_id AS user_id
      FROM public.pending_session_invites psi
      JOIN public.collaboration_invites ci ON ci.id = psi.converted_invite_id
     WHERE ci.invited_user_id IS NOT NULL
  ),
  s_link_user AS (
    SELECT o.buyer_user_id AS user_id, min(o.created_at) AS first_at
      FROM public.orders o WHERE o.ticket_link_id IS NOT NULL AND o.buyer_user_id IS NOT NULL GROUP BY o.buyer_user_id
  ),
  s_link_email AS (
    SELECT lower(btrim(o.buyer_email)) AS email, min(o.created_at) AS first_at
      FROM public.orders o WHERE o.ticket_link_id IS NOT NULL AND NULLIF(btrim(o.buyer_email), '') IS NOT NULL GROUP BY 1
  ),
  s_beta AS (SELECT lower(btrim(l.email)) AS email, min(l.created_at) AS first_at FROM public.beta_access_leads l GROUP BY 1),
  s_applead AS (SELECT lower(btrim(l.email)) AS email, min(l.created_at) AS first_at FROM public.explorer_app_leads l GROUP BY 1),
  base AS (
    SELECT d.*,
           p.country AS p_country, pj.signup_source AS p_source, pj.signup_source_detail AS p_source_detail,
           pj.signup_surface AS p_surface, p.onboarding_step AS p_onb_step,
           pj.onboarding_furthest_step AS p_furthest, pj.onboarding_furthest_step_key AS p_furthest_key,
           ca.id AS ca_id, ca.created_at AS ca_created_at,
           CASE WHEN ca.id IS NOT NULL THEN pj.brand_setup_furthest_step END AS ca_step,
           CASE WHEN ca.id IS NOT NULL THEN pj.brand_setup_furthest_step_key END AS ca_step_key,
           u.created_at AS auth_created_at, u.last_sign_in_at, u.raw_app_meta_data ->> 'provider' AS provider,
           pr.discover_city_name, pr.custom_location,
           af.af_status, af.media_source, af.campaign,
           COALESCE(sv.n, 0) AS n_saves, sv.last_at AS saves_last_at,
           COALESCE(sw.n, 0) AS n_swipes,
           COALESCE(fr.n, 0) AS n_friends, COALESCE(cl.n, 0) AS n_collabs, COALESCE(ch.n, 0) AS n_chats,
           COALESCE(g.tickets, 0) AS n_tickets, COALESCE(g.rsvps, 0) AS n_rsvps,
           COALESCE(g.experiences, 0) AS n_experiences, COALESCE(g.offerings, 0) AS n_offerings, g.last_at AS going_last_at,
           h.brand_count, h.first_brand_at, h.payout_countries, h.brand_city, h.first_draft_at,
           h.published_count, h.first_published_at, h.bank_connected, h.bank_at, h.first_sale_at,
           h.sold_offerings, h.repeat_at, h.team_brands, h.team_since,
           ums.last_active_at AS map_last_active,
           (SELECT max(ua.created_at) FROM public.user_activity ua WHERE ua.user_id = d.user_id) AS ua_last,
           (sf.user_id IS NOT NULL) AS src_friend, (sc.user_id IS NOT NULL) AS src_collab,
           (slu.first_at <= d.created_at + interval '1 day' OR sle.first_at <= d.created_at + interval '1 day') AS src_link,
           (sb.first_at <= d.created_at) AS src_beta, (sa.first_at <= d.created_at) AS src_applead,
           ec.country AS event_country,
           (d.app_status IN ('host', 'both')) AS is_host
      FROM d
      LEFT JOIN public.profiles p ON p.id = d.user_id
      LEFT JOIN public.person_journey pj ON pj.user_id = d.user_id
      LEFT JOIN public.creator_accounts ca ON ca.id = d.user_id AND ca.deleted_at IS NULL
      LEFT JOIN auth.users u ON u.id = d.user_id
      LEFT JOIN public.preferences pr ON pr.profile_id = d.user_id
      LEFT JOIN af ON af.user_id = d.user_id
      LEFT JOIN saves sv ON sv.user_id = d.user_id
      LEFT JOIN swipes sw ON sw.user_id = d.user_id
      LEFT JOIN fr ON fr.user_id = d.user_id
      LEFT JOIN collab cl ON cl.user_id = d.user_id
      LEFT JOIN chats ch ON ch.user_id = d.user_id
      LEFT JOIN going g ON g.user_id = d.user_id
      LEFT JOIN host h ON h.user_id = d.user_id
      LEFT JOIN public.user_map_settings ums ON ums.user_id = d.user_id
      LEFT JOIN ev_country ec ON ec.user_id = d.user_id
      LEFT JOIN s_friend sf ON sf.user_id = d.user_id
      LEFT JOIN s_collab sc ON sc.user_id = d.user_id
      LEFT JOIN s_link_user slu ON slu.user_id = d.user_id
      LEFT JOIN s_link_email sle ON sle.email = d.email
      LEFT JOIN s_beta sb ON sb.email = d.email
      LEFT JOIN s_applead sa ON sa.email = d.email
  ),
  -- Source (spec D3, D10). Strongest first: a recorded strong source (known),
  -- then strong evidence by match (inferred), then campaign evidence, then
  -- organic, then unknown. A recorded organic / unknown never masks a
  -- stronger inferred signal.
  sourced AS MATERIALIZED (
    SELECT b.*,
      CASE
        WHEN b.user_id IS NULL AND b.app_status = 'ticket_buyer_no_app' THEN 'web_checkout|known|'
        -- #4847: a lead with no app came in through a form, flow, call, tool, beta or a list.
        WHEN b.user_id IS NULL AND b.app_status = 'lead_no_app' THEN 'lead|known|'
        WHEN b.user_id IS NULL THEN 'host_contact|known|'
        WHEN b.p_source IN ('friend_invite', 'collab_invite', 'ticket_link', 'host_invite', 'referral_link', 'web_ticket_first')
          THEN b.p_source || '|known|' || COALESCE(left(b.p_source_detail ->> 'label', 120), '')
        WHEN b.is_host_contact AND b.host_contact_added_at < b.created_at THEN 'host_contact|inferred|email match'
        WHEN b.first_purchase_at < b.created_at THEN 'web_ticket_first|inferred|email match'
        WHEN b.src_friend THEN 'friend_invite|inferred|invite match'
        WHEN b.src_collab THEN 'collab_invite|inferred|invite match'
        WHEN b.src_link THEN 'ticket_link|inferred|order match'
        WHEN b.src_beta THEN 'beta_lead|inferred|email match'
        WHEN b.src_applead THEN 'app_lead|inferred|email match'
        WHEN b.p_source = 'paid_ad'
          THEN 'paid_ad|known|' || COALESCE(left(b.p_source_detail ->> 'label', 120), '')
        WHEN lower(COALESCE(b.af_status, '')) = 'non-organic' AND b.media_source IS NOT NULL
          THEN 'paid_ad|known|' || b.media_source || COALESCE(' · ' || b.campaign, '')
        WHEN b.p_source IN ('app_store', 'website')
          THEN b.p_source || '|known|' || COALESCE(left(b.p_source_detail ->> 'label', 120), '')
        WHEN b.p_source = 'organic' THEN 'organic|known|'
        WHEN lower(COALESCE(b.af_status, '')) = 'organic' THEN 'organic|known|install data'
        ELSE 'unknown|unknown|'
      END AS src
      FROM base b
  ),
  placed AS (
    SELECT s.*,
      upper(NULLIF(btrim(s.p_country), '')) AS c_profile,
      public.admin_country_from_e164(s.phone_e164) AS c_phone,
      upper(NULLIF(btrim(s.country), '')) AS c_dir,
      s.payout_countries[1] AS c_payout,
      CASE
        WHEN NULLIF(btrim(s.discover_city_name), '') IS NOT NULL THEN btrim(s.discover_city_name) || '|discovery_city'
        WHEN NULLIF(btrim(s.custom_location), '') IS NOT NULL THEN btrim(s.custom_location) || '|custom_location'
        WHEN NULLIF(btrim(s.last_event_city), '') IS NOT NULL THEN btrim(s.last_event_city) || '|event_city'
        WHEN NULLIF(btrim(s.host_city), '') IS NOT NULL THEN btrim(s.host_city) || '|host_city'
        WHEN NULLIF(btrim(s.brand_city), '') IS NOT NULL THEN btrim(s.brand_city) || '|brand_city'
      END AS cty,
      NULLIF(GREATEST(
        COALESCE(s.last_sign_in_at, '-infinity'::timestamptz),
        COALESCE(s.map_last_active, '-infinity'::timestamptz),
        COALESCE(s.ua_last, '-infinity'::timestamptz),
        COALESCE(s.going_last_at, '-infinity'::timestamptz),
        COALESCE(s.saves_last_at, '-infinity'::timestamptz)), '-infinity'::timestamptz) AS last_active
      FROM sourced s
  ),
  staged AS (
    SELECT pl.*,
      CASE
        WHEN pl.user_id IS NULL THEN NULL
        WHEN pl.app_status = 'incomplete' THEN 'signing_up'
        WHEN pl.app_status IN ('explorer', 'both') THEN
          CASE
            WHEN pl.n_offerings >= 2 THEN 'regular'
            WHEN pl.n_tickets + pl.n_rsvps + pl.n_experiences > 0 THEN 'going'
            WHEN pl.n_friends + pl.n_collabs + pl.n_chats > 0 THEN 'connected'
            WHEN pl.n_saves + pl.n_swipes > 0 THEN 'exploring'
            ELSE 'onboarded'
          END
      END AS ex_stage,
      -- The host checklist, in order; NULL for a person who is not a host.
      CASE WHEN pl.is_host THEN jsonb_build_array(
        jsonb_build_object('key', 'host_account', 'done', true, 'at', COALESCE(pl.ca_created_at, pl.team_since)),
        jsonb_build_object('key', 'brand_created', 'done', COALESCE(pl.brand_count, 0) > 0, 'at', pl.first_brand_at),
        jsonb_build_object('key', 'payout_country', 'done', pl.payout_countries IS NOT NULL, 'at', NULL),
        jsonb_build_object('key', 'offering_drafted', 'done', pl.first_draft_at IS NOT NULL, 'at', pl.first_draft_at),
        jsonb_build_object('key', 'published', 'done', COALESCE(pl.published_count, 0) > 0, 'at', pl.first_published_at),
        jsonb_build_object('key', 'bank_connected', 'done', COALESCE(pl.bank_connected, false), 'at', pl.bank_at),
        jsonb_build_object('key', 'first_sale', 'done', pl.first_sale_at IS NOT NULL, 'at', pl.first_sale_at),
        jsonb_build_object('key', 'repeat_seller', 'done', COALESCE(pl.sold_offerings, 0) >= 2, 'at', pl.repeat_at))
      END AS checklist
      FROM placed pl
  )
  SELECT
    st.person_key, st.user_id, st.email, st.name, st.first_name, st.display_name, st.username,
    st.phone_e164, st.segment, st.app_status, st.is_internal, st.has_explorer, st.is_ticket_holder,
    st.in_ticket_buyer_segment, st.tickets_count, st.orders_count, st.spent, st.last_spent_cents,
    st.last_currency, st.first_purchase_at, st.last_purchase_at, st.last_event_city, st.event_cities,
    -- Country with its source (spec D4).
    CASE
      WHEN st.user_id IS NULL THEN COALESCE(st.c_dir, st.c_phone)
      ELSE COALESCE(st.c_profile, st.c_phone, st.c_dir, st.c_payout, st.event_country)
    END,
    st.marketing_consent, st.brand_ids, st.brands, st.created_at, st.preferred_language,
    st.has_completed_onboarding, st.email_verified, st.active, st.is_beta_tester, st.is_host_contact,
    st.host_brand_ids, st.host_brands, st.host_city, st.host_contact_added_at, st.consent_basis,
    -- joined_at: when the account signed up (the auth sign-up, the same date the
    -- journey's "Signed up" milestone shows), else the profile, else the first
    -- ticket, else when a host added them.
    COALESCE(st.auth_created_at, st.created_at, st.first_purchase_at, st.host_contact_added_at),
    CASE
      WHEN st.is_internal THEN 'internal'
      WHEN st.app_status = 'explorer' THEN 'explorer'
      WHEN st.app_status = 'host' THEN 'host'
      WHEN st.app_status = 'both' THEN 'both'
      WHEN st.app_status = 'incomplete' THEN 'signing_up'
      WHEN st.app_status = 'ticket_buyer_no_app' THEN 'no_account_buyer'
      WHEN st.app_status = 'host_contact_no_app' THEN 'no_account_contact'
      WHEN st.app_status = 'lead_no_app' THEN 'lead_no_app'
    END,
    st.ex_stage,
    CASE WHEN st.ex_stage = 'signing_up'
         THEN COALESCE(st.p_furthest,
                       CASE WHEN st.p_onb_step IS NOT NULL THEN LEAST(GREATEST(st.p_onb_step, 0), 32767)::smallint END) END,
    CASE WHEN st.ex_stage = 'signing_up' THEN st.p_furthest_key END,
    CASE WHEN st.is_host THEN jsonb_build_object('items', st.checklist, 'team_brands', st.team_brands) END,
    CASE
      WHEN NOT st.is_host THEN NULL
      WHEN COALESCE(st.brand_count, 0) = 0 AND jsonb_array_length(st.team_brands) > 0 THEN 'team_member'
      WHEN COALESCE(st.brand_count, 0) = 0 THEN 'create_brand'
      WHEN st.payout_countries IS NULL THEN 'set_payout_country'
      WHEN st.first_draft_at IS NULL THEN 'draft_offering'
      WHEN COALESCE(st.published_count, 0) = 0 THEN 'publish'
      WHEN NOT COALESCE(st.bank_connected, false) THEN 'connect_bank'
      WHEN st.first_sale_at IS NULL THEN 'first_sale'
      WHEN COALESCE(st.sold_offerings, 0) < 2 THEN 'repeat_sale'
      ELSE 'repeat_seller'
    END,
    st.ca_step, st.ca_step_key,
    split_part(st.src, '|', 1),
    split_part(st.src, '|', 2),
    NULLIF(split_part(st.src, '|', 3), ''),
    st.p_surface,
    st.provider,
    NULLIF(split_part(COALESCE(st.cty, ''), '|', 1), ''),
    NULLIF(split_part(COALESCE(st.cty, ''), '|', 2), ''),
    CASE
      WHEN st.user_id IS NULL THEN CASE WHEN st.c_dir IS NOT NULL THEN CASE WHEN st.is_host_contact AND NOT st.is_ticket_holder THEN 'host_contact' ELSE 'phone' END
                                        WHEN st.c_phone IS NOT NULL THEN 'phone' END
      WHEN st.c_profile IS NOT NULL THEN 'profile'
      WHEN st.c_phone IS NOT NULL THEN 'phone'
      WHEN st.c_dir IS NOT NULL THEN 'host_contact'
      WHEN st.c_payout IS NOT NULL THEN 'payout_country'
      WHEN st.event_country IS NOT NULL THEN 'event'
    END,
    st.last_active,
    CASE
      WHEN st.user_id IS NULL THEN NULL
      WHEN st.last_active IS NULL THEN 'never'
      WHEN st.last_active >= now() - interval '7 days' THEN 'active'
      WHEN st.last_active >= now() - interval '30 days' THEN 'cooling'
      ELSE 'dormant'
    END,
    st.n_rsvps, st.n_experiences, st.n_tickets, st.n_saves, st.n_friends,
    COALESCE(st.brand_count, 0), st.first_brand_at, COALESCE(st.published_count, 0),
    COALESCE(st.bank_connected, false), COALESCE(st.payout_countries, '{}'::text[]), st.first_sale_at,
    -- Emails OK: a bulk send would reach them (same rules as admin-send-email).
    (NULLIF(btrim(COALESCE(st.email, '')), '') IS NOT NULL
      AND NOT st.is_internal
      AND st.marketing_consent <> 'unsubscribed'
      AND (st.user_id IS NOT NULL OR st.marketing_consent = 'yes'))
  FROM staged st;
END;
$$;

COMMENT ON FUNCTION public.admin_people_journey_rows_live(uuid[], text[]) IS
  '#4847: every People row with its journey, worked out from the tables now (1.7 to 3.3 s in production for everyone), or only for a scope of account ids and emails (the targeted refresh). Read through admin_people_journey_rows(), which serves the cache.';
REVOKE ALL ON FUNCTION public.admin_people_journey_rows_live(uuid[], text[]) FROM PUBLIC, anon, authenticated;

--------------------------------------------------------------------------------
-- 2. How each person came in, their lists, their card and whether a bulk email reaches them.
--------------------------------------------------------------------------------
-- A short date: "21 Dec", with the year when it is not this year.
CREATE OR REPLACE FUNCTION public.admin_people_short_date(p_at timestamptz)
RETURNS text
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN p_at IS NULL THEN NULL
              WHEN date_part('year', p_at) = date_part('year', now()) THEN to_char(p_at, 'FMDD Mon')
              ELSE to_char(p_at, 'FMDD Mon YYYY') END
$$;
REVOKE ALL ON FUNCTION public.admin_people_short_date(timestamptz) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.admin_people_full_live(p_users uuid[] DEFAULT NULL, p_emails text[] DEFAULT NULL)
RETURNS TABLE (r public.admin_people_journey_row, via text, via_label text, via_at timestamptz, upload_ids uuid[],
               card_id uuid, card_value text, card_label text, email_status text)
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH
  j AS MATERIALIZED (
    SELECT x AS r, x.person_key AS pk, NULLIF(lower(btrim(x.email)), '') AS em,
           x.user_id AS uid, x.app_status AS st, x.joined_at AS joined, x.source AS src,
           x.is_internal AS internal, x.marketing_consent AS consent, x.host_brands AS hb
      FROM public.admin_people_journey_rows_live(p_users, p_emails) x
  ),
  ems AS MATERIALIZED (SELECT DISTINCT j.em FROM j WHERE j.em IS NOT NULL),
  -- The first lead event per email: how a lead came in.
  lev AS (
    SELECT DISTINCT ON (l.email_key)
           l.email_key AS em, l.id AS lead_id, l.crm_record_id AS lead_card, l.sources[1] AS first_source,
           e.source AS ev_source, e.source_table, e.source_id, e.form_id,
           COALESCE(e.occurred_at, l.first_seen_at) AS at
      FROM public.leads l
      LEFT JOIN public.lead_events e ON e.lead_id = l.id
     WHERE l.email_key IN (SELECT ems.em FROM ems)
     ORDER BY l.email_key, COALESCE(e.occurred_at, l.first_seen_at), e.id
  ),
  lev_l AS (
    SELECT v.em, v.lead_id, v.lead_card, v.at,
           CASE COALESCE(v.ev_source, v.first_source)
             WHEN 'admin_list' THEN 'upload' WHEN 'form' THEN 'form' WHEN 'flow' THEN 'flow'
             WHEN 'book_a_call' THEN 'book_a_call' WHEN 'tool' THEN 'tool' WHEN 'beta' THEN 'beta'
             ELSE 'form' END AS via,
           CASE COALESCE(v.ev_source, v.first_source)
             WHEN 'admin_list' THEN 'Upload' || COALESCE(' · ' || al.name, '')
                                    || COALESCE(' · ' || public.ops_name(al.created_by), '')
                                    || COALESCE(' · ' || public.admin_people_short_date(al.created_at), '')
             WHEN 'form' THEN 'Website form' || COALESCE(' · ' || fo.name, '')
             WHEN 'flow' THEN 'Flow' || COALESCE(' · ' || fo.name, '')
             WHEN 'book_a_call' THEN 'Book a call · ' || public.admin_people_short_date(v.at)
             WHEN 'tool' THEN 'Free tool'
             WHEN 'beta' THEN 'Beta waitlist'
             ELSE 'Website form' END AS label
      FROM lev v
      LEFT JOIN public.forms fo ON fo.id = v.form_id
      LEFT JOIN public.admin_audience_list_members m
        ON v.source_table = 'admin_audience_list_members' AND m.id = v.source_id
      LEFT JOIN public.admin_audience_lists al ON al.id = m.list_id
  ),
  -- The live lists each person is on (by person key, or by the email the row matched).
  ups AS (
    SELECT x.pk, array_agg(DISTINCT x.list_id ORDER BY x.list_id) AS ids
      FROM (
        SELECT m.person_key AS pk, m.list_id
          FROM public.admin_audience_list_members m
          JOIN public.admin_audience_lists al ON al.id = m.list_id AND al.revision = m.revision AND al.archived_at IS NULL
         WHERE m.status = 'matched' AND m.person_key IS NOT NULL
        UNION ALL
        SELECT j.pk, m.list_id
          FROM public.admin_audience_list_members m
          JOIN public.admin_audience_lists al ON al.id = m.list_id AND al.revision = m.revision AND al.archived_at IS NULL
          JOIN j ON j.em = lower(btrim(m.matched_email))
         WHERE m.status = 'matched' AND m.matched_email IS NOT NULL
      ) x
     GROUP BY x.pk
  ),
  -- Live cards holding each email.
  cbe AS MATERIALIZED (
    SELECT i.value_key AS em, c.id, c.pipeline, c.stage, c.updated_at
      FROM public.crm_record_identifiers i
      JOIN public.crm_records c ON c.id = i.record_id
     WHERE i.kind = 'email'
       AND c.deleted_at IS NULL AND c.archived_at IS NULL AND c.merged_into_id IS NULL
       AND i.value_key IN (SELECT ems.em FROM ems)
  ),
  card AS (
    SELECT DISTINCT ON (x.em) x.em, x.id, x.pipeline, x.stage
      FROM (
        SELECT v.em, c.id, c.pipeline, c.stage, 0 AS pri, c.updated_at
          FROM lev v JOIN public.crm_records c ON c.id = v.lead_card
         WHERE c.deleted_at IS NULL AND c.archived_at IS NULL AND c.merged_into_id IS NULL
        UNION ALL
        SELECT b.em, b.id, b.pipeline, b.stage, 1, b.updated_at FROM cbe b
      ) x
     ORDER BY x.em, x.pri, x.updated_at DESC, x.id
  ),
  card_l AS (
    SELECT cd.em, cd.id, cd.pipeline || ':' || cd.stage AS value,
           initcap(cd.pipeline) || ' · ' || COALESCE(s.label, cd.stage) AS label
      FROM card cd
      LEFT JOIN public.crm_stages s ON s.pipeline = cd.pipeline AND s.id = cd.stage
  ),
  -- Addresses no Admin send reaches (#4959's one owner): Do not contact / Warm intro only cards, past permanent
  -- bounces and spam complaints.
  blk AS (
    SELECT b.email AS em,
           bool_or(b.reason = 'do_not_contact') AS dnc,
           bool_or(b.reason = 'warm_intro_only') AS wio,
           bool_or(b.reason IN ('bounced', 'complained')) AS bounced
      FROM public.admin_email_blocked_core() b
     WHERE b.email IN (SELECT ems.em FROM ems)
     GROUP BY b.email
  ),
  x AS (
    SELECT j.*,
           ll.via AS l_via, ll.label AS l_label, ll.at AS l_at,
           u.ids AS u_ids, cl.id AS c_id, cl.value AS c_value, cl.label AS c_label,
           COALESCE(bk.dnc, false) AS dnc, COALESCE(bk.wio, false) AS wio, COALESCE(bk.bounced, false) AS bounced
      FROM j
      LEFT JOIN lev_l ll ON ll.em = j.em
      LEFT JOIN ups u ON u.pk = j.pk
      LEFT JOIN card_l cl ON cl.em = j.em
      LEFT JOIN blk bk ON bk.em = j.em
  ),
  y AS (
    SELECT x.*,
      -- A lead event before the account (or before the first ticket / host add) is how they came in.
      (x.l_via IS NOT NULL AND (x.st = 'lead_no_app' OR x.joined IS NULL OR x.l_at <= x.joined)) AS by_lead,
      CASE
        WHEN x.em IS NULL THEN 'no_email'
        WHEN x.internal THEN 'internal'
        WHEN x.consent = 'unsubscribed' THEN 'unsubscribed'
        WHEN x.dnc THEN 'do_not_contact'
        WHEN x.wio THEN 'warm_intro_only'
        WHEN x.bounced THEN 'bounced'
        WHEN x.uid IS NULL AND x.consent IS DISTINCT FROM 'yes' THEN 'no_consent'
        ELSE 'ok'
      END AS est
      FROM x
  )
  SELECT
    jsonb_populate_record(y.r, jsonb_build_object('emails_ok', y.est = 'ok')),
    CASE WHEN y.by_lead THEN y.l_via
         WHEN y.st = 'ticket_buyer_no_app' THEN 'ticket'
         WHEN y.st = 'host_contact_no_app' THEN 'host_contact'
         WHEN y.st = 'lead_no_app' THEN 'form'
         WHEN y.src IN ('friend_invite', 'collab_invite', 'host_invite', 'referral_link') THEN 'invite'
         WHEN y.src IN ('ticket_link', 'web_ticket_first') THEN 'ticket'
         WHEN y.src = 'host_contact' THEN 'host_contact'
         WHEN y.src IN ('beta_lead', 'app_lead') THEN 'beta'
         ELSE 'app' END,
    CASE WHEN y.by_lead THEN y.l_label
         WHEN y.st = 'ticket_buyer_no_app' THEN 'Ticket purchase · web checkout'
         WHEN y.st = 'host_contact_no_app' THEN 'Added by a host' || COALESCE(' · ' || (y.hb -> 0 ->> 'name'), '')
         WHEN y.st = 'lead_no_app' THEN 'Website form'
         WHEN y.src = 'friend_invite' THEN 'Invite · friend invite'
         WHEN y.src = 'collab_invite' THEN 'Invite · collab invite'
         WHEN y.src = 'host_invite' THEN 'Invite · host invite'
         WHEN y.src = 'referral_link' THEN 'Invite · referral link'
         WHEN y.src = 'ticket_link' THEN 'Ticket purchase · ticket link'
         WHEN y.src = 'web_ticket_first' THEN 'Ticket purchase · before sign-up'
         WHEN y.src = 'host_contact' THEN 'Added by a host · then signed up'
         WHEN y.src = 'beta_lead' THEN 'Beta waitlist'
         WHEN y.src = 'app_lead' THEN 'App waitlist'
         WHEN y.src = 'paid_ad' THEN 'App sign-up · paid ad'
         WHEN y.src = 'app_store' THEN 'App sign-up · app store'
         WHEN y.src = 'website' THEN 'App sign-up · website'
         WHEN y.src = 'organic' THEN 'App sign-up · organic'
         ELSE 'App sign-up' END,
    CASE WHEN y.by_lead THEN y.l_at ELSE y.joined END,
    COALESCE(y.u_ids, '{}'::uuid[]),
    y.c_id,
    COALESCE(y.c_value, 'none'),
    COALESCE(y.c_label, 'No card'),
    y.est
  FROM y;
END;
$$;
COMMENT ON FUNCTION public.admin_people_full_live(uuid[], text[]) IS
  '#4847: every People row (emails_ok includes Do not contact, Warm intro only and past bounces) with how they came in, their lists, their card and their email status, worked out now. Helper: the cache refresh and transactions that wrote read it.';
REVOKE ALL ON FUNCTION public.admin_people_full_live(uuid[], text[]) FROM PUBLIC, anon, authenticated;

--------------------------------------------------------------------------------
-- 3. The People cache.
--------------------------------------------------------------------------------
-- The journey row is stored whole (one composite column): it is passed whole into the predicate and handed back as
-- admin_people_journey_rows(). A future DROP TYPE admin_people_journey_row must first drop this table.
CREATE TABLE public.admin_people_cache (
  person_key   text PRIMARY KEY,
  r            public.admin_people_journey_row NOT NULL,
  via          text NOT NULL,
  via_label    text,
  via_at       timestamptz,
  upload_ids   uuid[] NOT NULL DEFAULT '{}'::uuid[],
  card_id      uuid,
  card_value   text NOT NULL,
  card_label   text NOT NULL,
  email_status text NOT NULL CHECK (email_status IN ('ok', 'no_email', 'internal', 'unsubscribed', 'do_not_contact',
                                                     'warm_intro_only', 'bounced', 'no_consent'))
);
COMMENT ON TABLE public.admin_people_cache IS
  '#4847: the People rows, refreshed by pg_cron issue_4847_people_cache (admin_people_cache_tick). Derived; never edited by hand.';
ALTER TABLE public.admin_people_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_people_cache FROM PUBLIC, anon, authenticated;

CREATE TABLE public.admin_people_cache_state (
  id           smallint PRIMARY KEY CHECK (id = 1),
  refreshed_at timestamptz,
  refresh_ms   integer,
  row_count    integer,
  changed_rows integer,
  fingerprint  bigint,
  requested_at timestamptz,
  requested_by text
);
INSERT INTO public.admin_people_cache_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.admin_people_cache_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_people_cache_state FROM PUBLIC, anon, authenticated;

-- Write counters of the tables that decide who is in People and what they show (activity tables excluded: the
-- ten-minute refresh covers them). Cheap: one read of pg_stat_all_tables.
CREATE OR REPLACE FUNCTION public.admin_people_cache_fingerprint()
RETURNS bigint
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(sum(s.n_tup_ins + s.n_tup_upd + s.n_tup_del), 0)::bigint
    FROM pg_catalog.pg_stat_all_tables s
   WHERE (s.schemaname = 'auth' AND s.relname = 'users')
      OR (s.schemaname = 'public' AND s.relname IN (
            'profiles', 'creator_accounts', 'brand_team_members', 'brands', 'admin_internal_accounts',
            'orders', 'tickets', 'events', 'person_journey',
            'brand_people', 'brand_person_contact_methods', 'brand_person_contact_method_sources',
            'brand_person_source_links', 'brand_person_channel_suppressions',
            'leads', 'lead_events', 'admin_audience_lists', 'admin_audience_list_members',
            'crm_records', 'crm_record_identifiers',
            'channel_suppressions', 'marketing_unsubscribes', 'consent_records', 'marketing_email_events',
            'stripe_connect_accounts', 'brand_paystack_recipients'))
$$;
REVOKE ALL ON FUNCTION public.admin_people_cache_fingerprint() FROM PUBLIC, anon, authenticated;

-- Rebuild the cache from the live rows. One refresh at a time (an advisory lock; a second caller skips). Only rows
-- that changed are written; people who left are removed.
CREATE OR REPLACE FUNCTION public.admin_people_cache_refresh()
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
DECLARE
  v_t0 timestamptz := clock_timestamp();
  v_fp bigint;
  v_n integer;
  v_changed integer;
  v_gone integer;
  v_ms integer;
BEGIN
  IF NOT (COALESCE(auth.role(), '') = 'service_role' OR current_user IN ('postgres', 'supabase_admin')) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF NOT pg_try_advisory_xact_lock(4847, 20291221) THEN
    RETURN jsonb_build_object('refreshed', false, 'reason', 'busy');
  END IF;
  v_fp := public.admin_people_cache_fingerprint();

  IF to_regclass('pg_temp.tmp_4847_people') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4847_people; END IF;
  CREATE TEMP TABLE tmp_4847_people ON COMMIT DROP AS
    SELECT (f.r).person_key AS person_key, f.* FROM public.admin_people_full_live() f;
  SELECT count(*) INTO v_n FROM tmp_4847_people;

  DELETE FROM public.admin_people_cache c
   WHERE NOT EXISTS (SELECT 1 FROM tmp_4847_people t WHERE t.person_key = c.person_key);
  GET DIAGNOSTICS v_gone = ROW_COUNT;

  INSERT INTO public.admin_people_cache AS c
         (person_key, r, via, via_label, via_at, upload_ids, card_id, card_value, card_label, email_status)
  SELECT t.person_key, t.r, t.via, t.via_label, t.via_at, t.upload_ids, t.card_id, t.card_value, t.card_label,
         t.email_status
    FROM tmp_4847_people t
  ON CONFLICT (person_key) DO UPDATE
     SET r = EXCLUDED.r, via = EXCLUDED.via, via_label = EXCLUDED.via_label, via_at = EXCLUDED.via_at,
         upload_ids = EXCLUDED.upload_ids, card_id = EXCLUDED.card_id, card_value = EXCLUDED.card_value,
         card_label = EXCLUDED.card_label, email_status = EXCLUDED.email_status
   WHERE (c.r, c.via, c.via_label, c.via_at, c.upload_ids, c.card_id, c.card_value, c.card_label, c.email_status)
         IS DISTINCT FROM
         (EXCLUDED.r, EXCLUDED.via, EXCLUDED.via_label, EXCLUDED.via_at, EXCLUDED.upload_ids, EXCLUDED.card_id,
          EXCLUDED.card_value, EXCLUDED.card_label, EXCLUDED.email_status);
  GET DIAGNOSTICS v_changed = ROW_COUNT;

  v_ms := (extract(epoch FROM clock_timestamp() - v_t0) * 1000)::integer;
  UPDATE public.admin_people_cache_state
     SET refreshed_at = v_t0, refresh_ms = v_ms, row_count = v_n, changed_rows = v_changed + v_gone,
         fingerprint = v_fp
   WHERE id = 1;
  DROP TABLE IF EXISTS pg_temp.tmp_4847_people;
  RETURN jsonb_build_object('refreshed', true, 'rows', v_n, 'changed', v_changed + v_gone, 'ms', v_ms);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_cache_refresh() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_people_cache_refresh() TO service_role;

-- The minutely job: refresh when people data changed, when an admin asked, or every ten minutes.
CREATE OR REPLACE FUNCTION public.admin_people_cache_tick()
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s public.admin_people_cache_state;
BEGIN
  IF NOT (COALESCE(auth.role(), '') = 'service_role' OR current_user IN ('postgres', 'supabase_admin')) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM public.admin_people_cache_state WHERE id = 1;
  IF s.refreshed_at IS NULL
     OR s.refreshed_at < now() - interval '10 minutes'
     OR (s.requested_at IS NOT NULL AND s.requested_at > s.refreshed_at)
     OR public.admin_people_cache_fingerprint() IS DISTINCT FROM s.fingerprint THEN
    RETURN public.admin_people_cache_refresh();
  END IF;
  RETURN jsonb_build_object('refreshed', false, 'reason', 'unchanged');
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_cache_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_people_cache_tick() TO service_role;

-- Which account ids and emails make up the people these keys name. A key is 'u:<account id>', 'e:<email>' or a bare
-- email. Accounts bring their profile and sign-in emails; emails bring the accounts that hold them (profile, sign-in,
-- an order's buyer, a ticket's holder). The scoped live rows (admin_people_full_live(users, emails)) for this scope
-- are whole for every person whose key is in it: 'u:'||users and 'e:'||emails.
CREATE FUNCTION public.admin_people_scope(p_keys text[], OUT users uuid[], OUT emails text[])
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
  WITH k AS (
    SELECT DISTINCT btrim(x) AS k FROM unnest(COALESCE(p_keys, '{}'::text[])) x WHERE NULLIF(btrim(x), '') IS NOT NULL
  ),
  u0 AS (
    SELECT substr(k.k, 3)::uuid AS id FROM k
     WHERE k.k ~* '^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  e0 AS (
    SELECT DISTINCT lower(CASE WHEN k.k ~* '^e:' THEN substr(k.k, 3) ELSE k.k END) AS em FROM k
     WHERE k.k !~* '^u:' AND k.k !~* '^p:'
  ),
  u1 AS (
    SELECT u0.id FROM u0
    UNION SELECT p.id FROM public.profiles p WHERE lower(btrim(p.email)) IN (SELECT em FROM e0)
    UNION SELECT u.id FROM auth.users u
           WHERE lower(btrim(u.email)) IN (SELECT em FROM e0) AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id)
    UNION SELECT o.buyer_user_id FROM public.orders o
           WHERE o.buyer_user_id IS NOT NULL AND lower(btrim(o.buyer_email)) IN (SELECT em FROM e0)
    UNION SELECT t.holder_user_id FROM public.tickets t
           WHERE t.holder_user_id IS NOT NULL
             AND lower(btrim(COALESCE(NULLIF(btrim(t.holder_email), ''), t.attendee_email))) IN (SELECT em FROM e0)
  ),
  e1 AS (
    SELECT e0.em FROM e0
    UNION SELECT lower(btrim(p.email)) FROM public.profiles p
           WHERE p.id IN (SELECT id FROM u1) AND NULLIF(btrim(p.email), '') IS NOT NULL
    UNION SELECT lower(btrim(u.email)) FROM auth.users u
           WHERE u.id IN (SELECT id FROM u1) AND NULLIF(btrim(u.email), '') IS NOT NULL
  )
  SELECT COALESCE((SELECT array_agg(id) FROM u1 WHERE id IS NOT NULL), '{}'::uuid[]),
         COALESCE((SELECT array_agg(em) FROM e1 WHERE em IS NOT NULL), '{}'::text[])
$$;
REVOKE ALL ON FUNCTION public.admin_people_scope(text[]) FROM PUBLIC, anon, authenticated;

-- The targeted refresh: rebuild only the cache rows of the people these keys (or emails) name, from the live rows
-- worked out for them alone (admin_people_full_live with their scope), so a request never rebuilds everyone
-- (I-4847-REQUEST-REFRESH-TARGETED). People who left the scope's keys are removed; people outside it are untouched.
-- While the minutely full refresh runs (it holds the lock), nothing is written: the request is recorded and the
-- next minute's job refreshes everyone. Up to 2,500 keys a call.
CREATE FUNCTION public.admin_people_cache_refresh_keys(p_keys text[])
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
DECLARE
  v_t0 timestamptz := clock_timestamp();
  v_users uuid[];
  v_emails text[];
  v_n integer;
  v_changed integer;
  v_gone integer;
BEGIN
  -- current_user is this function's owner (SECURITY DEFINER), so the database-side callers (pg_cron, a migration)
  -- are told apart by session_user and the absence of a request.
  IF NOT (public.is_admin_user() OR COALESCE(auth.role(), '') = 'service_role'
          OR (COALESCE(auth.role(), '') = '' AND COALESCE(current_setting('request.jwt.claims', true), '') = ''
              AND session_user IN ('postgres', 'supabase_admin'))) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF cardinality(p_keys) > 2500 THEN RAISE EXCEPTION 'too_many_keys' USING ERRCODE = '22023'; END IF;
  IF COALESCE(cardinality(p_keys), 0) = 0 THEN
    RETURN jsonb_build_object('refreshed', true, 'rows', 0, 'changed', 0, 'ms', 0);
  END IF;
  -- Shared with other targeted refreshes; the full refresh takes it alone.
  IF NOT pg_try_advisory_xact_lock_shared(4847, 20291221) THEN
    UPDATE public.admin_people_cache_state SET requested_at = now(), requested_by = public.admin_team_caller_email()
     WHERE id = 1;
    RETURN jsonb_build_object('refreshed', false, 'reason', 'busy');
  END IF;
  SELECT sc.users, sc.emails INTO v_users, v_emails FROM public.admin_people_scope(p_keys) sc;

  IF to_regclass('pg_temp.tmp_4847_keys') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4847_keys; END IF;
  CREATE TEMP TABLE tmp_4847_keys ON COMMIT DROP AS
    SELECT 'u:' || u::text AS person_key FROM unnest(v_users) u
    UNION SELECT 'e:' || e FROM unnest(v_emails) e;
  IF to_regclass('pg_temp.tmp_4847_some') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4847_some; END IF;
  CREATE TEMP TABLE tmp_4847_some ON COMMIT DROP AS
    SELECT (f.r).person_key AS person_key, f.*
      FROM public.admin_people_full_live(v_users, v_emails) f
     WHERE (f.r).person_key IN (SELECT k.person_key FROM tmp_4847_keys k);
  SELECT count(*) INTO v_n FROM tmp_4847_some;

  DELETE FROM public.admin_people_cache c
   WHERE c.person_key IN (SELECT k.person_key FROM tmp_4847_keys k)
     AND NOT EXISTS (SELECT 1 FROM tmp_4847_some t WHERE t.person_key = c.person_key);
  GET DIAGNOSTICS v_gone = ROW_COUNT;

  INSERT INTO public.admin_people_cache AS c
         (person_key, r, via, via_label, via_at, upload_ids, card_id, card_value, card_label, email_status)
  SELECT t.person_key, t.r, t.via, t.via_label, t.via_at, t.upload_ids, t.card_id, t.card_value, t.card_label,
         t.email_status
    FROM tmp_4847_some t
  ON CONFLICT (person_key) DO UPDATE
     SET r = EXCLUDED.r, via = EXCLUDED.via, via_label = EXCLUDED.via_label, via_at = EXCLUDED.via_at,
         upload_ids = EXCLUDED.upload_ids, card_id = EXCLUDED.card_id, card_value = EXCLUDED.card_value,
         card_label = EXCLUDED.card_label, email_status = EXCLUDED.email_status
   WHERE (c.r, c.via, c.via_label, c.via_at, c.upload_ids, c.card_id, c.card_value, c.card_label, c.email_status)
         IS DISTINCT FROM
         (EXCLUDED.r, EXCLUDED.via, EXCLUDED.via_label, EXCLUDED.via_at, EXCLUDED.upload_ids, EXCLUDED.card_id,
          EXCLUDED.card_value, EXCLUDED.card_label, EXCLUDED.email_status);
  GET DIAGNOSTICS v_changed = ROW_COUNT;

  DROP TABLE IF EXISTS pg_temp.tmp_4847_some;
  DROP TABLE IF EXISTS pg_temp.tmp_4847_keys;
  RETURN jsonb_build_object('refreshed', true, 'rows', v_n, 'changed', v_changed + v_gone,
                            'ms', (extract(epoch FROM clock_timestamp() - v_t0) * 1000)::integer);
END;
$$;
COMMENT ON FUNCTION public.admin_people_cache_refresh_keys(text[]) IS
  '#4847: rebuild only the People cache rows of these people (person keys or emails), so a request never rebuilds everyone. Admins and the service role.';
REVOKE ALL ON FUNCTION public.admin_people_cache_refresh_keys(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_people_cache_refresh_keys(text[]) TO authenticated, service_role;

-- "Refresh" on People: only asks. It records the request and the minutely job (admin_people_cache_tick) refreshes
-- everyone within a minute; People looks again until the rows are fresh. A request never rebuilds everyone.
CREATE OR REPLACE FUNCTION public.admin_people_cache_request()
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  UPDATE public.admin_people_cache_state
     SET requested_at = now(), requested_by = public.admin_team_caller_email()
   WHERE id = 1;
  RETURN jsonb_build_object('requested', true);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_cache_request() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_people_cache_request() TO authenticated;

-- #4959's list finish (20290312004959, which runs before this file and so could only look the refresh up by name):
-- refreshes the cache rows of the list's people only (I-4847-LIST-FINISH-REFRESHES), in batches of 2,500 keys.
-- The list send itself reads live rows (admin_audience_resolve below), so a send never depends on this.
CREATE OR REPLACE FUNCTION public.admin_audience_list_finish(p_list_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_actor text := public.admin_audience_admin_actor();
  v_t0 timestamptz := clock_timestamp();
  v_keys text[];
  v_batch text[];
  v_out jsonb;
  v_rows integer := 0;
  v_changed integer := 0;
  v_busy boolean := false;
  i integer := 1;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admin_audience_lists l WHERE l.id = p_list_id) THEN
    RAISE EXCEPTION 'list_not_found' USING ERRCODE = 'P0002';
  END IF;
  -- One key per member: its person key (an e: key also finds the account that email now has), else its email.
  SELECT COALESCE(array_agg(DISTINCT x.k), '{}'::text[]) INTO v_keys
    FROM public.admin_audience_lists l
    JOIN public.admin_audience_list_members m ON m.list_id = l.id AND m.revision = l.revision AND m.status = 'matched'
    CROSS JOIN LATERAL (SELECT COALESCE(NULLIF(btrim(m.person_key), ''), NULLIF(lower(btrim(m.matched_email)), '')) AS k) x
   WHERE l.id = p_list_id AND x.k IS NOT NULL;
  WHILE i <= cardinality(v_keys) LOOP
    v_batch := v_keys[i:i + 2499];
    v_out := public.admin_people_cache_refresh_keys(v_batch);
    v_rows := v_rows + COALESCE((v_out ->> 'rows')::integer, 0);
    v_changed := v_changed + COALESCE((v_out ->> 'changed')::integer, 0);
    v_busy := v_busy OR NOT COALESCE((v_out ->> 'refreshed')::boolean, false);
    i := i + 2500;
  END LOOP;
  RETURN jsonb_build_object('refreshed', NOT v_busy, 'rows', v_rows, 'changed', v_changed,
                            'ms', (extract(epoch FROM clock_timestamp() - v_t0) * 1000)::integer, 'by', v_actor);
END;
$fn$;
COMMENT ON FUNCTION public.admin_audience_list_finish(uuid) IS
  '#4959 / #4847: after a list''s people are added, refresh the People rows of the list''s people only (never everyone). Full admins only.';
REVOKE ALL ON FUNCTION public.admin_audience_list_finish(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_audience_list_finish(uuid) TO authenticated;

-- The People rows with their extras: the cache, or the live rows for a transaction that has written anything (it may
-- have just changed a person) and before the first refresh.
CREATE OR REPLACE FUNCTION public.admin_people_full()
RETURNS TABLE (r public.admin_people_journey_row, via text, via_label text, via_at timestamptz, upload_ids uuid[],
               card_id uuid, card_value text, card_label text, email_status text)
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  IF pg_catalog.pg_current_xact_id_if_assigned() IS NULL
     AND EXISTS (SELECT 1 FROM public.admin_people_cache_state s WHERE s.id = 1 AND s.refreshed_at IS NOT NULL) THEN
    RETURN QUERY
      SELECT c.r, c.via, c.via_label, c.via_at, c.upload_ids, c.card_id, c.card_value, c.card_label, c.email_status
        FROM public.admin_people_cache c;
  ELSE
    RETURN QUERY SELECT * FROM public.admin_people_full_live();
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_full() FROM PUBLIC, anon, authenticated;

-- The one owner of "the People rows" (People, Email audiences, the person panel): now the cache.
CREATE OR REPLACE FUNCTION public.admin_people_journey_rows()
RETURNS SETOF public.admin_people_journey_row
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY SELECT (f.r).* FROM public.admin_people_full() f;
END;
$$;
COMMENT ON FUNCTION public.admin_people_journey_rows() IS
  '#4847: every People row with its journey, from public.admin_people_cache (refreshed every minute); a transaction that wrote anything reads the live rows. Helper: read only through admin RPCs.';
REVOKE ALL ON FUNCTION public.admin_people_journey_rows() FROM PUBLIC, anon, authenticated;

--------------------------------------------------------------------------------
-- 4. One filter, multi-valued.
--------------------------------------------------------------------------------
-- Keys (any may be absent, '' or 'all'); [m] may be a string or an array of strings:
--   track            explorers | hosts | both | signing_up | no_account | no_account_buyers | no_account_contacts |
--                    internal   (absent: everyone except staff/test, unless who has 'internal')
--   who [m]          explorer (incl. both) | host (incl. both) | both | signing_up | lead | buyer | contact | internal
--   explorer_stage [m], host_next_step [m], stopped_step [m], source [m], activity_status [m], country [m], city [m]
--   via [m]          upload | form | flow | book_a_call | tool | beta | ticket | host_contact | invite | app
--   upload [m]       a list id
--   card [m]         '<pipeline>:<stage>' | none
--   emails_ok [m]    yes | no
--   payout_country, bank_connected (yes | no), joined_window (7d | 30d | 90d), joined_from / joined_to (YYYY-MM-DD),
--   brand_id (uuid), search
CREATE OR REPLACE FUNCTION public.admin_people_filter_check(p_filters jsonb)
RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text;
  v_value jsonb;
  v_val text;
  v_multi constant text[] := ARRAY['who', 'explorer_stage', 'host_next_step', 'stopped_step', 'source',
                                   'activity_status', 'country', 'city', 'via', 'upload', 'card', 'emails_ok'];
BEGIN
  IF p_filters IS NULL THEN RETURN '{}'::jsonb; END IF;
  IF jsonb_typeof(p_filters) <> 'object' THEN RAISE EXCEPTION 'invalid_filter:shape'; END IF;
  FOR v_key, v_value IN SELECT key, value FROM jsonb_each(p_filters) LOOP
    IF v_key NOT IN ('track', 'who', 'explorer_stage', 'host_next_step', 'stopped_step', 'source', 'activity_status',
                     'country', 'city', 'payout_country', 'bank_connected', 'joined_window', 'joined_from',
                     'joined_to', 'brand_id', 'emails_ok', 'search', 'via', 'upload', 'card') THEN
      RAISE EXCEPTION 'invalid_filter:%', v_key;
    END IF;
    IF jsonb_typeof(v_value) = 'array' THEN
      IF NOT (v_key = ANY (v_multi)) OR jsonb_array_length(v_value) > 60 THEN
        RAISE EXCEPTION 'invalid_filter:%', v_key;
      END IF;
    ELSIF jsonb_typeof(v_value) NOT IN ('string', 'null', 'number') THEN
      RAISE EXCEPTION 'invalid_filter:%', v_key;
    END IF;
    FOR v_val IN
      SELECT CASE WHEN jsonb_typeof(e) = 'null' THEN NULL ELSE e #>> '{}' END
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_value) = 'array' THEN v_value ELSE jsonb_build_array(v_value) END) e
    LOOP
      IF v_val IS NULL OR btrim(v_val) IN ('', 'all') THEN CONTINUE; END IF;
      v_val := btrim(v_val);
      IF v_key = 'track' AND v_val NOT IN ('explorers', 'hosts', 'both', 'signing_up', 'no_account',
                                          'no_account_buyers', 'no_account_contacts', 'internal') THEN
        RAISE EXCEPTION 'invalid_filter:track';
      ELSIF v_key = 'who' AND v_val NOT IN ('explorer', 'host', 'both', 'signing_up', 'lead', 'buyer', 'contact', 'internal') THEN
        RAISE EXCEPTION 'invalid_filter:who';
      ELSIF v_key = 'explorer_stage' AND v_val NOT IN ('signing_up', 'onboarded', 'exploring', 'connected', 'going', 'regular') THEN
        RAISE EXCEPTION 'invalid_filter:explorer_stage';
      ELSIF v_key = 'host_next_step' AND v_val NOT IN ('team_member', 'create_brand', 'set_payout_country', 'draft_offering',
                                                      'publish', 'connect_bank', 'first_sale', 'repeat_sale', 'repeat_seller') THEN
        RAISE EXCEPTION 'invalid_filter:host_next_step';
      ELSIF v_key = 'stopped_step' AND v_val !~ '^([0-9]{1,4}|none)$' THEN
        RAISE EXCEPTION 'invalid_filter:stopped_step';
      ELSIF v_key = 'activity_status' AND v_val NOT IN ('active', 'cooling', 'dormant', 'never') THEN
        RAISE EXCEPTION 'invalid_filter:activity_status';
      ELSIF v_key IN ('bank_connected', 'emails_ok') AND v_val NOT IN ('yes', 'no') THEN
        RAISE EXCEPTION 'invalid_filter:%', v_key;
      ELSIF v_key = 'joined_window' AND v_val NOT IN ('7d', '30d', '90d') THEN
        RAISE EXCEPTION 'invalid_filter:joined_window';
      ELSIF v_key IN ('joined_from', 'joined_to') AND v_val !~ '^\d{4}-\d{2}-\d{2}$' THEN
        RAISE EXCEPTION 'invalid_filter:%', v_key;
      ELSIF v_key IN ('brand_id', 'upload') AND v_val !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'invalid_filter:%', v_key;
      ELSIF v_key = 'via' AND v_val NOT IN ('upload', 'form', 'flow', 'book_a_call', 'tool', 'beta', 'ticket',
                                           'host_contact', 'invite', 'app') THEN
        RAISE EXCEPTION 'invalid_filter:via';
      ELSIF v_key = 'card' AND v_val !~ '^(none|(hosts|creators|locals):[a-z][a-z0-9_]{1,39})$' THEN
        RAISE EXCEPTION 'invalid_filter:card';
      ELSIF v_key IN ('source', 'country', 'city', 'payout_country', 'search') AND length(v_val) > 200 THEN
        RAISE EXCEPTION 'invalid_filter:%', v_key;
      END IF;
    END LOOP;
  END LOOP;
  RETURN p_filters;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_filter_check(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_people_filter_check(jsonb) TO authenticated, service_role;

-- A filter value as a list: a string, or an array of strings; blanks and 'all' dropped; none = NULL.
CREATE OR REPLACE FUNCTION public.admin_people_fa(f jsonb, k text)
RETURNS text[]
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE jsonb_typeof(f -> k)
    WHEN 'array' THEN (SELECT array_agg(btrim(e) ORDER BY o)
                         FROM jsonb_array_elements_text(f -> k) WITH ORDINALITY t(e, o)
                        WHERE btrim(e) NOT IN ('', 'all'))
    WHEN 'string' THEN CASE WHEN btrim(f ->> k) IN ('', 'all') THEN NULL ELSE ARRAY[btrim(f ->> k)] END
    WHEN 'number' THEN ARRAY[f ->> k]
  END
$$;
REVOKE ALL ON FUNCTION public.admin_people_fa(jsonb, text) FROM PUBLIC, anon, authenticated;

-- A value the old scalar path read with admin_people_fv: a JSON array's text is read as the array.
CREATE OR REPLACE FUNCTION public.admin_people_tv(p text)
RETURNS text[]
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN p IS NULL THEN NULL
              WHEN left(p, 1) = '[' THEN public.admin_people_fa(jsonb_build_object('v', p::jsonb), 'v')
              ELSE ARRAY[p] END
$$;
REVOKE ALL ON FUNCTION public.admin_people_tv(text) FROM PUBLIC, anon, authenticated;

CREATE TYPE public.admin_people_fp AS (
  track text, who text[], stage text[], next text[], stopped text[], source text[], activity text[],
  country text[], city text[], payout text, bank text, jwin text, jfrom text, jto text, brand text,
  emails text, via text[], upload uuid[], card text[], search text
);
COMMENT ON TYPE public.admin_people_fp IS '#4847: a People filter read once into plain values (admin_people_fparse).';

CREATE OR REPLACE FUNCTION public.admin_people_fparse(f jsonb)
RETURNS public.admin_people_fp
LANGUAGE sql IMMUTABLE
AS $$
  SELECT ROW(
    public.admin_people_fv(f, 'track'),
    public.admin_people_fa(f, 'who'),
    public.admin_people_fa(f, 'explorer_stage'),
    public.admin_people_fa(f, 'host_next_step'),
    public.admin_people_fa(f, 'stopped_step'),
    public.admin_people_fa(f, 'source'),
    public.admin_people_fa(f, 'activity_status'),
    (SELECT array_agg(upper(c)) FROM unnest(public.admin_people_fa(f, 'country')) c),
    (SELECT array_agg(lower(c)) FROM unnest(public.admin_people_fa(f, 'city')) c),
    upper(public.admin_people_fv(f, 'payout_country')),
    public.admin_people_fv(f, 'bank_connected'),
    public.admin_people_fv(f, 'joined_window'),
    public.admin_people_fv(f, 'joined_from'),
    public.admin_people_fv(f, 'joined_to'),
    public.admin_people_fv(f, 'brand_id'),
    -- Both yes and no ticked narrows nothing.
    (SELECT CASE WHEN count(DISTINCT e) = 1 THEN min(e) END FROM unnest(public.admin_people_fa(f, 'emails_ok')) e),
    public.admin_people_fa(f, 'via'),
    (SELECT array_agg(u::uuid) FROM unnest(public.admin_people_fa(f, 'upload')) u),
    public.admin_people_fa(f, 'card'),
    public.admin_people_fv(f, 'search'))::public.admin_people_fp
$$;
REVOKE ALL ON FUNCTION public.admin_people_fparse(jsonb) FROM PUBLIC, anon, authenticated;

-- The one predicate, as the bit mask of the filters a row FAILS (0 = matches every filter). Bits: 1 track (and staff /
-- test left out unless the track is 'internal' or who has 'internal'), 2 explorer_stage, 4 host_next_step,
-- 8 stopped_step, 16 source, 32 activity_status, 64 country, 128 city, 256 payout_country, 512 bank_connected,
-- 1024 joined, 2048 brand_id, 4096 emails_ok, 8192 search (admin_people_search_mask), 16384 who, 32768 via,
-- 65536 upload, 131072 card. A plain SQL function with no SET clause, so it is inlined.
-- x_est is the row's email status (admin_people_full's email_status): "Can be emailed" (4096) reads it through
-- admin_people_can_email, so a filter on an uploaded list applies list rules (I-4959-UPLOAD-FILTER-LIST-RULES).
--
-- The one rule for "can this person be emailed" under a filter (#4959, Seth 21 Dec: an uploaded list reaches everyone
-- on it except the blocked). A row is emailable when its email status is ok, or when the filter names uploaded lists
-- (upload key) that the row is on and the only thing stopping it is the marketing agreement ('no_consent').
-- Unsubscribed, suppressed, Do not contact, Warm intro only, bounced, complained, staff/test and no email stay out.
-- People's "can receive", its "Can be emailed" filter and rows, Email's People-filter sends (admin_people_filter's
-- from_list) and play rules all read this one function.
CREATE FUNCTION public.admin_people_can_email(p_emails_ok boolean, p_est text, p_uploads uuid[], p_upload uuid[])
RETURNS boolean
LANGUAGE sql IMMUTABLE
AS $$
  SELECT COALESCE(p_emails_ok, false)
      OR (p_est = 'no_consent' AND p_upload IS NOT NULL AND COALESCE(p_uploads && p_upload, false))
$$;
REVOKE ALL ON FUNCTION public.admin_people_can_email(boolean, text, uuid[], uuid[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_people_mask(
  r public.admin_people_journey_row, x_via text, x_uploads uuid[], x_card text, p public.admin_people_fp,
  x_est text)
RETURNS integer
LANGUAGE sql STABLE
AS $$
  SELECT
    (CASE WHEN (CASE p.track
       WHEN 'internal'            THEN r.is_internal
       WHEN 'explorers'           THEN NOT r.is_internal AND r.app_status IN ('explorer', 'both')
       WHEN 'hosts'               THEN NOT r.is_internal AND r.app_status IN ('host', 'both')
       WHEN 'both'                THEN NOT r.is_internal AND r.app_status = 'both'
       WHEN 'signing_up'          THEN NOT r.is_internal AND r.app_status = 'incomplete'
       WHEN 'no_account'          THEN NOT r.is_internal AND r.user_id IS NULL
       WHEN 'no_account_buyers'   THEN NOT r.is_internal AND r.app_status = 'ticket_buyer_no_app'
       WHEN 'no_account_contacts' THEN NOT r.is_internal AND r.app_status = 'host_contact_no_app'
       ELSE NOT r.is_internal OR COALESCE('internal' = ANY (p.who), false)
     END) THEN 0 ELSE 1 END) |
    (CASE WHEN p.stage IS NULL OR r.explorer_stage = ANY (p.stage) THEN 0 ELSE 2 END) |
    (CASE WHEN p.next IS NULL OR r.host_next_step = ANY (p.next) THEN 0 ELSE 4 END) |
    (CASE WHEN p.stopped IS NULL
           OR ('none' = ANY (p.stopped) AND r.explorer_stage = 'signing_up' AND r.explorer_stopped_step IS NULL)
           OR r.explorer_stopped_step::text = ANY (p.stopped) THEN 0 ELSE 8 END) |
    (CASE WHEN p.source IS NULL OR r.source = ANY (p.source) THEN 0 ELSE 16 END) |
    (CASE WHEN p.activity IS NULL OR r.activity_status = ANY (p.activity) THEN 0 ELSE 32 END) |
    (CASE WHEN p.country IS NULL OR upper(btrim(r.country)) = ANY (p.country) THEN 0 ELSE 64 END) |
    (CASE WHEN p.city IS NULL OR lower(btrim(r.city)) = ANY (p.city) THEN 0 ELSE 128 END) |
    (CASE WHEN p.payout IS NULL OR p.payout = ANY (r.payout_countries) THEN 0 ELSE 256 END) |
    (CASE WHEN p.bank IS NULL
           OR (p.bank = 'yes' AND r.bank_connected)
           OR (p.bank = 'no' AND r.app_status IN ('host', 'both') AND NOT r.bank_connected) THEN 0 ELSE 512 END) |
    (CASE WHEN ((p.jwin IS NULL
            OR r.joined_at >= now() - (CASE p.jwin WHEN '7d' THEN 7 WHEN '30d' THEN 30 ELSE 90 END) * interval '1 day')
           AND (p.jfrom IS NULL OR r.joined_at >= (p.jfrom)::date)
           AND (p.jto IS NULL OR r.joined_at < (p.jto)::date + 1)) THEN 0 ELSE 1024 END) |
    (CASE WHEN p.brand IS NULL
           OR (p.brand)::uuid = ANY (r.host_brand_ids)
           OR (p.brand)::uuid = ANY (r.brand_ids) THEN 0 ELSE 2048 END) |
    (CASE WHEN p.emails IS NULL
           OR (p.emails = 'yes') = public.admin_people_can_email(r.emails_ok, x_est, x_uploads, p.upload)
          THEN 0 ELSE 4096 END) |
    (CASE WHEN p.who IS NULL
           OR (r.is_internal AND 'internal' = ANY (p.who))
           OR (NOT r.is_internal AND (
                 ('explorer' = ANY (p.who) AND r.app_status IN ('explorer', 'both'))
              OR ('host' = ANY (p.who) AND r.app_status IN ('host', 'both'))
              OR ('both' = ANY (p.who) AND r.app_status = 'both')
              OR ('signing_up' = ANY (p.who) AND r.app_status = 'incomplete')
              OR ('lead' = ANY (p.who) AND r.app_status = 'lead_no_app')
              OR ('buyer' = ANY (p.who) AND r.app_status = 'ticket_buyer_no_app')
              OR ('contact' = ANY (p.who) AND r.app_status = 'host_contact_no_app'))) THEN 0 ELSE 16384 END) |
    (CASE WHEN p.via IS NULL OR x_via = ANY (p.via) THEN 0 ELSE 32768 END) |
    (CASE WHEN p.upload IS NULL OR x_uploads && p.upload THEN 0 ELSE 65536 END) |
    (CASE WHEN p.card IS NULL OR x_card = ANY (p.card) THEN 0 ELSE 131072 END)
$$;
REVOKE ALL ON FUNCTION public.admin_people_mask(public.admin_people_journey_row, text, uuid[], text, public.admin_people_fp, text) FROM PUBLIC, anon, authenticated;

-- Search (bit 8192): name, email, phone, username, city, how they came in, or a brand they own or were added by.
CREATE OR REPLACE FUNCTION public.admin_people_search_mask(r public.admin_people_journey_row, x_via_label text, p_search text)
RETURNS integer
LANGUAGE sql STABLE
AS $$
  SELECT CASE WHEN p_search IS NULL
         OR r.name ILIKE '%' || p_search || '%'
         OR r.email ILIKE '%' || p_search || '%'
         OR r.phone_e164 ILIKE '%' || p_search || '%'
         OR r.username ILIKE '%' || p_search || '%'
         OR r.city ILIKE '%' || p_search || '%'
         OR x_via_label ILIKE '%' || p_search || '%'
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(r.host_brands, '[]'::jsonb) || COALESCE(r.brands, '[]'::jsonb)) b
                     WHERE b ->> 'name' ILIKE '%' || p_search || '%')
       THEN 0 ELSE 8192 END
$$;
REVOKE ALL ON FUNCTION public.admin_people_search_mask(public.admin_people_journey_row, text, text) FROM PUBLIC, anon, authenticated;

-- The filter object form, for callers holding one journey row (Email audiences): the row's via, lists and card come
-- from the cache.
CREATE OR REPLACE FUNCTION public.admin_people_row_fails(r public.admin_people_journey_row, f jsonb)
RETURNS integer
LANGUAGE sql STABLE
AS $$
  SELECT public.admin_people_mask(r, x.via, x.upload_ids, x.card_value, pp.p, x.email_status)
         | public.admin_people_search_mask(r, x.via_label, (pp.p).search)
    FROM (SELECT public.admin_people_fparse(f) AS p) pp
    LEFT JOIN LATERAL (SELECT c.via, c.via_label, c.upload_ids, c.card_value, c.email_status
                         FROM public.admin_people_cache c WHERE c.person_key = r.person_key) x ON true
$$;
REVOKE ALL ON FUNCTION public.admin_people_row_fails(public.admin_people_journey_row, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_people_row_matches(r public.admin_people_journey_row, f jsonb, p_skip text DEFAULT NULL)
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT (public.admin_people_row_fails(r, f) & ~(CASE p_skip
            WHEN 'explorer_stage' THEN 2 WHEN 'host_next_step' THEN 4 WHEN 'stopped_step' THEN 8
            WHEN 'source' THEN 16 WHEN 'activity_status' THEN 32 WHEN 'country' THEN 64 WHEN 'city' THEN 128
            WHEN 'payout_country' THEN 256 WHEN 'bank_connected' THEN 512 WHEN 'joined' THEN 1024
            WHEN 'brand_id' THEN 2048 WHEN 'emails_ok' THEN 4096 WHEN 'who' THEN 16384 WHEN 'via' THEN 32768
            WHEN 'upload' THEN 65536 WHEN 'card' THEN 131072 ELSE 0 END)) = 0
$$;
REVOKE ALL ON FUNCTION public.admin_people_row_matches(public.admin_people_journey_row, jsonb, text) FROM PUBLIC, anon, authenticated;

-- The scalar form #4959's play counts call (admin_audience_match_counts): same name and arguments; a value that is a
-- JSON array (a multi-value chip saved as a play) is read as the list.
CREATE OR REPLACE FUNCTION public.admin_people_row_fails_p(
  r public.admin_people_journey_row,
  p_track text, p_stage text, p_next text, p_stopped text, p_source text, p_activity text, p_country text,
  p_city text, p_payout text, p_bank text, p_jwin text, p_jfrom text, p_jto text, p_brand text, p_emails text)
RETURNS integer
LANGUAGE sql STABLE
AS $$
  SELECT public.admin_people_mask(r, NULL, NULL, NULL, ROW(
    p_track, NULL,
    public.admin_people_tv(p_stage), public.admin_people_tv(p_next), public.admin_people_tv(p_stopped),
    public.admin_people_tv(p_source), public.admin_people_tv(p_activity),
    (SELECT array_agg(upper(c)) FROM unnest(public.admin_people_tv(p_country)) c),
    (SELECT array_agg(lower(c)) FROM unnest(public.admin_people_tv(p_city)) c),
    upper(p_payout), p_bank, p_jwin, p_jfrom, p_jto, p_brand,
    (SELECT CASE WHEN count(DISTINCT e) = 1 THEN min(e) END FROM unnest(public.admin_people_tv(p_emails)) e),
    NULL, NULL, NULL, NULL)::public.admin_people_fp, NULL)
$$;
REVOKE ALL ON FUNCTION public.admin_people_row_fails_p(public.admin_people_journey_row, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;

-- The five audience-only keys (the 20290302004959 body, unchanged). Every People key, who / via / upload / card
-- included, is tested by admin_people_mask through admin_audience_rule_fails below.
CREATE OR REPLACE FUNCTION public.admin_audience_row_extra_fails(r public.admin_people_journey_row, f jsonb,
                                                      p_upcoming_users uuid[], p_upcoming_emails text[])
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT
    (CASE public.admin_people_fv(f, 'signed_up')
       WHEN 'yes' THEN NOT (r.user_id IS NOT NULL AND COALESCE(r.app_status IN ('explorer', 'host', 'both'), false))
       WHEN 'no'  THEN (r.user_id IS NOT NULL AND COALESCE(r.app_status IN ('explorer', 'host', 'both'), false))
       ELSE false END)
    OR (CASE WHEN public.admin_people_fv(f, 'stopped_at') IS NULL THEN false
             WHEN public.admin_people_fv(f, 'stopped_at') = 'none'
               THEN NOT (r.explorer_stage IS NOT DISTINCT FROM 'signing_up' AND r.explorer_stopped_step_key IS NULL)
             ELSE NOT (r.explorer_stage IS NOT DISTINCT FROM 'signing_up'
                       AND r.explorer_stopped_step_key IS NOT DISTINCT FROM public.admin_people_fv(f, 'stopped_at')) END)
    OR (CASE public.admin_people_fv(f, 'upcoming_ticket')
       WHEN 'yes' THEN NOT ((r.user_id IS NOT NULL AND r.user_id = ANY (p_upcoming_users))
                            OR (r.email IS NOT NULL AND lower(btrim(r.email)) = ANY (p_upcoming_emails)))
       WHEN 'no'  THEN ((r.user_id IS NOT NULL AND r.user_id = ANY (p_upcoming_users))
                        OR (r.email IS NOT NULL AND lower(btrim(r.email)) = ANY (p_upcoming_emails)))
       ELSE false END)
    OR (CASE WHEN public.admin_people_fv(f, 'language') IS NULL THEN false
             ELSE lower(btrim(COALESCE(r.preferred_language, ''))) IS DISTINCT FROM public.admin_people_fv(f, 'language') END)
    OR (CASE public.admin_people_fv(f, 'beta')
       WHEN 'yes' THEN NOT COALESCE(r.is_beta_tester, false)
       WHEN 'no'  THEN COALESCE(r.is_beta_tester, false)
       ELSE false END)
$$;
REVOKE ALL ON FUNCTION public.admin_audience_row_extra_fails(public.admin_people_journey_row, jsonb, uuid[], text[])
  FROM PUBLIC, anon, authenticated;

-- The one Email rule (I-4847-EMAIL-ONE-RULE): does a People row fail one audience rule? The People keys go through
-- admin_people_mask, the predicate People counts with, read once per rule (p = admin_people_fparse(f)), so "Who" is
-- seen whole: a rule whose only Who is 'internal' keeps staff and test exactly as People does. p_keep masks the
-- track bit (~1) for a list-based audience whose rule has no track. Plain SQL with no SET clause, so it is inlined.
CREATE FUNCTION public.admin_audience_rule_fails(
  r public.admin_people_journey_row, x_via text, x_via_label text, x_uploads uuid[], x_card text, x_est text,
  p public.admin_people_fp, f jsonb, p_keep integer, p_upcoming_users uuid[], p_upcoming_emails text[])
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT (((public.admin_people_mask(r, x_via, x_uploads, x_card, p, x_est)
            | public.admin_people_search_mask(r, x_via_label, p.search)) & p_keep) <> 0)
         OR public.admin_audience_row_extra_fails(r, f, p_upcoming_users, p_upcoming_emails)
$$;
REVOKE ALL ON FUNCTION public.admin_audience_rule_fails(public.admin_people_journey_row, text, text, uuid[], text, text,
  public.admin_people_fp, jsonb, integer, uuid[], text[]) FROM PUBLIC, anon, authenticated;

-- Email's play counts: the 20290302004959 body, now reading the People rows with their via / lists / card (the cache,
-- as People reads) and testing each rule with admin_audience_rule_fails, so every view counts the same in Email's
-- picker as in People.
CREATE OR REPLACE FUNCTION public.admin_audience_match_counts(p_defs jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
DECLARE
  v_defs jsonb := '{}'::jsonb;
  v_key text;
  v_val jsonb;
  v_def jsonb;
  v_has_lists boolean;
  v_users uuid[] := '{}'::uuid[];
  v_emails text[] := '{}'::text[];
  v_n bigint;
  v_g bigint;
  v_rule jsonb;
  v_goal jsonb;
  v_p public.admin_people_fp;
  v_mask integer;
  v_out jsonb := '{}'::jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  IF p_defs IS NULL OR jsonb_typeof(p_defs) <> 'object' THEN RAISE EXCEPTION 'audience_definition_invalid:shape'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_defs)) > 80 THEN RAISE EXCEPTION 'audience_definition_invalid:too_many'; END IF;
  FOR v_key, v_val IN SELECT key, value FROM jsonb_each(p_defs) LOOP
    v_defs := v_defs || jsonb_build_object(v_key, public.admin_audience_expanded_check(v_val));
  END LOOP;
  IF v_defs = '{}'::jsonb THEN RETURN v_out; END IF;
  IF public.admin_audience_uses_upcoming(v_defs) THEN
    SELECT u.users, u.emails INTO v_users, v_emails FROM public.admin_audience_upcoming() u;
  END IF;

  IF to_regclass('pg_temp.tmp_4959_people') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4959_people; END IF;
  CREATE TEMP TABLE tmp_4959_people ON COMMIT DROP AS
    SELECT f.r, (f.r).person_key AS pk, lower(btrim((f.r).email)) AS em,
           f.via, f.via_label, f.upload_ids, f.card_value, f.email_status AS est
      FROM public.admin_people_full() f;
  CREATE INDEX ON tmp_4959_people (pk);
  CREATE INDEX ON tmp_4959_people (em);
  ANALYZE tmp_4959_people;

  IF to_regclass('pg_temp.tmp_4959_cand') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4959_cand; END IF;
  CREATE TEMP TABLE tmp_4959_cand (pk text PRIMARY KEY) ON COMMIT DROP;

  FOR v_key, v_def IN SELECT key, value FROM jsonb_each(v_defs) LOOP
    v_has_lists := jsonb_array_length(v_def -> 'lists') > 0;
    TRUNCATE tmp_4959_cand;
    WITH mem AS (
      SELECT DISTINCT l.kind, m.person_key AS mk, lower(btrim(m.matched_email)) AS me
        FROM (SELECT 'inc'::text AS kind, x.id, x.revision FROM jsonb_to_recordset(v_def -> 'lists') x(id uuid, revision integer)
              UNION ALL
              SELECT 'exc', x.id, x.revision FROM jsonb_to_recordset(v_def -> 'exclude_lists') x(id uuid, revision integer)) l
        JOIN public.admin_audience_list_members m ON m.list_id = l.id AND m.revision = l.revision AND m.status = 'matched'
    ),
    keys AS (
      SELECT mm.kind, mm.mk AS pk FROM mem mm WHERE EXISTS (SELECT 1 FROM tmp_4959_people t WHERE t.pk = mm.mk)
      UNION
      SELECT mm.kind, t.pk FROM mem mm JOIN tmp_4959_people t ON t.em = mm.me
       WHERE mm.me IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tmp_4959_people t2 WHERE t2.pk = mm.mk)
    )
    INSERT INTO tmp_4959_cand (pk)
    SELECT t.pk FROM tmp_4959_people t
     WHERE (NOT v_has_lists OR EXISTS (SELECT 1 FROM keys k WHERE k.kind = 'inc' AND k.pk = t.pk))
       AND NOT EXISTS (SELECT 1 FROM keys k WHERE k.kind = 'exc' AND k.pk = t.pk)
    ON CONFLICT (pk) DO NOTHING;
    FOR v_rule IN SELECT value FROM jsonb_array_elements(v_def -> 'rules') LOOP
      v_p := public.admin_people_fparse(v_rule);
      v_mask := CASE WHEN v_has_lists AND public.admin_people_fv(v_rule, 'track') IS NULL THEN ~1 ELSE ~0 END;
      DELETE FROM tmp_4959_cand c
       USING tmp_4959_people t
       WHERE t.pk = c.pk
         AND public.admin_audience_rule_fails(t.r, t.via, t.via_label, t.upload_ids, t.card_value, t.est, v_p, v_rule, v_mask,
                                              v_users, v_emails);
    END LOOP;
    SELECT count(*) INTO v_n FROM tmp_4959_cand;
    v_g := 0;
    v_goal := v_def -> 'goal';
    IF v_n > 0 AND NOT public.admin_audience_filter_is_empty(v_goal) THEN
      v_p := public.admin_people_fparse(v_goal);
      v_mask := CASE WHEN public.admin_people_fv(v_goal, 'track') IS NULL THEN ~1 ELSE ~0 END;
      SELECT count(*) INTO v_g
        FROM tmp_4959_cand c JOIN tmp_4959_people t ON t.pk = c.pk
       WHERE NOT public.admin_audience_rule_fails(t.r, t.via, t.via_label, t.upload_ids, t.card_value, t.est, v_p, v_goal, v_mask,
                                                  v_users, v_emails);
    END IF;
    v_out := v_out || jsonb_build_object(v_key, jsonb_build_object('matched', v_n, 'goal_reached', v_g));
  END LOOP;
  IF to_regclass('pg_temp.tmp_4959_cand') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4959_cand; END IF;
  IF to_regclass('pg_temp.tmp_4959_people') IS NOT NULL THEN DROP TABLE pg_temp.tmp_4959_people; END IF;
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_audience_match_counts(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_audience_match_counts(jsonb) TO service_role;

-- The send: who an expanded audience reaches. The 20290312004959 body, but it reads the LIVE People rows
-- (admin_people_full_live), never the cache, so a send can never miss people because the cache is stale
-- (I-4847-SEND-READS-LIVE). With p_emails (the goal check) only those people are worked out. Each rule is tested
-- with admin_audience_rule_fails, the same rule Email's counts use.
CREATE OR REPLACE FUNCTION public.admin_audience_resolve(p_def jsonb, p_emails text[] DEFAULT NULL)
RETURNS TABLE (
  person_key text, user_id uuid, email text, name text, first_name text, display_name text,
  username text, phone_e164 text, segment text, app_status text, is_internal boolean,
  has_explorer boolean, is_ticket_holder boolean, in_ticket_buyer_segment boolean,
  tickets_count integer, orders_count integer, spent jsonb, last_spent_cents bigint,
  last_currency text, first_purchase_at timestamptz, last_purchase_at timestamptz,
  last_event_city text, event_cities text[], country text, marketing_consent text,
  brand_ids uuid[], brands jsonb, created_at timestamptz, preferred_language text,
  has_completed_onboarding boolean, email_verified boolean, active boolean, is_beta_tester boolean,
  is_host_contact boolean, host_brand_ids uuid[], host_brands jsonb, host_city text,
  host_contact_added_at timestamptz, consent_basis text,
  joined_at timestamptz, person_kind text, explorer_stage text, explorer_stopped_step smallint,
  explorer_stopped_step_key text, host_checklist jsonb, host_next_step text,
  brand_setup_furthest_step smallint, brand_setup_furthest_step_key text, source text,
  source_confidence text, source_detail text, signup_surface text, sign_in_method text, city text,
  city_source text, country_source text, last_active_at timestamptz, activity_status text,
  rsvp_count integer, experience_count integer, ticket_count integer, saves_count integer,
  friends_count integer, brand_count integer, first_brand_at timestamptz, published_count integer,
  bank_connected boolean, payout_countries text[], first_sale_at timestamptz, emails_ok boolean,
  goal_reached boolean, from_list boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
#variable_conflict use_column
DECLARE
  v_def jsonb;
  v_has_lists boolean;
  v_users uuid[] := '{}'::uuid[];
  v_emails text[] := '{}'::text[];
  v_only text[];
  v_scope_users uuid[];
  v_scope_emails text[];
  v_goal jsonb;
  v_goal_p public.admin_people_fp;
  v_goal_mask integer;
  v_rule_upload boolean;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501'; END IF;
  v_def := public.admin_audience_expanded_check(p_def);
  v_has_lists := jsonb_array_length(v_def -> 'lists') > 0;
  -- A rule that names uploaded lists (upload key): every row it keeps is on one of them, so list rules apply
  -- (from_list), as on an included list (I-4959-UPLOAD-FILTER-LIST-RULES).
  SELECT COALESCE(bool_or(public.admin_people_fa(x.f, 'upload') IS NOT NULL), false) INTO v_rule_upload
    FROM jsonb_array_elements(COALESCE(v_def -> 'rules', '[]'::jsonb)) x(f);
  IF public.admin_audience_uses_upcoming(v_def) THEN
    SELECT u.users, u.emails INTO v_users, v_emails FROM public.admin_audience_upcoming() u;
  END IF;
  IF p_emails IS NOT NULL THEN
    IF cardinality(p_emails) > 1000 THEN RAISE EXCEPTION 'audience_definition_invalid:emails'; END IF;
    SELECT COALESCE(array_agg(DISTINCT lower(btrim(e))), '{}'::text[]) INTO v_only FROM unnest(p_emails) e;
    SELECT sc.users, sc.emails INTO v_scope_users, v_scope_emails FROM public.admin_people_scope(v_only) sc;
  END IF;
  v_goal := v_def -> 'goal';
  IF NOT public.admin_audience_filter_is_empty(v_goal) THEN
    v_goal_p := public.admin_people_fparse(v_goal);
    v_goal_mask := CASE WHEN public.admin_people_fv(v_goal, 'track') IS NULL THEN ~1 ELSE ~0 END;
  ELSE
    v_goal := NULL;
  END IF;
  RETURN QUERY
  WITH j AS MATERIALIZED (
    SELECT f.r, (f.r).person_key AS pk, lower(btrim((f.r).email)) AS em,
           f.via, f.via_label, f.upload_ids, f.card_value, f.email_status AS est
      FROM public.admin_people_full_live(v_scope_users, v_scope_emails) f
  ),
  ru AS MATERIALIZED (
    SELECT x.f, public.admin_people_fparse(x.f) AS p,
           CASE WHEN v_has_lists AND public.admin_people_fv(x.f, 'track') IS NULL THEN ~1 ELSE ~0 END AS keep
      FROM jsonb_array_elements(COALESCE(v_def -> 'rules', '[]'::jsonb)) x(f)
  ),
  inc AS (
    SELECT DISTINCT m.person_key AS mk, lower(btrim(m.matched_email)) AS me
      FROM jsonb_to_recordset(v_def -> 'lists') l(id uuid, revision integer)
      JOIN public.admin_audience_list_members m ON m.list_id = l.id AND m.revision = l.revision AND m.status = 'matched'
  ),
  inc_keys AS (
    SELECT i.mk AS pk FROM inc i WHERE EXISTS (SELECT 1 FROM j WHERE j.pk = i.mk)
    UNION
    SELECT j.pk FROM inc i JOIN j ON j.em = i.me
     WHERE i.me IS NOT NULL AND NOT EXISTS (SELECT 1 FROM j j2 WHERE j2.pk = i.mk)
  ),
  exc AS (
    SELECT DISTINCT m.person_key AS mk, lower(btrim(m.matched_email)) AS me
      FROM jsonb_to_recordset(v_def -> 'exclude_lists') l(id uuid, revision integer)
      JOIN public.admin_audience_list_members m ON m.list_id = l.id AND m.revision = l.revision AND m.status = 'matched'
  ),
  exc_keys AS (
    SELECT e.mk AS pk FROM exc e WHERE EXISTS (SELECT 1 FROM j WHERE j.pk = e.mk)
    UNION
    SELECT j.pk FROM exc e JOIN j ON j.em = e.me
     WHERE e.me IS NOT NULL AND NOT EXISTS (SELECT 1 FROM j j2 WHERE j2.pk = e.mk)
  ),
  picked AS (
    SELECT DISTINCT ON (j.pk) j.*
      FROM j
     WHERE (NOT v_has_lists OR EXISTS (SELECT 1 FROM inc_keys k WHERE k.pk = j.pk))
       AND NOT EXISTS (SELECT 1 FROM exc_keys k WHERE k.pk = j.pk)
       AND (v_only IS NULL OR j.em = ANY (v_only))
       AND NOT EXISTS (SELECT 1 FROM ru
                        WHERE public.admin_audience_rule_fails(j.r, j.via, j.via_label, j.upload_ids, j.card_value, j.est,
                                                               ru.p, ru.f, ru.keep, v_users, v_emails))
     ORDER BY j.pk
  )
  SELECT (p.r).*,
         (v_goal IS NOT NULL
          AND NOT public.admin_audience_rule_fails(p.r, p.via, p.via_label, p.upload_ids, p.card_value, p.est,
                                                   v_goal_p, v_goal, v_goal_mask, v_users, v_emails)),
         v_has_lists OR v_rule_upload
    FROM picked p
   ORDER BY p.pk;
END;
$$;
COMMENT ON FUNCTION public.admin_audience_resolve(jsonb, text[]) IS
  '#4959 / #4847: the People rows an expanded audience definition reaches (lists, exclude lists, rules), worked out live (never the cache), flagged goal_reached and from_list (on an included list, or kept by a rule naming uploaded lists). Service role only.';
REVOKE ALL ON FUNCTION public.admin_audience_resolve(jsonb, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_audience_resolve(jsonb, text[]) TO service_role;

--------------------------------------------------------------------------------
-- 5. People reads: the list, counts and options from the same rows and predicate.
--------------------------------------------------------------------------------
-- from_list (#4959): the filter names uploaded lists (upload key) and the row is on one, so list rules apply to it:
-- admin-send-email skips the marketing-agreement check for it, exactly as for a list audience. A new column, so the
-- function is dropped first (callers select columns by name).
DROP FUNCTION IF EXISTS public.admin_people_filter(jsonb);
CREATE FUNCTION public.admin_people_filter(p_filters jsonb DEFAULT '{}'::jsonb)
RETURNS TABLE (
  person_key text, user_id uuid, email text, name text, first_name text, display_name text,
  username text, phone_e164 text, segment text, app_status text, is_internal boolean,
  has_explorer boolean, is_ticket_holder boolean, in_ticket_buyer_segment boolean,
  tickets_count integer, orders_count integer, spent jsonb, last_spent_cents bigint,
  last_currency text, first_purchase_at timestamptz, last_purchase_at timestamptz,
  last_event_city text, event_cities text[], country text, marketing_consent text,
  brand_ids uuid[], brands jsonb, created_at timestamptz, preferred_language text,
  has_completed_onboarding boolean, email_verified boolean, active boolean, is_beta_tester boolean,
  is_host_contact boolean, host_brand_ids uuid[], host_brands jsonb, host_city text,
  host_contact_added_at timestamptz, consent_basis text,
  joined_at timestamptz, person_kind text, explorer_stage text, explorer_stopped_step smallint,
  explorer_stopped_step_key text, host_checklist jsonb, host_next_step text,
  brand_setup_furthest_step smallint, brand_setup_furthest_step_key text, source text,
  source_confidence text, source_detail text, signup_surface text, sign_in_method text, city text,
  city_source text, country_source text, last_active_at timestamptz, activity_status text,
  rsvp_count integer, experience_count integer, ticket_count integer, saves_count integer,
  friends_count integer, brand_count integer, first_brand_at timestamptz, published_count integer,
  bank_connected boolean, payout_countries text[], first_sale_at timestamptz, emails_ok boolean,
  from_list boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_f jsonb;
  v_p public.admin_people_fp;
BEGIN
  IF NOT (public.is_admin_user() OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  v_f := public.admin_people_filter_check(COALESCE(p_filters, '{}'::jsonb));
  v_p := public.admin_people_fparse(v_f);
  RETURN QUERY
    SELECT (f.r).*, (v_p.upload IS NOT NULL AND COALESCE(f.upload_ids && v_p.upload, false))
      FROM public.admin_people_full() f
     WHERE (public.admin_people_mask(f.r, f.via, f.upload_ids, f.card_value, v_p, f.email_status)
            | public.admin_people_search_mask(f.r, f.via_label, v_p.search)) = 0;
END;
$$;
COMMENT ON FUNCTION public.admin_people_filter(jsonb) IS
  '#4226 / #4847 / #4959: the People rows a filter matches, from_list when the filter names an uploaded list the row is on (list rules apply). People and admin-send-email both read this, so their counts are equal.';
REVOKE ALL ON FUNCTION public.admin_people_filter(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_people_filter(jsonb) TO authenticated, service_role;

-- Many counts in one pass: {"name": filter, ...} -> {"name": count, ...}.
CREATE OR REPLACE FUNCTION public.admin_people_filter_counts(p_named jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_out jsonb := '{}'::jsonb;
  v_name text;
  v_f jsonb;
BEGIN
  IF NOT (public.is_admin_user() OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  IF p_named IS NULL OR jsonb_typeof(p_named) <> 'object' THEN RAISE EXCEPTION 'invalid_filter:shape'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_named)) > 50 THEN RAISE EXCEPTION 'invalid_filter:too_many'; END IF;
  FOR v_name, v_f IN SELECT key, value FROM jsonb_each(p_named) LOOP
    PERFORM public.admin_people_filter_check(v_f);
  END LOOP;

  WITH rows AS MATERIALIZED (SELECT * FROM public.admin_people_full()),
  fs AS MATERIALIZED (SELECT n.key, public.admin_people_fparse(n.value) AS p FROM jsonb_each(p_named) n),
  c AS (
    SELECT fs.key, count(*) AS n
      FROM rows x CROSS JOIN fs
     WHERE (public.admin_people_mask(x.r, x.via, x.upload_ids, x.card_value, fs.p, x.email_status)
            | public.admin_people_search_mask(x.r, x.via_label, (fs.p).search)) = 0
     GROUP BY fs.key
  )
  SELECT COALESCE(jsonb_object_agg(n.key, COALESCE(c.n, 0)), '{}'::jsonb)
    INTO v_out
    FROM jsonb_each(p_named) n LEFT JOIN c ON c.key = n.key;
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_filter_counts(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_people_filter_counts(jsonb) TO authenticated, service_role;

-- The People screen in one call.
--   p_sort: name | joined_at | last_active_at | via (default joined_at); p_dir: asc | desc (default desc);
--   p_page from 0; p_page_size 1..200 (default 50); p_with_rows false gives the counts only.
CREATE OR REPLACE FUNCTION public.admin_people_page(
  p_filters jsonb DEFAULT '{}'::jsonb, p_sort text DEFAULT 'joined_at', p_dir text DEFAULT 'desc',
  p_page integer DEFAULT 0, p_page_size integer DEFAULT 50, p_with_rows boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
DECLARE
  v_f jsonb;
  v_p public.admin_people_fp;
  v_size integer := LEAST(GREATEST(COALESCE(p_page_size, 50), 1), 200);
  v_page integer := LEAST(GREATEST(COALESCE(p_page, 0), 0), 100000);
  v_sort text := CASE WHEN p_sort IN ('name', 'joined_at', 'last_active_at', 'via') THEN p_sort ELSE 'joined_at' END;
  v_asc boolean := lower(COALESCE(p_dir, 'desc')) = 'asc';
  v_who_skip integer;
  v_out jsonb;
  v_state public.admin_people_cache_state;
BEGIN
  IF NOT (public.is_admin_user() OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  v_f := public.admin_people_filter_check(COALESCE(p_filters, '{}'::jsonb));
  v_p := public.admin_people_fparse(v_f);
  v_who_skip := 16384 | CASE WHEN v_p.track IS NULL THEN 1 ELSE 0 END;
  SELECT * INTO v_state FROM public.admin_people_cache_state WHERE id = 1;

  WITH
  rows AS MATERIALIZED (
    SELECT f.r, f.via, f.via_label, f.upload_ids, f.card_id, f.card_value, f.card_label, f.email_status,
           (public.admin_people_mask(f.r, f.via, f.upload_ids, f.card_value, v_p, f.email_status)
            | public.admin_people_search_mask(f.r, f.via_label, v_p.search)) AS fails,
           public.admin_people_can_email((f.r).emails_ok, f.email_status, f.upload_ids, v_p.upload) AS ok
      FROM public.admin_people_full() f
  ),
  hit AS (SELECT * FROM rows WHERE rows.fails = 0),
  page_rows AS (
    SELECT h.*,
           row_number() OVER (ORDER BY
             (CASE WHEN v_sort = 'name' AND v_asc THEN lower(COALESCE((h.r).name, (h.r).email)) END) ASC NULLS LAST,
             (CASE WHEN v_sort = 'name' AND NOT v_asc THEN lower(COALESCE((h.r).name, (h.r).email)) END) DESC NULLS LAST,
             (CASE WHEN v_sort = 'via' AND v_asc THEN h.via_label END) ASC NULLS LAST,
             (CASE WHEN v_sort = 'via' AND NOT v_asc THEN h.via_label END) DESC NULLS LAST,
             (CASE WHEN v_sort = 'last_active_at' AND v_asc THEN (h.r).last_active_at END) ASC NULLS LAST,
             (CASE WHEN v_sort = 'last_active_at' AND NOT v_asc THEN (h.r).last_active_at END) DESC NULLS LAST,
             (CASE WHEN v_sort = 'joined_at' AND v_asc THEN (h.r).joined_at END) ASC NULLS LAST,
             (CASE WHEN v_sort = 'joined_at' AND NOT v_asc THEN (h.r).joined_at END) DESC NULLS LAST,
             (h.r).person_key) AS rn
      FROM hit h
  ),
  vals AS (
    -- who: one row per value a person counts under ("Both apps" counts under Explorer and Host too).
    SELECT 'who'::text AS k, w AS v, NULL::text AS label
      FROM rows x CROSS JOIN LATERAL unnest(ARRAY[
             CASE WHEN (x.r).is_internal THEN 'internal' END,
             CASE WHEN NOT (x.r).is_internal AND (x.r).app_status IN ('explorer', 'both') THEN 'explorer' END,
             CASE WHEN NOT (x.r).is_internal AND (x.r).app_status IN ('host', 'both') THEN 'host' END,
             CASE WHEN NOT (x.r).is_internal AND (x.r).app_status = 'both' THEN 'both' END,
             CASE WHEN NOT (x.r).is_internal AND (x.r).app_status = 'incomplete' THEN 'signing_up' END,
             CASE WHEN NOT (x.r).is_internal AND (x.r).app_status = 'lead_no_app' THEN 'lead' END,
             CASE WHEN NOT (x.r).is_internal AND (x.r).app_status = 'ticket_buyer_no_app' THEN 'buyer' END,
             CASE WHEN NOT (x.r).is_internal AND (x.r).app_status = 'host_contact_no_app' THEN 'contact' END]) w
     WHERE (x.fails & ~v_who_skip) = 0 AND w IS NOT NULL
    UNION ALL SELECT 'via', x.via, NULL FROM rows x WHERE (x.fails & ~32768) = 0
    -- An upload option counts as the filter with that upload chosen: list rules for that list apply to Can be emailed.
    UNION ALL SELECT 'upload', u::text, NULL FROM rows x CROSS JOIN LATERAL unnest(x.upload_ids) u
     WHERE (x.fails & ~65536 & ~4096) = 0
       AND (v_p.emails IS NULL
            OR (v_p.emails = 'yes') = public.admin_people_can_email((x.r).emails_ok, x.email_status, x.upload_ids, ARRAY[u]))
    UNION ALL SELECT 'card', x.card_value, x.card_label FROM rows x WHERE (x.fails & ~131072) = 0
    UNION ALL SELECT 'emails_ok', CASE WHEN x.ok THEN 'yes' ELSE 'no' END, NULL FROM rows x WHERE (x.fails & ~4096) = 0
    UNION ALL SELECT 'explorer_stage', (x.r).explorer_stage, NULL FROM rows x WHERE (x.fails & ~2) = 0
    UNION ALL SELECT 'host_next_step', (x.r).host_next_step, NULL FROM rows x WHERE (x.fails & ~4) = 0
    UNION ALL SELECT 'stopped_step', CASE WHEN (x.r).explorer_stage = 'signing_up' THEN COALESCE((x.r).explorer_stopped_step::text, 'none') END, NULL
      FROM rows x WHERE (x.fails & ~8) = 0
    UNION ALL SELECT 'source', (x.r).source, NULL FROM rows x WHERE (x.fails & ~16) = 0
    UNION ALL SELECT 'activity_status', (x.r).activity_status, NULL FROM rows x WHERE (x.fails & ~32) = 0
    UNION ALL SELECT 'country', upper(btrim((x.r).country)), NULL FROM rows x WHERE (x.fails & ~64) = 0
    UNION ALL SELECT 'city', lower(btrim((x.r).city)), btrim((x.r).city) FROM rows x WHERE (x.fails & ~128) = 0
    UNION ALL SELECT 'payout_country', pc, NULL FROM rows x CROSS JOIN LATERAL unnest((x.r).payout_countries) pc WHERE (x.fails & ~256) = 0
    UNION ALL SELECT 'bank_connected', CASE WHEN (x.r).bank_connected THEN 'yes' ELSE 'no' END, NULL
      FROM rows x WHERE (x.r).app_status IN ('host', 'both') AND (x.fails & ~512) = 0
    UNION ALL SELECT 'joined_window', w.v, NULL
      FROM rows x CROSS JOIN LATERAL (VALUES ('7d', 7), ('30d', 30), ('90d', 90)) w(v, d)
     WHERE (x.fails & ~1024) = 0
       AND (x.r).joined_at >= now() - w.d * interval '1 day'
       AND (v_p.jfrom IS NULL OR (x.r).joined_at >= (v_p.jfrom)::date)
       AND (v_p.jto IS NULL OR (x.r).joined_at < (v_p.jto)::date + 1)
    UNION ALL SELECT DISTINCT 'brand_id', (x.r).person_key || '|' || (b ->> 'id'), b ->> 'name'
      FROM rows x CROSS JOIN LATERAL jsonb_array_elements(COALESCE((x.r).host_brands, '[]'::jsonb) || COALESCE((x.r).brands, '[]'::jsonb)) b
     WHERE b ->> 'id' IS NOT NULL AND (x.fails & ~2048) = 0
  ),
  norm AS (
    SELECT k, CASE WHEN k = 'brand_id' THEN split_part(v, '|', 2) ELSE v END AS v, label FROM vals WHERE v IS NOT NULL
  ),
  agg AS (
    SELECT n.k, n.v, min(n.label) AS label, count(*) AS cnt FROM norm n GROUP BY n.k, n.v
  ),
  agg_l AS (
    SELECT a.k, a.v, a.cnt,
           CASE WHEN a.k = 'upload' THEN
                  COALESCE(al.name || ' · ' || public.ops_name(al.created_by) || ' · ' || public.admin_people_short_date(al.created_at), a.v)
                ELSE a.label END AS label
      FROM agg a
      LEFT JOIN public.admin_audience_lists al ON a.k = 'upload' AND al.id::text = a.v
  ),
  -- Saved views: plays saved from People (one People rule, no lists), newest first.
  saved AS (
    SELECT a.id, a.name, a.definition -> 'rules' -> 0 AS f, a.updated_at
      FROM public.admin_audiences a
     WHERE a.kind = 'play' AND a.archived_at IS NULL AND NOT a.built_in
       AND jsonb_typeof(a.definition -> 'rules') = 'array' AND jsonb_array_length(a.definition -> 'rules') = 1
       AND COALESCE(jsonb_array_length(a.definition -> 'lists'), 0) = 0
       AND COALESCE(jsonb_array_length(a.definition -> 'exclude_lists'), 0) = 0
       AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(a.definition -> 'rules' -> 0) k
                        WHERE k IN ('signed_up', 'stopped_at', 'upcoming_ticket', 'language', 'beta'))
     ORDER BY a.updated_at DESC
     LIMIT 30
  ),
  saved_p AS (SELECT s.*, public.admin_people_fparse(s.f) AS p FROM saved s),
  saved_n AS (
    SELECT s.id, count(x.*) FILTER (
             WHERE (public.admin_people_mask(x.r, x.via, x.upload_ids, x.card_value, s.p, x.email_status)
                    | public.admin_people_search_mask(x.r, x.via_label, (s.p).search)) = 0) AS cnt
      FROM saved_p s CROSS JOIN rows x
     GROUP BY s.id
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM hit),
    'can_receive', (SELECT count(*) FROM hit h WHERE h.ok),
    'rows', CASE WHEN p_with_rows THEN COALESCE((
       SELECT jsonb_agg(jsonb_build_object(
                'person_key', (p.r).person_key, 'user_id', (p.r).user_id, 'email', (p.r).email, 'name', (p.r).name,
                'first_name', (p.r).first_name, 'display_name', (p.r).display_name, 'username', (p.r).username,
                'phone_e164', (p.r).phone_e164, 'segment', (p.r).segment, 'app_status', (p.r).app_status,
                'person_kind', (p.r).person_kind, 'is_internal', (p.r).is_internal,
                'explorer_stage', (p.r).explorer_stage, 'explorer_stopped_step', (p.r).explorer_stopped_step,
                'host_next_step', (p.r).host_next_step, 'host_checklist', (p.r).host_checklist,
                'city', (p.r).city, 'country', (p.r).country, 'activity_status', (p.r).activity_status,
                'last_active_at', (p.r).last_active_at, 'joined_at', (p.r).joined_at,
                'emails_ok', p.ok, 'marketing_consent', (p.r).marketing_consent,
                'source', (p.r).source, 'tickets_count', (p.r).tickets_count, 'brand_count', (p.r).brand_count,
                'published_count', (p.r).published_count,
                'via', p.via, 'via_label', p.via_label, 'card_id', p.card_id, 'card_value', p.card_value,
                'card_label', p.card_label, 'email_status', CASE WHEN p.ok THEN 'ok' ELSE p.email_status END)
              ORDER BY p.rn)
         FROM page_rows p
        WHERE p.rn > v_page * v_size AND p.rn <= (v_page + 1) * v_size), '[]'::jsonb) ELSE NULL END,
    'facets', COALESCE((
       SELECT jsonb_object_agg(z.k, z.opts) FROM (
         SELECT a.k, jsonb_agg(jsonb_build_object('value', a.v, 'label', a.label, 'count', a.cnt)
                               ORDER BY a.cnt DESC, COALESCE(a.label, a.v)) AS opts
           FROM agg_l a GROUP BY a.k) z), '{}'::jsonb),
    'views', jsonb_build_object(
       'everyone',  (SELECT count(*) FROM rows x WHERE NOT (x.r).is_internal),
       'explorers', (SELECT count(*) FROM rows x WHERE NOT (x.r).is_internal AND (x.r).app_status IN ('explorer', 'both')),
       'hosts',     (SELECT count(*) FROM rows x WHERE NOT (x.r).is_internal AND (x.r).app_status IN ('host', 'both')),
       'leads',     (SELECT count(*) FROM rows x WHERE NOT (x.r).is_internal AND (x.r).app_status = 'lead_no_app'),
       'uploaded',  (SELECT count(*) FROM rows x WHERE NOT (x.r).is_internal AND x.via = 'upload'),
       'signing',   (SELECT count(*) FROM rows x WHERE NOT (x.r).is_internal AND (x.r).app_status = 'incomplete'),
       'buyers',    (SELECT count(*) FROM rows x WHERE NOT (x.r).is_internal
                                                   AND (x.r).app_status IN ('ticket_buyer_no_app', 'host_contact_no_app'))),
    'saved', COALESCE((
       SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'filter', s.f, 'count', COALESCE(n.cnt, 0))
                        ORDER BY s.updated_at DESC)
         FROM saved s LEFT JOIN saved_n n ON n.id = s.id), '[]'::jsonb),
    'as_of', v_state.refreshed_at,
    'live', (pg_catalog.pg_current_xact_id_if_assigned() IS NOT NULL OR v_state.refreshed_at IS NULL),
    'refresh_requested', (v_state.requested_at IS NOT NULL AND v_state.requested_at > COALESCE(v_state.refreshed_at, '-infinity'::timestamptz)),
    'page', v_page, 'page_size', v_size)
  INTO v_out;
  RETURN v_out;
END;
$$;
COMMENT ON FUNCTION public.admin_people_page(jsonb, text, text, integer, integer, boolean) IS
  '#4847: the People screen in one call: a page of rows, the total, how many can receive, every filter option with its count, the view counts and the saved views.';
REVOKE ALL ON FUNCTION public.admin_people_page(jsonb, text, text, integer, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_people_page(jsonb, text, text, integer, integer, boolean) TO authenticated, service_role;

-- Facets for Email's composer and older callers: the same options admin_people_page counts.
CREATE OR REPLACE FUNCTION public.admin_people_facets(p_filters jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_page jsonb;
BEGIN
  IF NOT (public.is_admin_user() OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  v_page := public.admin_people_page(p_filters, 'joined_at', 'desc', 0, 1, false);
  RETURN jsonb_build_object('total', v_page -> 'total', 'facets', v_page -> 'facets', 'as_of', now());
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_facets(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_people_facets(jsonb) TO authenticated, service_role;

--------------------------------------------------------------------------------
-- 6. Export: the Owner only.
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_people_is_owner()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$ SELECT COALESCE(public.admin_team_role() = 'owner', false) $$;
REVOKE ALL ON FUNCTION public.admin_people_is_owner() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_people_export(
  p_filters jsonb DEFAULT '{}'::jsonb, p_sort text DEFAULT 'joined_at', p_dir text DEFAULT 'desc')
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
SET enable_nestloop = off
AS $$
DECLARE
  v_f jsonb;
  v_p public.admin_people_fp;
  v_sort text := CASE WHEN p_sort IN ('name', 'joined_at', 'last_active_at', 'via') THEN p_sort ELSE 'joined_at' END;
  v_asc boolean := lower(COALESCE(p_dir, 'desc')) = 'asc';
  v_rows jsonb;
  v_n integer;
BEGIN
  IF NOT public.admin_people_is_owner() THEN
    RAISE EXCEPTION 'not_authorized: only the Owner can export people' USING ERRCODE = '42501';
  END IF;
  v_f := public.admin_people_filter_check(COALESCE(p_filters, '{}'::jsonb));
  v_p := public.admin_people_fparse(v_f);
  WITH hit AS MATERIALIZED (
    SELECT f.*, public.admin_people_can_email((f.r).emails_ok, f.email_status, f.upload_ids, v_p.upload) AS ok
      FROM public.admin_people_full() f
     WHERE (public.admin_people_mask(f.r, f.via, f.upload_ids, f.card_value, v_p, f.email_status)
            | public.admin_people_search_mask(f.r, f.via_label, v_p.search)) = 0
  )
  SELECT count(*)::integer,
         COALESCE(jsonb_agg(jsonb_build_object(
           'person_key', (h.r).person_key, 'name', (h.r).name, 'email', (h.r).email, 'phone', (h.r).phone_e164,
           'app_status', (h.r).app_status, 'person_kind', (h.r).person_kind,
           'explorer_stage', (h.r).explorer_stage, 'host_next_step', (h.r).host_next_step,
           'via_label', h.via_label, 'city', (h.r).city, 'country', (h.r).country, 'card_label', h.card_label,
           'email_status', CASE WHEN h.ok THEN 'ok' ELSE h.email_status END, 'activity_status', (h.r).activity_status,
           'joined_at', (h.r).joined_at, 'last_active_at', (h.r).last_active_at)
           ORDER BY
             (CASE WHEN v_sort = 'name' AND v_asc THEN lower(COALESCE((h.r).name, (h.r).email)) END) ASC NULLS LAST,
             (CASE WHEN v_sort = 'name' AND NOT v_asc THEN lower(COALESCE((h.r).name, (h.r).email)) END) DESC NULLS LAST,
             (CASE WHEN v_sort = 'via' AND v_asc THEN h.via_label END) ASC NULLS LAST,
             (CASE WHEN v_sort = 'via' AND NOT v_asc THEN h.via_label END) DESC NULLS LAST,
             (CASE WHEN v_sort = 'last_active_at' AND v_asc THEN (h.r).last_active_at END) ASC NULLS LAST,
             (CASE WHEN v_sort = 'last_active_at' AND NOT v_asc THEN (h.r).last_active_at END) DESC NULLS LAST,
             (CASE WHEN v_sort = 'joined_at' AND v_asc THEN (h.r).joined_at END) ASC NULLS LAST,
             (CASE WHEN v_sort = 'joined_at' AND NOT v_asc THEN (h.r).joined_at END) DESC NULLS LAST,
             (h.r).person_key), '[]'::jsonb)
    INTO v_n, v_rows
    FROM hit h;
  IF v_n > 10000 THEN RAISE EXCEPTION 'export_too_large' USING ERRCODE = '22023'; END IF;
  -- Written after the read, so the read itself came from the cache.
  INSERT INTO public.admin_audit_log (admin_email, action, target_type, target_id, metadata, actor_uid)
  VALUES (public.admin_team_caller_email(), 'people_export', 'people', NULL,
          jsonb_build_object('rows', v_n, 'filter', CASE WHEN v_f ? 'search' THEN jsonb_set(v_f, '{search}', '"[search]"') ELSE v_f END),
          auth.uid());
  RETURN jsonb_build_object('rows', v_rows, 'total', v_n);
END;
$$;
COMMENT ON FUNCTION public.admin_people_export(jsonb, text, text) IS
  '#4847: every People row a filter matches, for the CSV. The Owner only (I-4847-EXPORT-OWNER-ONLY).';
REVOKE ALL ON FUNCTION public.admin_people_export(jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_people_export(jsonb, text, text) TO authenticated;

-- The retired Leads list's export RPC (admin_leads_export, #4452) is an export path too: the Owner only.
CREATE OR REPLACE FUNCTION public.leads_can_export() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT COALESCE(public.admin_team_role() = 'owner', false) $$;
REVOKE ALL ON FUNCTION public.leads_can_export() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leads_can_export() TO authenticated, service_role;

--------------------------------------------------------------------------------
-- 7. One person: reads the same rows; a lead's events and lists are milestones.
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_person_journey(p_key text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row   public.admin_people_journey_row;
  v_uid   uuid;
  v_email text;
  v_ms    jsonb;
  v_brands jsonb;
  v_counts jsonb;
  v_extra  jsonb;
  v_rec    record;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_key IS NULL OR length(p_key) > 330 OR p_key !~ '^(u:[0-9a-fA-F-]{36}|e:.{3,})$' THEN RAISE EXCEPTION 'invalid_key'; END IF;

  SELECT f.r AS r, jsonb_build_object('via', f.via, 'via_label', f.via_label, 'via_at', f.via_at,
                                      'card_id', f.card_id, 'card_value', f.card_value, 'card_label', f.card_label,
                                      'email_status', f.email_status, 'upload_ids', to_jsonb(f.upload_ids)) AS x
    INTO v_rec
    FROM public.admin_people_full() f WHERE (f.r).person_key = p_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  v_row := v_rec.r;
  v_extra := v_rec.x;
  IF v_row.person_key IS NULL THEN RAISE EXCEPTION 'not_found'; END IF;
  v_uid := v_row.user_id;
  v_email := v_row.email;

  WITH ms AS (
    -- Account and Explorer.
    SELECT u.created_at AS at, 'signed_up' AS kind, 'Signed up' AS label, 'account' AS track, NULL::text AS detail
      FROM auth.users u WHERE u.id = v_uid
    UNION ALL
    SELECT pj.onboarding_furthest_step_at, 'onboarding_step', 'Reached onboarding step ' || pj.onboarding_furthest_step,
           'explorer', pj.onboarding_furthest_step_key
      FROM public.person_journey pj WHERE pj.user_id = v_uid AND pj.onboarding_furthest_step_at IS NOT NULL
    UNION ALL
    SELECT min(s.created_at), 'first_save', 'First save', 'explorer', NULL
      FROM public.saved_card s WHERE s.profile_id = v_uid HAVING count(*) > 0
    UNION ALL
    SELECT min(f.created_at), 'first_friend', 'First friend added', 'explorer', NULL
      FROM public.friends f WHERE (f.user_id = v_uid OR f.friend_user_id = v_uid)
       AND f.status = 'accepted' AND f.deleted_at IS NULL HAVING count(*) > 0
    UNION ALL
    SELECT min(sp.created_at), 'first_collab', 'First collab session', 'explorer', NULL
      FROM public.session_participants sp WHERE sp.user_id = v_uid HAVING count(*) > 0
    UNION ALL
    SELECT r.created_at, 'rsvp', 'RSVP: ' || COALESCE(e.title, 'an event'), 'explorer', r.rsvp_status
      FROM public.event_rsvps r LEFT JOIN public.events e ON e.id = r.event_id
     WHERE r.user_id = v_uid AND r.rsvp_status IN ('going', 'maybe')
    UNION ALL
    -- Tickets: by account, or (no account) by email.
    SELECT o.created_at,
           CASE WHEN e.event_type IN ('experience', 'trip') THEN 'experience'
                WHEN e.event_type = 'rsvp' THEN 'rsvp' ELSE 'ticket' END,
           CASE WHEN e.event_type IN ('experience', 'trip') THEN 'Booked: '
                WHEN e.event_type = 'rsvp' THEN 'RSVP: ' ELSE 'Bought a ticket: ' END || COALESCE(e.title, 'an event'),
           CASE WHEN v_uid IS NULL THEN 'no_account' ELSE 'explorer' END,
           CASE WHEN v_uid IS NOT NULL AND v_row.first_purchase_at < v_row.created_at AND o.created_at < v_row.created_at
                THEN 'before sign-up' END
      FROM public.orders o LEFT JOIN public.events e ON e.id = o.event_id
     WHERE o.payment_status = 'paid'
       AND ((v_uid IS NOT NULL AND o.buyer_user_id = v_uid)
            OR (v_email IS NOT NULL AND lower(btrim(o.buyer_email)) = v_email))
    UNION ALL
    SELECT g.created_at, 'experience', 'Booked a stay', 'explorer', NULL
      FROM public.stay_reservation_groups g
     WHERE (g.user_id = v_uid OR g.booked_by_user_id = v_uid) AND g.state IN ('confirmed', 'partially_cancelled')
    UNION ALL
    -- Host contact.
    SELECT (hb ->> 'added_at')::timestamptz, 'host_contact', 'Added to contacts by ' || COALESCE(hb ->> 'name', 'a brand'),
           'contact', hb ->> 'source'
      FROM jsonb_array_elements(COALESCE(v_row.host_brands, '[]'::jsonb)) hb
    UNION ALL
    -- #4847: how they reached Mingla as a lead (forms, flows, calls, tools, beta, uploaded lists).
    SELECT e.occurred_at, 'lead',
           CASE e.source
             WHEN 'admin_list' THEN 'Added from the list ' || COALESCE(al.name, 'an upload')
             WHEN 'form' THEN 'Sent the website form ' || COALESCE(fo.name, '')
             WHEN 'flow' THEN 'Went through the flow ' || COALESCE(fo.name, '')
             WHEN 'book_a_call' THEN 'Booked a call'
             WHEN 'tool' THEN 'Used a free tool'
             WHEN 'beta' THEN 'Joined the beta waitlist'
             ELSE 'Became a lead' END,
           'lead',
           CASE WHEN e.source = 'admin_list' THEN NULLIF(concat_ws(' · ', public.ops_name(al.created_by),
                                                                    public.admin_people_short_date(al.created_at)), '') END
      FROM public.leads l
      JOIN public.lead_events e ON e.lead_id = l.id
      LEFT JOIN public.forms fo ON fo.id = e.form_id
      LEFT JOIN public.admin_audience_list_members m
        ON e.source_table = 'admin_audience_list_members' AND m.id = e.source_id
      LEFT JOIN public.admin_audience_lists al ON al.id = m.list_id
     WHERE v_email IS NOT NULL AND l.email_key = lower(btrim(v_email))
    UNION ALL
    -- Host.
    SELECT ca.created_at, 'host_account', 'Created a Host account', 'host', NULL
      FROM public.creator_accounts ca WHERE ca.id = v_uid
    UNION ALL
    SELECT pj.brand_setup_furthest_step_at, 'brand_setup_step', 'Reached brand setup step ' || pj.brand_setup_furthest_step,
           'host', pj.brand_setup_furthest_step_key
      FROM public.person_journey pj
      JOIN public.creator_accounts ca ON ca.id = pj.user_id AND ca.deleted_at IS NULL
     WHERE pj.user_id = v_uid AND pj.brand_setup_furthest_step_at IS NOT NULL
    UNION ALL
    SELECT b.created_at, 'brand_created', 'Created brand ' || b.name, 'host',
           NULLIF(concat_ws(' · ', upper(b.payout_country), b.default_currency::text), '')
      FROM public.brands b WHERE b.account_id = v_uid AND b.deleted_at IS NULL
    UNION ALL
    SELECT m.accepted_at, 'team_member', 'Joined the team at ' || b.name, 'host', m.role
      FROM public.brand_team_members m JOIN public.brands b ON b.id = m.brand_id
     WHERE m.user_id = v_uid AND m.accepted_at IS NOT NULL AND b.account_id IS DISTINCT FROM v_uid
    UNION ALL
    SELECT min(e.created_at), 'offering_drafted', 'Drafted a first offering', 'host', NULL
      FROM public.events e JOIN public.brands b ON b.id = e.brand_id
     WHERE b.account_id = v_uid AND e.deleted_at IS NULL HAVING count(*) > 0
    UNION ALL
    SELECT e.published_at, 'published', 'Published ' || e.title, 'host', NULL
      FROM public.events e JOIN public.brands b ON b.id = e.brand_id
     WHERE b.account_id = v_uid AND e.deleted_at IS NULL AND e.published_at IS NOT NULL
    UNION ALL
    SELECT m.first_bank_added_at, 'bank_connected', 'Connected a bank for ' || b.name, 'host', NULL
      FROM public.brand_appsflyer_milestones m JOIN public.brands b ON b.id = m.brand_id
     WHERE b.account_id = v_uid AND m.first_bank_added_at IS NOT NULL
    UNION ALL
    SELECT min(o.created_at), 'first_sale', 'First sale', 'host', NULL
      FROM public.orders o JOIN public.events e ON e.id = o.event_id JOIN public.brands b ON b.id = e.brand_id
     WHERE b.account_id = v_uid AND o.payment_status = 'paid' HAVING count(*) > 0
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('at', x.at, 'kind', x.kind, 'label', x.label, 'track', x.track, 'detail', x.detail)
                            ORDER BY x.at DESC), '[]'::jsonb)
    INTO v_ms
    FROM (SELECT * FROM ms WHERE ms.at IS NOT NULL ORDER BY ms.at DESC LIMIT 200) x;

  -- The brands they own, each with its own money and progress facts.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', b.id, 'name', b.name, 'created_at', b.created_at,
           'payout_country', upper(NULLIF(btrim(b.payout_country), '')),
           'currency', b.default_currency, 'payment_provider', b.payment_provider,
           'payments_setup_started_at', b.payments_setup_started_at,
           'stripe_payouts_enabled', COALESCE(b.stripe_payouts_enabled, false)
                                     OR EXISTS (SELECT 1 FROM public.stripe_connect_accounts s
                                                 WHERE s.brand_id = b.id AND s.detached_at IS NULL AND s.payouts_enabled),
           'paystack_bank', EXISTS (SELECT 1 FROM public.brand_paystack_recipients r WHERE r.brand_id = b.id AND r.is_active),
           'bank_added_at', (SELECT m.first_bank_added_at FROM public.brand_appsflyer_milestones m WHERE m.brand_id = b.id),
           'drafts', (SELECT count(*) FROM public.events e WHERE e.brand_id = b.id AND e.deleted_at IS NULL
                         AND e.published_at IS NULL AND e.status = 'draft'),
           'published', (SELECT count(*) FROM public.events e WHERE e.brand_id = b.id AND e.deleted_at IS NULL
                            AND (e.published_at IS NOT NULL OR e.status IN ('scheduled', 'live'))),
           'first_sale_at', (SELECT min(o.created_at) FROM public.orders o JOIN public.events e ON e.id = o.event_id
                              WHERE e.brand_id = b.id AND o.payment_status = 'paid'))
           ORDER BY b.created_at), '[]'::jsonb)
    INTO v_brands
    FROM public.brands b
   WHERE v_uid IS NOT NULL AND b.account_id = v_uid AND b.deleted_at IS NULL;

  IF v_uid IS NOT NULL THEN
    v_counts := jsonb_build_object(
      'saves', v_row.saves_count,
      'friends', v_row.friends_count,
      'collab_sessions', (SELECT count(DISTINCT sp.session_id) FROM public.session_participants sp WHERE sp.user_id = v_uid),
      'chats', (SELECT count(DISTINCT cp.conversation_id) FROM public.conversation_participants cp
                  JOIN public.conversations c ON c.id = cp.conversation_id
                 WHERE cp.user_id = v_uid AND (c.type = 'direct' OR c.session_id IS NOT NULL)),
      'brands_followed', (SELECT count(*) FROM public.brand_follows bf WHERE bf.user_id = v_uid),
      'tickets', v_row.ticket_count,
      'rsvps', v_row.rsvp_count,
      'experiences', v_row.experience_count);
  END IF;

  RETURN jsonb_build_object('person', to_jsonb(v_row) || v_extra, 'milestones', v_ms, 'brands', v_brands, 'counts', v_counts);
END;
$$;
COMMENT ON FUNCTION public.admin_person_journey(text) IS
  'Issue #4226: one person (person_key u:<id> or e:<email>) with their journey row and dated milestones from database facts. Admin only.';
REVOKE ALL ON FUNCTION public.admin_person_journey(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_person_journey(text) TO authenticated;

--------------------------------------------------------------------------------
-- 8. The older People counts know leads (admin_people_segments, #4226).
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_people_segments()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_out jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN RAISE EXCEPTION 'not_authorized'; END IF;

  WITH d AS MATERIALIZED (SELECT * FROM public.admin_people_directory_rows())
  SELECT jsonb_build_object(
    'explorer',   count(*) FILTER (WHERE d.user_id IS NOT NULL AND d.segment = 'explorer'),
    'host',       count(*) FILTER (WHERE d.user_id IS NOT NULL AND d.segment = 'host'),
    'both',       count(*) FILTER (WHERE d.user_id IS NOT NULL AND d.segment = 'both'),
    'incomplete', count(*) FILTER (WHERE d.user_id IS NOT NULL AND d.segment = 'incomplete'),
    'internal',   count(*) FILTER (WHERE d.user_id IS NOT NULL AND d.segment = 'internal'),
    'people',     count(*) FILTER (WHERE d.user_id IS NOT NULL AND d.segment <> 'internal'),
    'ticket_buyer_no_app', count(*) FILTER (WHERE d.in_ticket_buyer_segment),
    'ticket_people',       count(*) FILTER (WHERE d.is_ticket_holder AND NOT d.is_internal),
    'ticket_people_no_account', count(*) FILTER (WHERE d.is_ticket_holder AND NOT d.is_internal AND d.user_id IS NULL),
    'host_contact_no_app', count(*) FILTER (WHERE d.segment = 'host_contact_no_app'),
    'host_contacts',       count(*) FILTER (WHERE d.is_host_contact AND NOT d.is_internal),
    -- #4847: leads with no app (a view, never added to 'people').
    'lead_no_app',         count(*) FILTER (WHERE d.segment = 'lead_no_app'),
    'countries',  COALESCE((
      SELECT jsonb_agg(DISTINCT d2.country ORDER BY d2.country)
        FROM d d2
       WHERE NULLIF(btrim(d2.country), '') IS NOT NULL
         AND (d2.user_id IS NOT NULL OR d2.in_ticket_buyer_segment
              OR d2.segment IN ('host_contact_no_app', 'lead_no_app'))), '[]'::jsonb),
    'as_of',      now()
  ) INTO v_out
  FROM d;

  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_people_segments() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_people_segments() TO authenticated, service_role;

--------------------------------------------------------------------------------
-- 9. The minutely refresh, registered (#4943: the registry and cron.job agree).
--------------------------------------------------------------------------------
DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE '#4847: pg_cron unavailable; the People cache is refreshed only on demand.';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'issue_4847_people_cache') THEN
    PERFORM cron.unschedule('issue_4847_people_cache');
  END IF;
  PERFORM cron.schedule('issue_4847_people_cache', '* * * * *', $job$SELECT public.admin_people_cache_tick();$job$);
END
$cron$;

DO $registry$
BEGIN
  IF to_regclass('public.ops_cron_registry') IS NULL THEN
    RAISE NOTICE '#4847: no scheduled-job registry here; the People cache job is not registered.';
    RETURN;
  END IF;
  INSERT INTO public.ops_cron_registry (jobname, schedule, active, class, money, owner_migration, status) VALUES
    ('issue_4847_people_cache', '* * * * *', true, 'A', false, '20290312104847_issue_4847_people_one_screen.sql', 'live')
  ON CONFLICT (jobname) DO UPDATE
    SET schedule = EXCLUDED.schedule, active = EXCLUDED.active, class = EXCLUDED.class,
        money = EXCLUDED.money, owner_migration = EXCLUDED.owner_migration, status = EXCLUDED.status;
END
$registry$;

-- Fill the cache now, so People reads it from the first open.
SELECT public.admin_people_cache_refresh();

COMMIT;
