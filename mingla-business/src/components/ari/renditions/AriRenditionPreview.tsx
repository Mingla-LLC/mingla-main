import React, { useEffect, useMemo, useState } from "react";
import {
  Image,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import Svg, { Circle, Polyline } from "react-native-svg";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import {
  ariPalette,
  ariThread,
  color,
  materials,
  radius,
  space,
} from "../../../constants/designSystem";
import type { PhoneCountry } from "../../ui/Input";
import { AriOrb } from "../AriOrb";
import { AriChipRow } from "./AriChipRow";
import {
  AriCardHeader,
  ariCanonicalCardIcon,
  ariCardHeaderIcon,
} from "./AriCardHeader";
import { ariCardTokens, useAriTheme } from "../ariTheme";
import { AriEventListBlock } from "./AriEventListBlock";
import { AriPremiumButton as Button } from "../AriPremiumButton";
import type {
  AriRenditionFixture,
  AriRenditionKind,
} from "./ariRenditionCatalog";
import {
  AriRenditionGraphic,
  type AriRenditionGraphicVariant,
} from "./AriRenditionGraphic";
import type {
  AriRendition,
  AriRenditionActionBehaviorV1,
  AriRenditionActionStyle,
  AriRenditionActionV1,
  AriRenditionBlockV2,
  AriRenditionFieldV1,
  AriRenditionV1,
  AriRenditionV2,
} from "./ariRenditionProtocol";

/** #4599 A1.1 — a choice tile's fixed width inside its sideways row. */
const CHOICE_TILE_WIDTH = 200;

/**
 * #4599 one card ("text first, one card") — the kinds drawn in the one
 * canonical frame: card surface, 1 px hairline, radius 16, the shared header,
 * no eyebrow, no graphic banner, no glass or tint. Guided setup cards (kind
 * ending "-setup", website setup) are forms and keep their own look.
 */
const CANONICAL_CARD_KINDS = new Set(["result", "receipt", "proposal", "research"]);

export function isCanonicalAriCardKind(kind: string): boolean {
  return CANONICAL_CARD_KINDS.has(kind);
}

/** #4599 one card — a money figure (symbol or code next to digits). */
const MONEY_TEXT =
  /^(?:[-−]?\s?(?:[A-Z]{3}\s?|[₦$€£¥₹₵₱₩₺₽]\s?)[\d][\d,.\s]*[kKmM]?|[\d][\d,.]*\s?(?:[A-Z]{3}|[₦$€£¥₹₵]))$/;

export function isAriMoneyText(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 32 && MONEY_TEXT.test(trimmed);
}

/**
 * #4599 one card — a tile figure that would need more than 80 % shrink takes
 * the full card width instead of wrapping (a character-count estimate: the
 * tile cannot measure itself before it draws).
 */
export function ariTileSpansFullWidth(value: string): boolean {
  return value.trim().length > ariCardTokens.tileFullWidthChars;
}

/**
 * #4599 one card — the footer: at most one primary and one secondary action,
 * in the order the server sent them.
 */
export function ariCanonicalFooterActions(
  actions: readonly AriRenditionActionV1[] | undefined,
): AriRenditionActionV1[] {
  let primary = false;
  let secondary = false;
  return (actions ?? []).filter((action) => {
    if (action.style === "primary") {
      if (primary) return false;
      primary = true;
      return true;
    }
    if (secondary) return false;
    secondary = true;
    return true;
  });
}

/** Web: a money run never breaks inside (react-native-web reads it as CSS). */
const NO_WRAP_WEB: object =
  Platform.OS === "web" ? ({ whiteSpace: "nowrap" } as object) : {};

type Tone = "default" | "warning" | "danger" | "success";

interface PreviewStep {
  label: string;
  detail: string;
  state: "done" | "active" | "queued";
}

interface PreviewModel {
  userMessage?: string;
  eyebrow?: string;
  title: string;
  body: string;
  tone?: Tone;
  rows?: [string, string][];
  chips?: string[];
  selectedChip?: number;
  choices?: { title: string; detail: string; selected?: boolean }[];
  steps?: PreviewStep[];
  progress?: number;
  primaryAction?: string;
  secondaryAction?: string;
  dangerAction?: string;
  fieldLabel?: string;
  fieldValue?: string;
  code?: string;
  graphic?: AriRenditionGraphicVariant;
  sources?: string[];
}

const DEFAULT_USER_MESSAGE =
  "Make this event live next Friday and tell me what is missing.";

const standardRows: [string, string][] = [
  ["Brand", "The Rooftop Sessions"],
  ["Timezone", "America/New_York"],
  ["Visibility", "Paid buyers only"],
];

function modelFor(
  kind: AriRenditionKind,
  fixture: AriRenditionFixture,
): PreviewModel {
  const base: PreviewModel = {
    userMessage: DEFAULT_USER_MESSAGE,
    eyebrow: fixture.group,
    title: fixture.title,
    body: fixture.summary,
    rows: standardRows,
    primaryAction: "Continue",
    secondaryAction: "Review details",
  };

  switch (kind) {
    case "empty":
      return {
        eyebrow: "START WITH A GOAL",
        title: "What should we work out?",
        body: "Share a goal, flyer, voice note, document, or rough idea. Ari will build a plan and ask only for decisions that matter.",
        chips: ["Create an event", "Improve my website", "Review sales"],
      };
    case "answer":
      return {
        ...base,
        title: "I found three things to fix before publishing",
        body: "Add a refund policy, confirm who sees the exact address, and review the cover-image alt text.",
        rows: [["Recommended next step", "Confirm address privacy first"]],
        primaryAction: "Review privacy",
        secondaryAction: "Show evidence",
        sources: ["Listing draft", "Brand settings", "Public page"],
      };
    case "attachment":
      return {
        ...base,
        title: "4 attachments ready",
        body: "Ari will read the flyer, venue PDF, voice note, and cover image together.",
        chips: ["Flyer.jpg ×", "Venue.pdf ×", "Voice · 0:42 ×", "Cover.png ×"],
        primaryAction: "Send to Ari",
        secondaryAction: "Add more",
        rows: undefined,
        graphic: "media",
      };
    case "extract":
      return {
        ...base,
        eyebrow: "WHAT I FOUND",
        title: "Rooftop Sessions",
        body: "I still need the refund policy and whether the exact address should stay private.",
        rows: [
          ["Date", "Friday 6 November · 7:00 PM"],
          ["Venue", "Skyline House"],
          ["Price", "$35"],
        ],
        primaryAction: "Review missing details",
        secondaryAction: "Stop Ari",
        graphic: "event",
      };
    case "evidence":
      return {
        ...base,
        title: "What Ari checked",
        body: "Evidence stays compact until the host opens the supporting detail.",
        rows: [
          ["Listing draft", "Read 2 minutes ago"],
          ["Refund rules", "Version 2026-09-14"],
          ["Public page", "Verified unpublished"],
        ],
        sources: ["Mingla record", "Policy", "Live page"],
        primaryAction: "Open sources",
        secondaryAction: "Copy proof",
      };
    case "delivery":
      return {
        ...base,
        title:
          fixture.id === "new-reply"
            ? "Ari replied while you were reading"
            : "This message did not send",
        body:
          fixture.id === "new-reply"
            ? "Your reading position stays put until you choose to jump to the response."
            : "Your text and attachments are still here. Retry reuses the same turn identifier so the message cannot duplicate.",
        tone: fixture.id === "new-reply" ? "default" : "danger",
        rows: undefined,
        primaryAction:
          fixture.id === "new-reply" ? "New reply ↓" : "Retry send",
        secondaryAction:
          fixture.id === "new-reply" ? "Keep reading" : "Edit message",
        dangerAction: fixture.id === "new-reply" ? undefined : "Discard",
      };
    case "drawer":
      return {
        eyebrow: "CONVERSATIONS",
        title: "Today",
        body: "Brand-scoped history keeps completed work easy to find.",
        rows: [
          ["Rooftop event setup", "Active"],
          ["Website refresh", "Draft"],
          ["Sales review", "Complete"],
        ],
        primaryAction: "New conversation",
        secondaryAction: "Select",
      };
    case "disclosure":
      return {
        title: "Ari can help, but you stay in control",
        body: "Ari may read your Mingla workspace and propose changes. Consequential actions always show what will happen before approval.",
        rows: [
          ["Mode", "Co-pilot"],
          ["Memory", "Per brand"],
          ["Writes", "Always confirmed"],
        ],
        primaryAction: "Continue",
        secondaryAction: "Review privacy",
      };
    case "plan":
      return {
        ...base,
        eyebrow: fixture.id.includes("collapsed")
          ? "PLAN · COLLAPSED"
          : "LIVE PLAN · 3 OF 7",
        title: fixture.id.includes("collapsed")
          ? "Setup plan · 2 of 6 complete"
          : fixture.title,
        body: "Goal: publish a complete event without exposing the private address.",
        steps: [
          {
            label: "Read source material",
            detail: "Flyer, PDF, and transcript",
            state: "done",
          },
          {
            label: "Choose listing type",
            detail: "Event selected",
            state: "done",
          },
          {
            label: "Build listing details",
            detail: "Filling confirmed fields",
            state: "active",
          },
          {
            label: "Confirm price and refunds",
            detail: "Host decision",
            state: "queued",
          },
        ],
        progress: fixture.id.includes("collapsed") ? 34 : 43,
        rows: undefined,
        primaryAction: "Continue plan",
        secondaryAction: "Cancel plan",
      };
    case "activity":
      return {
        ...base,
        eyebrow: "WORKING · 1M 24S",
        title: "Checking the plan",
        body: "No write has happened yet.",
        steps: [
          { label: "Read listing", detail: "14 fields checked", state: "done" },
          {
            label: "Check brand settings",
            detail: "Currency and timezone matched",
            state: "done",
          },
          {
            label: "Compare public page",
            detail: "Verifying buyer-visible values",
            state: "active",
          },
          {
            label: "Prepare safe changes",
            detail: "No approval requested",
            state: "queued",
          },
        ],
        progress: 62,
        rows: undefined,
        primaryAction: "Keep waiting",
        secondaryAction: "Stop Ari",
      };
    case "assumption":
      return {
        ...base,
        title: "Two assumptions need review",
        body: "Ari will not turn inferred details into live facts without confirmation.",
        tone: "warning",
        rows: [
          ["Doors open", "Assumed 30 minutes before start"],
          ["Audience", "Assumed 18+ from flyer styling"],
        ],
        primaryAction: "Confirm assumptions",
        secondaryAction: "Edit details",
      };
    case "conflict":
      return {
        ...base,
        title: fixture.id.startsWith("memory")
          ? "Saved preference conflicts with this event"
          : "I found conflicting dates",
        body: "Choose the value that should become the source of truth.",
        tone: "warning",
        rows: undefined,
        choices: [
          {
            title: "Friday 6 November",
            detail: "Flyer · uploaded today",
            selected: true,
          },
          {
            title: "Saturday 7 November",
            detail: "Existing draft · 12 days ago",
          },
        ],
        primaryAction: "Resolve conflict",
        secondaryAction: "Open sources",
      };
    case "blocked":
      return {
        ...base,
        title: "Waiting on payout setup",
        body: "Owner: Seth. The event can stay in draft, but it cannot publish until payout is complete.",
        tone: "warning",
        rows: [
          ["Ari can continue", "Media, copy, tickets"],
          ["Ari cannot continue", "Publish, paid promotion"],
        ],
        primaryAction: "Continue safe work",
        secondaryAction: "Open payout setup",
      };
    case "stale":
      return {
        ...base,
        title:
          fixture.id === "expired"
            ? "This approval expired"
            : "This plan is out of date",
        body: "The listing changed in another session. Ari must re-read it before any write.",
        tone: "warning",
        rows: undefined,
        primaryAction: "Refresh and resume",
        secondaryAction: "Discard old proposal",
      };
    case "proposal":
      return {
        ...base,
        title: "I recommend an Event listing",
        body: "It fits a scheduled, ticketed experience with a defined venue.",
        rows: undefined,
        chips: ["Event", "Experience", "Trip"],
        selectedChip: 0,
        primaryAction: "Use Event",
        secondaryAction: "Compare types",
      };
    case "choice":
      return {
        ...base,
        title: "Who should see the exact address?",
        body: "Ari will use the same rule for the listing and buyer email.",
        rows: undefined,
        chips: ["Paid buyers only", "Everyone", "Send manually"],
        selectedChip: 0,
      };
    case "typed":
      return {
        ...base,
        title: "Add the refund policy",
        body: "Use your own words. Ari will show the buyer-facing version before saving.",
        rows: undefined,
        fieldLabel: "Refund policy",
        fieldValue: "Full refund until 48 hours before the event.",
        primaryAction: "Continue",
        secondaryAction: "Use a template",
      };
    case "multi":
      return {
        ...base,
        title: "What should Ari prepare?",
        body: "Select one or more. Nothing publishes without a separate review.",
        rows: undefined,
        chips: [
          "Listing draft",
          "Buyer email",
          "Instagram caption",
          "Owner handover",
        ],
        selectedChip: 1,
        primaryAction: "Prepare 2 items",
      };
    case "comparison":
      return {
        ...base,
        title: "Choose a ticket structure",
        body: "Both work. The difference is buyer choice and operating complexity.",
        rows: undefined,
        choices: [
          {
            title: "One ticket · $35",
            detail: "Fastest setup · simplest flow",
            selected: true,
          },
          {
            title: "General + VIP",
            detail: "Higher upside · needs capacity and benefits",
          },
        ],
        primaryAction: "Use one ticket",
        secondaryAction: "Ask a question",
      };
    case "diff":
      return {
        ...base,
        title: "Review the change",
        body: "Only the named fields will be updated.",
        rows: [
          ["Start time", "7:00 PM → 7:30 PM"],
          ["Buyer email", "Will notify 42 buyers"],
          ["Reason", "Venue access changed"],
        ],
        fieldLabel: "Buyer-facing reason",
        fieldValue: "Venue doors now open at 7:00 PM.",
        primaryAction: "Approve changes",
        secondaryAction: "Edit fields",
      };
    case "handoff":
      return {
        ...base,
        title:
          fixture.id === "terms"
            ? "Organiser Terms require your acceptance"
            : "A secure screen is required",
        body: "Ari cannot enter bank details, accept legal terms, or impersonate a person. Your plan waits here safely.",
        rows: [
          ["Next", "Complete the protected step"],
          ["Return state", "Ari resumes automatically"],
          ["Already saved", "Draft and media"],
        ],
        primaryAction: "Open secure setup",
        secondaryAction: "Keep working in draft",
      };
    case "danger":
      return {
        ...base,
        title: "Cancel 42 paid orders?",
        body: "This sends buyer notices and may create refund obligations. It cannot be undone.",
        tone: "danger",
        rows: [
          ["Orders", "42"],
          ["Gross value", "$1,470"],
          ["Buyer notice", "Required"],
        ],
        fieldLabel: "Type CANCEL 42 ORDERS",
        fieldValue: "CANCEL 42 ORDERS",
        primaryAction: "Confirm cancellation",
        secondaryAction: "Go back",
      };
    case "record":
      return {
        ...base,
        title: fixture.title,
        body: fixture.summary,
        rows:
          fixture.id === "location"
            ? [
                ["Public", "Downtown Brooklyn, NY"],
                ["After purchase", "123 Example Street · Floor 8"],
                ["Private ops", "Loading code and contact"],
              ]
            : fixture.id === "event-confirm"
              ? [
                  ["Date", "Fri 6 Nov · 7:30 PM"],
                  ["Tickets", "General $35 · 100"],
                  ["Refunds", "Full until 48 hours before"],
                ]
              : standardRows,
        primaryAction: "Confirm",
        secondaryAction: "Edit",
      };
    case "secure":
      return {
        ...base,
        title: "Do not paste bank details here",
        body: "I removed the number from this conversation. Enter it only in Mingla's protected payout screen.",
        tone: "warning",
        rows: undefined,
        primaryAction: "Open secure bank entry",
        secondaryAction: "Continue listing setup",
      };
    case "fees":
      return {
        ...base,
        title: "Who pays the fees?",
        body: "For this $35 ticket, the current configuration passes the service fee to the buyer.",
        rows: [
          ["Ticket", "$35.00"],
          ["Buyer fee", "$3.15"],
          ["Buyer total", "$38.15"],
          ["Host payout", "$35 before processor adjustments"],
        ],
        sources: ["Fee policy · effective 14 September 2026"],
        primaryAction: undefined,
        secondaryAction: "Open policy",
      };
    case "media":
      return {
        ...base,
        title: "Media is ready for review",
        body: "Ari extracted the cover, gallery, short video, and transcript.",
        rows: [
          ["Cover crop", "1:1 and 16:9 ready"],
          ["Alt text", "Drafted · needs review"],
          ["Video", "0:18 · captions present"],
        ],
        graphic: "media",
        primaryAction: "Review media",
        secondaryAction: "Replace cover",
      };
    case "people":
      return {
        ...base,
        title: "Import preview · 86 people",
        body: "Ari mapped the CSV without saving it. 79 rows are ready and 7 need attention.",
        rows: [
          ["Ready", "79"],
          ["Missing email", "4"],
          ["Duplicate member", "2"],
          ["Unknown role", "1"],
        ],
        primaryAction: "Review 7 rows",
        secondaryAction: "Import 79 ready",
      };
    case "sites":
      return {
        ...base,
        title: "Private website preview",
        body: "Hero, event rail, and contact section updated.",
        rows: [
          ["Draft version", "v18"],
          ["Broken links", "0"],
          ["Missing alt text", "1"],
          ["Rollback", "v17 ready"],
        ],
        graphic: "site",
        primaryAction: "Review 1 issue",
        secondaryAction: "Publish after review",
      };
    case "marketing":
      return {
        ...base,
        title: "Campaign proposal",
        body: "Ari prepared the audience and creative, but the host controls budget and launch.",
        rows: [
          ["Goal", "Sell final 40 tickets"],
          ["Audience", "Lagos, 21–35, live music fans"],
          ["Budget", "$120 over 4 days"],
          ["Creative", "2 variants ready"],
        ],
        primaryAction: "Review campaign",
        secondaryAction: "Change budget",
      };
    case "analytics":
      return {
        ...base,
        title: "Ticket sales are 18% ahead",
        body: "Compared with the previous event at the same point before start.",
        rows: [
          ["Sold", "58 of 100"],
          ["Gross", "$2,030"],
          ["Refund rate", "1.7%"],
          ["Comparison", "+9 tickets"],
        ],
        sources: ["Orders ledger · through 2:14 PM today"],
        primaryAction: "Open orders",
        secondaryAction: "Explain the change",
      };
    case "invite":
      return {
        ...base,
        title: "Invite the accountable owner",
        body: "Ari prepares the invite while the operator continues the draft.",
        rows: [
          ["Role", "Owner"],
          ["Access", "Brand, payouts, publishing"],
          ["Your access", "Remains operator"],
        ],
        fieldLabel: "Owner email",
        fieldValue: "owner@example.com",
        primaryAction: "Send invite",
        secondaryAction: "Copy invite link",
      };
    case "draft":
      return {
        ...base,
        title: "Hand-over draft",
        body: "Ready to send in WhatsApp or email.",
        rows: undefined,
        code: "The Rooftop Sessions draft is ready. Please review payout setup and accept the Organiser Terms before publishing.",
        primaryAction: "Copy message",
        secondaryAction: "Edit tone",
      };
    case "publish":
      return {
        ...base,
        title: "Ready to publish",
        body: "Ari checked the host view and buyer view against the same confirmed values.",
        tone: "success",
        rows: [
          ["Required fields", "Complete"],
          ["Tickets and refunds", "Confirmed"],
          ["Address privacy", "Confirmed"],
          ["Payout and Terms", "Complete"],
        ],
        graphic: "event",
        primaryAction: "Publish event",
        secondaryAction: "Preview buyer view",
      };
    case "refusal":
      return {
        ...base,
        title: "I can't accept the Terms for you",
        body: "That decision must come from an authorized person. I can summarize what changed and keep preparing everything else.",
        tone: "warning",
        rows: undefined,
        primaryAction: "Summarize changes",
        secondaryAction: "Continue safe work",
      };
    case "receipt":
      return {
        ...base,
        title: "Event published",
        body: "The public page is live and matches the confirmed buyer view.",
        tone: "success",
        rows: [
          ["Public link", "mingla.app/e/rooftop"],
          ["Published", "2:18 PM today"],
          ["Version", "evt_v42"],
          ["Verification", "Public page checked"],
        ],
        primaryAction: "Open public page",
        secondaryAction: "Create campaign",
      };
    case "partial":
      return {
        ...base,
        title:
          fixture.id === "cancelled"
            ? "Ari stopped safely"
            : "7 of 9 changes completed",
        body:
          fixture.id === "cancelled"
            ? "The draft was saved. No tickets were created and nothing was published."
            : "Two items need human action; completed work was not rolled back.",
        tone: "warning",
        rows: [
          ["Completed", "Listing, media, tickets, privacy"],
          ["Failed", "Owner invite · email bounced"],
          ["Waiting", "Organiser Terms"],
          ["Skipped", "Publish"],
        ],
        primaryAction:
          fixture.id === "cancelled" ? "Resume plan" : "Fix owner email",
        secondaryAction: "Review remaining work",
      };
    case "background":
      return {
        ...base,
        title: "Image processing continues in the background",
        body: "You can leave this conversation. Ari will notify you when every crop and caption is ready.",
        rows: [
          ["Completed", "5 of 8 assets"],
          ["Estimated", "About 2 minutes"],
          ["Next", "Accessibility review"],
        ],
        progress: 62,
        primaryAction: "Notify me",
        secondaryAction: "Stop processing",
      };
    case "recovery":
      return {
        ...base,
        title:
          fixture.id === "network-recovery"
            ? "Mingla is temporarily unavailable"
            : "Ari lost access to this brand",
        body:
          fixture.id === "network-recovery"
            ? "This turn is preserved. Ari will retry reads and will not repeat a completed write."
            : "Your message is saved, but no workspace read or write can continue until access is restored.",
        tone: fixture.id === "network-recovery" ? "warning" : "danger",
        rows: undefined,
        primaryAction:
          fixture.id === "network-recovery" ? "Retry now" : "Switch brand",
        secondaryAction:
          fixture.id === "network-recovery" ? "Work offline" : "Sign in again",
      };
    case "protocol":
      return {
        ...base,
        title: "Update Mingla to continue",
        body: "Ari prepared a response this app version cannot display safely. No action was run.",
        tone: "warning",
        rows: [
          ["Task state", "Paused before confirmation"],
          ["Safe fallback", "Text summary available"],
        ],
        primaryAction: "Check for update",
        secondaryAction: "Copy text summary",
      };
    case "completion":
      return {
        ...base,
        title: "Goal complete",
        body: "The event is live, verified, and ready for buyers.",
        tone: "success",
        rows: [
          ["Ari completed", "Draft, media, tickets, publish"],
          ["Host confirmed", "Refunds, privacy, money"],
          ["Remaining owner", "Monitor sales after 24 hours"],
          ["Proof", "Public link + evt_v42"],
        ],
        primaryAction: "Open live event",
        secondaryAction: "Plan the next step",
      };
    case "memory":
      return {
        ...base,
        title:
          fixture.id === "remember"
            ? "Remember this for future events?"
            : fixture.id === "memory-manager"
              ? "What Ari remembers"
              : "Preference saved",
        body:
          fixture.id === "remember"
            ? "Exact addresses are shown only to paid buyers. This applies to The Rooftop Sessions, not other brands."
            : "Every memory carries scope, source, last verification, correction history, and a forget control.",
        rows:
          fixture.id === "memory-manager"
            ? [
                ["The Rooftop Sessions", "4 memories"],
                ["Brooklyn Supper Club", "2 memories"],
                ["Personal preferences", "3 memories"],
              ]
            : [
                ["Scope", "The Rooftop Sessions"],
                ["Source", "Confirmed in this conversation"],
                ["Last verified", "29 October 2026"],
              ],
        primaryAction:
          fixture.id === "remember" ? "Remember for this brand" : "Edit memory",
        secondaryAction: fixture.id === "remember" ? "Use once" : "Forget",
      };
    case "privacy":
      return {
        ...base,
        title: "Your Ari data",
        body: "Control conversations, attachments, memories, and activity records separately.",
        rows: [
          ["Export", "Conversations + memory"],
          ["Delete conversations", "Keeps saved preferences"],
          ["Forget all memory", "Keeps history"],
          ["Delete all Ari data", "Permanent"],
        ],
        primaryAction: "Export my data",
        secondaryAction: "Manage deletion",
      };
    case "researchScope":
      return {
        userMessage:
          "Research @rooftopsessions and tell me if they are a strong partner.",
        eyebrow: "RESEARCH SCOPE",
        title: "Choose the depth",
        body: "Ari will use public sources only and cite every finding.",
        rows: [
          ["Quick", "3 searches · 6 pages · about 45 sec"],
          ["Deep", "8 searches · 20 pages · about 3 min"],
          ["Browser fallback", "At most 2 rendered pages"],
        ],
        choices: [
          {
            title: "Quick research",
            detail: "Enough for a first partnership read",
            selected: true,
          },
          {
            title: "Deep research",
            detail: "More sources and contradiction checks",
          },
        ],
        primaryAction: "Start quick research",
        secondaryAction: "Edit scope",
        graphic: "research",
      };
    case "researchActivity":
      return {
        userMessage:
          "Research @rooftopsessions and tell me if they are a strong partner.",
        eyebrow: "RESEARCHING · 38S",
        title: "Checking public sources",
        body: "No connected account or private content is being used.",
        steps: [
          {
            label: "Resolve the handle",
            detail: "X and YouTube matched",
            state: "done",
          },
          {
            label: "Read recent public content",
            detail: "6 sources checked",
            state: "done",
          },
          {
            label: "Compare audience and events",
            detail: "Looking for contradictions",
            state: "active",
          },
          {
            label: "Write a cited brief",
            detail: "No unsupported claims",
            state: "queued",
          },
        ],
        progress: 68,
        primaryAction: "Keep researching",
        secondaryAction: "Stop research",
        graphic: "research",
      };
    case "researchSource":
      return {
        userMessage: "Show me the evidence for their event cadence.",
        eyebrow: "SOURCE · PUBLIC WEB",
        title: "Weekly rooftop events",
        body: "The organizer's public event page lists four Friday events across the next five weeks.",
        rows: [
          ["Publisher", "Rooftop Sessions"],
          ["Published", "24 October 2026"],
          ["Accessed", "Today · 2:14 PM"],
          ["Evidence", "4 dated event cards"],
        ],
        sources: ["Open source", "Copy citation", "View archived digest"],
        primaryAction: "Open source",
        secondaryAction: "Compare another source",
        graphic: "research",
      };
    case "socialProfile":
      return {
        userMessage: "Read @rooftopsessions and summarize their audience.",
        eyebrow: "PUBLIC SOCIAL SNAPSHOT",
        title: "@rooftopsessions",
        body: "Nightlife and food-led events for a Brooklyn audience. Metrics are a timestamped snapshot, not a promise of reach.",
        rows: [
          ["Verified", "Yes"],
          ["Followers", "18.4K · refreshed today"],
          ["Recent cadence", "3 posts per week"],
          ["Strong themes", "Rooftops · DJs · dinner"],
        ],
        sources: ["X profile", "YouTube channel", "Public website"],
        primaryAction: "Open cited examples",
        secondaryAction: "Refresh snapshot",
        graphic: "social",
      };
    case "connector":
      return {
        userMessage: "Use our connected TikTok account in the research.",
        eyebrow: "READ-ONLY CONNECTION",
        title: "Connect TikTok?",
        body: "Mingla will request only profile and public-video read scopes. Tokens stay encrypted on the server and can be revoked.",
        rows: [
          ["Can read", "Your profile and public videos"],
          ["Cannot do", "Post, message, follow, or delete"],
          ["Scope", "This Mingla brand"],
        ],
        primaryAction: "Review TikTok permissions",
        secondaryAction: "Use public sources only",
        graphic: "social",
      };
    case "browserBlocked":
      return {
        userMessage: "Read this page and include it in the brief.",
        eyebrow: "BROWSER STOPPED SAFELY",
        title: "This page could not be read",
        body: "The site presented a CAPTCHA. Ari will not bypass it or pretend the page was checked.",
        tone: "warning",
        rows: [
          ["Page", "example.com/private-report"],
          ["Reason", "Human verification required"],
          ["Research state", "Other sources preserved"],
        ],
        primaryAction: "Continue without it",
        secondaryAction: "Open page myself",
      };
    case "researchReport":
      return {
        userMessage:
          "Research @rooftopsessions and tell me if they are a strong partner.",
        eyebrow: "CITED RESEARCH REPORT",
        title: "Strong event fit; audience quality still uncertain",
        body: "They run recurring nightlife events in the right market and have consistent public activity. Public data does not prove ticket conversion.",
        rows: [
          ["Supported", "Recurring events · local fit · active channels"],
          ["Uncertain", "Buyer conversion · email-list size"],
          ["Conflict", "Capacity differs across two pages"],
          ["Freshness", "6 sources · refreshed today"],
        ],
        sources: ["6 citations", "2 social profiles", "1 conflict"],
        primaryAction: "Prepare outreach brief",
        secondaryAction: "Review all citations",
        graphic: "research",
      };
    default:
      return base;
  }
}

function protocolId(value: string, fallback: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized || fallback;
}

function exampleBehavior(label: string): AriRenditionActionBehaviorV1 {
  const normalized = label.toLowerCase();
  if (normalized.includes("retry")) return { type: "local", command: "retry" };
  if (normalized.includes("stop")) return { type: "local", command: "stop" };
  if (normalized.includes("resume")) {
    return { type: "local", command: "resume" };
  }
  if (normalized.includes("copy")) return { type: "local", command: "copy" };
  if (normalized.includes("dismiss") || normalized.includes("keep reading")) {
    return { type: "local", command: "dismiss" };
  }
  return { type: "reply", message: label };
}

function exampleAction(
  label: string,
  style: AriRenditionActionStyle,
  index: number,
): AriRenditionActionV1 {
  return {
    id: `${style}-${protocolId(label, String(index))}`,
    label,
    style,
    behavior: exampleBehavior(label),
  };
}

function exampleVisualState(
  fixture: AriRenditionFixture,
): Pick<AriRenditionV1, "state" | "transition_label"> {
  if (["live-plan", "research-source"].includes(fixture.id)) {
    return {
      state: "loading",
      transition_label: "Ari is assembling verified details…",
    };
  }
  if (["activity", "background", "research-activity"].includes(fixture.id)) {
    return {
      state: "transitioning",
      transition_label: "Working through the next safe step…",
    };
  }
  if (["receipt", "completion", "memory-receipt"].includes(fixture.id)) {
    return { state: "submitted", transition_label: "Completed and verified" };
  }
  if (
    [
      "delivery",
      "access-recovery",
      "network-recovery",
      "browser-blocked",
    ].includes(fixture.id)
  ) {
    return { state: "error", transition_label: "Needs attention" };
  }
  if (["stale-plan", "expired", "protocol"].includes(fixture.id)) {
    return {
      state: "disabled",
      transition_label: "This state is no longer actionable",
    };
  }
  return { state: "ready" };
}

/**
 * Build one deterministic message payload for the local contract harness.
 * The output is byte-compatible with the payload persisted by the server; the
 * gallery never renders a separate design-only view model.
 */
export function buildAriRenditionExample(fixture: AriRenditionFixture): {
  userMessage?: string;
  rendition: AriRenditionV2;
} {
  const model = modelFor(fixture.kind, fixture);
  const actions: AriRenditionActionV1[] = [];
  if (model.primaryAction) {
    actions.push(exampleAction(model.primaryAction, "primary", actions.length));
  }
  if (model.secondaryAction) {
    actions.push(
      exampleAction(model.secondaryAction, "secondary", actions.length),
    );
  }
  if (model.dangerAction) {
    actions.push(exampleAction(model.dangerAction, "danger", actions.length));
  }
  const blocks: AriRenditionBlockV2[] = [];
  const rows = model.rows?.map(([label, value]) => ({ label, value })) ?? [];
  if (fixture.kind === "answer") {
    blocks.push({
      type: "paragraph",
      version: 1,
      id: "answer-detail",
      text: "Ari keeps the explanation readable in the thread while structured details remain scannable below.",
    });
  }
  if (
    ["assumption", "conflict", "partial"].includes(fixture.kind) &&
    rows.length
  ) {
    blocks.push({
      type: "list",
      version: 1,
      id: "review-list",
      title: "Review",
      style: fixture.kind === "assumption" ? "numbered" : "bullet",
      items: rows.map((row) => `${row.label}: ${row.value}`),
    });
  } else if (fixture.kind === "analytics" && rows.length) {
    blocks.push({
      type: "metrics",
      version: 1,
      id: "metrics",
      items: rows.slice(0, 4).map((row, index) => ({
        id: `metric-${index + 1}`,
        label: row.label,
        value: row.value,
        detail: "Current verified range",
      })),
    });
  } else if (fixture.kind === "comparison") {
    const comparisonRows = rows.length
      ? rows
      : standardRows.map(([label, value]) => ({ label, value }));
    blocks.push({
      type: "table",
      version: 1,
      id: "comparison",
      columns: [
        { id: "factor", label: "Factor" },
        { id: "value", label: "Current option" },
      ],
      rows: comparisonRows.map((row, index) => ({
        id: `comparison-${index + 1}`,
        cells: { factor: row.label, value: row.value },
      })),
    });
  } else if (rows.length) {
    blocks.push({ type: "key_value", version: 1, id: "facts", rows });
  }
  const choices = [
    ...(model.chips?.map((label, index) => ({
      id: protocolId(label, `chip-${index}`),
      label,
      selected:
        model.selectedChip === index || (fixture.kind === "multi" && index < 2),
    })) ?? []),
    ...(model.choices?.map((choice, index) => ({
      id: protocolId(choice.title, `choice-${index}`),
      label: choice.title,
      detail: choice.detail,
      ...(typeof choice.selected === "boolean"
        ? { selected: choice.selected }
        : {}),
    })) ?? []),
  ];
  if (choices.length) {
    blocks.push({
      type: "choices",
      version: 1,
      id: "choices",
      selection: fixture.kind === "multi" ? "multiple" : "single",
      options: choices,
    });
  }
  if (model.steps?.length) {
    blocks.push({
      type: "timeline",
      version: 1,
      id: "timeline",
      items: model.steps.map((step, index) => ({
        id: protocolId(step.label, `step-${index}`),
        ...step,
      })),
    });
  }
  if (typeof model.progress === "number") {
    blocks.push({
      type: "progress",
      version: 1,
      id: "progress",
      value: model.progress,
      label: "Overall progress",
    });
  }
  if (model.fieldLabel) {
    blocks.push({
      type: "input",
      version: 1,
      id: "input",
      field: {
        id: protocolId(model.fieldLabel, "field"),
        label: model.fieldLabel,
        value: model.fieldValue ?? "",
        editable: true,
        ...(fixture.kind === "danger" && model.fieldValue
          ? { confirmationPhrase: model.fieldValue }
          : {}),
      },
    });
  }
  if (model.code) {
    blocks.push({
      type: "code",
      version: 1,
      id: "code",
      code: model.code,
      language: "text",
    });
  }
  if (model.sources?.length) {
    blocks.push({
      type: "sources",
      version: 1,
      id: "sources",
      items: model.sources.map((label, index) => ({
        id: protocolId(label, `source-${index}`),
        label,
        publisher: "Verified source",
        accessed_at: "Checked just now",
      })),
    });
  }
  if (["blocked", "recovery", "refusal", "protocol"].includes(fixture.kind)) {
    blocks.push({
      type: "callout",
      version: 1,
      id: "next-safe-step",
      tone: model.tone ?? "warning",
      title: "Next safe step",
      body: "Ari preserves the work already completed and names exactly what is needed to continue.",
    });
  }
  return {
    ...(model.userMessage ? { userMessage: model.userMessage } : {}),
    rendition: {
      schema_version: 2,
      rendition_id: fixture.id,
      kind: fixture.kind,
      ...exampleVisualState(fixture),
      title: model.title,
      body: model.body,
      blocks,
      ...(model.eyebrow ? { eyebrow: model.eyebrow } : {}),
      ...(model.tone ? { tone: model.tone } : {}),
      ...(actions.length ? { actions } : {}),
      ...(model.graphic ? { graphic: model.graphic } : {}),
    },
  };
}

/**
 * #2830 — the Brand details phone control (Input variant="phone"), loaded on
 * first use. Input pulls the icon set (react-native-svg) at module scope; a
 * static import would load it for every rendition and break the render suites
 * that never show a phone field.
 */
const AriRenditionPhoneField: React.FC<{
  value: string;
  onChangeText: (next: string) => void;
  countryIso?: string;
  countryPlaceholder?: string;
  onCountryChange: (country: PhoneCountry) => void;
  placeholder?: string;
  disabled: boolean;
  accessibilityLabel: string;
}> = (props) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Input } =
    require("../../ui/Input") as typeof import("../../ui/Input");
  return (
    <Input
      variant="phone"
      value={props.value}
      onChangeText={props.onChangeText}
      defaultCountryIso={props.countryIso}
      onCountryChange={props.onCountryChange}
      countryPlaceholder={props.countryPlaceholder}
      placeholder={props.placeholder}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
    />
  );
};

