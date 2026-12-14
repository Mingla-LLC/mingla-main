-- #4847 M32: setup packs, everything we need from a host by ICP (spec Part 2 sections J, K, L, O; Seth's decisions on
-- #4847, 12 Dec 2026: packs keyed by ICP + variant, anyone on the team edits and publishes, words start as drafts).
--
--   setup_items             the shared item library: every standard item (Logo, Opening hours, Tables, Ticket tiers…) is
--                           worded once, with its type, hint, example, where it lands in the Library and what it applies
--                           to on the brand page after staff review. Types: file, files, text, long_text, choice, multi,
--                           date, datetime, hours, rows, money, address, number, pointer (Payouts: never collected).
--   setup_packs             one pack per ICP and variant (restaurant_bar: Restaurant / café and Bar, lounge or club;
--                           trip_stay_host: Stay and Trip) plus Default (any ICP without its own pack).
--   setup_pack_versions     the pack's items (standard keys with needed / optional / off by default, or a custom item),
--                           the email words (subject, headline, words before and after the button, the button), the
--                           reminder email, the WhatsApp templates and the reminder days. Editing writes the draft
--                           (the newest unpublished version); Publish stamps it with who and when. A request keeps the
--                           version it was sent with (crm_upload_tokens holds a copy of its items, M33).
--   setup_template_states   the approval state of the two WhatsApp templates (mingla_setup_request,
--                           mingla_setup_reminder) as staff record it; Meta's own status wins when whatsapp_templates
--                           has synced it. Submitting the templates to Meta is Seth's.
--   RPCs (staff, crm_ctx())  setup_packs_list, setup_pack_get, setup_pack_save (the draft), setup_pack_publish,
--                           setup_template_set_state, setup_pack_for_card (the pack a card gets: main ICP + variant).
--
-- Seeded: 85 standard items, 10 packs as Draft v1 with the spec's words (all words wait for Seth's approval).
--
-- MINGLA-INVARIANT: I-SETUP-PACKS-NEVER-COLLECT-BANK-DETAILS | issue #4847 | no setup item asks for bank or payout
--   details: the Payouts item is a pointer (kind pointer, no input), and setup_pack_save refuses a custom item whose
--   words ask for a bank, account, IBAN, routing or sort code. Test: issue_4847_setup_packs.implementor.pg17.test.sql.
-- MINGLA-INVARIANT: I-SETUP-PACK-PUBLISH-KEEPS-SENT-VERSIONS | issue #4847 | Publish makes a new version and never
--   changes a published one; requests keep the version (and the item copy) they were sent with. Test:
--   issue_4847_setup_packs.implementor.pg17.test.sql.
--
-- Probe M32:
--   before: select to_regclass('public.setup_packs');  -- NULL
--   after:  select count(*) from public.setup_packs;   -- 10
-- Rollback: DROP every function named setup_pack* / setup_template_set_state / setup_items_json; DROP TABLE
--   setup_template_states, setup_pack_versions, setup_packs, setup_items.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ───────────────────────────── tables ─────────────────────────────
CREATE TABLE public.setup_items (
  key         text PRIMARY KEY,
  section     text NOT NULL,
  label       text NOT NULL,
  hint        text,
  example     text,
  kind        text NOT NULL,
  options     jsonb NOT NULL DEFAULT '{}'::jsonb,
  lands_in    jsonb NOT NULL DEFAULT '{}'::jsonb,
  auto        text,
  position    integer NOT NULL DEFAULT 0,
  updated_by  text NOT NULL DEFAULT 'system@usemingla.com',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT setup_items_key_check CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  CONSTRAINT setup_items_section_check CHECK (section IN ('page','offering','team','payouts')),
  CONSTRAINT setup_items_label_check CHECK (char_length(btrim(label)) BETWEEN 1 AND 80),
  CONSTRAINT setup_items_hint_check CHECK (hint IS NULL OR char_length(hint) <= 200),
  CONSTRAINT setup_items_example_check CHECK (example IS NULL OR char_length(example) <= 200),
  CONSTRAINT setup_items_kind_check CHECK (kind IN ('file','files','text','long_text','choice','multi','date','datetime',
                                                    'hours','rows','money','address','number','pointer')),
  CONSTRAINT setup_items_options_check CHECK (jsonb_typeof(options) = 'object' AND octet_length(options::text) <= 4000),
  CONSTRAINT setup_items_lands_check CHECK (jsonb_typeof(lands_in) = 'object'),
  CONSTRAINT setup_items_auto_check CHECK (auto IS NULL OR auto IN ('brand_name','brand_logo','brand_cover','brand_tagline',
                                           'brand_bio','brand_address','brand_hours','brand_contact_email','brand_contact_phone',
                                           'brand_links','brand_team','payouts'))
);

CREATE TABLE public.setup_packs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  icp             text,
  variant         text NOT NULL DEFAULT '',
  label           text NOT NULL,
  position        integer NOT NULL DEFAULT 0,
  current_version integer,
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT setup_packs_variant_check CHECK (variant ~ '^[a-z_]{0,30}$'),
  CONSTRAINT setup_packs_label_check CHECK (char_length(btrim(label)) BETWEEN 1 AND 60),
  CONSTRAINT setup_packs_default_check CHECK (icp IS NOT NULL OR variant = '')
);
CREATE UNIQUE INDEX setup_packs_key ON public.setup_packs (COALESCE(icp, ''), variant) WHERE archived_at IS NULL;

CREATE TABLE public.setup_pack_versions (
  pack_id       uuid NOT NULL REFERENCES public.setup_packs(id) ON DELETE CASCADE,
  version       integer NOT NULL CHECK (version >= 1),
  items         jsonb NOT NULL,
  email         jsonb NOT NULL,
  reminder      jsonb NOT NULL,
  whatsapp      jsonb NOT NULL,
  reminders     jsonb NOT NULL,
  note          text,
  published_at  timestamptz,
  published_by  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    text NOT NULL,
  PRIMARY KEY (pack_id, version),
  CONSTRAINT setup_pack_versions_items_check CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) BETWEEN 1 AND 40
                                                    AND octet_length(items::text) <= 40000),
  CONSTRAINT setup_pack_versions_email_check CHECK (jsonb_typeof(email) = 'object' AND octet_length(email::text) <= 40000),
  CONSTRAINT setup_pack_versions_reminder_check CHECK (jsonb_typeof(reminder) = 'object' AND octet_length(reminder::text) <= 40000),
  CONSTRAINT setup_pack_versions_whatsapp_check CHECK (jsonb_typeof(whatsapp) = 'object'),
  CONSTRAINT setup_pack_versions_reminders_check CHECK (jsonb_typeof(reminders) = 'object'),
  CONSTRAINT setup_pack_versions_note_check CHECK (note IS NULL OR char_length(note) <= 300),
  CONSTRAINT setup_pack_versions_published_pair CHECK ((published_at IS NULL) = (published_by IS NULL))
);
-- One draft at a time per pack.
CREATE UNIQUE INDEX setup_pack_versions_one_draft ON public.setup_pack_versions (pack_id) WHERE published_at IS NULL;

