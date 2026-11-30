/** Issue #4637 — deterministic capability and honest-gap answers. */

import type { AgentChoicesV2 } from "./agentChoices.ts";

export interface AriCapabilityContext {
  brandName?: string | null;
  hasBrand: boolean;
  payoutsReady?: boolean | null;
  eventCount?: number | null;
  publishedEventCount?: number | null;
  websiteState?: "none" | "draft" | "live" | null;
  canManageEvents?: boolean;
  canManageMarketing?: boolean;
  canManageWebsite?: boolean;
  canReadWebsite?: boolean;
  canManageMoney?: boolean;
}

export interface AriCapabilityAnswer {
  text: string;
  choices: AgentChoicesV2;
}

export interface AriCapabilityGapAnswer {
  text: string;
  handoffRoute?: string;
}

const CAPABILITY_ASK =
  /\b(?:what\s+can\s+(?:you|ari|mingla)\s+(?:do|help\s+with)|list\s+(?:all\s+)?(?:your|ari'?s|mingla'?s)?\s*capabilit(?:y|ies)|available\s+capabilit(?:y|ies)|can\s+you\s+do\s+complex\s+things)\b/i;
const GREETING_ONLY =
  /^\s*(?:hi|hello|hey|good\s+(?:morning|afternoon|evening))[!.\s]*$/i;

export function needsAriCapabilitiesAnswer(text: string): boolean {
  return CAPABILITY_ASK.test(text) || GREETING_ONLY.test(text);
}

function option(
  id: string,
  label: string,
  replacementRequest: string,
): AgentChoicesV2["options"][number] {
  return {
    id,
    label,
    payload: {
      type: "task_command",
      command: "start_new",
      replacement_request: replacementRequest,
    },
  };
}

export function composeAriCapabilitiesAnswer(
  context: AriCapabilityContext,
  greeting = false,
): AriCapabilityAnswer {
  const brand = context.brandName?.trim() || "your business";
  const actions: AgentChoicesV2["options"] = [];
  if (!context.hasBrand) {
    actions.push(
      option("create_brand", "Set up my business", "Set up my business"),
    );
  } else if (context.eventCount === 0 && context.canManageEvents === true) {
    actions.push(
      option("create_event", "Create my first event", "Create my first event"),
    );
  } else if (typeof context.eventCount === "number") {
    actions.push(
      option("event_sales", "Check event sales", "Show me my event sales"),
    );
  } else {
    actions.push(
      option(
        "check_events",
        "Check my events",
        "Check my current events and what needs attention",
      ),
    );
  }
  if (context.websiteState === "none" && context.canManageWebsite === true) {
    actions.push(
      option("setup_website", "Set up my website", "Set up my website"),
    );
  } else if (
    context.canReadWebsite === true &&
    (context.websiteState === "draft" || context.websiteState === "live")
  ) {
    actions.push(
      option("review_website", "Review my website", "Review my website"),
    );
  } else {
    // Unknown is not "none": never send an established host into setup from
    // a failed/unavailable state read.
    actions.push(
      option(
        "check_readiness",
        "Check what's missing",
        "Check what my business still needs",
      ),
    );
  }
  if (
    context.canManageMarketing === true &&
    typeof context.publishedEventCount === "number" &&
    context.publishedEventCount > 0
  ) {
    actions.push(
      option("make_discount", "Make a discount code", "Make a discount code"),
    );
  } else if (
    context.canManageMoney === true && context.payoutsReady === false
  ) {
    actions.push(
      option(
        "finish_payouts",
        "Finish payout setup",
        "Help me finish payout setup",
      ),
    );
  } else {
    actions.push(
      option("plan_launch", "Plan my next launch", "Plan my next launch"),
    );
  }

  return {
    text: `${
      greeting ? "Hi — " : ""
    }I can help with ${brand}'s events, tickets, discounts and website, answer questions about sales, and ${
      context.canManageEvents || context.canManageMarketing ||
        context.canManageWebsite
        ? "prepare authorized changes for you to confirm"
        : "show the current information and safest next steps"
    }.`,
    choices: {
      schema_version: 2,
      question_id: `ari-capabilities:${context.hasBrand ? "brand" : "new"}`,
      kind: "next_step",
      prompt: "What would you like to do?",
      required_slot_keys: [],
      options: actions.slice(0, 3),
    },
  };
}

interface GapRule {
  pattern: RegExp;
  unavailable: string;
  nearest: string;
  manual: string;
  handoffRoute?: string;
}

const GAP_RULES: readonly GapRule[] = [
  {
    pattern: /\b(?:make|create|generate)\b[\s\S]{0,40}\bqr\s*code\b/i,
    unavailable: "make a new event QR code",
    nearest:
      "I can help find the event's ticket link or set up a private guest link.",
    manual:
      "For guest tickets, open the event in Mingla Host and use Guests or Private links; issued tickets already include their QR codes.",
  },
  {
    pattern: /\b(?:hero\s+height|header\s+layout|button\s+link\s+target)\b/i,
    unavailable: "change that website layout detail",
    nearest:
      "I can review the website and prepare the supported design changes.",
    manual:
      "For that exact layout control, open Help & Support and send the Mingla team the page and change you want.",
    handoffRoute: "/account/support",
  },
  {
    pattern: /\b(?:import|upload)\b[\s\S]{0,40}\bcsv\b/i,
    unavailable: "import that contact CSV in chat",
    nearest: "I can help check the file and plan the contact setup.",
    manual:
      "Use the supported contact-import screen, or open Help & Support if the file is blocked.",
    handoffRoute: "/account/support",
  },
];

export function composeAriCapabilityGap(
  request: string,
  guideResult?: unknown,
): AriCapabilityGapAnswer | null {
  const rule = GAP_RULES.find((item) => item.pattern.test(request));
  if (!rule) return null;
  const guideRows = guideResult && typeof guideResult === "object" &&
      !Array.isArray(guideResult) &&
      Array.isArray((guideResult as { results?: unknown }).results)
    ? (guideResult as { results: Array<Record<string, unknown>> }).results
    : [];
  const supported = guideRows.find((row) =>
    row.status === "live" || row.status === "needs_review"
  );
  if (supported) {
    const detail = [
      supported.outcome,
      supported.how_to,
      supported.support_wording,
    ]
      .find((value): value is string =>
        typeof value === "string" && value.trim().length > 0
      );
    return {
      text: supported.status === "live"
        ? detail ?? "The Mingla guide lists a supported path for this request."
        : `The Mingla guide says this may be available, but it needs review. ${
          detail ?? "Check the relevant Mingla screen before relying on it."
        }`,
    };
  }
  return {
    text:
      `I don't have a direct chat action to ${rule.unavailable} in this turn. ${rule.nearest} ${rule.manual}`,
    ...(rule.handoffRoute ? { handoffRoute: rule.handoffRoute } : {}),
  };
}