export interface AriRenditionInteraction {
  rendition: AriRendition;
  action: AriRenditionActionV1;
  selectedOptionIds: string[];
  fieldValue: string;
  /** #2830 — phone fields: the chip's country, null while none is chosen. */
  fieldCountryIso?: string | null;
}

const AriRenditionStatus: React.FC<{
  state: NonNullable<AriRendition["state"]>;
  label?: string;
}> = ({ state, label }) => {
  const reduceMotion = useReducedMotion();
  const pulse = useSharedValue(0.72);

  useEffect(() => {
    if ((state === "loading" || state === "transitioning") && !reduceMotion) {
      pulse.value = withRepeat(
        withSpring(1, {
          damping: 8,
          stiffness: 105,
          mass: 0.9,
        }),
        -1,
        true,
      );
    } else {
      pulse.value = 0.72;
    }
    return (): void => cancelAnimation(pulse);
  }, [pulse, reduceMotion, state]);

  const pulseStyle = useAnimatedStyle(() => ({ opacity: pulse.value }));
  if (state === "ready") return null;

  const stateLabel =
    label ??
    (state === "error"
      ? "Needs attention"
      : state === "disabled"
        ? "Unavailable"
        : state === "submitted"
          ? "Verified"
          : "Working");

  if (state === "loading") {
    return (
      <View
        style={[styles.stateRibbon, styles.stateRibbonLoading]}
        accessibilityLabel={stateLabel}
        accessibilityLiveRegion="polite"
      >
        <View style={styles.stateLabelRow}>
          <Animated.View
            style={[styles.stateDot, styles.stateDotActive, pulseStyle]}
          />
          <Text style={styles.stateLabel}>
            {label ?? "Ari is preparing this response…"}
          </Text>
        </View>
        <View style={styles.skeletonRows}>
          <Animated.View
            style={[styles.skeletonRow, styles.skeletonWide, pulseStyle]}
          />
          <Animated.View
            style={[styles.skeletonRow, styles.skeletonMedium, pulseStyle]}
          />
          <Animated.View
            style={[styles.skeletonRow, styles.skeletonShort, pulseStyle]}
          />
        </View>
      </View>
    );
  }

  const symbol =
    state === "submitted"
      ? "✓"
      : state === "error"
        ? "!"
        : state === "disabled"
          ? "—"
          : "•";
  return (
    <View
      style={[
        styles.stateRibbon,
        state === "transitioning" && styles.stateRibbonTransitioning,
        state === "submitted" && styles.stateRibbonSubmitted,
        state === "error" && styles.stateRibbonError,
        state === "disabled" && styles.stateRibbonDisabled,
      ]}
      accessibilityLabel={stateLabel}
      accessibilityLiveRegion="polite"
    >
      <Animated.View
        style={[styles.stateSymbol, state === "transitioning" && pulseStyle]}
      >
        <Text style={styles.stateSymbolText}>{symbol}</Text>
      </Animated.View>
      <Text style={styles.stateLabel}>{stateLabel}</Text>
    </View>
  );
};