CREATE TABLE public.setup_template_states (
  name        text PRIMARY KEY CHECK (name ~ '^[a-z0-9_]{1,60}$'),
  state       text NOT NULL DEFAULT 'not_submitted' CHECK (state IN ('not_submitted','pending','approved','rejected')),
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.setup_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.setup_packs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.setup_pack_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.setup_template_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.setup_items, public.setup_packs, public.setup_pack_versions, public.setup_template_states
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.setup_items, public.setup_packs, public.setup_pack_versions, public.setup_template_states TO service_role;
COMMENT ON TABLE public.setup_packs IS
  'Issue #4847 M32. One setup pack per ICP and variant (plus Default): the items, words and reminders of a setup request. Versions in setup_pack_versions; a request keeps its version.';

-- A setup request is a crm_upload_tokens row (the "What we need" link grows up, spec L): it keeps the pack version
-- and a copy of the items it asks for, how and when it was sent, opened and finished. Only the sha256 of the link's
-- code is the key; link_code keeps the 12-character code for staff (Copy link on the card), in a table nobody but the
-- service role can read.
ALTER TABLE public.crm_upload_tokens
  ADD COLUMN id               uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN kind             text NOT NULL DEFAULT 'what_we_need',
  ADD COLUMN pack_id          uuid REFERENCES public.setup_packs(id) ON DELETE SET NULL,
  ADD COLUMN pack_version     integer,
  ADD COLUMN pack_label       text,
  ADD COLUMN link_code        text,
  ADD COLUMN channels         text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN sent_via         text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN sender_email     text,
  ADD COLUMN send_key         uuid,
  ADD COLUMN sent_at          timestamptz,
  ADD COLUMN email_log_id     uuid,
  ADD COLUMN gmail_thread_id  text,
  ADD COLUMN first_opened_at  timestamptz,
  ADD COLUMN last_opened_at   timestamptz,
  ADD COLUMN last_activity_at timestamptz,
  ADD COLUMN finished_at      timestamptz,
  ADD COLUMN revoked_at       timestamptz,
  ADD COLUMN revoked_reason   text,
  ADD COLUMN reminders_sent   integer NOT NULL DEFAULT 0,
  ADD COLUMN last_reminder_at timestamptz,
  ADD COLUMN call_task_at     timestamptz,
  ADD COLUMN expiry_task_at   timestamptz,
  ADD COLUMN reviewed_at      timestamptz,
  ADD CONSTRAINT crm_upload_tokens_id_key UNIQUE (id),
  ADD CONSTRAINT crm_upload_tokens_send_key_key UNIQUE (send_key),
  ADD CONSTRAINT crm_upload_tokens_kind_check CHECK (kind IN ('what_we_need','setup')),
  ADD CONSTRAINT crm_upload_tokens_code_check CHECK (link_code IS NULL OR link_code ~ '^[A-Za-z0-9]{12}$'),
  ADD CONSTRAINT crm_upload_tokens_channels_check CHECK (channels <@ ARRAY['email','whatsapp']::text[]
                                                         AND sent_via <@ ARRAY['email','whatsapp','whatsapp_manual','link']::text[]),
  ADD CONSTRAINT crm_upload_tokens_setup_check CHECK (kind = 'what_we_need' OR (pack_version IS NOT NULL AND link_code IS NOT NULL)),
  ADD CONSTRAINT crm_upload_tokens_reason_check CHECK (revoked_reason IS NULL OR char_length(revoked_reason) <= 200);
CREATE INDEX crm_upload_tokens_open ON public.crm_upload_tokens (record_id, created_at DESC) WHERE revoked_at IS NULL AND kind = 'setup';

INSERT INTO public.setup_template_states (name, state, updated_by) VALUES
  ('mingla_setup_request', 'not_submitted', 'system@usemingla.com'),
  ('mingla_setup_reminder', 'not_submitted', 'system@usemingla.com');

-- ───────────────────────────── the item library ─────────────────────────────
INSERT INTO public.setup_items (key, section, label, hint, example, kind, options, lands_in, auto, position) VALUES
  -- Your page (J)
  ('business_name','page','Business name','As guests should see it','Lantern Room','text','{"max_len":80}',
   '{"apply":"name","words":"Brand name"}','brand_name',10),
  ('logo','page','Logo','PNG or JPG, square works best','lantern-logo.png','file','{"accept":"image"}',
   '{"group":"brand_assets","sub":"logo","apply":"logo","words":"Brand assets › Logo, brand logo"}','brand_logo',20),
  ('cover','page','Cover photo or short video','A wide photo, or a video up to 100 MB','hall-evening.jpg','file','{"accept":"image_video"}',
   '{"group":"brand_assets","sub":"photos","apply":"cover","words":"Brand assets › Photos, brand cover"}','brand_cover',30),
  ('photos','page','Photos','The room, the food, people. 5 or more.','6 photos','files','{"accept":"image","min":5,"max":20}',
   '{"group":"brand_assets","sub":"photos","apply":"brief","words":"Brand assets › Photos, gallery"}',NULL,40),
  ('tagline','page','One-line tagline','What you are, in one line','Candlelit suppers in Lekki','text','{"max_len":80}',
   '{"apply":"tagline","words":"Brand tagline"}','brand_tagline',50),
  ('about','page','About','Who you are and what a visit feels like','Six courses, candles, good records.','long_text','{"max_len":600}',
   '{"apply":"bio","words":"Brand about"}','brand_bio',60),
  ('address','page','Address','Where guests go','12 Demo Road, Lagos','address','{}',
   '{"apply":"address","words":"Brand address and map pin"}','brand_address',70),
  ('hours','page','Opening hours','The days and times you are open','Tue–Sun 18:00–23:00','hours','{}',
   '{"apply":"hours","words":"Brand opening hours"}','brand_hours',80),
  ('guest_email','page','Email for guests','Shown to guests on your page','bookings@lanternroom.example','text','{"format":"email","max_len":120}',
   '{"apply":"contact_email","words":"Brand contact email"}','brand_contact_email',90),
  ('guest_phone','page','Phone for guests','Shown to guests on your page','+234 800 000 0000','text','{"format":"phone","max_len":30}',
   '{"apply":"contact_phone","words":"Brand contact phone"}','brand_contact_phone',100),
  ('links','page','Links','Instagram, TikTok, your website','instagram.com/lanternroom.demo','rows',
   '{"max":8,"columns":[{"key":"url","label":"Link","kind":"text"}]}',
   '{"apply":"links","words":"Brand links"}','brand_links',110),
  -- Your team
  ('team','team','Who manages bookings','Their emails; we invite them to your brand','events@lanternroom.example','rows',
   '{"max":10,"none_label":"Just me for now","columns":[{"key":"email","label":"Email","kind":"email"},{"key":"role","label":"What they do","kind":"text"}]}',
   '{"apply":"brief","words":"Brand team invites"}','brand_team',120),
  -- Getting paid: a pointer only, never collected.
  ('payouts','payouts','Getting paid','Set this up in the Mingla Host app › Payouts. We never ask for bank details here.',NULL,'pointer','{}',
   '{"words":"In the Host app"}','payouts',130),
  -- Restaurant / café (K)
  ('menu','offering','Menu','A PDF or photos of it','december-menu.pdf','files','{"accept":"any","min":1,"max":10}',
   '{"group":"brand_assets","sub":"menu","apply":"brief","words":"Brand assets › Menu, menu built by staff"}',NULL,200),
  ('price_range','offering','Price range','About what a guest spends','₦₦','choice','{"choices":["₦","₦₦","₦₦₦"]}',
   '{"apply":"brief","words":"Venue price range"}',NULL,210),
  ('tables','offering','Tables','How many of each size','2 seats × 6, 4 seats × 4','rows',
   '{"max":12,"add_label":"Add a size","columns":[{"key":"seats","label":"Seats","kind":"number"},{"key":"count","label":"How many","kind":"number"}]}',
   '{"apply":"brief","words":"Venue tables"}',NULL,220),
  ('party_size','offering','Biggest party','The most people one booking can be','10','number','{"min":1,"max":500}',
   '{"apply":"brief","words":"Booking capacity rules"}',NULL,230),
  ('book_ahead','offering','How far ahead guests can book',NULL,'30 days','choice','{"choices":["7 days","14 days","30 days","60 days","90 days"]}',
   '{"apply":"brief","words":"Booking horizon"}',NULL,240),
  ('deposit','offering','Deposit or no-show fee','Leave it empty if you don''t take one','₦5,000 a person, refundable to 24 h','money','{"note":true}',
   '{"apply":"brief","words":"Reservation fee and cancellation"}',NULL,250),
  ('dietary_vibe','offering','Dietary and vibe',NULL,'Vegetarian options, Date night','multi',
   '{"choices":["Vegetarian options","Vegan options","Halal","Date night","Groups","Live music","Outdoor seating"]}',
   '{"apply":"brief","words":"Venue facets"}',NULL,260),
  ('private_room','offering','Private dining room','How many it seats. Leave it empty if you don''t have one','14','number','{"min":1,"max":500}',
   '{"apply":"brief","words":"Venue spaces"}',NULL,270),
  -- Bar, lounge or club
  ('nights','offering','Nights you open, door times',NULL,'Thu–Sat 21:00–03:00','hours','{}',
   '{"apply":"hours","words":"Brand opening hours"}',NULL,300),
  ('guest_list','offering','Guest list','Do you run one? Who gets on, until when','Free before 23:00','long_text','{"max_len":400}',
   '{"apply":"brief","words":"Guest list terms"}',NULL,310),
  ('table_min_spend','offering','Tables and minimum spend',NULL,'VIP booth, 6, ₦300k','rows',
   '{"max":12,"add_label":"Add a table","columns":[{"key":"name","label":"Table","kind":"text"},{"key":"seats","label":"Seats","kind":"number"},{"key":"min_spend","label":"Minimum spend","kind":"text"}]}',
   '{"apply":"brief","words":"Venue price options"}',NULL,320),
  ('age_limit','offering','Age limit',NULL,'21+','choice','{"choices":["All ages","18+","21+"]}',
   '{"apply":"brief","words":"Listing rules"}',NULL,330),
  ('dress_code','offering','Dress code',NULL,'Smart casual','text','{"max_len":120}',
   '{"apply":"brief","words":"Listing rules"}',NULL,340),
  ('weekly_night','offering','A weekly night to sell first','Its name and the day','Afro House Fridays','text','{"max_len":120}',
   '{"apply":"brief","words":"Build brief, event draft"}',NULL,350),
  -- Venue or gallery
  ('spaces','offering','Spaces for hire',NULL,'Main hall, 80 seated, 150 standing','rows',
   '{"max":10,"add_label":"Add a space","columns":[{"key":"name","label":"Space","kind":"text"},{"key":"seated","label":"Seated","kind":"number"},{"key":"standing","label":"Standing","kind":"number"}]}',
   '{"apply":"brief","words":"Venue spaces"}',NULL,400),
  ('floor_plan','offering','Layout or floor plan','A picture or a PDF of how the room is laid out','layout.pdf','files','{"accept":"any","min":1,"max":5}',
   '{"group":"documents","apply":"brief","words":"Documents, layout"}',NULL,410),
  ('space_photos','offering','Photos of each space','3 or more for each space','9 photos','files','{"accept":"image","min":3,"max":30}',
   '{"group":"brand_assets","sub":"photos","apply":"brief","words":"Brand assets › Photos, space photos"}',NULL,420),
  ('hire_rates','offering','Hire rates','For each space, by the hour or the day','Main hall, ₦250k a day','rows',
   '{"max":10,"columns":[{"key":"space","label":"Space","kind":"text"},{"key":"rate","label":"Rate","kind":"text"}]}',
   '{"apply":"brief","words":"Venue price options"}',NULL,430),
  ('amenities','offering','Amenities',NULL,'Sound system, step-free','multi',
   '{"choices":["Sound system","Projector","Kitchen","Bar","Parking","Step-free access","Air conditioning"]}',
   '{"apply":"brief","words":"Space amenities"}',NULL,440),
  ('house_rules','offering','Damage deposit and house rules',NULL,'₦100k deposit, no confetti','long_text','{"max_len":600}',
   '{"apply":"brief","words":"Booking settings and rules"}',NULL,450),
  -- Event organiser
  ('event_name','offering','Event name',NULL,'Harmattan Rooftop Sessions','text','{"max_len":120}',
   '{"apply":"brief","words":"Event draft title"}',NULL,500),
  ('event_when','offering','Date and time','The first date. Say if it repeats in the description','Sat 27 Dec, 18:00','datetime','{}',
   '{"apply":"brief","words":"Event dates"}',NULL,510),
  ('event_venue','offering','Venue and address',NULL,'Harmattan Club, Lagos','address','{}',
   '{"apply":"brief","words":"Event location"}',NULL,520),
  ('event_cover','offering','Event cover','A photo or a short video','rooftop.mp4','file','{"accept":"image_video"}',
   '{"group":"brand_assets","sub":"photos","apply":"brief","words":"Event cover"}',NULL,530),
  ('event_description','offering','Description',NULL,'Live sets at sunset','long_text','{"max_len":1000}',
   '{"apply":"brief","words":"Event description"}',NULL,540),
  ('ticket_tiers','offering','Ticket tiers',NULL,'Early ₦10,000 × 100 · General ₦15,000 × 300','rows',
   '{"max":10,"add_label":"Add a tier","columns":[{"key":"name","label":"Tier","kind":"text"},{"key":"price","label":"Price","kind":"text"},{"key":"quantity","label":"How many","kind":"number"}]}',
   '{"apply":"brief","words":"Ticket types"}',NULL,550),
  ('capacity','offering','Capacity','The most people at once','400','number','{"min":1,"max":100000}',
   '{"apply":"brief","words":"Event settings"}',NULL,560),
  ('lineup','offering','Line-up or hosts',NULL,'DJ Demo, MC Demo','rows',
   '{"max":12,"columns":[{"key":"name","label":"Name","kind":"text"},{"key":"link","label":"Link","kind":"text"}]}',
   '{"apply":"brief","words":"Description block"}',NULL,570),
  ('refund_policy','offering','Refund policy',NULL,'Refunds up to 7 days before','choice',
   '{"choices":["No refunds","Refunds up to 7 days before","Refunds up to 24 hours before"]}',
   '{"apply":"brief","words":"Refund setting"}',NULL,580),
  ('past_photos','offering','Photos from past events',NULL,'10 photos','files','{"accept":"image","min":1,"max":20}',
   '{"group":"brand_assets","sub":"photos","apply":"brief","words":"Brand assets › Photos"}',NULL,590),
  -- Community host
  ('gathering','offering','The gathering','What it is, in a few words','Sunday Run Club','text','{"max_len":120}',
   '{"apply":"brief","words":"Event or RSVP title"}',NULL,600),
  ('how_often','offering','How often, and when',NULL,'Every Sunday 07:00','text','{"max_len":120}',
   '{"apply":"brief","words":"Dates"}',NULL,610),
  ('gathering_where','offering','Where',NULL,'Demo Park, Lagos','address','{}',
   '{"apply":"brief","words":"Location"}',NULL,620),
  ('rsvp_type','offering','Free RSVP or paid',NULL,'Free','choice','{"choices":["Free RSVP","Paid"]}',
   '{"apply":"brief","words":"RSVP or ticket"}',NULL,630),
  ('rsvp_price','offering','Price, if paid',NULL,'₦2,000 for coffee','money','{"note":true}',
   '{"apply":"brief","words":"Ticket price"}',NULL,640),
  ('member_questions','offering','Questions for members',NULL,'Your pace?','rows',
   '{"max":6,"columns":[{"key":"question","label":"Question","kind":"text"}]}',
   '{"apply":"brief","words":"RSVP form"}',NULL,650),
  ('community_photos','offering','Community photos',NULL,'6 photos','files','{"accept":"image","min":1,"max":20}',
   '{"group":"brand_assets","sub":"photos","apply":"brief","words":"Brand assets › Photos"}',NULL,660),
  -- Experience host
  ('exp_name','offering','Experience name',NULL,'Lagoon kayak at dawn','text','{"max_len":120}',
   '{"apply":"brief","words":"Experience draft"}',NULL,700),
  ('exp_what','offering','What happens',NULL,'We paddle out at first light…','long_text','{"max_len":1000}',
   '{"apply":"brief","words":"Experience description"}',NULL,710),
  ('stops','offering','Stops',NULL,'Jetty 15 min · Lagoon 60 min','rows',
   '{"max":12,"add_label":"Add a stop","columns":[{"key":"stop","label":"Stop","kind":"text"},{"key":"minutes","label":"Minutes","kind":"number"}]}',
   '{"apply":"brief","words":"Experience stops"}',NULL,720),
  ('meeting_point','offering','Meeting point',NULL,'Demo Jetty, Lagos','address','{}',
   '{"apply":"brief","words":"Meeting point"}',NULL,730),
  ('group_size','offering','Group size',NULL,'2–8','text','{"max_len":40}',
   '{"apply":"brief","words":"Pricing"}',NULL,740),
  ('price_pp','offering','Price per person',NULL,'₦35,000','money','{}',
   '{"apply":"brief","words":"Pricing"}',NULL,750),
  ('sessions','offering','Sessions','The days and times you run it','Sat & Sun 06:30','text','{"max_len":160}',
   '{"apply":"brief","words":"Recurrence"}',NULL,760),
  ('included','offering','What''s included',NULL,'Kayak, life vest','rows',
   '{"max":12,"columns":[{"key":"item","label":"Item","kind":"text"}]}',
   '{"apply":"brief","words":"Inclusions"}',NULL,770),
  ('bring','offering','What to bring',NULL,'Water','rows',
   '{"max":12,"columns":[{"key":"item","label":"Item","kind":"text"}]}',
   '{"apply":"brief","words":"Inclusions"}',NULL,780),
  ('cancel_policy','offering','Cancellation policy',NULL,'Full refund to 48 h','choice',
   '{"choices":["Full refund to 48 h","Full refund to 24 h","No refunds"]}',
   '{"apply":"brief","words":"Policy"}',NULL,790),
  -- Stay
  ('property_type','offering','Property type',NULL,'Boutique hotel','choice',
   '{"choices":["Boutique hotel","Hotel","Resort","Guesthouse","Apartment","Villa"]}',
   '{"apply":"brief","words":"Stay settings"}',NULL,800),
  ('room_types','offering','Room types',NULL,'Deluxe King, sleeps 2, 1 king bed, 6 rooms','rows',
   '{"max":12,"add_label":"Add a room type","columns":[{"key":"name","label":"Room","kind":"text"},{"key":"sleeps","label":"Sleeps","kind":"number"},{"key":"beds","label":"Beds","kind":"text"},{"key":"count","label":"How many","kind":"number"}]}',
   '{"apply":"brief","words":"Stay offerings and units"}',NULL,810),
  ('room_photos','offering','Photos of each room','3 or more for each room type','9 photos','files','{"accept":"image","min":3,"max":40}',
   '{"group":"brand_assets","sub":"photos","apply":"brief","words":"Brand assets › Photos, room photos"}',NULL,820),
  ('nightly_rate','offering','Nightly rate for each room',NULL,'Deluxe King, ₦120k','rows',
   '{"max":12,"columns":[{"key":"room","label":"Room","kind":"text"},{"key":"rate","label":"Rate a night","kind":"text"}]}',
   '{"apply":"brief","words":"Stay prices"}',NULL,830),
  ('check_in_out','offering','Check-in and check-out times',NULL,'14:00 and 11:00','text','{"max_len":60}',
   '{"apply":"brief","words":"Stay settings"}',NULL,840),
  ('stay_rules','offering','House rules',NULL,'No parties','long_text','{"max_len":600}',
   '{"apply":"brief","words":"Stay rules"}',NULL,850),
  ('stay_amenities','offering','Amenities',NULL,'Pool, Wi-Fi','multi',
   '{"choices":["Pool","Wi-Fi","Parking","Breakfast","Gym","Air conditioning","Step-free rooms"]}',
   '{"apply":"brief","words":"Stay rules"}',NULL,860),
  ('arrival','offering','Arrival instructions',NULL,'Gate code on arrival','long_text','{"max_len":600}',
   '{"apply":"brief","words":"Stay rules"}',NULL,870),
  ('stay_cancel','offering','Cancellation policy',NULL,'Free to 72 h','choice',
   '{"choices":["Free to 72 h","Free to 24 h","No refunds"]}',
   '{"apply":"brief","words":"Stay policy"}',NULL,880),
  ('min_stay','offering','Minimum stay, in nights',NULL,'2','number','{"min":1,"max":60}',
   '{"apply":"brief","words":"Stay policy"}',NULL,890),
  -- Trip
  ('trip_name','offering','Trip name',NULL,'Harmattan Coast Weekend','text','{"max_len":120}',
   '{"apply":"brief","words":"Trip draft"}',NULL,900),
  ('trip_start','offering','First day',NULL,'9 Jan','date','{}','{"apply":"brief","words":"Trip dates"}',NULL,910),
  ('trip_end','offering','Last day',NULL,'11 Jan','date','{}','{"apply":"brief","words":"Trip dates"}',NULL,920),
  ('day_by_day','offering','Day by day',NULL,'Day 1: arrive, beach dinner','rows',
   '{"max":21,"add_label":"Add a day","columns":[{"key":"day","label":"Day","kind":"text"},{"key":"plan","label":"Plan","kind":"text"}]}',
   '{"apply":"brief","words":"Trip days"}',NULL,930),
  ('trip_included','offering','Included',NULL,'Transport, 2 nights','rows',
   '{"max":12,"columns":[{"key":"item","label":"Item","kind":"text"}]}','{"apply":"brief","words":"Trip inclusions"}',NULL,940),
  ('trip_not_included','offering','Not included',NULL,'Flights','rows',
   '{"max":12,"columns":[{"key":"item","label":"Item","kind":"text"}]}','{"apply":"brief","words":"Trip inclusions"}',NULL,950),
  ('trip_price','offering','Price per traveller',NULL,'₦450,000','money','{}','{"apply":"brief","words":"Trip pricing"}',NULL,960),
  ('deposit_plan','offering','Deposit or payment plan',NULL,'30% deposit','choice',
   '{"choices":["Pay in full","30% deposit","50% deposit"]}','{"apply":"brief","words":"Payment plan"}',NULL,970),
  ('booking_deadline','offering','Booking deadline',NULL,'2 Jan','date','{}','{"apply":"brief","words":"Trip settings"}',NULL,980),
  ('max_travellers','offering','Most travellers',NULL,'16','number','{"min":1,"max":1000}','{"apply":"brief","words":"Trip settings"}',NULL,990),
  ('traveller_questions','offering','Questions for travellers',NULL,'Passport name, allergies','rows',
   '{"max":8,"columns":[{"key":"question","label":"Question","kind":"text"}]}','{"apply":"brief","words":"Trip intake"}',NULL,1000),
  -- Partner org
  ('bring_want','offering','What you bring, and what you want',NULL,'Members, a venue, sponsorship','long_text','{"max_len":1000}',
   '{"apply":"brief","words":"Note on the card"}',NULL,1100),
  ('first_collab','offering','A first collaboration','What and roughly when','A co-hosted mixer in February','text','{"max_len":160}',
   '{"apply":"brief","words":"Build brief"}',NULL,1110),
  -- Default
  ('offering_words','offering','Your first offering, in your words','What you want to sell or host first','A supper club on Fridays','long_text','{"max_len":1500}',
   '{"apply":"brief","words":"Build brief"}',NULL,1200),
  ('offering_files','offering','Anything that helps','Photos, a flyer, a menu','flyer.pdf','files','{"accept":"any","min":1,"max":10}',
   '{"group":"documents","apply":"brief","words":"Documents"}',NULL,1210);

-- ───────────────────────────── the packs ─────────────────────────────
-- The default words (drafts until Seth approves them).
CREATE FUNCTION public.setup_pack_default_email() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'subject', 'Let''s get {business} live',
    'headline', 'Let''s get {business} live',
    'before', jsonb_build_array(
      jsonb_build_object('type','rich_text','html','<p>Hi {first_name},</p>'),
      jsonb_build_object('type','rich_text','html','<p>Here is your Mingla setup page. We use it to build your page and your first offering, and you check it before anything goes public.</p>'),
      jsonb_build_object('type','rich_text','html','<p>It takes about 15 minutes, saves as you go, and needs no sign-in.</p>')),
    'button', 'Open your setup page',
    'after', jsonb_build_array(
      jsonb_build_object('type','rich_text','html','<p>Or reply to this email with photos and files.</p>'),
      jsonb_build_object('type','rich_text','html','<p>Bank details go in the Mingla Host app, never by email.</p>'),
      jsonb_build_object('type','rich_text','html','<p>{owner_first_name}, Mingla</p>')))
