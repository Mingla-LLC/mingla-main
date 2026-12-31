/**
 * #4931 — the kinds whose switch lives in `notification_channel_prefs` (the
 * store the sender's `can_send` reads). One switch can cover sister kinds, so
 * every kind that can be sent is covered without a wall of rows.
 */

export interface ChannelKindRow {
  /** Stable key for the row. */
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly kinds: readonly string[];
}

export interface ChannelKindGroup {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly rows: readonly ChannelKindRow[];
}

const b = (...names: string[]): string[] => names.map((name) => `business.${name}`);

/** #5022: shown only to someone with a brand whose loyalty card is on. */
export const LOYALTY_ROW: ChannelKindRow = {
  id: "loyalty",
  label: "Loyalty card",
  kinds: b("loyalty_question", "loyalty_stopped_for_refusals", "loyalty_owed_nothing_on", "loyalty_brand_delete_waits"),
};

export const HOST_CHANNEL_GROUPS: readonly ChannelKindGroup[] = [
  {
    id: "guests",
    label: "Guests & bookings",
    description: "RSVPs, free tickets, tables and stays",
    rows: [
      { id: "rsvp", label: "RSVPs", description: "New, waiting for approval and cancelled", kinds: b("rsvp_new", "rsvp_approval_requested", "rsvp_cancelled") },
      { id: "free", label: "Free tickets", kinds: b("free_ticket_claimed") },
      { id: "chip_in", label: "RSVP contributions", kinds: b("rsvp_contribution_received") },
      { id: "stays", label: "Stays", description: "Requests, bookings and checks", kinds: b("stay_request_received", "stay_booking_confirmed", "stay_reconciliation_attention") },
      { id: "tables", label: "Tables", description: "Booked, requested and cancelled", kinds: b("table_booked", "table_requested", "table_cancelled") },
      { id: "private_hire", label: "Private hire requests", kinds: b("private_hire_request") },
      { id: "booking_cancelled", label: "Bookings cancelled by guests", kinds: b("booking_cancelled_by_guest") },
      { id: "forms", label: "Guest forms", description: "When a form closes or a reminder is held", kinds: b("blast_form_closed", "brand_form_reminder_held") },
      { id: "meeting", label: "Meeting point reminders", kinds: b("meeting_point_due") },
    ],
  },
  {
    id: "event_day",
    label: "Event day",
    description: "The day itself, the door and the morning after",
    rows: [
      { id: "event_day", label: "Your event is today", kinds: b("event_day") },
      { id: "door_duty", label: "You're on the door", kinds: b("door_duty") },
      { id: "morning_after", label: "The morning after", description: "How it went, in one summary", kinds: b("morning_after") },
      { id: "daily_count", label: "Daily count", description: "New followers, form answers and waitlist sign-ups", kinds: b("daily_count") },
    ],
  },
  {
    id: "money_problems",
    label: "Refund and dispute updates",
    description: "A refund that is stuck, and how a dispute is going",
    rows: [
      { id: "refund_stuck", label: "Refund stuck", kinds: b("refund_stuck") },
      { id: "dispute_due", label: "Dispute reply due soon", kinds: b("dispute_due_soon") },
      { id: "dispute_result", label: "Dispute won or lost", kinds: b("dispute_won", "dispute_lost") },
    ],
  },
  {
    id: "campaigns",
    label: "Campaigns",
    description: "Emails, texts and WhatsApp you send to guests",
    rows: [
      { id: "campaign_finished", label: "Campaign finished", kinds: b("campaign_finished") },
      { id: "campaign_problem", label: "Campaign failed or paused", kinds: b("campaign_failed", "campaign_paused") },
    ],
  },
  {
    id: "messages",
    label: "Messages",
    description: "Guests and enquiries",
    rows: [
      { id: "guest_chat", label: "Guest messages", kinds: b("brand_guest_message") },
      { id: "enquiries", label: "Customer enquiries", kinds: b("brand_enquiry_new", "brand_enquiry_message") },
    ],
  },
  {
    id: "creators",
    label: "Creators & referrals",
    description: "Creator jobs, local reviews and referral sales",
    rows: [
      {
        id: "gig_updates",
        label: "Creator job updates",
        description: "Interest, scripts, videos and posts",
        kinds: b("gig.interest", "gig.accepted", "gig.script_ready", "gig.video_ready", "gig.posts_submitted", "gig.posts_live", "gig.auto_approved", "gig.shoot_confirmed", "gig.rate", "gig.counter", "gig.post_due_soon"),
      },
      { id: "gig_problems", label: "Creator job problems", description: "Declines, disputes, missed posts and cancellations", kinds: b("gig.declined_refunded", "gig.dispute", "gig.post_missed", "gig.cancelled") },
      { id: "reviews", label: "Local reviews", kinds: b("local.review_posted") },
      LOYALTY_ROW,
      { id: "referrals", label: "Referrals", description: "Sales, budget and new members", kinds: b("referral.sale", "referral.budget_80", "referral.budget_reached", "referral.member_joined", "referral.flagged") },
    ],
  },
  {
    id: "mingla",
    label: "Team, website & Mingla",
    description: "Your role, your site and support chats",
    rows: [
      { id: "roles", label: "Your team role", description: "Changed, or removed from a team", kinds: b("role_changed", "role_removed") },
      { id: "invite_declined", label: "Team invite declined", kinds: b("invite_declined") },
      { id: "removed", label: "Event or listing removed by Mingla", kinds: b("event_removed", "listing_removed") },
      { id: "website", label: "Website", kinds: b("website_request_ready", "site_admin_requested", "site_domain", "site_start_requested", "site_plan_reminder") },
      { id: "support", label: "Support replies", kinds: b("support_ticket_reply", "support_status_changed", "support_product_update") },
    ],
  },
];

/** "News from Mingla": its own card, with a push switch and an email switch. */
export const NEWS_KINDS: readonly string[] = b("community_announcement", "mingla_update");

const a = (...names: string[]): string[] => names.map((name) => `admin.${name}`);

/** Mingla staff only. In the list they are the "Mingla team" row. */
export const STAFF_CHANNEL_GROUP: ChannelKindGroup = {
  id: "staff",
  label: "Mingla staff alerts",
  description: "Work, support, reports and money",
  rows: [
    { id: "staff_cards", label: "Work card messages", kinds: a("card_message") },
    { id: "staff_chats", label: "WhatsApp, texts and creator replies", kinds: a("whatsapp_message", "text_reply", "creator_reply") },
    { id: "staff_support", label: "Support requests", description: "Given to you, overdue or with a new note", kinds: a("ticket_given", "ticket_late", "ticket_note") },
    { id: "staff_waiting", label: "Waiting for review", description: "Venue claims, reports and applications", kinds: a("venue_claim", "report", "application") },
    { id: "staff_urgent", label: "Disputes, payouts and services", kinds: a("dispute", "payout_stuck", "service_down") },
    { id: "staff_content", label: "Content", description: "Tagged, given to you or ready to approve", kinds: a("content_tag", "content_given", "content_ready") },
    { id: "staff_morning", label: "Morning summary", kinds: a("morning_summary") },
  ],
};