function renditionGraphicCopy(rendition: AriRendition): {
  eyebrow?: string;
  title?: string;
  meta?: string;
} {
  if (rendition.graphic !== "research") return {};
  const sources =
    rendition.schema_version === 2
      ? rendition.blocks.flatMap((block) =>
          block.type === "sources" ? block.items : [],
        )
      : [];
  if (sources.length > 0) {
    const publishers = [
      ...new Set(sources.map((source) => source.publisher)),
    ].slice(0, 3);
    return {
      eyebrow: "PUBLIC RESEARCH",
      title: `${sources.length} public ${
        sources.length === 1 ? "source" : "sources"
      }`,
      meta: publishers.join(" · ") || "Sources and freshness appear below",
    };
  }
  if (rendition.state === "loading" || rendition.state === "transitioning") {
    return {
      eyebrow: "PUBLIC RESEARCH",
      title: "Checking public sources",
      meta: "Treating every page as untrusted evidence",
    };
  }
  return {
    eyebrow: "RESEARCH CHECK",
    title: "No public source verified",
    meta: "The plan can continue from Mingla data",
  };
}

function renditionChoices(rendition: AriRendition): {
  options: NonNullable<AriRenditionV1["choices"]>;
  multiple: boolean;
} {
  if (rendition.schema_version === 1) {
    return {
      options: [...(rendition.chips ?? []), ...(rendition.choices ?? [])],
      multiple: rendition.kind === "multi",
    };
  }
  const blocks = rendition.blocks.filter((block) => block.type === "choices");
  return {
    options: blocks.flatMap((block) => block.options),
    multiple: blocks.some((block) => block.selection === "multiple"),
  };
}

