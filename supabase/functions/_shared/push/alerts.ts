// #4931: every automatic alert Mingla sends, with its original words. `push_alerts` in the database
// is filled from here, and Admin's Push page shows it.
import { languagesOf } from "../push-translations.ts";
import { explorerAlerts, explorerWords } from "./alerts/explorer.ts";
import { hostAlerts, hostWords } from "./alerts/host.ts";
import { teamAlerts, teamWords } from "./alerts/team.ts";
import type { Alert, Outcome, Outcomes } from "./alerts/types.ts";
import { pushKind } from "./pushKinds.ts";

export const ALERT_WORDS = { ...hostWords, ...explorerWords, ...teamWords };
export type AlertWords = typeof ALERT_WORDS;

/** The order of the page: hosts, explorers, then the team. */
export const ALERTS: readonly Alert[] = [...hostAlerts, ...explorerAlerts, ...teamAlerts];

/** Kinds that are not automatic alerts, and why. The Push page lists the messages themselves. */
export const NOT_ALERTS: Record<string, string> = {
  "business.mingla_update": "A push the team writes.",
  "mingla_updates": "A push the team writes.",
  "business.custom_alert": "An alert the team builds.",
  "custom_alert": "An alert the team builds.",
  "business.community_announcement": "Old announcements. Nothing new uses it.",
  "community_announcement": "Old announcements. Nothing new uses it.",
};

/** Saved in the bell and never pushed, so they have no sound to choose. */
export const BELL_ONLY: ReadonlySet<string> = new Set([
  "business.brand_enquiry_nudge",
  "venue_membership_paid",
  "rsvp_guest_released",
  "paired_user_visited",
  "collaboration_invite_declined",
]);

export const wordsFor = (id: string): Outcomes | null =>
  Object.hasOwn(ALERT_WORDS, id) ? (ALERT_WORDS as Record<string, Outcomes>)[id] : null;

const DETAIL = /\{([^{}]+)\}/g;
/** The details a text uses, once each, in the order they come. */
export const detailsIn = (...texts: string[]): string[] =>
  [...new Set(texts.flatMap((text) => [...text.matchAll(DETAIL)].map((m) => m[1])))];

/** One way to turn words into a sentence, for the original words and the edited ones. An empty detail
 *  takes the space before it along. Null when a detail is missing. `push_fill_v1` does the same. */
export function fill(text: string, details: Record<string, unknown>): string | null {
  let missing = false;
  const out = text.replace(/[ \t\r\n]*\{([^{}]+)\}/g, (whole, name: string) => {
    const value = Object.hasOwn(details, name) ? details[name] : undefined;
    if (typeof value !== "string") {
      missing = true;
      return "";
    }
    return value === "" ? "" : whole.slice(0, whole.indexOf("{")) + value;
  });
  return missing ? null : out;
}

