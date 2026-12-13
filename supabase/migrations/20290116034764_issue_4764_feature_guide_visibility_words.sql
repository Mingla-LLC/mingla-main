-- Issue #4764 — the Feature Guide uses the new visibility words.
--
-- Forward-only content update (docs/runbooks/feature-guide.md) for five
-- existing entries: events-visibility, checkout-hidden-link, events-private,
-- rsvp-approvals and rsvp-create. The Host app now says "Anyone can find it",
-- "Only people with the link", "Guest list only" (coming soon), "Approve each
-- guest" and "Hide who's going" instead of Public / Unlisted / Private,
-- "Auto-approve / Approve each RSVP" and "Keep the guest list private", and
-- Ari answers how-to questions from this text.
--
-- Only title, outcome_summary, how_to, limitations and support_wording of
-- those five rows change. No claim, status, surface, evidence or review date
-- changes. Static SQL. Idempotent: a row is updated only while its text
-- differs from the seed, so a second run changes nothing and writes no audit
-- row. No guard can abort against existing rows (a missing key is skipped).

BEGIN;
SET LOCAL lock_timeout = '10s';

WITH seed AS (
  SELECT *
    FROM jsonb_to_recordset($guide$
[
  {
    "capability_key": "events-visibility",
    "title": "Who can see an event",
    "outcome_summary": "Hosts choose who can see an event: \"Anyone can find it\" (on the brand page and open to anyone) or \"Only people with the link\" (off the brand page; anyone with the link can open it and buy). \"Guest list only\" is coming soon. The same settings step also has \"Approve each guest\", \"Hide remaining count\" and \"Hide who's going\". Also called: public event, unlisted event, hidden event, visibility.",
    "how_to": "1. In the event wizard open the \"Settings\" step (or Manage event > \"Edit details\" > Settings on a live event).\n2. Under \"Who can see it\" choose \"Anyone can find it\" (\"On your brand page and open to anyone.\") or \"Only people with the link\" (\"Off your brand page. Anyone with the link can open it.\"). \"Guest list only\" is coming soon and cannot be picked yet.\n3. Optional switches: \"Approve each guest\", \"Hide remaining count\", \"Hide who's going\", \"In-person payments\".\n4. Publish, or save your changes. On a published event you can also change it from the \"Who can see it\" row on the event screen. Share the link from Manage event > \"Share event\".\nSame on iOS, Android and web.",
    "limitations": "\"Guest list only\" (coming soon) is shown but cannot be picked: the app says \"Guest list only isn't ready yet. Pick one of the two above.\" An older draft already set to Guest list only cannot be published until switched. \"Only people with the link\" is not secret: anyone who has the link can open and buy. A past or cancelled event shows who can see it but cannot be changed.",
    "support_wording": "In Mingla Host you can set an event to \"Anyone can find it\", so it shows on your brand page and anyone can open it, or \"Only people with the link\", so only people you send the link to can see it. \"Guest list only\" is coming soon, so please choose one of the other two for now."
  },
  {
    "capability_key": "checkout-hidden-link",
    "title": "Events sold by link only",
    "outcome_summary": "Sell tickets to an event that is not on your brand page: set who can see it to \"Only people with the link\" and only people with the link can see it and buy tickets. Search words: hidden event, unlisted event, private link, secret link, direct link tickets, link only, not on discovery.",
    "how_to": "Host app (iOS, Android, web): in the event creator's Settings step, under \"Who can see it\" choose \"Only people with the link\" (\"Off your brand page. Anyone with the link can open it.\"). Publish, then share the event's link (mingla web address /e/your-brand/your-event) with the people you want.\nBuyer: open the shared link and tap Get tickets; checkout works the same as for any other event.",
    "limitations": "Link-only events do not appear on the brand page or in discovery, but anyone who has the link can open it and buy, so it is not access control. To restrict who can buy, use a password-protected tier or the Eligible buyers setting instead. Separately, a single ticket tier can be set to \"Hidden, direct link only\" in the tier's Visibility picker, but hidden tiers are left off the online ticket list and the checkout refuses them, so they cannot currently be bought online. \"Guest list only\" is a different setting and is coming soon.",
    "support_wording": "To sell to a closed audience, set who can see the event to \"Only people with the link\" and share its link: it won't show on the brand page or in discovery, but anyone with the link can buy. Hiding an individual ticket type does not currently make it buyable from a link, so use a link-only event or a password-protected ticket instead."
  },
  {
    "capability_key": "events-private",
    "title": "Guest list only events (coming soon)",
    "outcome_summary": "Guest list only events (only guests the host adds can get in) are coming soon and not available on Mingla yet. Hosts who want a less public event can choose \"Only people with the link\", so only people with the link can see it.",
    "how_to": "There is no working guest-list-only flow yet. In the event wizard's Settings step, \"Who can see it\" shows \"Anyone can find it\", \"Only people with the link\" and \"Guest list only\", but Guest list only cannot be picked: the host sees \"Guest list only isn't ready yet. Pick one of the two above.\" Use \"Only people with the link\" (\"Off your brand page. Anyone with the link can open it.\") as the closest option, and share the link only with the intended guests. To invite people now, add a hidden ticket with a private link. \"Approve each guest\" is in the same settings step.",
    "limitations": "Switched off on purpose. The app constant is hard-set to off and the server's readiness check is frozen so it cannot return yes, so no Guest list only event can be published, viewed or bought even if the app is changed. \"Only people with the link\" is not invite-only: anyone who gets the link can open the page and buy. Older drafts saved as Guest list only stay selected but are blocked at Publish.",
    "support_wording": "Guest list only events are coming soon and not available on Mingla yet. Hosts can choose \"Only people with the link\", which keeps the event off the brand page so only people with the link can see it."
  },
  {
    "capability_key": "rsvp-approvals",
    "title": "Approve, decline or remove RSVPs",
    "outcome_summary": "Hosts who turn on \"Approve each guest\" review every RSVP before the guest is in. From the RSVP's Guests list they can approve or deny one person, approve everyone waiting at once, or remove a guest who was already confirmed. Approved guests get their RSVP pass (invite QR code); denied or removed guests are told by email or text. Also called: accept or reject RSVP, guest approval, manage guest list, kick a guest off the list.",
    "how_to": "1. Turn approvals on: in the RSVP wizard, go to the \"RSVP\" step and switch on \"Approve each guest\" (\"You say yes before anyone is in.\"), directly under \"Who can see it\". Guests then see \"Awaiting host approval\" until you act.\n2. After publishing, open the RSVP from Hub (Events) to reach its dashboard, then tap the \"Guests\" tile.\n3. The \"Pending\" section lists people waiting. Tap \"Approve\" or \"Deny\" on a row, or \"Approve all\" to approve everyone pending. If a guest limit is set, approving past it is refused, and \"Approve all\" skips people who no longer fit.\n4. To take a confirmed guest off the list, find them under \"Going\" and tap \"Remove\", then confirm \"Remove\". They are notified, and if you run a waitlist the next person is moved in automatically.\n5. Tap a guest's row to open their details (where they RSVP'd from, status, plus-ones, contact) with the same \"Approve\", \"Deny\" and \"Remove\" buttons.\nThe Guests screen works the same in the Mingla Host app on iOS and Android and on Mingla Host web. \"Maybe\" and \"Waitlist\" groups are shown for reference.",
    "limitations": "Only brand team members with the event manager role or higher (event manager, brand admin, brand owner) can see and act on the guest list; scanner, marketing and finance roles cannot. Approve and deny work on up to 100 selected guests at a time. Approvals apply to RSVP events only; ticketed events use their own order and guest tools. A denied or removed guest is notified, but their reason is not collected or sent. Hosts must publish the RSVP first.",
    "support_wording": "If \"Approve each guest\" is on for an RSVP, the host approves or declines each guest from the RSVP's Guests list in the Mingla Host app or on the web. Until then the guest sees that their RSVP is awaiting host approval, and they are notified when the host decides. Only the host's team members with event manager access or above can do this."
  },
  {
    "capability_key": "rsvp-create",
    "title": "Free RSVP events",
    "outcome_summary": "Hosts create a free RSVP event where guests reply Going, Maybe or Can't go instead of buying tickets. Hosts can set a guest limit, allow plus-ones, start a waitlist, approve each guest, hide who's going, and choose who can see it (\"Anyone can find it\" or \"Only people with the link\"; \"Guest list only\" is coming soon). Also called: free event, guest list, invite, RSVP page, free registration.",
    "how_to": "1. In Mingla Host, tap the \"+\" button on Home, Hub, Marketing or Account, choose \"Create event\", then \"RSVP event\". (The brand setup chooser also has an \"RSVP\" option.)\n2. Work through the steps: \"Basics\", \"When\", \"Where\", \"Cover\", \"RSVP\" and \"Preview\". The draft saves as you go.\n3. On the \"RSVP\" step set \"Limit the guest list\" and \"Max guests\", \"Allow guests to bring extras\", \"Start a waitlist when full\" (needs a guest limit), \"Let guests chip in\", \"Hide who's going\", \"Hide the spots-left count\", \"Who can see it\" (\"Anyone can find it\", \"Only people with the link\"; \"Guest list only\" is coming soon) and \"Approve each guest\". A new RSVP starts as \"Only people with the link\". For \"Anyone can find it\" you can also turn on \"Also show this on Mingla's discovery feed\".\n4. Tap \"Publish RSVP\" and confirm \"Publish\". If something is wrong the publish dialog stays open and shows the reason.\n5. After publishing, the RSVP dashboard has \"Guests\", \"Scan guests\", \"Scanners\", \"Edit\", \"Blasts\", \"Group chat\" and \"Public page\", plus \"Return RSVP to draft\" and \"Cancel RSVP\".\nGuests reply on the public page (web) or in the Mingla Explorer app. Works the same on Host iOS, Android and web.",
    "limitations": "Publishing needs the event manager role or higher on the brand. An RSVP shown on the discovery feed needs a future date and \"Anyone can find it\". \"Only people with the link\" RSVPs stay off the brand page and discovery feed. \"Guest list only\" is coming soon. Single date only. The \"Invite people\" step is not available yet, so it does not appear. An earlier publishing fault (#3047) is fixed in production. If publishing still fails, the publish dialog stays open and shows the reason. Chip-ins need a payout bank (see the chip-in entry).",
    "support_wording": "Hosts can create a free RSVP event from the + button in Mingla Host by choosing Create event, then RSVP event. Guests reply Going, Maybe or Can't go, and the host can limit numbers, allow plus-ones, run a waitlist, approve each guest or hide who's going. If the host sees an error when publishing, note the exact message and pass it to the engineering team."
  }
]
$guide$::jsonb) AS s(
      capability_key text,
      title text,
      outcome_summary text,
      how_to text,
      limitations text,
      support_wording text
    )
),
saved AS (
  UPDATE public.product_capabilities c
     SET title = s.title,
         outcome_summary = s.outcome_summary,
         how_to = s.how_to,
         limitations = s.limitations,
         support_wording = s.support_wording,
         revision = c.revision + 1,
         updated_at = now()
    FROM seed s
   WHERE c.capability_key = s.capability_key
     AND (c.title, c.outcome_summary, c.how_to, c.limitations, c.support_wording)
         IS DISTINCT FROM
         (s.title, s.outcome_summary, s.how_to, s.limitations, s.support_wording)
  RETURNING c.id, c.capability_key, c.revision
)
INSERT INTO public.product_truth_audit(action, capability_id, metadata)
SELECT 'capability_saved', saved.id,
       jsonb_build_object('source', 'issue_4764_feature_guide_visibility_words',
         'issue', 4764, 'capability_key', saved.capability_key,
         'revision', saved.revision)
  FROM saved;

COMMIT;