$$;

CREATE FUNCTION public.setup_pack_default_reminder() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'subject', 'Your setup page for {business}',
    'headline', 'Ready when you are',
    'before', jsonb_build_array(
      jsonb_build_object('type','rich_text','html','<p>Hi {first_name},</p>'),
      jsonb_build_object('type','rich_text','html','<p>Your setup page for {business} is still open. It saves as you go, so you can pick up where you left off.</p>')),
    'button', 'Open your setup page',
    'after', jsonb_build_array(
      jsonb_build_object('type','rich_text','html','<p>Or reply to this email with photos and files.</p>'),
      jsonb_build_object('type','rich_text','html','<p>{owner_first_name}, Mingla</p>')))
$$;

INSERT INTO public.setup_packs (id, icp, variant, label, position) VALUES
  ('48470032-0000-4000-a000-000000000001', 'restaurant_bar', 'restaurant', 'Restaurant / café', 10),
  ('48470032-0000-4000-a000-000000000002', 'restaurant_bar', 'bar', 'Bar, lounge or club', 20),
  ('48470032-0000-4000-a000-000000000003', 'venue_gallery', '', 'Venue or gallery', 30),
  ('48470032-0000-4000-a000-000000000004', 'event_organizer', '', 'Event organiser', 40),
  ('48470032-0000-4000-a000-000000000005', 'community_host', '', 'Community host', 50),
  ('48470032-0000-4000-a000-000000000006', 'experience_host', '', 'Experience host', 60),
  ('48470032-0000-4000-a000-000000000007', 'trip_stay_host', 'stay', 'Stay', 70),
  ('48470032-0000-4000-a000-000000000008', 'trip_stay_host', 'trip', 'Trip', 80),
  ('48470032-0000-4000-a000-000000000009', 'partner_org', '', 'Partner org', 90),
  ('48470032-0000-4000-a000-000000000010', NULL, '', 'Default', 100);