/** Real-looking details, for the page's preview and "Test to me". */
export const SAMPLES: Record<string, string> = {
  "about event": "about Rooftop Sundown on Sat 26 Dec",
  "about your money": "Your refund is being checked.",
  address: "www.harmattanclub.com",
  amount: "₦25,000",
  app: "Instagram and Facebook",
  "at time": "at 7:00 PM",
  "at venue": "at Lantern Room",
  booking: "Dinner for four",
  brand: "Harmattan Club",
  "by when": "Fri Dec 25, 6:00 PM Lagos time",
  came: "61",
  campaign: "\"Detty December\"",
  card: "· #612",
  cards: "2 cards",
  change: "New opening hours",
  "check and venue": "Table 3 at Harmattan Kitchen",
  city: "Lagos",
  code: "4821",
  connections: "1 new connection",
  content: "Detty December reel",
  count: "3",
  counts: "4 new followers and 2 form answers",
  creator: "Ada",
  currency: "NGN",
  date: "Sat 26 Dec",
  day: "Tomorrow",
  days: "3 days",
  deadline: "Fri 25 Dec, 6:00 PM",
  discount: "EARLYBIRD",
  doors: "8:00 PM",
  event: "Rooftop Sundown",
  "event and date": "Rooftop Sundown, Sat 26 Dec",
  "event intro": "Rooftop Sundown: a",
  experience: "Lagos by boat",
  "for event": "for Rooftop Sundown",
  "for guests": "for 2 guests",
  form: "Dietary needs",
  gig: "Rooftop Sundown",
  group: "Friday crew",
  guest: "Ada",
  guests: "Ada, Tunde and others",
  holiday: "Valentine's Day",
  host: "Harmattan Club",
  "how long": "7 days",
  item: "Jollof rice",
  items: "3 items",
  "last four": "0142",
  left: "8",
  message: "Is there parking near the venue?",
  messages: "412 messages",
  "Mingla address": "harmattan.mingla.site",
  minutes: "5",
  "missing steps": "add a bank account, verify your ID",
  name: "Ada",
  names: "Ada and Tunde",
  "new hosts": "2 new hosts",
  "new owner": "Tunde",
  offer: "Friends of Harmattan",
  "on a booking": "on a ₦250,000 booking",
  "on date": "on Sat 26 Dec",
  "open again": "Your gig is open again for other applicants.",
  "part of": "part of",
  "payout due": "Payout due from Mon 28 Dec.",
  people: "4",
  place: "Table 6",
  plan: "Dinner at Lantern Room",
  post: "How do I refund a ticket?",
  problem: "is in a currency this event doesn't use",
  rate: "12%",
  reason: "its time is up",
  reference: "STY-1042",
  request: "request #1042",
  results: "18",
  role: "an event manager",
  sales: "₦1,250,000",
  saves: "4 saves",
  service: "Google Places",
  share: "25%",
  "shoot time": "Sat Dec 26, 7:00 PM Lagos time",
  signal: "Guests can't find the pass",
  source: "Event ticket payment",
  spend: "₦40,000",
  stars: "5",
  station: "Kitchen",
  status: "is resolved",
  step: "publish the website",
  subject: "Payout question",
  "ticket or booking": "ticket",
  tickets: "72 tickets",
  time: "7:00 PM",
  "today or tonight": "tonight",
  topic: "Tickets",
  trip: "Lagos by boat",
  venue: "Lantern Room",
  "venue and city": "Lantern Room, Lagos",
  "venue intro": "Lantern Room: a",
  visits: "2 visits",
  what: "date and time",
  "what was cancelled": "Rooftop Sundown on Sat 26 Dec has been cancelled.",
  when: "tomorrow at 7:00 PM",
  "which ads": "your ad",
  "your answer": "You're going",
  "your cancellation": "Your cancellation remains in place.",
};

