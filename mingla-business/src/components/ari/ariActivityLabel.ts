import type {
  AriActivityDetailV1,
  AriActivityEventType,
} from "../../services/ariTurnService";

const LEGACY_LABELS: Readonly<Partial<Record<AriActivityEventType, string>>> = {
  attachments_processing_started: "Ari is reading your attachments…",
  model_started: "Ari is thinking…",
  planning_started: "Ari is building the plan…",
  research_started: "Ari is checking public sources…",
  verification_started: "Ari is verifying the result…",
  workspace_read_started: "Ari is checking your workspace…",
  approved_action_started: "Ari is working on the approved action…",
  automated_retry_started: "Ari is retrying…",
  finalizing_started: "Ari is finishing up…",
};

const DETAIL_LABELS: Readonly<Record<string, string>> = {
  reading_brand: "Reading your brand details…",
  reading_message: "Reading your message…",
  checking_events: "Checking your events…",
  checking_sales: "Checking ticket sales…",
  checking_orders: "Looking at ticket orders…",
  checking_discounts: "Checking discount codes…",
  checking_website: "Checking your website…",
  checking_team: "Checking your team…",
  checking_settings: "Checking your records…",
  checking_guide: "Checking the Mingla guide…",
  searching_public: "Checking public sources…",
  planning: "Planning the next step…",
  writing_answer: "Putting the answer together…",
  checking_facts: "Checking the facts…",
  preparing_card: "Preparing your approval card…",
  retrying: "Trying again…",
};

/**
 * #4599 one checked answer — a check found a problem and Ari is rewriting
 * once. `total` is the number of issues: "Fixing one detail…" for none or 1,
 * "Fixing N details…" for more.
 */
export const ARI_FIXING_LABEL_KEY = "fixing_answer";

export function fixingAnswerLabel(total: unknown): string {
  const n =
    typeof total === "number" && Number.isInteger(total) && total > 1
      ? total
      : 1;
  return n === 1 ? "Fixing one detail…" : `Fixing ${n} details…`;
}

export function activityLabelForEvent(
  eventType: AriActivityEventType | null,
  detail?: AriActivityDetailV1 | null,
): string | null {
  if (!eventType) return null;
  if (detail?.v === 1) {
    if (detail.label_key === ARI_FIXING_LABEL_KEY) {
      return fixingAnswerLabel(detail.total);
    }
    if (
      eventType === "approved_action_started" &&
      detail.label_key === "preparing_card" &&
      typeof detail.label === "string" &&
      /^Working on [^\n]{1,68}$/.test(detail.label.trim())
    ) {
      return `${detail.label.trim()}…`;
    }
    const known = DETAIL_LABELS[detail.label_key];
    if (known) {
      const subject =
        typeof detail.subject === "string"
          ? detail.subject.trim().slice(0, 60)
          : "";
      return subject ? `${known.replace(/…$/, "")} for ${subject}…` : known;
    }
    if (
      typeof detail.label === "string" &&
      detail.label.trim() &&
      detail.label.length <= 80
    )
      return detail.label.trim();
  }
  return LEGACY_LABELS[eventType] ?? null;
}
