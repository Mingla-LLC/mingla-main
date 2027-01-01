\set ON_ERROR_STOP on
BEGIN;

-- Issue #1529 T-2 — THE ANTI-RECURRENCE GUARD.
--
-- #1529 happened because a column was born with four readers and zero writers,
-- and nothing in CI could tell. Every producer that enqueues into
-- notification_outbox must make a CONSCIOUS decision about the recipient's
-- country. The failure mode this file prevents is a NEW producer being added
-- later that silently omits the column, exactly as all 13 original INSERT sites
-- did.
--
-- REWRITTEN FOR P1-1 (tester finding, on this guard's first real CI execution).
-- The original version carried a single flat allowlist of four names and went
-- RED on a FIFTH, previously unaudited producer:
-- `admin_request_source_refund_attention_recovery`
-- (20270131001221_issue_1221_source_refund_control_plane.sql:2987). The tester
-- proved that producer is NOT a routing defect — its rows belong to the
-- source-refund pool, whose country is derived at the DRAIN because #1221
-- deliberately keeps recipient PII out of the outbox — but "legitimately
-- exempt" is a CLAIM, and an unproven claim is precisely how #1529 shipped.
--
-- WHY THIS IS NOT JUST A WIDER ALLOWLIST. The obvious fix — append the fifth
-- name — is exactly how an anti-recurrence guard degrades into decoration: the
-- next unaudited producer gets appended too, and the guard silently stops
-- guarding. So an exemption here is NOT a name on a list. It is a name that
-- must also DEMONSTRATE the structural property that justifies it:
--
--   (a) it must still exist in the live catalog   → no ghost entries;
--   (b) it must NOT write country_code            → if it populates, it belongs
--       in the populating bucket, not the exempt one;
--   (c) its body must carry the source-refund pool markers it claims;
--   (d) a row of that pool's shape must be INVISIBLE to the generic claim RPC
--       and VISIBLE to the source-refund claim RPC — proven by CLAIMING, not
--       by reading source text.
--
-- (d) is load-bearing. To abuse this bucket you would have to make your
-- producer genuinely emit source-refund-pool rows — which is the very property
-- being exempted. An ordinary producer parked here FAILS, because its rows
-- WOULD be claimable by the generic pool, whose consumer reads country_code
-- straight off the row. A hard cap forces a human decision before a third
-- exemption can ever exist.
--
-- Assertion order is deliberate: the VACUITY GUARD runs FIRST. A catalog query
-- matching zero producers must FAIL LOUDLY rather than pass over an empty set.

CREATE TEMP TABLE issue_1529_discovered_producers AS
SELECT p.proname::text AS proname,
       p.prosrc        AS prosrc
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prosrc ~* 'insert\s+into\s+public\.notification_outbox';

-- ---------------------------------------------------------------------------
-- (1) VACUITY GUARD — FIRST, ALWAYS.
-- ---------------------------------------------------------------------------
DO $vacuity$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count FROM issue_1529_discovered_producers;
  IF v_count = 0 THEN
    RAISE EXCEPTION
      'issue_1529_producer_audit_matched_zero_producers__guard_is_vacuous';
  END IF;
END;
$vacuity$;

-- ---------------------------------------------------------------------------
-- [TEST-MOD-APPROVED #3988] Brand-visible support adds two explicitly
-- country-aware, push-only producers and raises the catalog floor to 18.
-- [TEST-MOD-APPROVED #4073] City-watch delivery adds one producer that copies
-- the normalized country stored on the durable watch, raising 18 -> 19.
-- [TEST-MOD-APPROVED #4063] Buyer venue-order receipts add one explicitly
-- country-aware SMS producer, raising 19 -> 20.
-- [TEST-MOD-APPROVED #4063] Door-sale receipts and ticket send-to-friend add
-- two explicitly country-aware producers, raising 20 -> 22. Their owning
-- registered PostgreSQL suites exercise the SMS legs and assert the derived
-- country; email-only delivery writes an explicit NULL.
-- [TEST-MOD-APPROVED #4111] Customer enquiries add three producers (team
-- notice, Explorer reply push, 24h nudge), all push / in-app / email with an
-- explicit NULL country_code, raising 22 -> 25. Their owning registered
-- PostgreSQL suite (issue_4111_brand_enquiries.implementor.happy) asserts the
-- NULL on every row they enqueue.
-- [TEST-MOD-APPROVED #3643] The eleven #3872 push-only producers are observed by
-- the full replay and are tracked separately from the country-aware writers,
-- raising the writer catalog floor 25 -> 35.
-- [TEST-MOD-APPROVED #2829] Sites adds four in-app/push-only producers whose
-- owning PostgreSQL suites prove their recipient, payload, and trigger paths;
-- none of their categories routes SMS, raising the writer floor 35 -> 39.
-- [TEST-MOD-APPROVED #4271] Door card payments add two SMS producers that
-- decide country_code at enqueue with the shared helper: the Tap to Pay
-- receipt (biz_door_tap_record) and the pay-link text
-- (issue_4271_door_pay_code_text_link). A PG17 full replay measures 40
-- writers on 88e51e68c0^ and 42 on cfb605f80d, so the floor rises 39 -> 42
-- (the live number, per the rule below).
-- Their owning registered PostgreSQL suite
-- (issue_4271_door_pay.implementor.pg17) asserts the derived country on the
-- rows each one enqueues.
-- [TEST-MOD-APPROVED #4255] Mingla team chat adds one producer,
-- team_chat_enqueue (in-app/push only, an explicit NULL country_code: no team
-- category routes SMS). A PG17 full replay measures 42 writers before
-- 20280624034255_issue_4255_team_chat_functions.sql and 43 after, so the floor
-- rises 42 -> 43. Its owning registered PostgreSQL suite
-- (issue_4255_team_chat.implementor.pg17) asserts the NULL country on the rows.
-- [TEST-MOD-APPROVED #4255] The #4255 rework adds one more, ops_due_digest
-- (the 09:00 "due and late" notice; in-app/push only, an explicit NULL
-- country_code): 43 -> 44. issue_4255_team_rework.implementor.pg17 asserts
-- the NULL country on its rows.
-- [TEST-MOD-APPROVED #4420] The Stay booking-link resend
-- (issue_4420_stay_group_resend_link, email only, an explicit NULL
-- country_code) adds one writer: 44 -> 45.
-- issue_4420_stay_other_contact_recovery.implementor.pg17 asserts the NULL
-- country on its row.
-- [TEST-MOD-APPROVED #4453] "Ready for review" on a website change request
-- (issue_4453_website_request_ready; bell, push and email, an explicit NULL
-- country_code: the category has no SMS channel) adds one writer: 45 -> 46.
-- issue_4453_website_team_requests.implementor.pg17 asserts the NULL country
-- on its rows.
-- [TEST-MOD #4514] The brand form automatic reminder's "held" host notice
-- (brand_form_auto_reminders_due; business.brand_form_reminder_held, in-app and
-- push only, an explicit NULL country_code) adds one writer: 46 -> 47.
-- issue_4514_brand_forms.implementor.pg17 asserts the NULL country on its row.
-- (2) RATCHET — raised 12 -> 18 for #3988, 18 -> 19 for #4073, 19 -> 20 for
--     the buyer venue-order receipt, 20 -> 22 for #4063 Wave 5, and
--     22 -> 25 for #4111, 25 -> 35 for #3872, 35 -> 39 for #2829, and 39 -> 42 for #4271, and 42 -> 43 -> 44 for #4255, and 44 -> 45 for #4420, and 45 -> 46 for #4453, and 46 -> 49 for #4490.
--     [TEST-MOD-APPROVED #4490] N150: the three #4490 venue-offer writers add
--     three; a PG17 replay of the #4490 branch measures 50 writers in all.
--     [TEST-MOD-APPROVED #4490] Explorer W2: issue_4490_offer_sweep now also
--     writes (visit reminders), so the branch measures one more; the floor
--     stays a floor.
--     The floor is the number that ACTUALLY exists in the catalog, so a
--     producer DISAPPEARING is caught as well as
--     one appearing. At the old floor of 8 any of #3720's three new producers
--     could have vanished unnoticed.
-- ---------------------------------------------------------------------------
DO $ratchet$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count FROM issue_1529_discovered_producers;
  IF v_count < 49 THEN
    RAISE EXCEPTION
      'issue_1529_producer_floor_breached_expected_at_least_49_got_%', v_count;
  END IF;
END;
$ratchet$;

-- ---------------------------------------------------------------------------
-- (3) PARTITION — every discovered producer must be classified, and the
--     buckets mean different things.
--
--     POPULATING — holds (or can hold) the recipient's contact on the row, so
--     it MUST write country_code at enqueue:
--       orch_1161_reservation_notify_outbox → mingla_e164_country(NEW.guest_phone_e164)
--       pg_notify_reminders_enqueue         → mingla_e164_country(u.contact)
--       finalize_rsvp_contribution          → explicit NULL (no phone recipient)
--       issue_1389_enqueue_stay_event       → explicit NULL on the email legs;
--                                             mingla_e164_country over the
--                                             NORMALISED handset on the SMS legs
--       admin_push_alert_test_v1            → explicit NULL (#4931 test of an alert: bell + push)
--       issue_4383_notify_roadmap_internal  → explicit NULL (no SMS channel;
--                                             community_notify_roadmap_change calls it)
--       issue_4383_fire_push_internal       → explicit NULL (#4383 Admin push: bell + push)
--       issue_4383_push_test_to_me          → explicit NULL (#4383 test push: bell + push)
--       issue_3720_send_brand_group_message → explicit country_code per recipient
--       issue_3720_complete_brand_group_file → explicit NULL (no SMS channel)
--       content_calendar_comment_add_with_mentions → explicit NULL (no SMS channel)
--       issue_3720_community_add_comment    → explicit NULL (no SMS channel)
--       create_support_ticket               → explicit NULL (no SMS channel)
--       issue_3988_enqueue_alert            → explicit NULL (no SMS channel; #3988
--                                             support and product alerts)
--       issue_4382_create_customer_ticket   → explicit NULL (no SMS channel; #4382
--                                             replaced issue_3988_create_brand_support_ticket)
--       issue_4382_enqueue_customer_alert   → explicit NULL (push-only customer support
--                                             notice; replaced issue_3988_notify_brand_support_progress)
--       issue_3720_admin_update_idea        → explicit NULL (no SMS channel)
--       issue_3720_admin_question_action    → explicit NULL (no SMS channel)
--       issue_4073_scan_city_watches        → copies the normalized country_code
--                                             from the durable city watch
--       tg_venue_orders_a4063_receipt       → mingla_e164_country(NEW.buyer_phone_e164)
--       biz_door_sale_record                → mingla_e164_country(v_phone)
--       pg_ticket_offer_to_friend           → explicit NULL on email;
--                                             mingla_e164_country(v_phone) on SMS
--       issue_4111_enqueue_team_notice      → explicit NULL (push-only enquiry notice)
--       brand_enquiry_reply                 → explicit NULL (push-only Explorer reply)
--       issue_4111_enquiry_nudge_sweep      → explicit NULL (email-only 24h nudge)
--       biz_door_tap_record                 → mingla_e164_country(buyer_phone_e164)
--                                             on the Tap to Pay SMS receipt
--       issue_4271_door_pay_code_text_link  → mingla_e164_country(p_phone_e164)
--                                             on the door pay-link SMS
--       team_chat_enqueue                   → explicit NULL (#4255 team chat;
--                                             in-app/push only, no SMS channel)
--       ops_due_digest                      → explicit NULL (#4255 rework;
--                                             in-app/push only, no SMS channel)
--       issue_4420_stay_group_resend_link   → explicit NULL (#4420 email-only
--                                             Stay booking link resend)
--       issue_4453_website_request_ready    → explicit NULL (#4453 "Ready for
--                                             review": bell, push, email; no SMS)
--       issue_4490_enqueue_offer_event      → explicit NULL (#4490 venue offers:
--                                             email contact, so no SMS leg)
--       issue_4490_enqueue_waitlist_message → explicit NULL (#4490 waitlist; email)
--       issue_4490_member_enqueue           → explicit NULL (#4490 memberships; email)
--       issue_4490_text_claim_link          → mingla_e164_country(v_phone) (#4490 W1 text)
--       issue_4490_offer_sweep              → explicit NULL (#4490 W2 visit reminders;
--                                             in-app, push, email; no SMS channel)
--       issue_4490_till_receipt_send        → mingla_e164_country(phone) on the text row,
--                                             explicit NULL on the email row (#4490 08-O1)
--       issue_4490_till_pay_code_text       → mingla_e164_country(p_phone_e164) (#4490 08-O2)
--       issue_4490_order_sold_out_resolve   → mingla_e164_country(buyer phone) on the text row,
--                                             explicit NULL on the email row (#4490 08-O5)
--       brand_form_auto_reminders_due       → explicit NULL (#4514 "reminder held"
--                                             host notice: in-app and push; no SMS)
--       brand_form_blast_hold_if_closed     → explicit NULL (#4541 "Blast not sent"
--                                             host notice: in-app and push; no SMS)
--
--     PUSH-ONLY — the #3872 notification producers write only in-app/push
--     categories and deliberately do not carry an SMS country. They are still
--     writers, so they belong in this catalog, but they are not subject to the
--     country_code-at-enqueue rule below. Their owning #3872 PostgreSQL suites
--     prove the notification payloads and trigger wiring.
--
--     DRAIN-DERIVED — emits source-refund-pool rows carrying contact NULL by
--     #1221's privacy design, so the recipient (and therefore the country) can
--     only be resolved at the drain:
--       admin_request_source_refund_attention_recovery
--
--     ADDING A PRODUCER? Classify it, and add a behavioural case for it to
--     issue_1529_producer_country_code.test.sql or its owning registered
--     PostgreSQL suite. If you classify it as
--     drain-derived it must EARN that in sections (4) and (7) — you cannot
--     simply park it here.
-- ---------------------------------------------------------------------------
DO $partition$
DECLARE
  populating text[] := ARRAY[
    'orch_1161_reservation_notify_outbox',
    'pg_notify_reminders_enqueue',
    'finalize_rsvp_contribution',
    'issue_1389_enqueue_stay_event',
    -- #4383: the public publish / notify RPCs are now an admin gate in front
    -- of these internals, which hold the INSERTs; plus the Admin push fan-out.
    'admin_push_alert_test_v1',
    'issue_4383_notify_roadmap_internal',
    'issue_4383_fire_push_internal',
    'issue_4383_push_test_to_me',
    'issue_3720_send_brand_group_message',
    'issue_3720_complete_brand_group_file',
    'content_calendar_comment_add_with_mentions',
    'ops_notify_people',
    'issue_3720_community_add_comment',
    'create_support_ticket',
    'issue_3988_enqueue_alert',
    'issue_4382_create_customer_ticket',
    'issue_4382_enqueue_customer_alert',
    'issue_3720_admin_update_idea',
    'issue_3720_admin_question_action',
    'issue_4073_scan_city_watches',
    'tg_venue_orders_a4063_receipt',
    'biz_door_sale_record',
    'pg_ticket_offer_to_friend',
    'issue_4111_enqueue_team_notice',
    'brand_enquiry_reply',
    'issue_4111_enquiry_nudge_sweep',
    'biz_door_tap_record',
    'issue_4271_door_pay_code_text_link',
    'team_chat_enqueue',
    'ops_due_digest',
    -- [TEST-MOD-APPROVED #4931] staff moments (in-app/push only, explicit NULL
    -- country_code): issue_4931_staff_moments.implementor.pg17 asserts it.
    'staff_moment_tell_v1',
    'issue_4420_stay_group_resend_link',
    'issue_4453_website_request_ready',
    -- [TEST-MOD-APPROVED #4490] N150: the three #4490 venue-offer writers
    -- (booking, request/hold, waitlist and membership notices) address an
    -- email and write an explicit NULL country_code. Their owning suites
    -- (issue_4490_p4_private_hire, issue_4490_p5_tables_hour and
    -- issue_4490_p6_memberships implementor pg17) assert the NULL on every
    -- row they enqueue.
    'issue_4490_enqueue_offer_event',
    'issue_4490_enqueue_waitlist_message',
    'issue_4490_member_enqueue',
    -- [TEST-MOD-APPROVED #4490] Explorer W1: "Text me the link" writes one SMS
    -- row to the guest phone on file with mingla_e164_country(phone);
    -- issue_4490_explorer_w1_handoff.implementor.pg17 (T-4) asserts NG.
    'issue_4490_text_claim_link',
    -- [TEST-MOD-APPROVED #4490] Explorer W2: the offer sweep queues the
    -- venue_visit_reminder rows (in-app, push, email; no SMS channel) with an
    -- explicit NULL country_code; issue_4490_explorer_w2_purchases
    -- implementor pg17 (R-2) asserts the NULL.
    'issue_4490_offer_sweep',
    -- [TEST-MOD-APPROVED #4490] spec 08 O1 receipts: "Send receipt" writes
    -- one buyer_till_receipt row per channel: the text row with
    -- mingla_e164_country(phone), the email row an explicit NULL;
    -- issue_4490_ops_till_receipts.implementor.pg17 (RC-S2) asserts both.
    'issue_4490_till_receipt_send',
    -- #5022: a Till card refund that did not go through tells the guest, one
    -- buyer_till_refund_failed row per channel: the text row with
    -- mingla_e164_country(phone), the email row an explicit NULL;
    -- issue_5022_till_refund_told.implementor.pg17 (A1) asserts both.
    'issue_5022_till_refund_tell',
    'issue_5022_order_refund_moved',
    -- #5022: one more, a copy of the last with its country, when more is owed than
    -- it named; issue_5022_order_refund_failed.implementor.pg17 (O53) asserts it.
    'issue_5022_order_guest_hears',
    -- [TEST-MOD-APPROVED #4490] spec 08 O2 scan to pay: "Text them the link"
    -- writes one buyer_door_pay_link SMS row with mingla_e164_country(phone);
    -- issue_4490_ops_till_pay.implementor.pg17 (O2-DB11b) asserts it.
    'issue_4490_till_pay_code_text',
    -- [TEST-MOD-APPROVED #4490] spec 08 O5 sold-out lines: the buyer notice
    -- writes one buyer_venue_order_sold_out row per channel: the text row with
    -- mingla_e164_country(phone), the email row an explicit NULL.
    'issue_4490_order_sold_out_resolve',
    'brand_form_auto_reminders_due',
    -- #4541 "Blast not sent" host notice (in-app and push; no SMS) writes an
    -- explicit NULL country_code; issue_4541_forms_blast_push.implementor.pg17 asserts the notice.
    'brand_form_blast_hold_if_closed',
    -- #4571 W3 host/creator watcher notice: Admin in-app plus a Host team-screen push, no SMS; writes an explicit NULL country_code. issue_4571_w3_crm_card_watchers_contacts.implementor.pg17 asserts the notice.
    'crm_notify_watchers',
    -- [TEST-MOD #4847] Work board alerts (M10) and late-task escalation (M42): Admin in-app plus a Host team-screen
    -- push, no SMS; both write an explicit NULL country_code, like crm_notify_watchers.
    'crm_4847_alert_notify',
    'crm_engine_escalate',
    -- [TEST-MOD #4847] M47: an unlinked WhatsApp chat alerts its owner (Admin in-app plus a Host team-screen push,
    -- no SMS); it writes an explicit NULL country_code. issue_4847_audit_fixes.implementor.pg17 asserts the alert.
    'whatsapp_4847_notify_unlinked',
    -- #3281 3e: the guest's "meeting point sent" row (in-app, push, email, SMS)
    -- writes mingla_e164_country(contact); issue_3281_3e_meeting_point.implementor.happy.pg17 (S-1) asserts it.
    'issue_3281_write_meeting_point'
  ];
  -- [TEST-MOD-APPROVED #2829] Sites and the current #3872 notification writers
  -- are in-app/push-only. Their owning suites prove delivery behavior; none of
  -- these categories routes SMS, so they intentionally need no country.
  push_only text[] := ARRAY[
    'brand_site_domain_notify',
    'brand_site_plan_reminder_sweep',
    'brand_site_request_admin',
    'brand_site_request_start',
    'issue_3872_enqueue_brand_referral_notice',
    'issue_3872_enqueue_gig_notice',
    'issue_3872_gig_interest_notice',
    'issue_3872_creator_verification_notice',
    'issue_3872_referral_share_notice',
    'issue_3872_referral_voucher_notice',
    'issue_3872_referral_payout_notice',
    'issue_3872_local_application_notice',
    'issue_3872_local_month_notice',
    'gig_notification_tick',
    'local_timer_tick',
    -- #3281 3e: the host "send the meeting point" reminder (business.*, in-app and push only).
    'issue_3281_enqueue_meeting_point_due',
    -- #4931 wave 3: the team's grouped Host notices (business.*, in-app and
    -- push only, no contact); issue_4931_host_notifications.implementor.pg17 proves them.
    'issue_4931_enqueue_host_spell',
    -- #4931: the one writer behind the guest moments (inbox row and push only, no contact);
    -- issue_4931_guest_moments.implementor.pg17 proves it.
    'guest_moment_enqueue_v1',
    -- #4931: a test of a custom alert goes to the person testing it, in-app and push only.
    'admin_custom_alert_test_v1',
    -- #4931: the alerts about a payment dispute's ticket, to Mingla support and to the host about a
    -- reply or a dispute that needs an answer again (in-app and push only, no contact); issue_4931_dispute_tickets.implementor.pg17 proves them.
    'dispute_ticket_make_v1', 'dispute_support_alert_v1', 'dispute_host_alert_v1', 'money_ticket_reply_v1',
    -- #4931: the one writer behind the host moments (business.*, in-app and push only);
    -- issue_4931_host_moments.implementor.pg17 proves it.
    'host_moment_tell_v1',
    -- #5022: the one writer behind the loyalty messages (in-app, push and email to an account, no contact,
    -- never a text); issue_5022_loyalty_messages.implementor.pg17 (Q-ONCE) proves it.
    'loyalty_messages_queue'
  ];
  drain_derived text[] := ARRAY[
    'admin_request_source_refund_attention_recovery'
  ];
  v_unclassified text;
BEGIN
  SELECT string_agg(d.proname, ', ' ORDER BY d.proname)
    INTO v_unclassified
  FROM issue_1529_discovered_producers d
  WHERE NOT (d.proname = ANY(populating))
    AND NOT (d.proname = ANY(push_only))
    AND NOT (d.proname = ANY(drain_derived));

  IF v_unclassified IS NOT NULL THEN
    RAISE EXCEPTION
      'issue_1529_unclassified_notification_outbox_producer__%__classify_it_as_populating_push_only_or_PROVE_it_is_drain_derived',
      v_unclassified;
  END IF;

  -- HARD CAP. A third exemption must be a deliberate human decision, not an
  -- append. This is the tripwire that stops the bucket becoming a blanket.
  IF array_length(drain_derived, 1) > 2 THEN
    RAISE EXCEPTION
      'issue_1529_drain_derived_exemption_bucket_grew_past_2__STOP__an_exemption_bucket_that_keeps_growing_IS_a_blanket_allowlist';
  END IF;

  -- No ghosts: an exempt name that no longer exists must be removed, or the
  -- bucket accumulates stale permissions nobody reviews.
  IF EXISTS (
    SELECT 1 FROM unnest(drain_derived) AS x(name)
    WHERE NOT EXISTS (
      SELECT 1 FROM issue_1529_discovered_producers d WHERE d.proname = x.name
    )
  ) THEN
    RAISE EXCEPTION
      'issue_1529_drain_derived_bucket_names_a_producer_that_no_longer_exists__remove_the_stale_exemption';
  END IF;
END;
$partition$;

-- ---------------------------------------------------------------------------
-- (4) THE EXEMPTION MUST BE EARNED — structural half.
--
--     (b) an exempt producer must NOT mention country_code. If it writes one it
--         is a populating producer that has been mis-filed, and mis-filing is
--         how a real omission would get hidden.
--     (c) it must carry the source-refund pool markers it claims: the
--         contract_version column and the source_refund category family. A
--         producer writing ordinary rows cannot pass this.
-- ---------------------------------------------------------------------------
DO $exemption_structure$
DECLARE
  drain_derived text[] := ARRAY[
    'admin_request_source_refund_attention_recovery'
  ];
  v_bad text;
BEGIN
  SELECT string_agg(d.proname, ', ' ORDER BY d.proname) INTO v_bad
  FROM issue_1529_discovered_producers d
  WHERE d.proname = ANY(drain_derived)
    AND d.prosrc ~* 'country_code';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      'issue_1529_exempt_producer_%_DOES_write_country_code__reclassify_it_as_populating',
      v_bad;
  END IF;

  SELECT string_agg(d.proname, ', ' ORDER BY d.proname) INTO v_bad
  FROM issue_1529_discovered_producers d
  WHERE d.proname = ANY(drain_derived)
    AND NOT (d.prosrc ~* 'contract_version' AND d.prosrc ~* 'source_refund');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      'issue_1529_exempt_producer_%_does_not_emit_source_refund_pool_rows__the_drain_derived_exemption_does_not_apply',
      v_bad;
  END IF;
END;
$exemption_structure$;

-- ---------------------------------------------------------------------------
-- (5) POPULATING PRODUCERS MUST MENTION country_code — the cheap second net,
--     and the WEAKEST assertion in this file.
--
--     This one is textual. It cannot prove the column is populated CORRECTLY
--     and would pass on a producer that only mentions country_code in a
--     comment. It exists purely as a tripwire behind the real behavioural proof
--     in issue_1529_producer_country_code.test.sql — do NOT mistake it for the
--     guard. The #1518 lesson is exactly this: a source-text check passes
--     vacuously when the string survives somewhere else in the file.
-- ---------------------------------------------------------------------------
DO $column_presence$
DECLARE
  populating text[] := ARRAY[
    'orch_1161_reservation_notify_outbox',
    'pg_notify_reminders_enqueue',
    'finalize_rsvp_contribution',
    'issue_1389_enqueue_stay_event',
    -- #4383: the public publish / notify RPCs are now an admin gate in front
    -- of these internals, which hold the INSERTs; plus the Admin push fan-out.
    'admin_push_alert_test_v1',
    'issue_4383_notify_roadmap_internal',
    'issue_4383_fire_push_internal',
    'issue_4383_push_test_to_me',
    'issue_3720_send_brand_group_message',
    'issue_3720_complete_brand_group_file',
    'content_calendar_comment_add_with_mentions',
    'ops_notify_people',
    'issue_3720_community_add_comment',
    'create_support_ticket',
    'issue_3988_enqueue_alert',
    'issue_4382_create_customer_ticket',
    'issue_4382_enqueue_customer_alert',
    'issue_3720_admin_update_idea',
    'issue_3720_admin_question_action',
    'issue_4073_scan_city_watches',
    'tg_venue_orders_a4063_receipt',
    'issue_4111_enqueue_team_notice',
    'brand_enquiry_reply',
    'issue_4111_enquiry_nudge_sweep',
    'biz_door_tap_record',
    'issue_4271_door_pay_code_text_link',
    'team_chat_enqueue',
    'ops_due_digest',
    -- [TEST-MOD-APPROVED #4931] staff moments (in-app/push only, explicit NULL
    -- country_code): issue_4931_staff_moments.implementor.pg17 asserts it.
    'staff_moment_tell_v1',
    'issue_4420_stay_group_resend_link',
    'issue_4453_website_request_ready',
    -- [TEST-MOD-APPROVED #4490] N150: the three #4490 venue-offer writers
    -- (booking, request/hold, waitlist and membership notices) address an
    -- email and write an explicit NULL country_code. Their owning suites
    -- (issue_4490_p4_private_hire, issue_4490_p5_tables_hour and
    -- issue_4490_p6_memberships implementor pg17) assert the NULL on every
    -- row they enqueue.
    'issue_4490_enqueue_offer_event',
    'issue_4490_enqueue_waitlist_message',
    'issue_4490_member_enqueue',
    -- [TEST-MOD-APPROVED #4490] Explorer W1: "Text me the link" writes one SMS
    -- row to the guest phone on file with mingla_e164_country(phone);
    -- issue_4490_explorer_w1_handoff.implementor.pg17 (T-4) asserts NG.
    'issue_4490_text_claim_link',
    -- [TEST-MOD-APPROVED #4490] Explorer W2: the offer sweep queues the
    -- venue_visit_reminder rows (in-app, push, email; no SMS channel) with an
    -- explicit NULL country_code; issue_4490_explorer_w2_purchases
    -- implementor pg17 (R-2) asserts the NULL.
    'issue_4490_offer_sweep',
    -- [TEST-MOD-APPROVED #4490] spec 08 O1 receipts: "Send receipt" writes
    -- one buyer_till_receipt row per channel: the text row with
    -- mingla_e164_country(phone), the email row an explicit NULL;
    -- issue_4490_ops_till_receipts.implementor.pg17 (RC-S2) asserts both.
    'issue_4490_till_receipt_send',
    -- #5022: a Till card refund that did not go through tells the guest, one
    -- buyer_till_refund_failed row per channel: the text row with
    -- mingla_e164_country(phone), the email row an explicit NULL;
    -- issue_5022_till_refund_told.implementor.pg17 (A1) asserts both.
    'issue_5022_till_refund_tell',
    'issue_5022_order_refund_moved',
    -- #5022: one more, a copy of the last with its country, when more is owed than
    -- it named; issue_5022_order_refund_failed.implementor.pg17 (O53) asserts it.
    'issue_5022_order_guest_hears',
    -- [TEST-MOD-APPROVED #4490] spec 08 O2 scan to pay: "Text them the link"
    -- writes one buyer_door_pay_link SMS row with mingla_e164_country(phone);
    -- issue_4490_ops_till_pay.implementor.pg17 (O2-DB11b) asserts it.
    'issue_4490_till_pay_code_text',
    -- [TEST-MOD-APPROVED #4490] spec 08 O5 sold-out lines: the buyer notice
    -- writes one buyer_venue_order_sold_out row per channel: the text row with
    -- mingla_e164_country(phone), the email row an explicit NULL.
    'issue_4490_order_sold_out_resolve',
    'brand_form_auto_reminders_due',
    -- #4541 "Blast not sent" host notice (in-app and push; no SMS) writes an
    -- explicit NULL country_code; issue_4541_forms_blast_push.implementor.pg17 asserts the notice.
    'brand_form_blast_hold_if_closed',
    -- #4571 W3 host/creator watcher notice: Admin in-app plus a Host team-screen push, no SMS; writes an explicit NULL country_code. issue_4571_w3_crm_card_watchers_contacts.implementor.pg17 asserts the notice.
    'crm_notify_watchers',
    -- [TEST-MOD #4847] Work board alerts (M10) and late-task escalation (M42): Admin in-app plus a Host team-screen
    -- push, no SMS; both write an explicit NULL country_code, like crm_notify_watchers.
    'crm_4847_alert_notify',
    'crm_engine_escalate',
    -- [TEST-MOD #4847] M47: an unlinked WhatsApp chat alerts its owner (Admin in-app plus a Host team-screen push,
    -- no SMS); it writes an explicit NULL country_code. issue_4847_audit_fixes.implementor.pg17 asserts the alert.
    'whatsapp_4847_notify_unlinked',
    -- #3281 3e: the guest's "meeting point sent" row (in-app, push, email, SMS)
    -- writes mingla_e164_country(contact); issue_3281_3e_meeting_point.implementor.happy.pg17 (S-1) asserts it.
    'issue_3281_write_meeting_point'
  ];
  v_missing text;
BEGIN
  SELECT string_agg(d.proname, ', ' ORDER BY d.proname)
    INTO v_missing
  FROM issue_1529_discovered_producers d
  WHERE d.proname = ANY(populating)
    AND d.prosrc !~* 'country_code';

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION
      'issue_1529_populating_producer_omits_country_code__%', v_missing;
  END IF;
END;
$column_presence$;

-- ---------------------------------------------------------------------------
-- (6) THE SHARED HELPERS MUST EXIST AND BE USED.
--
--     A producer could satisfy (5) by writing its own private country guess —
--     which is how the repo ended up with three divergent copies of this rule
--     (#1529 F-7). Assert the SMS-bearing producers call the SHARED helper, so
--     derivation cannot fork again.
-- ---------------------------------------------------------------------------
DO $shared_helper$
DECLARE
  v_src text;
BEGIN
  IF to_regprocedure('public.mingla_e164_country(text)') IS NULL THEN
    RAISE EXCEPTION 'issue_1529_shared_country_helper_missing';
  END IF;
  IF to_regprocedure('public.mingla_e164_normalize(text)') IS NULL THEN
    RAISE EXCEPTION 'issue_1529_shared_normalize_helper_missing';
  END IF;

  SELECT prosrc INTO v_src
  FROM pg_proc WHERE oid = 'public.orch_1161_reservation_notify_outbox()'::regprocedure;
  IF v_src !~* 'mingla_e164_country' THEN
    RAISE EXCEPTION 'issue_1529_reservation_producer_does_not_use_shared_helper';
  END IF;

  SELECT prosrc INTO v_src
  FROM pg_proc WHERE oid = 'public.pg_notify_reminders_enqueue(int, text, int)'::regprocedure;
  IF v_src !~* 'mingla_e164_country' THEN
    RAISE EXCEPTION 'issue_1529_reminder_producer_does_not_use_shared_helper';
  END IF;

  -- The Stay producer must use BOTH: the country helper AND the normaliser,
  -- because without normalisation its SMS rows never reach a provider at all.
  SELECT prosrc INTO v_src
  FROM pg_proc WHERE oid = 'public.issue_1389_enqueue_stay_event()'::regprocedure;
  IF v_src !~* 'mingla_e164_country' THEN
    RAISE EXCEPTION 'issue_1529_stay_producer_does_not_use_shared_country_helper';
  END IF;
  IF v_src !~* 'mingla_e164_normalize' THEN
    RAISE EXCEPTION 'issue_1529_stay_producer_lost_e164_normalisation__ng_sms_unreachable';
  END IF;
END;
$shared_helper$;

-- ---------------------------------------------------------------------------
-- (7) THE EXEMPTION MUST BE EARNED — BEHAVIOURAL half. THE LOAD-BEARING ONE.
--
--     The drain-derived exemption is sound ONLY if such a row is genuinely
--     invisible to the GENERIC claim RPC (whose consumer reads country_code
--     straight off the row) and visible to the SOURCE-REFUND claim RPC (whose
--     consumer derives the country after resolving the recipient). If that ever
--     inverted, a country-less row would flow to the generic dispatcher and
--     #1529 would be back, on a money path.
--
--     Proven by CLAIMING, not by reading source text.
-- ---------------------------------------------------------------------------
INSERT INTO auth.users (
  id, instance_id, aud, role, email, created_at, updated_at
) VALUES (
  '00000000-1529-4ca7-8000-000000000001',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'audit-1529@example.test', now(), now()
);

INSERT INTO public.creator_accounts (id, email, created_at)
VALUES ('00000000-1529-4ca7-8000-000000000001',
        'audit-1529@example.test', now());

INSERT INTO public.brands (
  id, account_id, name, slug, default_currency, created_at, updated_at
) VALUES (
  '00000000-1529-4ca7-8000-000000000010',
  '00000000-1529-4ca7-8000-000000000001',
  'Issue 1529 Audit Brand', 'issue-1529-audit-brand', 'USD', now(), now()
);

INSERT INTO public.venue_listings (
  id, brand_id, slug, name, lat, lng, venue_category, claim_status
) VALUES (
  '00000000-1529-4ca7-8000-000000000011',
  '00000000-1529-4ca7-8000-000000000010',
  'issue1529audit', 'Issue 1529 Audit Venue', 6.45, 3.47,
  'restaurant', 'verified'
);

INSERT INTO public.source_refunds (
  id, source_type, source_id, subject_id, brand_id, venue_id, refund_kind,
  requested_by_type, reason, provider, currency, original_charge_cents,
  buyer_refund_requested_cents, buyer_refund_processed_cents, buyer_state,
  fee_reversal_required_cents, fee_reversal_processed_cents, fee_state,
  fee_leg_kind, financial_state, organizer_refund_liability_cents,
  platform_fee_absorption_cents, provider_payment_reference, idempotency_key,
  ops_status, attention_generation
) VALUES (
  '00000000-1529-4ca7-8000-000000000020',
  'venue_reservation',
  '00000000-1529-4ca7-8000-000000000030',
  '00000000-1529-4ca7-8000-000000000030',
  '00000000-1529-4ca7-8000-000000000010',
  '00000000-1529-4ca7-8000-000000000011',
  'venue_eligible_cancel', 'system', 'Issue 1529 exemption proof',
  'stripe', 'USD', 1000, 1000, 0, 'queued', 0, 0, 'not_required',
  'not_required', 'pending', 1000, 0,
  'pi_issue1529_audit', 'issue-1529-audit-refund', 'none', 1
);

-- A fresh database seeds the attention contract DISABLED at version 0.
-- Production runs it ENABLED at version 9, and the source-refund claim RPC
-- returns nothing unless that holds — so leaving the default would make
-- section (7) prove nothing at all.
UPDATE public.source_refund_attention_contract
   SET contract_version = 9, enabled = true, updated_at = now()
 WHERE singleton;

DO $exemption_earned$
DECLARE
  v_event   bigint;
  v_outbox  uuid := '00000000-1529-4ca7-8000-000000000040';
  v_generic integer;
  v_source  integer;
BEGIN
  INSERT INTO public.source_refund_events (
    refund_id, leg_type, event_key, event_type, to_state, actor_type
  ) VALUES (
    '00000000-1529-4ca7-8000-000000000020', 'buyer_refund',
    'issue-1529-audit-event', 'needs_attention', 'needs_attention', 'system'
  ) RETURNING id INTO v_event;

  -- A row in exactly the shape the exempt producer emits: contact NULL,
  -- country_code NULL, contract_version 9, a channel.
  INSERT INTO public.notification_outbox (
    id, category_key, user_id, contact, brand_id, payload, idempotency_key,
    status, channel, contract_version, attention_generation,
    source_refund_event_id, country_code
  ) VALUES (
    v_outbox, 'source_refund_buyer_state', NULL, NULL,
    '00000000-1529-4ca7-8000-000000000010', '{}'::jsonb,
    'issue-1529-audit-outbox', 'pending', 'sms', 9, 1, v_event, NULL
  );

  -- The GENERIC claim RPC must NOT see it. If it did, a row that structurally
  -- cannot carry a country would reach the dispatcher that reads the column
  -- directly — the exact shape of #1529, on a money path.
  SELECT count(*) INTO v_generic
  FROM public.claim_notification_outbox(25) c WHERE c.id = v_outbox;
  IF v_generic <> 0 THEN
    RAISE EXCEPTION
      'issue_1529_exemption_UNEARNED__source_refund_row_claimed_by_the_GENERIC_pool__its_country_would_be_read_as_NULL_off_the_row';
  END IF;

  -- The SOURCE-REFUND claim RPC MUST see it — otherwise the drain never runs
  -- and "derived at the drain" is a vacuous justification.
  SELECT count(*) INTO v_source
  FROM public.claim_source_refund_notification_outbox(
         25, 9, '00000000-1529-4ca7-8000-000000000099'::uuid, now()) c
  WHERE c.id = v_outbox;
  IF v_source <> 1 THEN
    RAISE EXCEPTION
      'issue_1529_exemption_UNEARNED__source_refund_row_NOT_claimed_by_the_source_pool__drain_derivation_is_unreachable_got_%',
      v_source;
  END IF;
END;
$exemption_earned$;

ROLLBACK;