-- Items: [key, needed, off by default]. Your page first, then the first offering, the team and Payouts.
WITH packs(id, items) AS (VALUES
  ('48470032-0000-4000-a000-000000000001'::uuid, '[["business_name",1,0],["logo",1,0],["cover",1,0],["photos",1,0],["tagline",0,0],["about",1,0],["address",1,0],["hours",1,0],["guest_email",0,1],["guest_phone",0,1],["links",0,0],["menu",1,0],["price_range",1,0],["tables",1,0],["party_size",1,0],["book_ahead",1,0],["deposit",0,0],["dietary_vibe",0,1],["private_room",0,1],["floor_plan",1,0],["team",1,0],["payouts",0,0]]'::jsonb),
  ('48470032-0000-4000-a000-000000000002', '[["business_name",1,0],["logo",1,0],["cover",1,0],["photos",1,0],["tagline",0,0],["about",1,0],["address",1,0],["guest_email",0,1],["guest_phone",0,1],["links",0,0],["nights",1,0],["guest_list",1,0],["table_min_spend",0,0],["age_limit",1,0],["dress_code",1,0],["weekly_night",0,0],["team",1,0],["payouts",0,0]]'),
  ('48470032-0000-4000-a000-000000000003', '[["business_name",1,0],["logo",1,0],["cover",1,0],["photos",1,0],["tagline",0,0],["about",1,0],["address",1,0],["hours",1,0],["links",0,0],["spaces",1,0],["floor_plan",1,0],["space_photos",1,0],["hire_rates",1,0],["amenities",0,0],["house_rules",0,0],["team",1,0],["payouts",0,0]]'),
  ('48470032-0000-4000-a000-000000000004', '[["business_name",1,0],["logo",1,0],["cover",1,0],["photos",0,1],["tagline",0,0],["about",1,0],["links",0,0],["event_name",1,0],["event_when",1,0],["event_venue",1,0],["event_cover",1,0],["event_description",1,0],["ticket_tiers",1,0],["capacity",1,0],["age_limit",1,0],["lineup",0,0],["refund_policy",1,0],["past_photos",0,1],["team",1,0],["payouts",0,0]]'),
  ('48470032-0000-4000-a000-000000000005', '[["business_name",1,0],["logo",1,0],["cover",1,0],["photos",0,1],["about",1,0],["links",0,0],["gathering",1,0],["how_often",1,0],["gathering_where",1,0],["rsvp_type",1,0],["rsvp_price",0,0],["capacity",0,0],["member_questions",0,1],["community_photos",0,0],["team",1,0],["payouts",0,0]]'),
  ('48470032-0000-4000-a000-000000000006', '[["business_name",1,0],["logo",1,0],["cover",1,0],["photos",0,0],["about",1,0],["links",0,0],["exp_name",1,0],["exp_what",1,0],["stops",1,0],["meeting_point",1,0],["group_size",1,0],["price_pp",1,0],["sessions",1,0],["included",0,0],["bring",0,1],["cancel_policy",1,0],["team",1,0],["payouts",0,0]]'),
  ('48470032-0000-4000-a000-000000000007', '[["business_name",1,0],["logo",1,0],["cover",1,0],["photos",1,0],["about",1,0],["address",1,0],["links",0,0],["property_type",1,0],["room_types",1,0],["room_photos",1,0],["nightly_rate",1,0],["check_in_out",1,0],["stay_rules",1,0],["stay_amenities",0,0],["arrival",0,1],["stay_cancel",1,0],["min_stay",1,0],["team",1,0],["payouts",0,0]]'),
  ('48470032-0000-4000-a000-000000000008', '[["business_name",1,0],["logo",1,0],["cover",1,0],["about",1,0],["links",0,0],["trip_name",1,0],["trip_start",1,0],["trip_end",1,0],["day_by_day",1,0],["trip_included",1,0],["trip_not_included",0,0],["trip_price",1,0],["deposit_plan",1,0],["booking_deadline",1,0],["max_travellers",1,0],["refund_policy",1,0],["traveller_questions",0,1],["team",1,0],["payouts",0,0]]'),
  ('48470032-0000-4000-a000-000000000009', '[["business_name",1,0],["logo",1,0],["about",1,0],["links",0,0],["bring_want",1,0],["first_collab",0,0],["team",0,0],["payouts",0,0]]'),
  ('48470032-0000-4000-a000-000000000010', '[["business_name",1,0],["logo",1,0],["cover",1,0],["photos",0,0],["about",1,0],["links",0,0],["offering_words",1,0],["offering_files",0,0],["team",1,0],["payouts",0,0]]')
)
INSERT INTO public.setup_pack_versions (pack_id, version, items, email, reminder, whatsapp, reminders, note, updated_by)
SELECT p.id, 1,
       (SELECT jsonb_agg(jsonb_build_object('key', e->>0, 'required', (e->>1)::int = 1, 'off', (e->>2)::int = 1) ORDER BY n)
          FROM jsonb_array_elements(p.items) WITH ORDINALITY AS x(e, n)),
       public.setup_pack_default_email(), public.setup_pack_default_reminder(),
       '{"request_template":"mingla_setup_request","reminder_template":"mingla_setup_reminder","language":"en"}'::jsonb,
       '{"days":[3,7],"call_day":10}'::jsonb,
       'Seeded from the spec (#4847 Part 2). The words wait for Seth''s approval.', 'system@usemingla.com'
  FROM packs p;