/** A sample that only suits one alert. */
const SAMPLES_FOR: Record<string, Record<string, string>> = {
  "business.event_day": { people: "72 people" },
  "business.morning_after": { guests: "72 guests" },
  "business.table_booked": { time: "Sat 26 Dec, 7:00 PM" },
  "business.table_requested": { time: "Sat 26 Dec, 7:00 PM" },
  "business.table_cancelled": { time: "Sat 26 Dec, 7:00 PM" },
  "business.dispute_due_soon": { time: "Mon 28 Dec, 5:00 PM" },
  "business.event_removed": { reason: "the venue reported a double booking" },
  "business.venue_details_change_decision": { reason: "the new address doesn't match the map" },
  "business.support_new_ticket": { status: "resolved" },
  "buyer_event_reminder": { place: "— Lantern Room" },
  "rsvp_pass": { date: "Sat 26 Dec, 7:00 PM", place: "Lantern Room, Lagos" },
  "session_card_locked": { place: "Lantern Room" },
  "board_card_matched": { place: "Lantern Room" },
  "paired_user_saved_card": { place: "Lantern Room" },
  "paired_user_visited": { place: "Lantern Room" },
  "plan_moved": { time: "Sat 26 Dec, 7:00 PM" },
  "session_plan_scheduled": { time: "Sat, Dec 26, 7:00 PM" },
  "business.meeting_point_due": { when: "Sat 26 Dec, 19:00" },
  "business.site_plan_reminder": { step: "your look" },
  "business.listing_removed": { message: "The venue has closed down." },
  "business.ad_part_rejected": { "which ads": "2 of your ads", count: "2" },
  "business.ad_rejected": { count: "1" },
  "business.referral.flagged": { reason: "offer ended" },
  "business.referral.member_joined": { offer: "your referral offer" },
  "business.team_decision": { name: "Ada", message: "Can we move the launch to Friday?" },
  "business.team_due": { cards: "2 due today · 1 late: Print the posters" },
  "session_member_joined": { plan: "Friday crew" },
  "session_member_left": { plan: "Friday crew" },
  "session_deleted": { plan: "Friday crew" },
  "board_card_saved": { place: "Lantern Room", plan: "Friday crew" },
  "board_card_voted": { place: "Lantern Room", plan: "Friday crew" },
  "board_card_rsvp": { place: "Lantern Room", plan: "Friday crew" },
  "creator.gig.posts_failed": { reason: "the host isn't tagged" },
  "creator.referral.tier_up": { sales: "10" },
  "consumer.local.application_update": { status: "shortlisted" },
  "admin.report": { reason: "spam" },
  "admin.dispute": { date: "28 Dec" },
  "admin.morning_summary": { names: "Harmattan Club, Lantern Room" },
  "business.dispute_action_needed": { date: "Dec 28", time: "Mon 28 Dec, 5:00 PM" },
  "business.installment_failed": { "on date": "on 2026-12-28" },
  "installment_pay_link": { event: "Lagos by boat" },
  "installment_approval_required": { event: "Lagos by boat" },
  "venue_membership_renewal": { plan: "Gold", when: "on Fri 1 Jan" },
  "venue_membership_paid": { plan: "Gold" },
  "venue_membership_lapsed": { plan: "Gold" },
  "venue_membership_ended": { plan: "Gold" },
};
export const sampleOf = (id: string, detail: string): string => SAMPLES_FOR[id]?.[detail] ?? SAMPLES[detail];

/** One alert the way `push_alerts` keeps it. */
export function alertRow(alert: Alert, sort: number) {
  const words = alert.fixed ? null : wordsFor(alert.id);
  const texts = words
    ? Object.entries(words).map(([outcome, w]: [string, Outcome]) =>
      "fixed" in w ? { outcome, label: w.label, fixed: w.fixed } : {
        outcome,
        label: w[0],
        title: w[1],
        body: w[2],
        details: detailsIn(w[1], w[2]).map((name) => ({ name, sample: sampleOf(alert.id, name) })),
      }
    )
    : null;
  const [first] = alert.kinds;
  return {
    id: alert.id,
    sort,
    kinds: alert.kinds,
    name: alert.name,
    grp: alert.group,
    audience: alert.group === "Mingla team"
      ? "Team"
      : /^(business|stripe)\./.test(first) || HOST_KINDS.has(first)
      ? "Hosts"
      : "Explorers",
    goes: alert.goes,
    opens: alert.opens,
    originals: texts,
    fixed_reason: alert.fixed ?? null,
    // Changing the words on the page changes the English only.
    translated: [...new Set([...alert.kinds.flatMap(languagesOf), ...alert.languages ?? []])].sort(),
    original_sound: BELL_ONLY.has(alert.id) ? "list" : pushKind(first).loud === "pop" ? "sound" : "quiet",
    always_on: alert.always ?? false,
    moment: alert.moment ?? null,
    time_zone: alert.time?.zone ?? null,
    time_options: alert.time?.options ?? null,
    original_time: alert.time?.original ?? null,
  };
}
/** Host alerts whose kind does not start with business. or stripe. */
const HOST_KINDS = new Set([
  "source_refund_brand_state", "stay_request_action_needed", "stay_reconciliation_attention",
  "venue_request_received", "venue_request_action_needed",
]);