function renditionField(
  rendition: AriRendition,
): AriRenditionFieldV1 | undefined {
  if (rendition.schema_version === 1) return rendition.field;
  return rendition.blocks.find((block) => block.type === "input")?.field;
}

const AriMetricTrend: React.FC<{
  points: number[];
}> = ({ points }) => {
  if (points.length < 3) return null;
  const minimum = Math.min(...points);
  const maximum = Math.max(...points);
  const span = Math.max(maximum - minimum, 1);
  const coordinates = points.map((point, index) => ({
    x: 2 + (index / (points.length - 1)) * 96,
    y: 26 - ((point - minimum) / span) * 24,
  }));
  const last = coordinates[coordinates.length - 1];
  return (
    <View
      style={styles.metricSeries}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg
        accessible={false}
        width="100%"
        height={28}
        viewBox="0 0 100 28"
        preserveAspectRatio="none"
      >
        <Polyline
          points={coordinates.map(({ x, y }) => `${x},${y}`).join(" ")}
          fill="none"
          stroke={color.text2}
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
        <Circle cx={last.x} cy={last.y} r={2.5} fill={color.text1} />
      </Svg>
    </View>
  );
};

const AriRenditionBlocks: React.FC<{
  blocks: AriRenditionBlockV2[];
  selectedOptionIds: string[];
  fieldValue: string;
  fieldCountryIso: string | null;
  interactionLocked: boolean;
  onSelect: (optionId: string, multiple: boolean) => void;
  onFieldChange: (value: string) => void;
  onFieldCountryChange: (iso: string) => void;
  /** #4599: an event row tap (a client-built route action). */
  onOpenRow?: (action: AriRenditionActionV1) => void;
  /** #4599 one card — drawn inside the canonical frame. */
  canonical?: boolean;
}> = ({
  blocks,
  selectedOptionIds,
  fieldValue,
  fieldCountryIso,
  interactionLocked,
  onSelect,
  onFieldChange,
  onFieldCountryChange,
  onOpenRow,
  canonical = false,
}) => (
  <View style={styles.blockStack}>
    {blocks.map((block) => {
      if (block.type === "event_list") {
        return (
          <AriEventListBlock
            key={block.id}
            groups={block.groups}
            total={block.total}
            onOpen={(action) => onOpenRow?.(action)}
          />
        );
      }
      if (block.type === "paragraph") {
        return (
          <Text key={block.id} style={styles.blockParagraph}>
            {block.text}
          </Text>
        );
      }
      if (block.type === "list") {
        return (
          <View key={block.id} style={styles.blockSection}>
            {block.title ? (
              <Text style={styles.blockTitle}>{block.title}</Text>
            ) : null}
            {block.items.map((item, index) => (
              <View key={`${block.id}-${index}`} style={styles.listRow}>
                <Text style={styles.listMarker}>
                  {block.style === "numbered" ? `${index + 1}.` : "•"}
                </Text>
                <Text style={styles.listText}>{item}</Text>
              </View>
            ))}
          </View>
        );
      }
      if (block.type === "key_value") {
        return (
          <View key={block.id} style={styles.rows}>
            {block.rows.map((row) => (
              <View
                key={`${block.id}-${row.label}-${row.value}`}
                style={[styles.row, canonical && styles.rowCanonical]}
              >
                <Text style={styles.rowLabel}>{row.label}</Text>
                {isAriMoneyText(row.value) ? (
                  // #4599 one card: money never wraps.
                  <Text
                    style={[styles.rowValue, NO_WRAP_WEB]}
                    numberOfLines={1}
                    testID="ari-card-money"
                  >
                    {row.value}
                  </Text>
                ) : (
                  <Text style={styles.rowValue}>{row.value}</Text>
                )}
              </View>
            ))}
          </View>
        );
      }
      if (block.type === "metrics") {
        // #4599 §5.6.1: only the ticket-sales card uses the new tiles (label
        // above a large tabular value, two per row); every other metrics card
        // (website setup, analytics) keeps its look.
        const sales = block.id === "event-sales";
        return (
          <View key={block.id} style={styles.metricGrid}>
            {block.items.map((item) => (
              <View
                key={item.id}
                testID="ari-card-tile"
                style={[
                  canonical
                    ? styles.canonicalTile
                    : sales
                      ? styles.salesTile
                      : styles.metricCard,
                  // #4599 one card: a figure too long for half the card
                  // takes the full width instead of wrapping.
                  ariTileSpansFullWidth(item.value) && styles.tileFullWidth,
                ]}
                accessible
                accessibilityLabel={[
                  item.label,
                  item.value,
                  item.delta
                    ? `${item.delta.direction} ${item.delta.percent} percent on ${item.delta.period_label}`
                    : item.detail,
                ]
                  .filter(Boolean)
                  .join(", ")}
              >
                {canonical || sales ? (
                  <>
                    <Text style={styles.salesLabel}>{item.label}</Text>
                    <Text
                      style={[
                        canonical ? styles.canonicalTileValue : styles.salesValue,
                        NO_WRAP_WEB,
                      ]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={ariCardTokens.tileMinScale}
                      testID="ari-card-tile-value"
                    >
                      {item.value}
                    </Text>
                  </>
                ) : (
                  <>
                    <Text
                      style={[styles.metricValue, NO_WRAP_WEB]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={ariCardTokens.tileMinScale}
                    >
                      {item.value}
                    </Text>
                    <Text style={styles.metricLabel}>{item.label}</Text>
                  </>
                )}
                {item.delta ? (
                  <Text
                    style={[
                      styles.metricDelta,
                      item.delta.direction !== "flat" &&
                      item.delta.direction === item.delta.good
                        ? styles.metricDeltaGood
                        : item.delta.direction !== "flat" && item.delta.good
                          ? styles.metricDeltaBad
                          : undefined,
                    ]}
                  >
                    {item.delta.direction === "up"
                      ? "↑"
                      : item.delta.direction === "down"
                        ? "↓"
                        : "→"}{" "}
                    {item.delta.percent}% · {item.delta.period_label}
                  </Text>
                ) : null}
                {item.series ? (
                  <AriMetricTrend points={item.series.points} />
                ) : null}
                {item.detail ? (
                  <Text style={styles.metricDetail}>{item.detail}</Text>
                ) : null}
              </View>
            ))}
          </View>
        );
      }
      if (block.type === "table") {
        return (
          <View key={block.id} style={styles.table}>
            {block.rows.map((row) => (
              <View key={row.id} style={styles.tableRow}>
                {block.columns.map((column) => (
                  <View key={`${row.id}-${column.id}`} style={styles.tableCell}>
                    <Text style={styles.tableLabel}>{column.label}</Text>
                    <Text style={styles.tableValue}>
                      {row.cells[column.id]}
                    </Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        );
      }
      if (block.type === "timeline") {
        return (
          <View key={block.id} style={styles.steps}>
            {block.items.map((step) => (
              <View key={step.id} style={styles.step}>
                <View
                  style={[
                    styles.stepMarker,
                    step.state === "done" && styles.stepMarkerDone,
                    step.state === "active" && styles.stepMarkerActive,
                  ]}
                >
                  <Text style={styles.stepMarkerText}>
                    {step.state === "done"
                      ? "✓"
                      : step.state === "active"
                        ? "•"
                        : "·"}
                  </Text>
                </View>
                <View style={styles.stepCopy}>
                  <Text style={styles.stepTitle}>{step.label}</Text>
                  <Text style={styles.stepDetail}>{step.detail}</Text>
                </View>
                {step.state === "done" ? null : (
                  <Text style={styles.stepState}>
                    {step.state === "active" ? "Now" : "Next"}
                  </Text>
                )}
              </View>
            ))}
          </View>
        );
      }
      if (block.type === "progress") {
        return (
          <View key={block.id} style={styles.blockSection}>
            {block.label ? (
              <Text style={styles.progressLabel}>{block.label}</Text>
            ) : null}
            <View
              style={styles.progressTrack}
              accessibilityRole="progressbar"
              accessibilityValue={{ min: 0, max: 100, now: block.value }}
            >
              <View
                style={[styles.progressFill, { width: `${block.value}%` }]}
              />
            </View>
          </View>
        );
      }
      if (block.type === "choices") {
        return (
          <AriChipRow
            key={block.id}
            style={styles.choiceGrid}
            accessibilityRole="radiogroup"
          >
            {block.options.map((choice) => {
              const selected = selectedOptionIds.includes(choice.id);
              return (
                <Pressable
                  key={choice.id}
                  disabled={interactionLocked}
                  onPress={() =>
                    onSelect(choice.id, block.selection === "multiple")
                  }
                  accessibilityLabel={choice.label}
                  accessibilityRole={
                    block.selection === "multiple" ? "checkbox" : "radio"
                  }
                  accessibilityState={
                    block.selection === "multiple"
                      ? { checked: selected, disabled: interactionLocked }
                      : { selected, disabled: interactionLocked }
                  }
                  style={({ pressed }) => [
                    styles.choice,
                    selected && styles.choiceSelected,
                    interactionLocked && styles.disabled,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.choiceTitle}>{choice.label}</Text>
                  {choice.detail ? (
                    <Text style={styles.choiceDetail}>{choice.detail}</Text>
                  ) : null}
                </Pressable>
              );
            })}
          </AriChipRow>
        );
      }
      if (block.type === "input" && block.field.kind === "phone") {
        // #2830 — the Brand details phone control itself: country chip plus
        // local number, opened on the country the server resolved, or on
        // "Choose country" when nobody has chosen one.
        return (
          <View key={block.id} style={styles.fieldWrap}>
            <Text style={styles.fieldLabel}>
              {block.field.label.toUpperCase()}
            </Text>
            <AriRenditionPhoneField
              value={fieldValue}
              onChangeText={onFieldChange}
              countryIso={block.field.countryIso}
              onCountryChange={(country) => onFieldCountryChange(country.iso)}
              countryPlaceholder={
                fieldCountryIso === null
                  ? block.field.countryPlaceholder
                  : undefined
              }
              placeholder={block.field.placeholder}
              disabled={block.field.editable === false || interactionLocked}
              accessibilityLabel={block.field.label}
            />
          </View>
        );
      }
      if (block.type === "input") {
        return (
          <View key={block.id} style={styles.fieldWrap}>
            <Text style={styles.fieldLabel}>
              {block.field.label.toUpperCase()}
            </Text>
            <TextInput
              editable={block.field.editable !== false && !interactionLocked}
              multiline={
                block.field.kind !== "email" && block.field.kind !== "url"
              }
              autoCapitalize={
                block.field.kind === "email" || block.field.kind === "url"
                  ? "none"
                  : undefined
              }
              keyboardType={
                block.field.kind === "email"
                  ? "email-address"
                  : block.field.kind === "url"
                    ? "url"
                    : undefined
              }
              value={fieldValue}
              placeholder={block.field.placeholder}
              placeholderTextColor={color.text3}
              onChangeText={onFieldChange}
              accessibilityLabel={block.field.label}
              style={styles.field}
            />
          </View>
        );
      }
      if (block.type === "code") {
        return (
          <View key={block.id} style={styles.codeBox}>
            {block.language ? (
              <Text style={styles.codeLanguage}>{block.language}</Text>
            ) : null}
            <Text selectable style={styles.codeText}>
              {block.code}
            </Text>
          </View>
        );
      }
      if (block.type === "sources") {
        return (
          <View key={block.id} style={styles.sourceList}>
            {block.items.map((source) => {
              const checkedAt = source.accessed_at
                ? new Date(source.accessed_at)
                : null;
              const checkedLabel =
                checkedAt && Number.isFinite(checkedAt.getTime())
                  ? `Checked ${checkedAt.toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })}`
                  : "Public source";
              const content = (
                <>
                  <Text style={styles.sourceTitle}>{source.label}</Text>
                  {source.publisher ? (
                    <Text style={styles.sourceMeta}>{source.publisher}</Text>
                  ) : null}
                  {source.excerpt ? (
                    <Text style={styles.sourceExcerpt}>{source.excerpt}</Text>
                  ) : null}
                  <View style={styles.sourceFooter}>
                    <Text style={styles.sourceFreshness}>{checkedLabel}</Text>
                    {source.url ? (
                      <Text style={styles.sourceLink}>Open source ↗</Text>
                    ) : null}
                  </View>
                </>
              );
              return source.url ? (
                <Pressable
                  key={source.id}
                  accessibilityRole="link"
                  accessibilityLabel={`Open ${source.label}${
                    source.publisher ? ` from ${source.publisher}` : ""
                  }`}
                  onPress={() => void Linking.openURL(source.url!)}
                  style={({ pressed }) => [
                    styles.sourceCard,
                    pressed && styles.pressed,
                  ]}
                >
                  {content}
                </Pressable>
              ) : (
                <View key={source.id} style={styles.sourceCard}>
                  {content}
                </View>
              );
            })}
          </View>
        );
      }
      if (block.type === "diff") {
        return (
          <View key={block.id} style={styles.diffList}>
            {block.rows.map((row) => (
              <View key={row.id} style={styles.diffRow}>
                <Text style={styles.diffLabel}>{row.label}</Text>
                <View style={styles.diffValues}>
                  <Text style={styles.diffBefore}>{row.before}</Text>
                  <Text style={styles.diffArrow}>→</Text>
                  <Text style={styles.diffAfter}>{row.after}</Text>
                </View>
              </View>
            ))}
          </View>
        );
      }
      if (block.type === "checklist") {
        return (
          <View key={block.id} style={styles.checklist}>
            {block.items.map((item) => (
              <View
                key={item.id}
                style={styles.checklistRow}
                accessible
                accessibilityRole="checkbox"
                accessibilityState={{
                  checked: item.state === "done",
                  disabled: item.state === "blocked",
                }}
                accessibilityLabel={[item.label, item.detail]
                  .filter(Boolean)
                  .join(", ")}
              >
                <View
                  style={[
                    styles.checklistMarker,
                    item.state === "done" && styles.checklistMarkerDone,
                    item.state === "blocked" && styles.checklistMarkerBlocked,
                  ]}
                >
                  <Text style={styles.checklistMarkerText}>
                    {item.state === "done"
                      ? "✓"
                      : item.state === "blocked"
                        ? "!"
                        : "·"}
                  </Text>
                </View>
                <View style={styles.checklistCopy}>
                  <Text style={styles.checklistLabel}>{item.label}</Text>
                  {item.detail ? (
                    <Text style={styles.checklistDetail}>{item.detail}</Text>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        );
      }
      if (block.type === "preview") {
        return (
          <View key={block.id} style={styles.previewCard}>
            {block.media_url ? (
              <Image
                source={{ uri: block.media_url }}
                style={styles.previewImage}
                accessibilityLabel={`${block.subject} preview`}
              />
            ) : null}
            <Text style={styles.previewSubject}>
              {block.subject.toUpperCase()} PREVIEW
            </Text>
            {block.fields.map((field) => (
              <View key={field.id} style={styles.previewField}>
                <Text style={styles.previewLabel}>{field.label}</Text>
                <Text style={styles.previewValue}>{field.value}</Text>
              </View>
            ))}
          </View>
        );
      }
      return (
        <View key={block.id} style={[styles.callout, toneStyle(block.tone)]}>
          {block.title ? (
            <Text style={styles.calloutTitle}>{block.title}</Text>
          ) : null}
          <Text style={styles.calloutBody}>{block.body}</Text>
        </View>
      );
    })}
  </View>
);

/**
 * Production structured-message renderer. MessageList uses this component for
 * persisted server payloads; the local gallery uses MessageList, so QA and the
 * live thread cannot drift onto separate markup.
 */
export const AriRenditionCard: React.FC<{
  rendition: AriRendition;
  showOrb?: boolean;
  /**
   * #2830 P0 (D-4 interim) — a newer answer card exists in this thread, so
   * this one is answered/replaced: shown with an "Answered" ribbon, choices
   * and fields disabled, and no answer buttons.
   */
  superseded?: boolean;
  onAction?: (interaction: AriRenditionInteraction) => void;
}> = ({ rendition, showOrb = true, superseded = false, onAction }) => {
  const reduceMotion = useReducedMotion();
  const entranceOpacity = useSharedValue(reduceMotion ? 1 : 0);
  const entranceOffset = useSharedValue(reduceMotion ? 0 : 8);
  const choiceModel = renditionChoices(rendition);
  const fieldModel = renditionField(rendition);
  const initialSelection = choiceModel.options
    .filter((option) => option.selected)
    .map((option) => option.id);
  const [selectedOptionIds, setSelectedOptionIds] =
    useState<string[]>(initialSelection);
  const [fieldValue, setFieldValue] = useState(fieldModel?.value ?? "");
  const [fieldCountryIso, setFieldCountryIso] = useState<string | null>(
    fieldModel?.kind === "phone" ? (fieldModel.countryIso ?? null) : null,
  );
  const isMulti = choiceModel.multiple;
  const visualState = superseded ? "disabled" : (rendition.state ?? "ready");
  const graphicCopy = renditionGraphicCopy(rendition);
  /** #4599 §5.6: a read card gets the shared header and no banner. */
  const isResultCard = rendition.kind === "result";
  /** #4599 one card: result / receipt / proposal / research share one frame. */
  const canonical = isCanonicalAriCardKind(rendition.kind);
  const theme = useAriTheme();
  const footerActions = canonical
    ? ariCanonicalFooterActions(rendition.actions)
    : (rendition.actions ?? []).slice(0, 2);
  // A receipt arrives "submitted" and still offers its one navigation
  // action (Open); any other submitted card keeps hiding its actions.
  const navigationOnly =
    footerActions.length > 0 &&
    footerActions.every(
      (action) =>
        action.behavior.type === "route" || action.behavior.type === "external",
    );
  const showActions =
    footerActions.length > 0 &&
    !superseded &&
    (visualState !== "submitted" || (canonical && navigationOnly));
  const interactionLocked =
    superseded ||
    visualState === "loading" ||
    visualState === "submitted" ||
    visualState === "disabled";

  useEffect(() => {
    if (reduceMotion) {
      entranceOpacity.value = 1;
      entranceOffset.value = 0;
      return;
    }
    entranceOpacity.value = withTiming(1, {
      duration: 260,
      easing: Easing.out(Easing.cubic),
    });
    entranceOffset.value = withSpring(0, {
      damping: 18,
      stiffness: 175,
      mass: 0.72,
    });
    return (): void => {
      cancelAnimation(entranceOpacity);
      cancelAnimation(entranceOffset);
    };
  }, [entranceOffset, entranceOpacity, reduceMotion]);

  const entranceStyle = useAnimatedStyle(() => ({
    opacity: entranceOpacity.value,
    transform: [{ translateY: entranceOffset.value }],
  }));

  const selectOption = (optionId: string, multiple = isMulti): void => {
    setSelectedOptionIds((current) => {
      if (multiple) {
        return current.includes(optionId)
          ? current.filter((id) => id !== optionId)
          : [...current, optionId];
      }
      return [optionId];
    });
  };
  const confirmationReady =
    !fieldModel?.confirmationPhrase ||
    fieldValue.trim() === fieldModel.confirmationPhrase;

  return (
    <Animated.View
      style={[styles.renditionHost, entranceStyle]}
      accessibilityLabel={`${rendition.title} Ari rendition.${
        superseded ? " Answered." : ""
      } ${rendition.body}`}
      accessibilityState={superseded ? { disabled: true } : undefined}
      testID={superseded ? "ari-rendition-superseded" : undefined}
    >
      {canonical && !showOrb ? null : (
      <View style={styles.renditionOrb}>
        {showOrb ? (
          <AriOrb
            size="sm"
            state={
              visualState === "loading" || visualState === "transitioning"
                ? "think"
                : "idle"
            }
            decorative
          />
        ) : (
          <View style={styles.renditionOrbSpacer} />
        )}
      </View>
      )}
      <View style={styles.renditionContent}>
        {/* #4599: a read card never shows the decorative graphic, including
            read cards stored in older messages. #4599 one card: nor does any
            canonical card (receipt, proposal, research). */}
        {rendition.graphic && !isResultCard && !canonical ? (
          <AriRenditionGraphic variant={rendition.graphic} {...graphicCopy} />
        ) : null}
        <View
          testID={canonical ? "ari-canonical-card" : undefined}
          accessibilityRole={canonical ? "summary" : undefined}
          accessibilityLabel={canonical ? rendition.title : undefined}
          style={
            canonical
              ? [
                  styles.cardCanonical,
                  { backgroundColor: theme.card, borderColor: theme.line },
                  visualState === "disabled" && styles.cardDisabled,
                ]
              : [
                  styles.card,
                  toneStyle(rendition.tone),
                  visualState === "error" && styles.cardDanger,
                  visualState === "submitted" && styles.cardSuccess,
                  visualState === "disabled" && styles.cardDisabled,
                ]
          }
        >
          {canonical && visualState === "submitted" ? null : (
            <AriRenditionStatus
              state={visualState}
              label={superseded ? "Answered" : rendition.transition_label}
            />
          )}
          {isResultCard || canonical ? (
            <AriCardHeader
              title={rendition.title}
              meta={rendition.body}
              countLabel={
                rendition.schema_version === 2
                  ? rendition.count_label
                  : undefined
              }
              tone={rendition.kind === "receipt" ? "success" : "default"}
              icon={
                canonical
                  ? ariCanonicalCardIcon(
                      rendition.kind,
                      rendition.schema_version === 2
                        ? rendition.blocks[0]
                        : undefined,
                    )
                  : ariCardHeaderIcon(
                      rendition.schema_version === 2
                        ? rendition.blocks[0]
                        : undefined,
                    )
              }
            />
          ) : (
            <>
              {rendition.eyebrow ? (
                <Text style={styles.eyebrow}>
                  {rendition.eyebrow.toUpperCase()}
                </Text>
              ) : null}
              {rendition.schema_version === 2 && rendition.count_label ? (
                // #4599 — the list count sits right-aligned beside the title.
                <View style={styles.cardTitleRow}>
                  <Text style={[styles.cardTitle, styles.cardTitleFlex]}>
                    {rendition.title}
                  </Text>
                  <Text style={styles.cardCount} testID="ari-card-count">
                    {rendition.count_label}
                  </Text>
                </View>
              ) : (
                <Text style={styles.cardTitle}>{rendition.title}</Text>
              )}
              <Text style={styles.cardBody}>{rendition.body}</Text>
            </>
          )}

          {rendition.schema_version === 2 ? (
            <AriRenditionBlocks
              onOpenRow={(action) =>
                onAction?.({
                  rendition,
                  action,
                  selectedOptionIds,
                  fieldValue,
                  fieldCountryIso,
                })
              }
              blocks={rendition.blocks}
              canonical={canonical}
              selectedOptionIds={selectedOptionIds}
              fieldValue={fieldValue}
              fieldCountryIso={fieldCountryIso}
              interactionLocked={interactionLocked}
              onSelect={selectOption}
              onFieldChange={setFieldValue}
              onFieldCountryChange={setFieldCountryIso}
            />
          ) : null}

          {rendition.schema_version === 1 &&
          typeof rendition.progress === "number" ? (
            <View
              style={styles.progressTrack}
              accessibilityRole="progressbar"
              accessibilityValue={{
                min: 0,
                max: 100,
                now: rendition.progress,
              }}
            >
              <View
                style={[
                  styles.progressFill,
                  { width: `${rendition.progress}%` },
                ]}
              />
            </View>
          ) : null}

          {rendition.schema_version === 1 && rendition.steps?.length ? (
            <View style={styles.steps}>
              {rendition.steps.map((step) => (
                <View key={step.id} style={styles.step}>
                  <View
                    style={[
                      styles.stepMarker,
                      step.state === "done" && styles.stepMarkerDone,
                      step.state === "active" && styles.stepMarkerActive,
                    ]}
                  >
                    <Text style={styles.stepMarkerText}>
                      {step.state === "done"
                        ? "✓"
                        : step.state === "active"
                          ? "•"
                          : "·"}
                    </Text>
                  </View>
                  <View style={styles.stepCopy}>
                    <Text style={styles.stepTitle}>{step.label}</Text>
                    <Text style={styles.stepDetail}>{step.detail}</Text>
                  </View>
                  {step.state === "done" ? null : (
                    <Text style={styles.stepState}>
                      {step.state === "active" ? "Now" : "Next"}
                    </Text>
                  )}
                </View>
              ))}
            </View>
          ) : null}

          {rendition.schema_version === 1 && rendition.rows?.length ? (
            <View style={styles.rows}>
              {rendition.rows.map((row) => (
                <View key={`${row.label}-${row.value}`} style={styles.row}>
                  <Text style={styles.rowLabel}>{row.label}</Text>
                  <Text style={styles.rowValue}>{row.value}</Text>
                </View>
              ))}
            </View>
          ) : null}

          {rendition.schema_version === 1 && rendition.choices?.length ? (
            <AriChipRow
              style={styles.choiceGrid}
              accessibilityRole="radiogroup"
            >
              {rendition.choices.map((choice) => {
                const selected = selectedOptionIds.includes(choice.id);
                return (
                  <Pressable
                    key={choice.id}
                    disabled={interactionLocked}
                    onPress={() => selectOption(choice.id)}
                    accessibilityLabel={choice.label}
                    accessibilityRole="radio"
                    accessibilityState={{
                      selected,
                      disabled: interactionLocked,
                    }}
                    style={({ pressed }) => [
                      styles.choice,
                      selected && styles.choiceSelected,
                      interactionLocked && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.choiceTitle}>{choice.label}</Text>
                    {choice.detail ? (
                      <Text style={styles.choiceDetail}>{choice.detail}</Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </AriChipRow>
          ) : null}

          {rendition.schema_version === 1 && rendition.field ? (
            <View style={styles.fieldWrap}>
              <Text style={styles.fieldLabel}>
                {rendition.field.label.toUpperCase()}
              </Text>
              <TextInput
                editable={
                  rendition.field.editable !== false && !interactionLocked
                }
                multiline
                value={fieldValue}
                placeholder={rendition.field.placeholder}
                placeholderTextColor={color.text3}
                onChangeText={setFieldValue}
                accessibilityLabel={rendition.field.label}
                style={styles.field}
              />
            </View>
          ) : null}

          {rendition.schema_version === 1 && rendition.code ? (
            <View style={styles.codeBox}>
              <Text selectable style={styles.codeText}>
                {rendition.code}
              </Text>
            </View>
          ) : null}

          {rendition.schema_version === 1 && rendition.sources?.length ? (
            <AriChipRow>
              {rendition.sources.map((source) => (
                <View key={source.id} style={styles.sourceChip}>
                  <Text style={styles.sourceChipText}>{source.label}</Text>
                </View>
              ))}
            </AriChipRow>
          ) : null}

          {canonical && showActions ? (
            // #4599 one card: the footer, only with an action — at most one
            // primary and one secondary, 36 high inside a 44 px target, one
            // line each; when two do not fit side by side the second wraps
            // to its own row (stacked) instead of wrapping its label.
            <View style={styles.canonicalFooter} testID="ari-card-footer">
              {footerActions.map((action) => {
                const disabled =
                  interactionLocked && !navigationOnly
                    ? true
                    : action.disabled === true ||
                      (action.style === "primary" && !confirmationReady);
                return (
                  <Button
                    key={action.id}
                    disabled={disabled}
                    label={action.label}
                    variant={
                      action.style === "danger"
                        ? "destructiveOutline"
                        : action.style
                    }
                    size="sm"
                    hitSlop={ariCardTokens.buttonHitSlop}
                    onPress={() =>
                      onAction?.({
                        rendition,
                        action,
                        selectedOptionIds,
                        fieldValue,
                        fieldCountryIso,
                      })
                    }
                    accessibilityLabel={action.label}
                    style={styles.canonicalFooterButton}
                  />
                );
              })}
            </View>
          ) : null}
        </View>

        {rendition.schema_version === 1 && rendition.chips?.length ? (
          <AriChipRow>
            {rendition.chips.map((chip) => {
              const selected = selectedOptionIds.includes(chip.id);
              return (
                <Pressable
                  key={chip.id}
                  disabled={interactionLocked}
                  onPress={() => selectOption(chip.id)}
                  accessibilityLabel={chip.label}
                  accessibilityRole={isMulti ? "checkbox" : "radio"}
                  accessibilityState={
                    isMulti
                      ? { checked: selected, disabled: interactionLocked }
                      : { selected, disabled: interactionLocked }
                  }
                  style={({ pressed }) => [
                    styles.chip,
                    selected && styles.chipSelected,
                    interactionLocked && styles.disabled,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      selected && styles.chipTextSelected,
                    ]}
                  >
                    {chip.label}
                  </Text>
                </Pressable>
              );
            })}
          </AriChipRow>
        ) : null}

        {!canonical && showActions ? (
          <View style={styles.actions}>
            {footerActions.map((action) => {
              const disabled =
                interactionLocked ||
                action.disabled === true ||
                (action.style === "primary" && !confirmationReady);
              return (
                <Button
                  key={action.id}
                  disabled={disabled}
                  label={action.label}
                  variant={
                    action.style === "danger"
                      ? "destructiveOutline"
                      : action.style
                  }
                  size="md"
                  edgeEffect={
                    action.style === "primary" || action.style === "secondary"
                      ? "animatedGradient"
                      : undefined
                  }
                  onPress={() =>
                    onAction?.({
                      rendition,
                      action,
                      selectedOptionIds,
                      fieldValue,
                      fieldCountryIso,
                    })
                  }
                  accessibilityLabel={action.label}
                  style={styles.actionButton}
                />
              );
            })}
          </View>
        ) : null}
      </View>
    </Animated.View>
  );
};

const NOOP = (): void => undefined;

const toneStyle = (tone: Tone | undefined): object | undefined => {
  if (tone === "warning") return styles.cardWarning;
  if (tone === "danger") return styles.cardDanger;
  if (tone === "success") return styles.cardSuccess;
  return undefined;
};

export const AriRenditionPreview: React.FC<{
  fixture: AriRenditionFixture;
}> = ({ fixture }) => {
  const model = useMemo(() => modelFor(fixture.kind, fixture), [fixture]);

  return (
    <View
      style={styles.window}
      accessibilityLabel={`${fixture.title} rendition preview. ${fixture.summary}`}
    >
      <View style={styles.header}>
        <View style={styles.headerIdentity}>
          <AriOrb size="sm" decorative />
          <View style={styles.headerCopy}>
            <Text style={styles.headerTitle}>Ari</Text>
            <Text style={styles.headerMeta}>
              Working in The Rooftop Sessions
            </Text>
          </View>
        </View>
        <Pressable
          onPress={NOOP}
          accessibilityRole="button"
          accessibilityLabel="Conversation options"
          style={({ pressed }) => [
            styles.iconButton,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.iconButtonText}>•••</Text>
        </Pressable>
      </View>

      <View style={styles.thread}>
        {model.userMessage ? (
          <View style={styles.userBubble}>
            <Text style={styles.userBubbleText}>{model.userMessage}</Text>
          </View>
        ) : null}

        {fixture.kind === "empty" ? (
          <View style={styles.emptyHero}>
            <AriOrb size="lg" decorative />
            <Text style={styles.emptyTitle}>{model.title}</Text>
            <Text style={styles.emptyBody}>{model.body}</Text>
          </View>
        ) : null}

        {model.graphic ? <AriRenditionGraphic variant={model.graphic} /> : null}

        {fixture.kind !== "empty" ? (
          <View style={[styles.card, toneStyle(model.tone)]}>
            {model.eyebrow ? (
              <Text style={styles.eyebrow}>{model.eyebrow.toUpperCase()}</Text>
            ) : null}
            <Text style={styles.cardTitle}>{model.title}</Text>
            <Text style={styles.cardBody}>{model.body}</Text>

            {typeof model.progress === "number" ? (
              <View
                style={styles.progressTrack}
                accessibilityRole="progressbar"
                accessibilityValue={{
                  min: 0,
                  max: 100,
                  now: model.progress,
                }}
              >
                <View
                  style={[
                    styles.progressFill,
                    {
                      width: `${model.progress}%`,
                    },
                  ]}
                />
              </View>
            ) : null}

            {model.steps?.length ? (
              <View style={styles.steps}>
                {model.steps.map((step) => (
                  <View key={step.label} style={styles.step}>
                    <View
                      style={[
                        styles.stepMarker,
                        step.state === "done" && styles.stepMarkerDone,
                        step.state === "active" && styles.stepMarkerActive,
                      ]}
                    >
                      <Text style={styles.stepMarkerText}>
                        {step.state === "done"
                          ? "✓"
                          : step.state === "active"
                            ? "•"
                            : "·"}
                      </Text>
                    </View>
                    <View style={styles.stepCopy}>
                      <Text style={styles.stepTitle}>{step.label}</Text>
                      <Text style={styles.stepDetail}>{step.detail}</Text>
                    </View>
                    {step.state === "done" ? null : (
                      <Text style={styles.stepState}>
                        {step.state === "active" ? "Now" : "Next"}
                      </Text>
                    )}
                  </View>
                ))}
              </View>
            ) : null}

            {model.rows?.length ? (
              <View style={styles.rows}>
                {model.rows.map(([label, value]) => (
                  <View key={`${label}-${value}`} style={styles.row}>
                    <Text style={styles.rowLabel}>{label}</Text>
                    <Text style={styles.rowValue}>{value}</Text>
                  </View>
                ))}
              </View>
            ) : null}

            {model.choices?.length ? (
              <AriChipRow style={styles.choiceGrid}>
                {model.choices.map((choice) => (
                  <Pressable
                    key={choice.title}
                    onPress={NOOP}
                    accessibilityLabel={choice.title}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: choice.selected }}
                    style={({ pressed }) => [
                      styles.choice,
                      choice.selected && styles.choiceSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.choiceTitle}>{choice.title}</Text>
                    <Text style={styles.choiceDetail}>{choice.detail}</Text>
                  </Pressable>
                ))}
              </AriChipRow>
            ) : null}

            {model.fieldLabel ? (
              <View style={styles.fieldWrap}>
                <Text style={styles.fieldLabel}>
                  {model.fieldLabel.toUpperCase()}
                </Text>
                <TextInput
                  editable={false}
                  multiline
                  value={model.fieldValue}
                  accessibilityLabel={model.fieldLabel}
                  style={styles.field}
                />
              </View>
            ) : null}

            {model.code ? (
              <View style={styles.codeBox}>
                <Text style={styles.codeText}>{model.code}</Text>
              </View>
            ) : null}

            {model.sources?.length ? (
              <AriChipRow>
                {model.sources.map((source) => (
                  <View key={source} style={styles.sourceChip}>
                    <Text style={styles.sourceChipText}>{source}</Text>
                  </View>
                ))}
              </AriChipRow>
            ) : null}
          </View>
        ) : null}

        {model.chips?.length ? (
          <AriChipRow>
            {model.chips.map((chip, index) => (
              <Pressable
                key={chip}
                onPress={NOOP}
                accessibilityLabel={chip}
                accessibilityRole="button"
                accessibilityState={{
                  selected:
                    model.selectedChip === index ||
                    (fixture.kind === "multi" && index < 2),
                }}
                style={({ pressed }) => [
                  styles.chip,
                  (model.selectedChip === index ||
                    (fixture.kind === "multi" && index < 2)) &&
                    styles.chipSelected,
                  pressed && styles.pressed,
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    (model.selectedChip === index ||
                      (fixture.kind === "multi" && index < 2)) &&
                      styles.chipTextSelected,
                  ]}
                >
                  {chip}
                </Text>
              </Pressable>
            ))}
          </AriChipRow>
        ) : null}

        {model.primaryAction || model.secondaryAction || model.dangerAction ? (
          <View style={styles.actions}>
            {model.primaryAction ? (
              <Pressable
                onPress={NOOP}
                accessibilityLabel={model.primaryAction}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.primaryButton,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.primaryButtonText}>
                  {model.primaryAction}
                </Text>
              </Pressable>
            ) : null}
            {model.secondaryAction ? (
              <Pressable
                onPress={NOOP}
                accessibilityLabel={model.secondaryAction}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.secondaryButton,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.secondaryButtonText}>
                  {model.secondaryAction}
                </Text>
              </Pressable>
            ) : null}
            {model.dangerAction ? (
              <Pressable
                onPress={NOOP}
                accessibilityLabel={model.dangerAction}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.dangerButton,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.dangerButtonText}>
                  {model.dangerAction}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      <View style={styles.composer}>
        <Pressable
          onPress={NOOP}
          accessibilityRole="button"
          accessibilityLabel="Add attachment"
          style={({ pressed }) => [styles.addButton, pressed && styles.pressed]}
        >
          <Text style={styles.addButtonText}>＋</Text>
        </Pressable>
        <View style={styles.composerField}>
          <Text style={styles.composerPlaceholder}>
            Ask Ari or add context…
          </Text>
        </View>
        <Pressable
          onPress={NOOP}
          accessibilityRole="button"
          accessibilityLabel="Send message"
          style={({ pressed }) => [
            styles.sendButton,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.sendButtonText}>↑</Text>
        </Pressable>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  renditionHost: {
    width: "100%",
    flexDirection: "row",
    alignItems: "flex-start",
  },
  renditionOrb: {
    width: 32,
    marginTop: 2,
    marginRight: ariThread.orbGap,
  },
  renditionOrbSpacer: {
    width: 24,
    height: 24,
  },
  renditionContent: {
    flex: 1,
    minWidth: 0,
    maxWidth: ariThread.bubbleMaxWidth,
    gap: space[2],
  },
  window: {
    width: "100%",
    maxWidth: 720,
    minHeight: 610,
    backgroundColor: color.canvas,
    borderWidth: 1,
    borderColor: color.lineStrong,
    borderRadius: radius.xl,
    overflow: "hidden",
  },
  header: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space[4],
    borderBottomWidth: 1,
    borderBottomColor: color.line,
  },
  headerIdentity: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  headerCopy: { gap: 1 },
  headerTitle: {
    color: color.text1,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
  headerMeta: { color: color.text3, fontSize: 11, lineHeight: 15 },
  iconButton: {
    minWidth: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.card,
    borderWidth: 1,
    borderColor: color.lineStrong,
  },
  iconButtonText: {
    color: color.text1,
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: 1,
  },
  thread: { flex: 1, padding: space[4], gap: space[4] },
  userBubble: {
    alignSelf: "flex-end",
    maxWidth: "88%",
    borderRadius: ariThread.bubbleRadius,
    borderBottomRightRadius: ariThread.bubbleTail,
    backgroundColor: ariPalette.userBubble,
    paddingHorizontal: ariThread.bubblePadH,
    paddingVertical: ariThread.bubblePadV,
  },
  userBubbleText: {
    color: color.ink,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "500",
  },
  emptyHero: {
    alignItems: "center",
    paddingHorizontal: space[4],
    paddingVertical: space[7],
    gap: space[2],
  },
  emptyTitle: {
    color: color.text1,
    fontSize: 21,
    lineHeight: 28,
    fontWeight: "700",
    textAlign: "center",
    marginTop: space[2],
  },
  emptyBody: {
    color: color.text2,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
    maxWidth: 460,
  },
  card: {
    backgroundColor:
      Platform.OS === "android" ? materials.pane.solidFill : color.fill.inset,
    borderRadius: ariThread.bubbleRadius,
    borderTopLeftRadius: ariThread.bubbleTail,
    paddingHorizontal: ariThread.bubblePadH,
    paddingVertical: ariThread.bubblePadV,
    gap: space[2],
    overflow: "hidden",
    ...Platform.select({
      android: {},
      default: {
        borderWidth: 1,
        borderColor: color.line,
      },
    }),
  },
  cardWarning: { borderWidth: 1, borderColor: ariPalette.proposalBorder },
  cardDanger: { borderWidth: 1, borderColor: ariPalette.proposalBorder },
  cardSuccess: { borderWidth: 1, borderColor: color.lineStrong },
  cardDisabled: { opacity: 0.58 },
  // #4599 one card — the canonical frame (colours from the Ari theme).
  cardCanonical: {
    borderRadius: ariCardTokens.radius,
    borderWidth: ariCardTokens.hairline,
    paddingHorizontal: ariCardTokens.padH,
    paddingVertical: ariCardTokens.padV,
    gap: ariCardTokens.gap,
    overflow: "hidden",
  },
  canonicalFooter: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[2],
    marginTop: space[1],
  },
  canonicalFooterButton: { flexGrow: 1, flexShrink: 0 },
  canonicalTile: {
    flexGrow: 1,
    flexBasis: "40%",
    minWidth: 0,
    borderRadius: radius.md,
    backgroundColor: color.fill.tile,
    padding: space[3],
    gap: space[1],
  },
  canonicalTileValue: {
    color: color.text1,
    fontSize: ariCardTokens.tileFigureFont,
    lineHeight: ariCardTokens.tileFigureLine,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  tileFullWidth: { flexBasis: "100%" },
  rowCanonical: { paddingVertical: ariCardTokens.rowPadV },
  stateRibbon: {
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: space[1],
  },
  stateRibbonLoading: {
    flexDirection: "column",
    alignItems: "stretch",
  },
  stateRibbonTransitioning: {},
  stateRibbonSubmitted: {},
  stateRibbonError: {},
  stateRibbonDisabled: { opacity: 0.72 },
  stateLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  stateDot: { width: 8, height: 8, borderRadius: 4 },
  stateDotActive: { backgroundColor: ariPalette.flame },
  stateSymbol: {
    width: 22,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 11,
    backgroundColor: color.fill.tile,
  },
  stateSymbolText: {
    color: color.text1,
    fontSize: 12,
    lineHeight: 15,
    fontWeight: "800",
  },
  stateLabel: {
    flex: 1,
    color: color.text1,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: "600",
  },
  skeletonRows: { width: "100%", gap: space[1], paddingLeft: 16 },
  skeletonRow: {
    height: 7,
    borderRadius: radius.full,
    backgroundColor: color.lineStrong,
  },
  skeletonWide: { width: "88%" },
  skeletonMedium: { width: "71%" },
  skeletonShort: { width: "52%" },
  eyebrow: {
    color: color.text3,
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "700",
    letterSpacing: 1,
  },
  cardTitle: {
    color: color.text1,
    fontSize: ariThread.cardTitleFont,
    lineHeight: ariThread.cardTitleLine,
    fontWeight: "700",
  },
  cardBody: {
    color: color.text2,
    fontSize: ariThread.bodyFont,
    lineHeight: ariThread.bodyLine,
  },
  blockStack: { gap: space[2], marginTop: space[1] },
  blockSection: { gap: space[1] },
  blockTitle: {
    color: color.text1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "700",
  },
  blockParagraph: {
    color: color.text2,
    fontSize: ariThread.bodyFont,
    lineHeight: ariThread.bodyLine,
  },
  listRow: { flexDirection: "row", alignItems: "flex-start", gap: space[2] },
  listMarker: {
    width: 20,
    color: ariPalette.flame,
    fontSize: 12,
    lineHeight: 19,
    fontWeight: "700",
    textAlign: "right",
  },
  listText: {
    flex: 1,
    color: color.text2,
    fontSize: 12,
    lineHeight: 19,
  },
  metricGrid: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  metricCard: {
    flexGrow: 1,
    flexBasis: 132,
    minHeight: 88,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
    padding: space[4],
    gap: 2,
  },
  metricValue: {
    color: color.text1,
    fontSize: 21,
    lineHeight: 27,
    fontWeight: "800",
  },
  metricLabel: {
    color: color.text2,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  // #4599 §5.6.1: the ticket-sales tiles, two per row, label above value.
  salesTile: {
    flexGrow: 1,
    flexBasis: "40%",
    minWidth: 0,
    borderRadius: radius.md,
    backgroundColor: color.fill.tile,
    padding: space[3],
    gap: space[1],
  },
  salesValue: {
    color: color.text1,
    fontSize: 26,
    lineHeight: 30,
    fontWeight: "700",
    letterSpacing: -0.65,
    fontVariant: ["tabular-nums"],
  },
  salesLabel: {
    color: color.text2,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
  metricDetail: { color: color.text3, fontSize: 12, lineHeight: 16 },
  metricDelta: {
    color: color.text3,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
  },
  metricDeltaGood: { color: color.successText },
  metricDeltaBad: { color: color.errorText },
  metricSeries: {
    height: 28,
    marginTop: space[1],
  },
  table: { gap: space[2] },
  tableRow: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
    padding: space[2],
    gap: space[1],
  },
  tableCell: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: space[4],
  },
  tableLabel: {
    flex: 1,
    color: color.text3,
    fontSize: 12,
    lineHeight: 16,
  },
  tableValue: {
    flex: 2,
    color: color.text1,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    textAlign: "right",
  },
  diffList: { gap: space[2] },
  diffRow: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
    padding: space[3],
    gap: space[2],
  },
  diffLabel: {
    color: color.text3,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  diffValues: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  diffBefore: {
    flex: 1,
    color: color.text3,
    fontSize: 14,
    lineHeight: 20,
    textDecorationLine: "line-through",
  },
  diffArrow: { color: color.text2, fontSize: 12, fontWeight: "800" },
  diffAfter: {
    flex: 1,
    color: color.text1,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "700",
  },
  checklist: { gap: space[2] },
  checklistRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[2],
  },
  checklistMarker: {
    width: 22,
    height: 22,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  checklistMarkerDone: {
    borderColor: color.success,
    backgroundColor: color.successTint,
  },
  checklistMarkerBlocked: {
    borderColor: color.danger,
    backgroundColor: color.errorTint,
  },
  checklistMarkerText: {
    color: color.text1,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "800",
  },
  checklistCopy: { flex: 1, gap: 1 },
  checklistLabel: {
    color: color.text1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "700",
  },
  checklistDetail: { color: color.text3, fontSize: 12, lineHeight: 16 },
  previewCard: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
    padding: space[3],
    gap: space[2],
    overflow: "hidden",
  },
  previewImage: {
    width: "100%",
    height: 132,
    borderRadius: radius.md,
    backgroundColor: color.fill.inset,
  },
  previewSubject: {
    color: color.text2,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  previewField: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: space[3],
  },
  previewLabel: { flex: 1, color: color.text3, fontSize: 12, lineHeight: 16 },
  previewValue: {
    flex: 2,
    color: color.text1,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    textAlign: "right",
  },
  progressLabel: {
    color: color.text2,
    fontSize: 11,
    lineHeight: 16,
  },
  sourceList: { gap: space[2] },
  sourceCard: {
    borderLeftWidth: 2,
    borderLeftColor: ariPalette.flame,
    paddingLeft: space[2],
    gap: 2,
  },
  sourceTitle: {
    color: color.text1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "700",
  },
  sourceMeta: { color: color.text3, fontSize: 10, lineHeight: 14 },
  sourceExcerpt: {
    color: color.text2,
    fontSize: 11,
    lineHeight: 17,
  },
  sourceFooter: {
    marginTop: space[1],
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  sourceFreshness: {
    color: color.text3,
    fontSize: 10,
    lineHeight: 15,
  },
  sourceLink: {
    color: color.text1,
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "700",
  },
  callout: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
    padding: space[4],
    gap: space[1],
  },
  calloutTitle: {
    color: color.text1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "700",
  },
  calloutBody: { color: color.text2, fontSize: 11, lineHeight: 17 },
  rows: { marginTop: space[1] },
  row: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[4],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
    paddingVertical: space[2],
  },
  rowLabel: {
    width: "34%",
    flexShrink: 0,
    color: color.text2,
    fontSize: 12,
    lineHeight: 17,
  },
  rowValue: {
    flex: 1,
    minWidth: 0,
    flexShrink: 1,
    color: color.text1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "600",
    textAlign: "right",
  },
  progressTrack: {
    height: 7,
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: color.card,
    marginTop: space[1],
  },
  progressFill: {
    height: "100%",
    borderRadius: radius.full,
    backgroundColor: ariPalette.flame,
  },
  steps: { marginTop: space[1] },
  step: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[2],
    paddingVertical: space[2],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  stepMarker: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.tile,
  },
  stepMarkerDone: { backgroundColor: ariPalette.flame },
  stepMarkerActive: { backgroundColor: ariPalette.userBubble },
  stepMarkerText: {
    color: color.textStrong,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "700",
  },
  stepCopy: { flex: 1, gap: 1 },
  stepTitle: {
    color: color.text1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "600",
  },
  stepDetail: { color: color.text2, fontSize: 11, lineHeight: 16 },
  stepState: { color: color.text3, fontSize: 10, lineHeight: 14 },
  choiceGrid: {
    marginTop: space[1],
  },
  choice: {
    width: CHOICE_TILE_WIDTH,
    minHeight: 74,
    borderRadius: ariThread.bubbleRadius,
    borderWidth: 1,
    borderColor: color.lineStrong,
    padding: space[4],
    backgroundColor: color.fill.tile,
    gap: space[1],
  },
  choiceSelected: {
    borderColor: ariPalette.proposalBorder,
    backgroundColor: color.fill.tabOn,
  },
  choiceTitle: {
    color: color.text1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "700",
  },
  choiceDetail: {
    color: color.text2,
    fontSize: 11,
    lineHeight: 16,
  },
  fieldWrap: { gap: space[1], marginTop: space[1] },
  fieldLabel: {
    color: color.text3,
    fontSize: 10,
    lineHeight: 14,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  field: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: color.lineStrong,
    borderRadius: radius.lg,
    backgroundColor: color.card,
    color: color.text1,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    fontSize: 14,
    lineHeight: 20,
  },
  codeBox: {
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    backgroundColor: color.ink,
    padding: space[4],
  },
  codeText: {
    color: color.text1,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: "monospace",
    }),
  },
  codeLanguage: {
    color: color.text3,
    fontSize: 9,
    lineHeight: 13,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
    marginBottom: space[1],
  },
  chip: {
    minHeight: 44,
    justifyContent: "center",
    borderWidth: 1,
    borderColor: color.lineStrong,
    borderRadius: radius.full,
    backgroundColor: color.card,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  chipSelected: {
    backgroundColor: ariPalette.userBubble,
    borderColor: ariPalette.userBubble,
  },
  chipText: {
    color: color.text1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "600",
  },
  chipTextSelected: { color: color.ink },
  sourceChip: {
    minHeight: 32,
    justifyContent: "center",
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    paddingHorizontal: space[2],
    paddingVertical: space[1],
  },
  sourceChipText: {
    color: color.text1,
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "600",
  },
  actions: { flexDirection: "row", gap: space[2] },
  cardTitleRow: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  cardTitleFlex: { flex: 1, minWidth: 0 },
  cardCount: {
    flexShrink: 0,
    textAlign: "right",
    color: color.text2,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
  actionButton: { flex: 1, minWidth: 0 },
  primaryButton: {
    minHeight: 46,
    justifyContent: "center",
    alignItems: "stretch",
    borderRadius: 23,
    borderWidth: 1,
    borderColor: color.paper,
    backgroundColor: color.paper,
  },
  primaryButtonFill: {
    minHeight: 46,
    borderRadius: 23,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  primaryButtonText: {
    color: color.ink,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "800",
    letterSpacing: -0.12,
  },
  secondaryButton: {
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.card2,
    paddingHorizontal: space[4],
  },
  secondaryButtonText: {
    color: color.text1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  dangerButton: {
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: color.errorLine,
    backgroundColor: color.card,
    paddingHorizontal: space[4],
  },
  dangerButtonText: {
    color: color.errorText,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  disabled: { opacity: 0.42 },
  composer: {
    minHeight: 70,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    borderTopWidth: 1,
    borderTopColor: color.line,
    backgroundColor: color.card,
    padding: space[2],
  },
  addButton: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.card,
  },
  addButtonText: { color: color.text1, fontSize: 22, lineHeight: 25 },
  composerField: {
    minHeight: 46,
    flex: 1,
    borderWidth: 1,
    borderColor: color.lineStrong,
    borderRadius: radius.lg,
    backgroundColor: color.card,
    justifyContent: "center",
    paddingHorizontal: space[4],
  },
  composerPlaceholder: {
    color: color.text3,
    fontSize: 13,
    lineHeight: 18,
  },
  sendButton: {
    width: 46,
    height: 46,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: ariPalette.userBubble,
  },
  sendButtonText: {
    color: color.ink,
    fontSize: 22,
    lineHeight: 25,
    fontWeight: "700",
  },
  pressed: { opacity: 0.72 },
});