-- ───────────────────────────── helpers ─────────────────────────────
-- A pack version's items, resolved against the library (a custom item carries its own words).
CREATE FUNCTION public.setup_items_json(p_items jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(
    CASE WHEN COALESCE((e->>'custom')::boolean, false) THEN
      jsonb_build_object('key', e->>'key', 'custom', true, 'section', COALESCE(e->>'section', 'offering'),
        'label', e->>'label', 'hint', e->>'hint', 'example', e->>'example', 'kind', e->>'kind',
        'options', COALESCE(e->'options', '{}'::jsonb),
        'lands_in', jsonb_build_object('group', CASE WHEN e->>'kind' IN ('file','files') THEN 'documents' END,
                                       'apply', 'brief', 'words', 'A note and a Library file'),
        'auto', NULL, 'required', COALESCE((e->>'required')::boolean, false), 'off', COALESCE((e->>'off')::boolean, false))
    ELSE
      jsonb_build_object('key', i.key, 'custom', false, 'section', i.section, 'label', i.label, 'hint', i.hint,
        'example', i.example, 'kind', i.kind, 'options', i.options, 'lands_in', i.lands_in, 'auto', i.auto,
        'required', CASE WHEN i.kind = 'pointer' THEN false ELSE COALESCE((e->>'required')::boolean, false) END,
        'off', COALESCE((e->>'off')::boolean, false))
    END ORDER BY n), '[]'::jsonb)
  FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) WITH ORDINALITY AS x(e, n)
  LEFT JOIN public.setup_items i ON i.key = x.e->>'key'
  WHERE COALESCE((e->>'custom')::boolean, false) OR i.key IS NOT NULL
