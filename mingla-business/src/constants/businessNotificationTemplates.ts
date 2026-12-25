/**
 * Business notification templates + the 4-family visual taxonomy
 * (META-ORCH-1074 Sub-C/Sub-D).
 *
 * Mirrors `stripeNotificationTemplates.ts` `NotificationTemplate` shape for the
 * 11 `business.*` v1 types (per SPEC_META-ORCH-1074_SUB-D_COPY_AND_PREFS.md §3).
 * `business.new_follower` is DROPPED from v1 (operator 2026-06-04 — no follower
 * data source); not present here.
 *
 * This module is the full catalog the inbox uses to map a row's
 * `type` → its visual family (icon + accent), severity, default opt-in, and
 * master category. `notify-dispatch` renders the actual push/in-app copy
 * server-side from its own template store; the title/body on a `notifications`
 * row are authored there. The inbox reads the row's stored `title`/`body` and
 * uses THIS module only for the family/icon/severity/category decoration
 * (SUB-C_DESIGN §2) — so there is no copy drift between push and inbox.
 *
 * The push/in-app copy strings ARE included here (mirroring the Sub-D matrix)
 * for: (a) the client-side regression test (SC-D1 — char limits + no `{var}`
 * leakage), (b) any future client-side fallback render. They are NOT the
 * delivery path (that is server-side notify-dispatch). Notification settings
 * use the startup-safe preference-default rule in
 * `businessNotificationPreferenceDefaults.ts`; the #3493 parity test prevents
 * that rule from drifting from this catalog. Currency-aware
 * `{amount}` formatting (Sub-D §2) is the server's job; the templates only
 * carry the `{amount}` slot.
 *
 * No magic numbers / no copy invention beyond the SPEC matrix.
 */

import type { IconName } from "../components/ui/Icon";

/**
 * Business notification types. The original 11 v1 types (SUB-D §0) plus the
 * #3645 PR10 organiser payout visibility set (failed / waiting-for-bank /
 * paused / resumed). `business.payout_paid` was already in v1.
 */
export type BusinessNotificationType =
  | "business.order_paid"
  | "business.event_sold_out"
  | "business.low_inventory"
  | "business.refund_processed"
  | "business.cancel_refunds_released"
  | "business.door_tap_not_completed"
  | "business.door_tap_paid_unseen"
  | "business.venue_till_paid_late"
  | "business.venue_order_ready"
  | "business.venue_till_tap_paid_unseen"
  | "business.venue_till_tap_not_completed"
  | "business.dispute_opened"
  | "business.installment_failed"
  | "business.installment_at_risk"
  | "business.dispute_action_needed"
  | "business.payout_paid"
  | "business.payout_late"
  | "business.payout_debt_withheld"
  | "business.payout_failed"
  | "business.payout_waiting_for_bank"
  | "business.payouts_paused"
  | "business.payouts_resumed"
  | "business.discount_limit_80"
  | "business.discount_ended"
  | "business.discount_needs_attention"
  | "business.account_status_changed"
  | "business.new_review"
  | "business.claim_decision"
  | "business.team_member_joined"
  | "business.community_announcement"
  | "business.community_roadmap_updated"
  | "business.support_new_ticket"
  | "business.brand_group_message"
  // #4238 W6b: the nine Host ad notices (server: _shared/hostAdNotices.ts).
  | "business.ad_live"
  | "business.ad_rejected"
  | "business.ad_part_rejected"
  | "business.ad_paused"
  | "business.ad_credit_low"
  | "business.ad_ended"
  | "business.ad_slow_sales"
  | "business.ad_creative_tired"
  | "business.ad_last_tickets";

/** Severity union — mirrors `NotificationTemplate.severity`. */
export type NotificationSeverity = "blocking" | "warning" | "info";

/**
 * The four visual families the 11 types collapse into (SUB-C_DESIGN §2).
 * The family drives the leading-icon accent + tint + emphasis — the triage
 * layer a brand reads before the words.
 */
export type NotificationFamily = "money" | "risk" | "audience" | "team";

