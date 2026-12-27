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
  // ── Mingla’s own work ───────────────────────────────────────────────────────
  "business.team_decision": {
    message: ["With a message", "{name} needs your decision {card}", "{message}"],
    plain: ["Without one", "{name} needs your decision {card}", "Open Mingla Host to read it."],
  },
  "business.team_due": { all: ["Every morning", "Your cards due and late", "{cards}"] },
  "admin.ticket_given": { all: ["Given", "Support request for you", "{subject}"] },
  "admin.ticket_late": { all: ["Late", "Support request is overdue", "{subject}"] },
  "admin.venue_claim": { all: ["A claim", "Venue claim to review", "{venue and city}"] },
  "admin.report": {
    person: ["A person", "Someone was reported", "Reason: {reason}"],
    message: ["A message", "A message was reported", "Reason: {reason}"],
    post: ["A Community post", "A community post was reported", "Reason: {reason}"],
    comment: ["A Community comment", "A community comment was reported", "Reason: {reason}"],
  },
  "admin.application": {
    creator: ["A Creator", "New Creator application", "{name}"],
    local: ["A Local", "New Mingla Local application", "{name}"],
    local_plain: ["A Local with no name yet", "New Mingla Local application", "Open Admin to read it."],
  },
  "admin.dispute": {
    brand_due: ["Host and reply date known", "Customer dispute: {amount}", "{brand}. Answer by {date}"],
    brand: ["Only the host known", "Customer dispute: {amount}", "{brand}"],
    due: ["Only the reply date known", "Customer dispute: {amount}", "Answer by {date}"],
    plain: ["Neither known", "Customer dispute: {amount}", "Open Admin to answer it."],
  },
  "admin.payout_stuck": {
    float: ["Paystack balance too low", "Paystack balance is too low for payouts", "{brand}"],
    float_plain: ["Paystack balance too low, host not known", "Paystack balance is too low for payouts", "Open Admin to see it."],
    balance: ["Blocked by the balance", "A payout is blocked by the Paystack balance", "{brand}"],
    balance_plain: ["Blocked by the balance, host not known", "A payout is blocked by the Paystack balance", "Open Admin to see it."],
    code: ["Waiting for a code", "A payout is waiting for a code", "{brand}"],
    code_plain: ["Waiting for a code, host not known", "A payout is waiting for a code", "Open Admin to see it."],
    bank: ["Waiting for the bank", "A payout is waiting for the bank", "{brand}"],
    bank_plain: ["Waiting for the bank, host not known", "A payout is waiting for the bank", "Open Admin to see it."],
    failing: ["Keeps failing", "A payout keeps failing", "{brand}"],
    failing_plain: ["Keeps failing, host not known", "A payout keeps failing", "Open Admin to see it."],
    other: ["Any other reason", "A payout needs a look", "{brand}"],
    other_plain: ["Any other reason, host not known", "A payout needs a look", "Open Admin to see it."],
  },
  "admin.service_down": { all: ["Failing", "{service} is failing", "Platform health has the details."] },
  "admin.content_given": { all: ["Given", "Content for you", "{content}"] },
  "admin.content_ready": { all: ["Ready", "Ready for your go", "{content}"] },
  "admin.morning_summary": {
    both: ["Cards and new hosts", "Since yesterday", "{cards} changed status. {new hosts}: {names}"],
    cards: ["Only cards", "Since yesterday", "{cards} changed status"],
    hosts: ["Only new hosts", "Since yesterday", "{new hosts}: {names}"],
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
  ]),
);