$$;

-- The approval state of a WhatsApp template: Meta's synced status wins, else what staff recorded.
CREATE FUNCTION public.setup_template_state(p_name text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT CASE upper(t.status) WHEN 'APPROVED' THEN 'approved' WHEN 'REJECTED' THEN 'rejected'
                                 WHEN 'PENDING' THEN 'pending' WHEN 'IN_APPEAL' THEN 'pending' END
       FROM public.whatsapp_templates t WHERE t.name = p_name ORDER BY t.synced_at DESC NULLS LAST LIMIT 1),
    (SELECT s.state FROM public.setup_template_states s WHERE s.name = p_name), 'not_submitted')
$$;

-- One pack's summary row.
CREATE FUNCTION public.setup_pack_row(p public.setup_packs) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p.id, 'icp', p.icp, 'variant', p.variant, 'label', p.label,
    'icp_label', (SELECT c.label FROM public.crm_icps c WHERE c.pipeline = 'hosts' AND c.id = p.icp),
    'status', CASE WHEN p.current_version IS NULL THEN 'draft' ELSE 'live' END,
    'version', p.current_version,
    'has_draft', EXISTS (SELECT 1 FROM public.setup_pack_versions v WHERE v.pack_id = p.id AND v.published_at IS NULL),
    'items', (SELECT jsonb_array_length(v.items) FROM public.setup_pack_versions v WHERE v.pack_id = p.id
               ORDER BY (v.published_at IS NULL) DESC, v.version DESC LIMIT 1),
    'open_requests', (SELECT count(*) FROM public.crm_upload_tokens t
                       WHERE t.pack_id = p.id AND t.revoked_at IS NULL AND t.expires_at > now() AND t.sent_at IS NOT NULL),
    'last_edited', (SELECT max(v.updated_at) FROM public.setup_pack_versions v WHERE v.pack_id = p.id),
    'last_edited_by', (SELECT public.ops_name(v.updated_by) FROM public.setup_pack_versions v WHERE v.pack_id = p.id
                        ORDER BY v.updated_at DESC LIMIT 1))
$$;

-- ───────────────────────────── staff RPCs ─────────────────────────────
CREATE FUNCTION public.setup_packs_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  RETURN jsonb_build_object(
    'packs', COALESCE((SELECT jsonb_agg(public.setup_pack_row(p) ORDER BY p.position, p.label)
                         FROM public.setup_packs p WHERE p.archived_at IS NULL), '[]'::jsonb),
    'templates', jsonb_build_object('mingla_setup_request', public.setup_template_state('mingla_setup_request'),
                                    'mingla_setup_reminder', public.setup_template_state('mingla_setup_reminder')));
END;
$$;