export interface BusinessNotificationTemplate {
  readonly type: BusinessNotificationType;
  readonly pushTitle: string;
  readonly pushBody: string;
  readonly inAppTitle: string;
  readonly inAppBody: string;
  readonly severity: NotificationSeverity;
  readonly family: NotificationFamily;
  /** Leading icon (from Icon.tsx; SUB-C_DESIGN §2.2/§3.5). */
  readonly icon: IconName;
  /** Master settings category (SUB-D §5). */
  readonly masterCategory:
    | "orderActivity"
    | "paymentsTrust"
    | "audienceContent"
    | "brandTeam";
  /** Default push opt-in (SUB-D §4). */
  readonly defaultPush: boolean;
  /** Default in-app opt-in (SUB-D §4 — all 11 default ON). */
  readonly defaultInApp: boolean;
}

/**
 * BUSINESS_NOTIFICATION_TEMPLATES — the 11 v1 types plus #3645 PR10 payout
 * visibility types.
 *
 * Copy mirrors SUB-D §3 / §8. Branch types (`account_status_changed`,
 * `claim_decision`) carry the DEFAULT branch copy here; the branch-specific
 * strings live in `BUSINESS_NOTIFICATION_BRANCH_COPY` below and are what
 * notify-dispatch + any client fallback select on `data.status`/`data.decision`.
 */
export const BUSINESS_NOTIFICATION_TEMPLATES: Record<
  BusinessNotificationType,
  BusinessNotificationTemplate
