// #4931: the automatic alerts the Mingla team gets.
import { type Alert, FIXED, group, type Outcomes } from "./types.ts";

export const teamWords = {
  "business.support_new_ticket": {
    new: ["A new request, to the team", "New support request", "A new support ticket needs attention."],
    opened: ["Mingla opened one, to the brand", "Support case opened", "Mingla Support opened and took ownership of a case for your brand."],
    owned: ["Someone took it, to the brand", "Support case updated", "Mingla Support has taken ownership of your brand’s case."],
    status: ["A new status, to the brand", "Support case updated", "Your brand’s support case is now {status}."],
    next_update: ["A new time, to the brand", "Support case updated", "The next-update promise on your brand’s support case changed."],
    other: ["Any other change, to the brand", "Support case updated", "Mingla Support opened and took ownership of a case for your brand."],
  },
  "business.support_ticket_reply": {
    handed: ["Handed over", "Support chat handed to you", "{subject}"],
    handed_plain: ["Handed over, no subject", "Support chat handed to you", "A support chat is now yours."],
    reply: ["A reply", "Support reply", "New message on: {subject}"],
    reply_plain: ["A reply, no subject", "Support reply", "A Host replied on a support ticket."],
  },
  "admin.product_signal_new": {
    title: ["With a title", "New product signal", "{signal}"],
    plain: ["Without one", "New product signal", "A new product signal needs review."],
  },
} as const satisfies { readonly [alert: string]: Outcomes };

const instant = "The moment it happens";

export const teamAlerts: Alert[] = group("Mingla team", [
  ["business.support_new_ticket", "New support request", "The moment it arrives", "The request"],
  ["business.support_ticket_reply", "Host replied to support", "The moment they reply", "The request"],
  ["admin.product_signal_new", "New product signal", instant, "The signal"],
]).concat(
  group("Mingla team", [
    ["business.team_mention", "Someone mentions you", "The moment they do", "The card"],
    ["business.team_message", "Message from a teammate", "The moment it is sent", "The chat"],
    ["business.team_group_message", "Message in a team group", "The moment it is sent", "The chat", { moment: "staff_group_chat" }],
    ["admin.card_message", "Message on a card", "The moment it is sent", "The card", { moment: "staff_card_thread" }],
    ["admin.content_tag", "Tagged on content", "The moment they do", "The content", { moment: "staff_content_tags" }],
    ["admin.ticket_note", "Note on a request", "The moment it is written", "The request", { moment: "staff_support" }],
    ["admin.whatsapp_message", "WhatsApp message", "The moment it arrives", "The chat", { moment: "staff_whatsapp" }],
    ["admin.text_reply", "Reply to a text", "The moment it arrives", "The chat", { moment: "staff_text_replies" }],
    ["admin.creator_reply", "Creator or Local replied", "The moment they reply", "The chat", { moment: "staff_creator_replies" }],
  ], { fixed: FIXED.person }),
  group("Mingla team", [
    ["business.team_decision", "A decision needs you", instant, "The card"],
    ["business.team_due", "Your cards due and late", "Once a day per person", "Work"],
    ["admin.ticket_given", "Request given to you", instant, "The request", { moment: "staff_support" }],
    ["admin.ticket_late", "Request is late", "When its time passes", "The request", { moment: "staff_support" }],
    ["admin.venue_claim", "Venue claim to review", instant, "The claim", { moment: "staff_venue_claims" }],
    ["admin.report", "Something was reported", instant, "The report", { moment: "staff_reports" }],
    ["admin.application", "New Creator or Local application", instant, "The application", { moment: "staff_applications" }],
    ["admin.dispute", "Payment disputed", instant, "The dispute", { moment: "staff_urgent_alerts" }],
    ["admin.payout_stuck", "Payout stuck", instant, "The payout", { moment: "staff_urgent_alerts" }],
    ["admin.service_down", "Service down", instant, "The service", { moment: "staff_urgent_alerts" }],
    ["admin.content_given", "Content given to you", instant, "The content", { moment: "staff_content_work" }],
    ["admin.content_ready", "Content ready to check", instant, "The content", { moment: "staff_content_work" }],
    ["admin.morning_summary", "Morning summary", "Each morning", "Work", { moment: "staff_status_summary" }],
  ], { fixed: FIXED.built }),
);