-- One pack: the draft (or the live version when there is no draft) to edit, the history, the item library, the
-- merge fields and the template states.
CREATE FUNCTION public.setup_pack_get(p_pack uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; p public.setup_packs; w public.setup_pack_versions;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO p FROM public.setup_packs x WHERE x.id = p_pack AND x.archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That setup pack is no longer here.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO w FROM public.setup_pack_versions x WHERE x.pack_id = p.id ORDER BY (x.published_at IS NULL) DESC, x.version DESC LIMIT 1;
  RETURN jsonb_build_object(
    'pack', public.setup_pack_row(p),
    'editing', jsonb_build_object('version', w.version, 'draft', w.published_at IS NULL, 'updated_at', w.updated_at,
      'updated_by_name', public.ops_name(w.updated_by), 'items', public.setup_items_json(w.items), 'raw_items', w.items,
      'email', w.email, 'reminder', w.reminder, 'whatsapp', w.whatsapp, 'reminders', w.reminders),
    'history', COALESCE((SELECT jsonb_agg(jsonb_build_object('version', x.version, 'published_at', x.published_at,
                           'published_by_name', public.ops_name(x.published_by), 'note', x.note,
                           'requests', (SELECT count(*) FROM public.crm_upload_tokens t WHERE t.pack_id = p.id AND t.pack_version = x.version AND t.sent_at IS NOT NULL))
                           ORDER BY x.version DESC)
                          FROM public.setup_pack_versions x WHERE x.pack_id = p.id AND x.published_at IS NOT NULL), '[]'::jsonb),
    'library', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', i.key, 'section', i.section, 'label', i.label, 'hint', i.hint,
                           'example', i.example, 'kind', i.kind, 'options', i.options, 'lands_in', i.lands_in, 'auto', i.auto)
                           ORDER BY i.position, i.key) FROM public.setup_items i), '[]'::jsonb),
    'tokens', jsonb_build_array('first_name','business','setup_link','owner_name','owner_first_name','city'),
    'templates', jsonb_build_object(
      'mingla_setup_request', jsonb_build_object('state', public.setup_template_state('mingla_setup_request'),
        'body', 'Hi {{1}}, here''s your Mingla setup page for {{2}}. It takes about 15 minutes and saves as you go. You can also reply here with photos or files.',
        'button', 'Open setup page', 'category', 'Utility'),
      'mingla_setup_reminder', jsonb_build_object('state', public.setup_template_state('mingla_setup_reminder'),
        'body', 'Hi {{1}}, your Mingla setup page for {{2}} is still open. It saves as you go, so you can pick up where you left off.',
        'button', 'Open setup page', 'category', 'Utility')));
END;
$$;

-- Checks a rich-text document of the email words (rich text and dividers only, within size).
CREATE FUNCTION public.setup_pack_doc_ok(p_doc jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_typeof(p_doc) = 'array' AND jsonb_array_length(p_doc) <= 30 AND octet_length(p_doc::text) <= 16000
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_doc) b
                      WHERE jsonb_typeof(b) <> 'object' OR b->>'type' NOT IN ('rich_text','divider')
                         OR (b->>'type' = 'rich_text' AND jsonb_typeof(b->'html') <> 'string'))
$$;

CREATE FUNCTION public.setup_pack_words_ok(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_typeof(p) = 'object'
     AND char_length(btrim(COALESCE(p->>'subject', ''))) BETWEEN 1 AND 200
     AND char_length(btrim(COALESCE(p->>'headline', ''))) BETWEEN 1 AND 120
     AND char_length(btrim(COALESCE(p->>'button', ''))) BETWEEN 1 AND 40
     AND public.setup_pack_doc_ok(COALESCE(p->'before', '[]'::jsonb))
     AND public.setup_pack_doc_ok(COALESCE(p->'after', '[]'::jsonb))
$$;

-- Saves the draft (made from the live version when there is none). Anyone on the team may edit (Seth, 12 Dec).
CREATE FUNCTION public.setup_pack_save(p_pack uuid, p_items jsonb, p_email jsonb, p_reminder jsonb, p_whatsapp jsonb,
                                       p_reminders jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; p public.setup_packs; w public.setup_pack_versions; e jsonb; v_keys text[] := ARRAY[]::text[]; v_key text;
        v_days jsonb; v_call integer; v_items jsonb := '[]'::jsonb; v_words text;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO p FROM public.setup_packs x WHERE x.id = p_pack AND x.archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That setup pack is no longer here.' USING ERRCODE = 'P0002'; END IF;
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION 'invalid_items: A pack has 1 to 40 items.' USING ERRCODE = '22023';
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p_items) x LOOP
    v_key := e->>'key';
    IF v_key IS NULL OR v_key !~ '^[a-z][a-z0-9_]{1,39}$' OR v_key = ANY (v_keys) THEN
      RAISE EXCEPTION 'invalid_items: Each item needs its own key.' USING ERRCODE = '22023';
    END IF;
    v_keys := v_keys || v_key;
    IF COALESCE((e->>'custom')::boolean, false) THEN
      IF v_key !~ '^custom_' OR EXISTS (SELECT 1 FROM public.setup_items i WHERE i.key = v_key) THEN
        RAISE EXCEPTION 'invalid_items: A custom item''s key starts with custom_.' USING ERRCODE = '22023';
      END IF;
      IF char_length(btrim(COALESCE(e->>'label', ''))) NOT BETWEEN 1 AND 80
         OR COALESCE(e->>'kind', '') NOT IN ('file','files','text','long_text','choice','multi','date','datetime','hours','rows','money','address','number')
         OR COALESCE(e->>'section', 'offering') NOT IN ('page','offering','team') THEN
        RAISE EXCEPTION 'invalid_items: A custom item needs a name (1 to 80 characters), a section and a type.' USING ERRCODE = '22023';
      END IF;
      IF e->>'kind' IN ('choice','multi') AND (jsonb_typeof(e->'options'->'choices') <> 'array'
                                              OR jsonb_array_length(e->'options'->'choices') NOT BETWEEN 2 AND 12) THEN
        RAISE EXCEPTION 'invalid_items: A choice needs 2 to 12 options.' USING ERRCODE = '22023';
      END IF;
      -- Never bank details (the Payouts item is a pointer to the Host app).
      v_words := lower(concat_ws(' ', e->>'label', e->>'hint', e->>'example'));
      IF v_words ~ '(bank|account number|iban|routing|sort code|swift|bvn)' THEN
        RAISE EXCEPTION 'bank_details: A setup pack never asks for bank details. Payouts are set up in the Host app.' USING ERRCODE = '22023';
      END IF;
      v_items := v_items || jsonb_build_array(jsonb_build_object('key', v_key, 'custom', true,
        'section', COALESCE(e->>'section', 'offering'), 'label', btrim(e->>'label'), 'hint', NULLIF(btrim(COALESCE(e->>'hint', '')), ''),
        'example', NULLIF(btrim(COALESCE(e->>'example', '')), ''), 'kind', e->>'kind',
        'options', COALESCE(e->'options', '{}'::jsonb), 'required', COALESCE((e->>'required')::boolean, false),
        'off', COALESCE((e->>'off')::boolean, false)));
    ELSE
      IF NOT EXISTS (SELECT 1 FROM public.setup_items i WHERE i.key = v_key) THEN
        RAISE EXCEPTION 'invalid_items: % is not in the item library.', v_key USING ERRCODE = '22023';
      END IF;
      v_items := v_items || jsonb_build_array(jsonb_build_object('key', v_key,
        'required', COALESCE((e->>'required')::boolean, false), 'off', COALESCE((e->>'off')::boolean, false)));
    END IF;
  END LOOP;
  IF NOT public.setup_pack_words_ok(p_email) OR NOT public.setup_pack_words_ok(p_reminder) THEN
    RAISE EXCEPTION 'invalid_words: Each email needs a subject, a headline and button words, and text blocks only.' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(p_whatsapp->>'request_template', '') !~ '^[a-z0-9_]{1,60}$' OR COALESCE(p_whatsapp->>'reminder_template', '') !~ '^[a-z0-9_]{1,60}$' THEN
    RAISE EXCEPTION 'invalid_whatsapp: Name the two WhatsApp templates.' USING ERRCODE = '22023';
  END IF;
  v_days := COALESCE(p_reminders->'days', '[]'::jsonb);
  v_call := NULLIF(p_reminders->>'call_day', '')::integer;
  IF jsonb_typeof(v_days) <> 'array' OR jsonb_array_length(v_days) > 3
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_days) d WHERE jsonb_typeof(d) <> 'number' OR d::text::integer NOT BETWEEN 1 AND 28)
     OR (v_call IS NOT NULL AND v_call NOT BETWEEN 1 AND 29) THEN
    RAISE EXCEPTION 'invalid_reminders: Reminders go on days 1 to 28 (up to three), the call task on day 1 to 29.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO w FROM public.setup_pack_versions x WHERE x.pack_id = p.id AND x.published_at IS NULL FOR UPDATE;
  IF FOUND THEN
    UPDATE public.setup_pack_versions SET items = v_items, email = p_email, reminder = p_reminder,
           whatsapp = jsonb_build_object('request_template', p_whatsapp->>'request_template', 'reminder_template', p_whatsapp->>'reminder_template',
                                         'language', COALESCE(NULLIF(p_whatsapp->>'language', ''), 'en')),
           reminders = jsonb_build_object('days', (SELECT COALESCE(jsonb_agg(d ORDER BY d::text::integer), '[]'::jsonb) FROM (SELECT DISTINCT d FROM jsonb_array_elements(v_days) d) s),
                                          'call_day', v_call),
           updated_at = now(), updated_by = v.actor_email
     WHERE pack_id = w.pack_id AND version = w.version RETURNING * INTO w;
  ELSE
    INSERT INTO public.setup_pack_versions (pack_id, version, items, email, reminder, whatsapp, reminders, updated_by)
    VALUES (p.id, COALESCE((SELECT max(x.version) FROM public.setup_pack_versions x WHERE x.pack_id = p.id), 0) + 1, v_items, p_email, p_reminder,
            jsonb_build_object('request_template', p_whatsapp->>'request_template', 'reminder_template', p_whatsapp->>'reminder_template',
                               'language', COALESCE(NULLIF(p_whatsapp->>'language', ''), 'en')),
            jsonb_build_object('days', (SELECT COALESCE(jsonb_agg(d ORDER BY d::text::integer), '[]'::jsonb) FROM (SELECT DISTINCT d FROM jsonb_array_elements(v_days) d) s),
                               'call_day', v_call),
            v.actor_email)
    RETURNING * INTO w;
  END IF;
  PERFORM public.crm_4847_audit(v.actor_email, 'setup.pack_save', 'setup_pack', p.id::text, jsonb_build_object('version', w.version),
                                'Edited the ' || p.label || ' setup pack draft');
  RETURN public.setup_pack_get(p.id);