> = {
  "business.order_paid": {
    type: "business.order_paid",
    pushTitle: "New sale",
    pushBody: "{eventTitle}: you'll get {amount}, paid out about a day from now.",
    inAppTitle: "New sale",
    inAppBody: "{qty} × {eventTitle} — you'll get {amount}. Tap to see its payout.",
    severity: "info",
    family: "money",
    icon: "cash",
    masterCategory: "orderActivity",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.event_sold_out": {
    type: "business.event_sold_out",
    pushTitle: "Sold out 🎉",
    pushBody: "{eventTitle} is sold out — nice work.",
    inAppTitle: "{eventTitle} sold out",
    inAppBody: "All {capacity} spots are gone. Nice work.",
    severity: "info",
    family: "money",
    icon: "ticket",
    masterCategory: "orderActivity",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.low_inventory": {
    type: "business.low_inventory",
    pushTitle: "Almost gone",
    pushBody: "{eventTitle}: only {remaining} left.",
    inAppTitle: "{eventTitle} is almost gone",
    inAppBody:
      "Only {remaining} of {capacity} left. Promote it while there's still demand.",
    severity: "warning",
    family: "money",
    icon: "flash",
    masterCategory: "orderActivity",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.refund_processed": {
    type: "business.refund_processed",
    pushTitle: "Refund processed",
    pushBody: "{amount} refunded for {eventTitle}.",
    inAppTitle: "Refund processed",
    inAppBody:
      "{amount} was refunded for {eventTitle}. The buyer sees it in 5–10 business days.",
    severity: "info",
    family: "money",
    icon: "refund",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  // #3645 item 6 — admin released a held cancel-refund batch; fan-out is moving.
  "business.door_tap_not_completed": {
    type: "business.door_tap_not_completed",
    pushTitle: "Door payment not finished",
    pushBody:
      "A Tap to Pay sale for {eventTitle} wasn't approved. No money was taken. Open door sales to take it again.",
    inAppTitle: "Door payment not finished",
    inAppBody:
      "A Tap to Pay sale for {eventTitle} wasn't approved. No money was taken. Open door sales to take it again.",
    severity: "warning",
    family: "money",
    icon: "refund",
    masterCategory: "orderActivity",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4271 retest 4 P3-C — a door tap charged and recorded while nobody watched it
  // end (the sale was closed on "We don't know yet", or the app went away).
  "business.door_tap_paid_unseen": {
    type: "business.door_tap_paid_unseen",
    pushTitle: "Door card payment went through",
    pushBody:
      "A Tap to Pay payment for {eventTitle} went through. It's recorded in door sales. Don't take this payment again.",
    inAppTitle: "Door card payment went through",
    inAppBody:
      "A Tap to Pay payment for {eventTitle} went through. It's recorded in door sales. Don't take this payment again.",
    severity: "info",
    family: "money",
    icon: "receipt",
    masterCategory: "orderActivity",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4490 spec 08 O2 — Till card money: a cancelled payment that was paid
  // anyway (refund it or keep it), and Till taps nobody saw end.
  // #4490 spec 08 §11 T5 — a station marked a Till round ready: the person who
  // sent it (and the check's server) takes it out.
  "business.venue_order_ready": {
    type: "business.venue_order_ready",
    pushTitle: "Ready to take out",
    pushBody: "The kitchen marked your order ready",
    inAppTitle: "Ready to take out",
    inAppBody: "The kitchen marked your order ready",
    severity: "info",
    family: "team",
    icon: "check",
    masterCategory: "orderActivity",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.venue_till_paid_late": {
    type: "business.venue_till_paid_late",
    pushTitle: "A cancelled payment was paid",
    pushBody: "Refund it or keep it as payment",
    inAppTitle: "A cancelled payment was paid",
    inAppBody: "Refund it or keep it as payment",
    severity: "warning",
    family: "money",
    icon: "refund",
    masterCategory: "orderActivity",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.venue_till_tap_paid_unseen": {
    type: "business.venue_till_tap_paid_unseen",
    pushTitle: "Till card payment went through",
    pushBody: "A Tap to Pay payment on the Till went through. It's on the check. Don't take this payment again.",
    inAppTitle: "Till card payment went through",
    inAppBody: "A Tap to Pay payment on the Till went through. It's on the check. Don't take this payment again.",
    severity: "info",
    family: "money",
    icon: "receipt",
    masterCategory: "orderActivity",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.venue_till_tap_not_completed": {
    type: "business.venue_till_tap_not_completed",
    pushTitle: "Till payment not finished",
    pushBody: "A Tap to Pay payment on the Till wasn't approved. No money was taken. Open the Till to take it again.",
    inAppTitle: "Till payment not finished",
    inAppBody: "A Tap to Pay payment on the Till wasn't approved. No money was taken. Open the Till to take it again.",
    severity: "warning",
    family: "money",
    icon: "refund",
    masterCategory: "orderActivity",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.cancel_refunds_released": {
    type: "business.cancel_refunds_released",
    pushTitle: "Refunds are on their way",
    pushBody:
      "{eventTitle}: Mingla has released the held refunds. Buyers are being refunded.",
    inAppTitle: "Refunds are on their way",
    inAppBody:
      "{eventTitle}: Mingla has released the held refunds. Buyers are being refunded.",
    severity: "info",
    family: "money",
    icon: "refund",
    masterCategory: "orderActivity",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.dispute_opened": {
    type: "business.dispute_opened",
    pushTitle: "Dispute opened",
    pushBody: "A {amount} charge is disputed. Tap to review.",
    inAppTitle: "A charge was disputed",
    inAppBody:
      "A buyer disputed a {amount} charge. Review it in Payments — you can respond before {evidenceDueBy}.",
    severity: "warning",
    family: "risk",
    icon: "shield",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.installment_failed": {
    type: "business.installment_failed",
    pushTitle: "Trip payment missed",
    pushBody: "A {amount} instalment for {eventTitle} didn't go through. We'll try again on {nextDate}.",
    inAppTitle: "Trip payment missed",
    inAppBody: "A {amount} instalment for {eventTitle} didn't go through. We'll try again on {nextDate}.",
    severity: "warning",
    family: "risk",
    icon: "receipt",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.installment_at_risk": {
    type: "business.installment_at_risk",
    pushTitle: "Booking at risk",
    pushBody: "{buyerName}'s booking for {eventTitle} is at risk after 3 missed payments. Review it in Trip Money.",
    inAppTitle: "Booking at risk",
    inAppBody: "{buyerName}'s booking for {eventTitle} is at risk after 3 missed payments. Review it in Trip Money.",
    severity: "blocking",
    family: "risk",
    icon: "flag",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.dispute_action_needed": {
    type: "business.dispute_action_needed",
    pushTitle: "Evidence due soon",
    pushBody:
      "Submit evidence by {evidenceDueBy} to contest a {amount} dispute.",
    inAppTitle: "Evidence needed to contest a dispute",
    inAppBody:
      "Submit your evidence by {evidenceDueBy} or the {amount} dispute is lost by default. Tap to respond.",
    severity: "blocking",
    family: "risk",
    icon: "flag",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.payout_paid": {
    type: "business.payout_paid",
    pushTitle: "Paid to your bank",
    pushBody: "{amount} reached your bank.",
    inAppTitle: "Paid to your bank",
    inAppBody: "{amount} reached your bank. Tap to see the payout.",
    severity: "info",
    family: "money",
    icon: "bank",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.payout_late": {
    type: "business.payout_late",
    pushTitle: "Payout late",
    pushBody: "Your {amount} payout is late. That’s on us, and we’re on it. No action needed.",
    inAppTitle: "Payout late, on us",
    inAppBody: "Your {amount} payout is late. That’s on us, and we’re on it. No action needed.",
    severity: "warning",
    family: "money",
    icon: "clock",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.payout_debt_withheld": {
    type: "business.payout_debt_withheld",
    pushTitle: "Payout adjusted",
    pushBody: "{amount} came out of this payout for a refund after an earlier payout.",
    inAppTitle: "Refund after an earlier payout",
    inAppBody: "{amount} came out of this payout for a refund after an earlier payout. Tap to see the line.",
    severity: "info",
    family: "money",
    icon: "receipt",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  // #3645 PR10 — organiser payout visibility (both rails). Copy mirrors
  // organiserPayoutNotify so push / inbox / status card say the same thing.
  "business.payout_failed": {
    type: "business.payout_failed",
    pushTitle: "Payout couldn't be sent",
    pushBody: "We couldn't send a payout. Check your bank details.",
    inAppTitle: "Payout couldn't be sent",
    inAppBody:
      "We couldn't send a payout to your bank. Check your bank details or contact support.",
    severity: "warning",
    family: "risk",
    icon: "bank",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.payout_waiting_for_bank": {
    type: "business.payout_waiting_for_bank",
    pushTitle: "Add a bank to get paid",
    pushBody: "A payout is ready — add a bank so we can send it.",
    inAppTitle: "Add a bank to get paid",
    inAppBody:
      "A payout is ready to send, but Mingla is waiting until you add a bank account.",
    severity: "warning",
    family: "money",
    icon: "bank",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.payouts_paused": {
    type: "business.payouts_paused",
    pushTitle: "Payouts paused",
    pushBody: "Your sales keep adding up. They'll send once payouts resume.",
    inAppTitle: "Payouts paused",
    inAppBody:
      "Payouts are paused. Your sales keep adding up and will be sent once payouts resume.",
    severity: "warning",
    family: "money",
    icon: "clock",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.payouts_resumed": {
    type: "business.payouts_resumed",
    pushTitle: "Payouts resumed",
    pushBody: "Payouts are back on. Money waiting for you will be sent.",
    inAppTitle: "Payouts resumed",
    inAppBody: "Payouts are back on. Money waiting for you will be sent.",
    severity: "info",
    family: "money",
    icon: "bank",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.discount_limit_80": {
    type: "business.discount_limit_80",
    pushTitle: "Discount almost used up",
    pushBody: "{name} has {left} left.",
    inAppTitle: "Discount almost used up",
    inAppBody: "{name} has {left} left.",
    severity: "info",
    family: "money",
    icon: "tag",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.discount_ended": {
    type: "business.discount_ended",
    pushTitle: "Discount ended",
    pushBody: "{name} has ended ({reason}).",
    inAppTitle: "Discount ended",
    inAppBody: "{name} has ended ({reason}).",
    severity: "info",
    family: "money",
    icon: "tag",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.discount_needs_attention": {
    type: "business.discount_needs_attention",
    pushTitle: "A discount needs attention",
    pushBody: "{name} {reason}. Open Discounts to fix it.",
    inAppTitle: "A discount needs attention",
    inAppBody: "{name} {reason}. Open Discounts to fix it.",
    severity: "warning",
    family: "money",
    icon: "tag",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.account_status_changed": {
    type: "business.account_status_changed",
    // Default branch = restricted (the loud, action-bearing one).
    pushTitle: "Payments paused",
    pushBody: "{brandName}: payments are paused. Tap to resolve.",
    inAppTitle: "Payments paused on {brandName}",
    inAppBody:
      "Payments are paused while a few details are verified. Resolve it to start accepting payments again.",
    severity: "blocking",
    family: "risk",
    icon: "shield",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.new_review": {
    type: "business.new_review",
    pushTitle: "New review",
    pushBody: "{rating}★ — see what they said.",
    inAppTitle: "New {rating}★ review",
    inAppBody: "Someone left {brandName} a {rating}★ review. Tap to read it.",
    severity: "info",
    family: "audience",
    icon: "star",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.claim_decision": {
    type: "business.claim_decision",
    // Default branch = approved.
    pushTitle: "Claim approved",
    pushBody: "{brandName} is yours. Tap to finish setup.",
    inAppTitle: "{brandName} claim approved",
    inAppBody:
      "You now manage {brandName}. Tap to finish your listing and start reaching people nearby.",
    severity: "info",
    family: "team",
    icon: "check",
    masterCategory: "brandTeam",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.team_member_joined": {
    type: "business.team_member_joined",
    pushTitle: "Teammate joined",
    pushBody: "{memberName} joined {brandName} as {role}.",
    inAppTitle: "{memberName} joined your team",
    inAppBody: "{memberName} accepted your invite to {brandName} as {role}.",
    severity: "info",
    family: "team",
    icon: "users",
    masterCategory: "brandTeam",
    // SUB-D §4: the one push=OFF default (alert-fatigue rule).
    defaultPush: false,
    defaultInApp: true,
  },
  "business.community_announcement": {
    type: "business.community_announcement",
    pushTitle: "Mingla announcement",
    pushBody: "Open Mingla Host to read the update.",
    inAppTitle: "Mingla announcement",
    inAppBody: "Open Mingla Host to read the update.",
    severity: "info",
    family: "audience",
    icon: "megaphone",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.community_roadmap_updated": {
    type: "business.community_roadmap_updated",
    pushTitle: "Mingla roadmap updated",
    pushBody: "See what’s new in Now, Next and Later.",
    inAppTitle: "Mingla roadmap updated",
    inAppBody: "See what’s new in Now, Next and Later.",
    severity: "info",
    family: "audience",
    icon: "notebook",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.support_new_ticket": {
    type: "business.support_new_ticket",
    pushTitle: "New support request",
    pushBody: "A new support ticket needs attention.",
    inAppTitle: "New support request",
    inAppBody: "A new support ticket needs attention.",
    severity: "info",
    family: "team",
    icon: "inbox",
    masterCategory: "brandTeam",
    defaultPush: true,
    defaultInApp: true,
  },
  "business.brand_group_message": {
    type: "business.brand_group_message",
    pushTitle: "New Brand group message",
    pushBody: "Open Mingla Host to read the message.",
    inAppTitle: "New Brand group message",
    inAppBody: "Open Mingla Host to read the message.",
    severity: "info",
    family: "team",
    icon: "chat",
    masterCategory: "brandTeam",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4238 W6b — deep link: mingla-business://brand/{brandId}/ads/{planId}.
  "business.ad_live": {
    type: "business.ad_live",
    pushTitle: "Your ad is live",
    pushBody: "{event} is now showing on {app}.",
    inAppTitle: "Your ad is live",
    inAppBody: "{event} is now showing on {app}.",
    severity: "info",
    family: "audience",
    icon: "megaphone",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4238 W6b — deep link: mingla-business://brand/{brandId}/ads/{planId}.
  "business.ad_rejected": {
    type: "business.ad_rejected",
    pushTitle: "{app} didn't approve your ad",
    pushBody: "Open the ad to see what to change.",
    inAppTitle: "{app} didn't approve your ad",
    inAppBody: "Nothing was spent. Open the ad to see what to change, then it goes back for review.",
    severity: "warning",
    family: "risk",
    icon: "flag",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4238 W6b — deep link: mingla-business://brand/{brandId}/ads/{planId}.
  "business.ad_part_rejected": {
    type: "business.ad_part_rejected",
    pushTitle: "{app} didn't approve {n} of your ads",
    pushBody: "Your other ads keep running.",
    inAppTitle: "{app} didn't approve {n} of your ads",
    inAppBody: "Your other ads keep running. Open the ad to replace the ones that weren't approved.",
    severity: "warning",
    family: "risk",
    icon: "flag",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4238 W6b — deep link: mingla-business://brand/{brandId}/ads/{planId}.
  "business.ad_paused": {
    type: "business.ad_paused",
    pushTitle: "Your ad is paused",
    pushBody: "Open the ad to see why and what to do.",
    inAppTitle: "Your ad is paused",
    inAppBody: "Open the ad to see the reason and what to do next.",
    severity: "warning",
    family: "risk",
    icon: "pause",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4238 W6b — deep link: mingla-business://brand/{brandId}/ads/{planId}.
  "business.ad_credit_low": {
    type: "business.ad_credit_low",
    pushTitle: "Ad credit is running low",
    pushBody: "Your ad will stop on {date}. Top up {amount} to keep it running to the end.",
    inAppTitle: "Ad credit is running low",
    inAppBody: "Your ad will stop on {date}, before its end date. Top up {amount} to keep it running to the end.",
    severity: "warning",
    family: "money",
    icon: "cash",
    masterCategory: "paymentsTrust",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4238 W6b — deep link: mingla-business://brand/{brandId}/ads/{planId}.
  "business.ad_ended": {
    type: "business.ad_ended",
    pushTitle: "Your ad has ended",
    pushBody: "Spent {spend}. Results counted by Mingla: {results}.",
    inAppTitle: "Your ad has ended",
    inAppBody: "Spent {spend}. Results counted by Mingla: {results}. Unused credit comes back to your balance.",
    severity: "info",
    family: "money",
    icon: "chart",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4238 W6b — deep link: mingla-business://brand/{brandId}/ads/{planId}.
  "business.ad_slow_sales": {
    type: "business.ad_slow_sales",
    pushTitle: "Sales are slower than expected",
    pushBody: "{event} is selling fewer tickets than expected.",
    inAppTitle: "Sales are slower than expected",
    inAppBody: "{event} is selling fewer tickets than expected. Open the ad for ideas to pick it up.",
    severity: "info",
    family: "audience",
    icon: "trending",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4238 W6b — deep link: mingla-business://brand/{brandId}/ads/{planId}.
  "business.ad_creative_tired": {
    type: "business.ad_creative_tired",
    pushTitle: "Your ad is getting tired",
    pushBody: "People on {app} have seen it a lot.",
    inAppTitle: "Your ad is getting tired",
    inAppBody: "People on {app} have seen it a lot. Add a new video or photo to keep results up.",
    severity: "info",
    family: "audience",
    icon: "video",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
  // #4238 W6b — deep link: mingla-business://brand/{brandId}/ads/{planId}.
  "business.ad_last_tickets": {
    type: "business.ad_last_tickets",
    pushTitle: "Only a few tickets left",
    pushBody: "Want your ad to say these are the last tickets?",
    inAppTitle: "Only a few tickets left",
    inAppBody: "Want your ad to say these are the last tickets for {event}? Open the ad to turn it on.",
    severity: "info",
    family: "money",
    icon: "ticket",
    masterCategory: "audienceContent",
    defaultPush: true,
    defaultInApp: true,
  },
};

/**
 * Branch copy for the two types that branch on a `data` discriminator
 * (SUB-D §3.8 + §3.10). Used by the client-side regression test and any
 * fallback render; notify-dispatch owns the delivered copy.
 */
export const BUSINESS_NOTIFICATION_BRANCH_COPY: {
  readonly "business.account_status_changed": {
    readonly restricted: Pick<
      BusinessNotificationTemplate,
      "pushTitle" | "pushBody" | "inAppTitle" | "inAppBody"
    >;
    readonly reactivated: Pick<
      BusinessNotificationTemplate,
      "pushTitle" | "pushBody" | "inAppTitle" | "inAppBody"
    >;
  };
  readonly "business.claim_decision": {
    readonly approved: Pick<
      BusinessNotificationTemplate,
      "pushTitle" | "pushBody" | "inAppTitle" | "inAppBody"
    >;
    readonly rejected: Pick<
      BusinessNotificationTemplate,
      "pushTitle" | "pushBody" | "inAppTitle" | "inAppBody"
    >;
  };
} = {
  "business.account_status_changed": {
    restricted: {
      pushTitle: "Payments paused",
      pushBody: "{brandName}: payments are paused. Tap to resolve.",
      inAppTitle: "Payments paused on {brandName}",
      inAppBody:
        "Payments are paused while a few details are verified. Resolve it to start accepting payments again.",
    },
    reactivated: {
      pushTitle: "Payments back on",
      pushBody: "{brandName} can accept payments again.",
      inAppTitle: "{brandName} is back online",
      inAppBody:
        "Verification is complete — payments and payouts are working again. Nothing more for you to do.",
    },
  },
  "business.claim_decision": {
    approved: {
      pushTitle: "Claim approved",
      pushBody: "{brandName} is yours. Tap to finish setup.",
      inAppTitle: "{brandName} claim approved",
      inAppBody:
        "You now manage {brandName}. Tap to finish your listing and start reaching people nearby.",
    },
    rejected: {
      pushTitle: "Claim update",
      pushBody:
        "We couldn't approve your {brandName} claim. Tap for next steps.",
      inAppTitle: "About your {brandName} claim",
      inAppBody:
        "We couldn't approve your claim for {brandName}. {rejectionReason} Tap to see how to resolve it.",
    },
  },
};

/** Type guard — is this row a known v1 business type? */
export function isBusinessNotificationType(
  type: string,
): type is BusinessNotificationType {
  return Object.prototype.hasOwnProperty.call(
    BUSINESS_NOTIFICATION_TEMPLATES,
    type,
  );
}

/**
 * Resolve the visual family + icon + severity for ANY inbox row `type`
 * (SUB-C_DESIGN §2). Known `business.*` types map via the template table.
 * `stripe.*` types map onto Money/Risk by their severity (SUB-C_DESIGN §2:
 * "blocking/warning → Risk amber; info → Money/neutral"). Unknown types
 * fall back to a neutral Money treatment so a row never renders un-iconed.
 */
export interface NotificationVisual {
  readonly family: NotificationFamily;
  readonly icon: IconName;
  readonly severity: NotificationSeverity;
}

/** #4453 — sent by issue_4453_website_request_ready ("Ready for review" on the Support desk). */
export const WEBSITE_REQUEST_READY_TYPE = "business.website_request_ready";

const STRIPE_RISK_TYPES = new Set<string>([
  "stripe.kyc_deadline_warning_7d",
  "stripe.kyc_deadline_warning_3d",
  "stripe.kyc_deadline_warning_1d",
  "stripe.payout_failed",
  "stripe.account_deauthorized",
  "stripe.bank_verification_required",
  "stripe.account_restricted",
]);

/**
 * #4931 — kinds the server words itself (no catalog entry), each with its own
 * icon so the bell is scannable. Matched by exact type, then by prefix.
 */
const SERVER_WORDED_VISUALS: readonly (readonly [string, NotificationFamily, IconName])[] = [
  ["business.brand_guest_message", "audience", "reply"],
  ["business.brand_enquiry_", "audience", "mail"],
  ["business.team_mention", "team", "tag"],
  ["business.team_decision", "team", "check"],
  ["business.team_due", "team", "clock"],
  ["business.team_", "team", "send"],
  ["business.venue_order_placed", "money", "receipt"],
  ["business.venue_order_unacknowledged", "risk", "clock"],
  ["business.venue_order_ready", "audience", "tap"],
  ["business.venue_till_", "money", "tap"],
  ["business.door_tap_", "risk", "scan"],
  ["business.stay_", "audience", "calendar"],
  ["business.table_cancelled", "audience", "close"],
  ["business.table_", "audience", "calendarPlus"],
  ["business.private_hire_request", "audience", "home"],
  ["business.booking_cancelled_by_guest", "audience", "close"],
  ["business.event_day", "audience", "ticket"],
  ["business.door_duty", "team", "scan"],
  ["business.morning_after", "audience", "chart"],
  ["business.daily_count", "audience", "trending"],
  ["business.refund_stuck", "risk", "refund"],
  ["business.dispute_", "risk", "shield"],
  ["business.campaign_", "audience", "megaphone"],
  ["business.event_removed", "risk", "flag"],
  ["business.listing_removed", "risk", "flag"],
  ["business.role_", "team", "users"],
  ["business.invite_declined", "team", "user"],
  ["business.rsvp_contribution_received", "money", "gift"],
  ["business.rsvp_", "audience", "calendarPlus"],
  ["business.free_ticket_claimed", "audience", "ticket"],
  ["business.brand_invite_pending", "team", "user"],
  ["business.gig.", "audience", "video"],
  ["business.local.review_posted", "audience", "star"],
  ["business.referral.", "money", "link"],
  ["business.partner_", "money", "bank"],
  ["business.meeting_point_due", "audience", "location"],
  ["business.blast_form_closed", "audience", "list"],
  ["business.brand_form_reminder_held", "audience", "template"],
  ["business.venue_details_change_decision", "team", "edit"],
  ["business.site_", "team", "globe"],
  ["business.support_", "team", "phone"],
  // #4931 — an alert the team built, the retired Community, and staff alerts.
  ["business.custom_alert", "team", "flash"],
  ["business.community_", "team", "inbox"],
  ["admin.", "team", "shield"],
  ["business.mingla_update", "team", "sparkle"],
];

export function resolveNotificationVisual(type: string): NotificationVisual {
  if (isBusinessNotificationType(type)) {
    const t = BUSINESS_NOTIFICATION_TEMPLATES[type];
    return { family: t.family, icon: t.icon, severity: t.severity };
  }
  // #4453 — "your website change is ready" is a transactional notice from the
  // Mingla team (no settings toggle, so it is not in the catalog above; its
  // words are written by the server). In the bell it reads as a team message
  // with good news, not the neutral Money fallback.
  if (type === WEBSITE_REQUEST_READY_TYPE) {
    return { family: "team", icon: "check", severity: "info" };
  }
  // stripe.reactivation_complete = positive Money-ish info.
  if (type === "stripe.reactivation_complete") {
    return { family: "team", icon: "check", severity: "info" };
  }
  if (type === "stripe.refund_processed") {
    return { family: "money", icon: "refund", severity: "info" };
  }
  if (STRIPE_RISK_TYPES.has(type) || type.startsWith("stripe.")) {
    return { family: "risk", icon: "shield", severity: "warning" };
  }
  const worded = SERVER_WORDED_VISUALS.find(([prefix]) => type.startsWith(prefix));
  if (worded !== undefined) {
    return { family: worded[1], icon: worded[2], severity: "info" };
  }
  // Defensive fallback for any unknown row that slips the prefix filter.
  return { family: "money", icon: "bell", severity: "info" };
}

/**
 * Interpolate `{var}` slots with a sensible literal fallback so a raw `{var}`
 * is NEVER shown (SC-D1). Mirrors the notify-dispatch convention. Used by the
 * client-side fallback render + the regression test.
 */
export function interpolateTemplate(
  template: string,
  vars: Readonly<Record<string, string | undefined>>,
): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const v = vars[key];
    return typeof v === "string" && v.length > 0
      ? v
      : FALLBACK_LITERALS[key] ?? "";
  });
}

/** Per-slot fallback literals (SUB-D §3 "Fallback:" notes). */
const FALLBACK_LITERALS: Readonly<Record<string, string>> = {
  eventTitle: "your listing",
  amount: "a new amount",
  qty: "1",
  capacity: "every",
  remaining: "a few",
  evidenceDueBy: "the deadline",
  arrivalDate: "soon",
  brandName: "your brand",
  rating: "a new",
  decision: "updated",
  rejectionReason: "",
  memberName: "A new teammate",
  role: "a teammate",
  status: "updated",
  name: "A discount",
  left: "a few",
  reason: "its limit was reached",
  // #4238 W6b ad notices.
  event: "Your event",
  app: "the app",
  n: "some",
  date: "soon",
  spend: "your budget",
  results: "your results",
};
