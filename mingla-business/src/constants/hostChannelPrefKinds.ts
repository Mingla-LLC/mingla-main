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

export const HOST_CHANNEL_GROUPS: readonly ChannelKindGroup[] = [
  {
    id: "guests",
    label: "Guests & bookings",
    description: "RSVPs, free tickets and stays",
    rows: [
      { id: "rsvp", label: "RSVPs", description: "New, waiting for approval and cancelled", kinds: b("rsvp_new", "rsvp_approval_requested", "rsvp_cancelled") },
      { id: "free", label: "Free tickets", kinds: b("free_ticket_claimed") },
      { id: "chip_in", label: "RSVP contributions", kinds: b("rsvp_contribution_received") },
      { id: "stays", label: "Stays", description: "Requests, bookings and checks", kinds: b("stay_request_received", "stay_booking_confirmed", "stay_reconciliation_attention") },
      { id: "forms", label: "Guest forms", description: "When a form closes or a reminder is held", kinds: b("blast_form_closed", "brand_form_reminder_held") },
      { id: "meeting", label: "Meeting point reminders", kinds: b("meeting_point_due") },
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
      { id: "referrals", label: "Referrals", description: "Sales, budget and new members", kinds: b("referral.sale", "referral.budget_80", "referral.budget_reached", "referral.member_joined", "referral.flagged") },
    ],
  },
  {
    id: "mingla",
    label: "Website, support & Mingla",
    description: "Your site, your support chats and news from us",
    rows: [
      { id: "website", label: "Website", kinds: b("website_request_ready", "site_admin_requested", "site_domain", "site_start_requested", "site_plan_reminder") },
      { id: "support", label: "Support replies", kinds: b("support_ticket_reply", "support_status_changed", "support_product_update") },
      { id: "news", label: "News from Mingla", kinds: b("community_announcement", "mingla_update") },
    ],
  },
];