END;
$$;

-- Publish the draft: a new version; published versions never change; requests keep theirs.
CREATE FUNCTION public.setup_pack_publish(p_pack uuid, p_note text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record; p public.setup_packs; w public.setup_pack_versions; v_note text := NULLIF(public.ops_one_line(p_note), '');
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  SELECT * INTO p FROM public.setup_packs x WHERE x.id = p_pack AND x.archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found: That setup pack is no longer here.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO w FROM public.setup_pack_versions x WHERE x.pack_id = p.id AND x.published_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'nothing_to_publish: There are no changes since the last version.' USING ERRCODE = '22023'; END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 300 THEN RAISE EXCEPTION 'invalid_note: Keep the note to 300 characters.' USING ERRCODE = '22023'; END IF;
  UPDATE public.setup_pack_versions SET published_at = now(), published_by = v.actor_email, note = COALESCE(v_note, note)
   WHERE pack_id = w.pack_id AND version = w.version;
  UPDATE public.setup_packs SET current_version = w.version WHERE id = p.id;
  PERFORM public.crm_4847_audit(v.actor_email, 'setup.pack_publish', 'setup_pack', p.id::text, jsonb_build_object('version', w.version),
                                'Published ' || p.label || ' v' || w.version);
  RETURN public.setup_pack_get(p.id);
END;
$$;

CREATE FUNCTION public.setup_template_set_state(p_name text, p_state text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.crm_ctx();
  IF p_name NOT IN ('mingla_setup_request','mingla_setup_reminder') THEN
    RAISE EXCEPTION 'not_found: That template is not a setup template.' USING ERRCODE = 'P0002';
  END IF;
  IF p_state NOT IN ('not_submitted','pending','approved','rejected') THEN
    RAISE EXCEPTION 'invalid_state: Pick Not submitted, Pending, Approved or Rejected.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.setup_template_states (name, state, updated_by) VALUES (p_name, p_state, v.actor_email)
  ON CONFLICT (name) DO UPDATE SET state = EXCLUDED.state, updated_by = EXCLUDED.updated_by, updated_at = now();
  RETURN jsonb_build_object('name', p_name, 'state', public.setup_template_state(p_name));
END;
$$;

-- The pack a card gets: its main ICP (else the card's ICP) and variant, else Default. The variant comes from the
-- card's brand: a bar, lounge or club brand gets Bar, a trip planner brand gets Trip.
CREATE FUNCTION public.setup_pack_for_record(p_record uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH c AS (
    SELECT r.id, COALESCE((SELECT i.icp FROM public.crm_record_icps i WHERE i.record_id = r.id AND i.pipeline = 'hosts' AND i.is_main), r.icp) AS icp,
           (SELECT b.venue_category FROM public.brands b WHERE b.id = COALESCE((SELECT l.brand_id FROM public.crm_record_links l
              WHERE l.record_id = r.id AND l.kind = 'brand' AND l.is_main AND l.removed_at IS NULL), r.brand_id)) AS cat,
           (SELECT b.kind FROM public.brands b WHERE b.id = COALESCE((SELECT l.brand_id FROM public.crm_record_links l
              WHERE l.record_id = r.id AND l.kind = 'brand' AND l.is_main AND l.removed_at IS NULL), r.brand_id)) AS bkind
      FROM public.crm_records r WHERE r.id = p_record
  )
  SELECT COALESCE(
    (SELECT p.id FROM public.setup_packs p, c WHERE p.archived_at IS NULL AND p.icp = c.icp
        AND p.variant = CASE c.icp WHEN 'restaurant_bar' THEN CASE WHEN c.cat IN ('bar_lounge','club') THEN 'bar' ELSE 'restaurant' END
                                   WHEN 'trip_stay_host' THEN CASE WHEN c.bkind = 'trip_planner' THEN 'trip' ELSE 'stay' END
                                   ELSE '' END),
    (SELECT p.id FROM public.setup_packs p, c WHERE p.archived_at IS NULL AND p.icp = c.icp ORDER BY p.position LIMIT 1),
    (SELECT p.id FROM public.setup_packs p WHERE p.archived_at IS NULL AND p.icp IS NULL AND p.variant = ''))
$$;

-- ───────────────────────────── grants ─────────────────────────────
DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.setup_pack_default_email()', 'public.setup_pack_default_reminder()',
                           'public.setup_items_json(jsonb)', 'public.setup_template_state(text)',
                           'public.setup_pack_row(public.setup_packs)', 'public.setup_pack_for_record(uuid)',
                           'public.setup_pack_doc_ok(jsonb)', 'public.setup_pack_words_ok(jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.setup_packs_list()', 'public.setup_pack_get(uuid)',
                           'public.setup_pack_save(uuid,jsonb,jsonb,jsonb,jsonb,jsonb)', 'public.setup_pack_publish(uuid,text)',
                           'public.setup_template_set_state(text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END
$g$;

COMMIT;
