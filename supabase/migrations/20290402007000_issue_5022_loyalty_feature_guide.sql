-- Issue #5022: loyalty cards, step 2. Part 8: the Feature Guide entry (loyalty-card, planned).
--
-- Words only: one row in the guide and one line in its history. A second run adds
-- nothing, and a row that is already there is left exactly as it is. The status is
-- 'planned' because loyalty is switched off Mingla-wide; it turns Live only through a
-- complete release record and live check.
--
-- I-5022-LOYALTY-GUIDE (declared in feature guide test): the loyalty-card entry never claims loyalty is live, says it is switched off, and names the 30% limit and what does not work yet

BEGIN;

WITH new_entry AS (
  INSERT INTO public.product_capabilities(
    capability_key, title, outcome_summary, who_can_use, surfaces, how_to,
    limitations, support_wording, claimed_status, required_evidence_kinds, verification_due_at
  )
  SELECT g.capability_key, g.title, g.outcome_summary,
         ARRAY(SELECT jsonb_array_elements_text(g.who_can_use)),
         ARRAY(SELECT jsonb_array_elements_text(g.surfaces)),
         g.how_to, g.limitations, g.support_wording, 'planned',
         ARRAY['source', 'test', 'release_record', 'live_check'], NULL
    FROM jsonb_to_recordset($guide5022$[
      {
        "capability_key": "loyalty-card",
        "title": "Loyalty cards: visits, points and rewards",
        "outcome_summary": "A host gives people a reason to come back. Each brand has one loyalty card, with Visits (a stamp each day a guest turns up), Points (for money spent on tickets), or both. Guests collect when they are checked in. Buying a ticket and not going earns nothing. When a card is full, or a guest has enough points, they get the reward the host chose, such as a free drink, and staff hand it over at the event. Also called: stamp card, punch card, points card, rewards, regulars.",
        "how_to": "Hosts: start a program\n1. In the Host app or on host.usemingla.com, open Blast, then Loyalty.\n2. Pick Visits or Points. If one is already on the card, press \"Add a program\" first.\n3. Press \"Add a reward\", say what guests get and what it's worth, then press \"Use this reward\". Pick something staff can hand over.\n4. Fill in the usual spend and how much to give back. Mingla works out how many visits or points it takes and what it could cost.\n5. Press \"Save\", then \"Start it\". Press \"Start it\" again to confirm.\n\nHosts: change or stop a program\n6. Open the program and press \"Edit\". Press \"See what changes\", check it, then save.\n7. Press \"Stop new people\" to let only the people already collecting carry on. Press \"Close this program\", then \"Close and tell them\", to end it. \"Delete\" shows only while nobody is collecting.\n\nDoor staff: give a reward\n8. Check guests in as usual. Stamps and points land by themselves, and any reward that's ready shows with the guest's card. If a guest is already in, find them on the guest list and press \"Loyalty card\".\n9. Hand over the reward and press \"Given\". If you can't, press \"Can't give it now\" and pick a reason. The guest keeps the reward.\n\nHosts: fix a missing stamp\n10. If guests weren't scanned, open Loyalty within 7 days of the event and tick who came. For one person, open \"Regulars\", pick them and press \"Add a visit\". Guests who say a stamp is missing show on the Loyalty page too.\n\nGuests\n11. In the Mingla app, open Profile, then \"Loyalty cards\". It shows once you have a card.\n12. For a Visits reward, get checked in and staff hand it over. For a Points reward, open the card at the event, press \"Use\", then \"Use it now\", and show staff within 10 minutes.\n13. If a stamp is missing, open the card and press \"Missing a stamp?\". If staff marked a reward as given and you didn't get it, press \"I didn't get it\".\n\nMingla staff\n14. In Mingla Admin, open Orders and find Loyalty cards. Search for the brand, press \"Open\" and type a reason. Every look and change is logged.\n15. Owners and admins of Mingla Admin can press \"Change who has loyalty\" to set a brand to Off, Pilot or On. They can also stop new people, stop the clock, and add or take off a visit. Partners can only look.",
        "limitations": "Switched off Mingla-wide. Until Mingla turns it on, no host or guest sees it and nothing is collected. After that, Mingla turns it on one brand at a time.\n\nWho can do what: only the brand owner and brand admins can create, edit, start, stop or close a program. Event managers can fix visits and answer guests. Marketing and finance managers can only look. Mingla staff can't create or edit a host's program.\n\nThe 30% limit: a program that would take a card past 30% of sales can't start, and no change can push it higher. A card can still drift above 30% if guests spend less or hold older deals. Above 15%, the host sees a warning.\n\nGuests keep what they've been promised. A program people are collecting on can't be deleted. Worse terms on Visits never touch a card someone has already started, and worse terms on Points wait 90 days. When a program closes, guests get 90 days to finish and 90 more to use a reward.\n\nWhat does not work yet: using a reward at checkout (money off or a free ticket is not taken off the price), tills and menus, spend at a table, venue check-in, and trips and stays. Guests can't open their card on the web.\n\nRewards last at least 60 days and can be given only while the event is on, with an internet connection. Stamps and points end 12 months after the last visit. A refund takes back the points it earned.",
        "support_wording": "Loyalty cards aren't turned on yet, so hosts can't start one and guests can't collect. We can't promise a date.\n\nOnce they're on, for guests: your stamps and points land when you're checked in, not when you buy. Find your cards in the Mingla app under Profile, then Loyalty cards. If a stamp is missing, open the card and press \"Missing a stamp?\" so the host can check. If a host closes a program, you'll be told the last day to earn and the last day to use what you have.\n\nOnce they're on, for hosts: open Blast, then Loyalty. Only the brand owner and admins can create or change a program.",
        "who_can_use": ["Brand owner", "Brand admin", "Event manager", "Marketing manager", "Finance manager", "Scanner", "Guest with a Mingla account", "Mingla staff"],
        "surfaces": ["Mingla Host iOS", "Mingla Host Android", "Mingla Host web", "Mingla Explorer iOS", "Mingla Explorer Android", "Mingla web event and checkout pages", "Mingla Admin (admin.usemingla.com)"]
      }
    ]$guide5022$::jsonb) AS g(capability_key text, title text, outcome_summary text, how_to text, limitations text,
                             support_wording text, who_can_use jsonb, surfaces jsonb)
   WHERE NOT EXISTS (SELECT 1 FROM public.product_capabilities c WHERE c.capability_key = g.capability_key)
  RETURNING id, revision, claimed_status
)
INSERT INTO public.product_truth_audit(action, capability_id, metadata)
SELECT 'capability_saved', new_entry.id,
       jsonb_build_object('source', 'issue_5022_loyalty_feature_guide', 'issue', 5022,
                          'revision', new_entry.revision, 'claimed_status', new_entry.claimed_status, 'status_corrected', false)
  FROM new_entry;

COMMIT;
