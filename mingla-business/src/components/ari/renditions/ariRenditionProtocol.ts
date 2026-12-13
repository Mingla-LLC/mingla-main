/**
 * #3355 — versioned production contract for structured Ari UI.
 *
 * The server stores this under `agent_messages.content.structured.rendition`.
 * Every value is treated as untrusted JSON: the parser bounds collection sizes,
 * text lengths, routes, and URLs before a control can render. A future schema
 * version fails closed to the ordinary text bubble instead of exposing actions
 * this app does not understand.
 */

import type { AriRenditionGraphicVariant } from "./AriRenditionGraphic";
import { ARI_RENDITION_BLOCK_TYPES } from "./ariRenditionCapabilities";
export {
  ARI_RENDITION_BLOCK_TYPES,
  type AriUiCapabilitiesV2,
  buildAriUiCapabilities,
} from "./ariRenditionCapabilities";

export type AriRenditionTone = "default" | "warning" | "danger" | "success";
export type AriRenditionStepState = "done" | "active" | "queued";
export type AriRenditionActionStyle = "primary" | "secondary" | "danger";
export type AriRenditionVisualState =
  "loading" | "transitioning" | "ready" | "submitted" | "error" | "disabled";

export interface AriRenditionRowV1 {
  label: string;
  value: string;
}
export interface AriRenditionStepV1 {
  id: string;
  label: string;
  detail: string;
  state: AriRenditionStepState;
}

export interface AriRenditionOptionV1 {
  id: string;
  label: string;
  detail?: string;
  selected?: boolean;
}

export type AriRenditionActionBehaviorV1 =
  | { type: "reply"; message: string }
  | { type: "submit"; message: string }
  | { type: "route"; route: string }
  | { type: "external"; url: string }
  | { type: "confirm"; pending_action_id: string }
  | { type: "cancel"; pending_action_id: string }
  | {
      type: "local";
      command: "retry" | "stop" | "resume" | "copy" | "dismiss";
    };

export interface AriRenditionActionV1 {
  id: string;
  label: string;
  style: AriRenditionActionStyle;
  behavior: AriRenditionActionBehaviorV1;
  disabled?: boolean;
}

/**
 * #2830 — which Host control an input field uses, matching the real form.
 * `phone` is the Brand details country chip + local number (Input
 * variant="phone"); its chip's country is sent back as "Country: XX".
 */
export type AriRenditionFieldKind = "text" | "email" | "url" | "phone";

export interface AriRenditionFieldV1 {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  editable?: boolean;
  confirmationPhrase?: string;
  kind?: AriRenditionFieldKind;
  /** Phone only: the country the chip opens on (ISO 3166-1 alpha-2). */
  countryIso?: string;
  /** Phone only: chip text while nobody has chosen a country. */
  countryPlaceholder?: string;
}

const FIELD_KINDS = new Set<AriRenditionFieldKind>([
  "text",
  "email",
  "url",
  "phone",
]);

export interface AriRenditionV1 {
  schema_version: 1;
  rendition_id: string;
  kind: string;
  eyebrow?: string;
  title: string;
  body: string;
  tone?: AriRenditionTone;
  state?: AriRenditionVisualState;
  transition_label?: string;
  rows?: AriRenditionRowV1[];
  chips?: AriRenditionOptionV1[];
  choices?: AriRenditionOptionV1[];
  steps?: AriRenditionStepV1[];
  progress?: number;
  actions?: AriRenditionActionV1[];
  field?: AriRenditionFieldV1;
  code?: string;
  graphic?: AriRenditionGraphicVariant;
  sources?: AriRenditionOptionV1[];
}

export interface AriRenditionSourceV2 extends AriRenditionOptionV1 {
  url?: string;
  publisher?: string;
  published_at?: string;
  accessed_at?: string;
  excerpt?: string;
}

export interface AriMetricDeltaV1 {
  direction: "up" | "down" | "flat";
  percent: number;
  period_label: string;
  good?: "up" | "down";
}

export interface AriMetricSeriesV1 {
  points: number[];
  period_label: string;
}

export interface AriRenditionMetricV1 {
  id: string;
  label: string;
  value: string;
  detail?: string;
  delta?: AriMetricDeltaV1;
  series?: AriMetricSeriesV1;
}

/** #4599 — one event row in the "Your events" card. */
export interface AriEventListRowV1 {
  id: string;
  /** The client builds the tap route from this (routeForEventRow). */
  ref: {
    kind: "event" | "trip";
    id: string;
    status: "draft" | "scheduled" | "live" | "ended" | "cancelled";
  };
  title: string;
  when?: string;
  when_extra?: string;
  status_label: string;
  sold?: string;
  place?: string;
}

export interface AriEventListGroupV1 {
  id: "upcoming" | "drafts" | "past";
  label: string;
  rows: AriEventListRowV1[];
}

export type AriRenditionBlockV2 =
  | { type: "paragraph"; version: 1; id: string; text: string }
  | {
      type: "list";
      version: 1;
      id: string;
      title?: string;
      style: "bullet" | "numbered";
      items: string[];
    }
  | { type: "key_value"; version: 1; id: string; rows: AriRenditionRowV1[] }
  | {
      type: "metrics";
      version: 1;
      id: string;
      items: AriRenditionMetricV1[];
    }
  | {
      type: "table";
      version: 1;
      id: string;
      columns: { id: string; label: string }[];
      rows: { id: string; cells: Record<string, string> }[];
    }
  | { type: "timeline"; version: 1; id: string; items: AriRenditionStepV1[] }
  | { type: "progress"; version: 1; id: string; value: number; label?: string }
  | {
      type: "choices";
      version: 1;
      id: string;
      selection: "single" | "multiple";
      options: AriRenditionOptionV1[];
    }
  | { type: "input"; version: 1; id: string; field: AriRenditionFieldV1 }
  | { type: "code"; version: 1; id: string; code: string; language?: string }
  | { type: "sources"; version: 1; id: string; items: AriRenditionSourceV2[] }
  | {
      type: "callout";
      version: 1;
      id: string;
      tone: AriRenditionTone;
      title?: string;
      body: string;
    }
  | {
      type: "diff";
      version: 1;
      id: string;
      rows: { id: string; label: string; before: string; after: string }[];
    }
  | {
      type: "checklist";
      version: 1;
      id: string;
      items: {
        id: string;
        label: string;
        state: "done" | "todo" | "blocked";
        detail?: string;
      }[];
    }
  | {
      type: "preview";
      version: 1;
      id: string;
      subject: "event" | "ticket" | "page" | "discount";
      fields: { id: string; label: string; value: string }[];
      media_url?: string;
    }
  | {
      type: "event_list";
      version: 1;
      id: string;
      total: number;
      groups: AriEventListGroupV1[];
    };

export interface AriRenditionV2 {
  schema_version: 2;
  rendition_id: string;
  kind: string;
  eyebrow?: string;
  title: string;
  body: string;
  tone?: AriRenditionTone;
  state?: AriRenditionVisualState;
  transition_label?: string;
  graphic?: AriRenditionGraphicVariant;
  /**
   * #4599 — how much of the whole a list shows ("50 of 76"), right-aligned in
   * the card header. Optional; an invalid value is dropped, never the card.
   */
  count_label?: string;
  blocks: AriRenditionBlockV2[];
  actions?: AriRenditionActionV1[];
}

export type AriRendition = AriRenditionV1 | AriRenditionV2;

/** #4599 — the card header count is short ("50 of 76"). */
export const ARI_RENDITION_COUNT_LABEL_MAX = 24;

const TONES = new Set<AriRenditionTone>([
  "default",
  "warning",
  "danger",
  "success",
]);
const STEP_STATES = new Set<AriRenditionStepState>([
  "done",
  "active",
  "queued",
]);
const ACTION_STYLES = new Set<AriRenditionActionStyle>([
  "primary",
  "secondary",
  "danger",
]);
const VISUAL_STATES = new Set<AriRenditionVisualState>([
  "loading",
  "transitioning",
  "ready",
  "submitted",
  "error",
  "disabled",
]);
const LOCAL_COMMANDS = new Set(["retry", "stop", "resume", "copy", "dismiss"]);
const GRAPHICS = new Set<AriRenditionGraphicVariant>([
  "event",
  "media",
  "site",
  "research",
  "social",
]);
const BLOCK_TYPES = new Set<string>([
  ...ARI_RENDITION_BLOCK_TYPES,
  "diff",
  "checklist",
  "preview",
  "event_list",
]);
const SAFE_ROUTE_PREFIXES = [
  "/ari",
  "/brand/",
  // #4599 one card: a receipt's single "Open" opens what the write made.
  "/event/",
  "/trip/",
  // #4599 — RSVPs and experiences have their own routes (routeForEventRow).
  "/rsvp/",
  "/experience/",
  "/account",
  "/settings",
  "/profile",
  "/(tabs)/",
];

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return text(value, max) ?? undefined;
}

const PUBLIC_DIAGNOSTIC_COPY: Readonly<Record<string, string>> = {
  RESEARCH_NOT_CONFIGURED:
    "Public research is temporarily unavailable. Try again or share a specific public page.",
  RESEARCH_UNGROUNDED:
    "I could not verify this with reliable public sources yet.",
  TOOL_TIMEOUT: "This step took too long to finish. It is safe to try again.",
  TOOL_UNAVAILABLE:
    "This capability is temporarily unavailable. It is safe to try again.",
  TOOL_FAILED: "This step could not be completed safely.",
  PERMISSION_DENIED:
    "You do not currently have permission to complete this step.",
  INVALID_ARGUMENTS: "This step needs more information before it can continue.",
  INVALID_ARGS: "This step needs more information before it can continue.",
  UNAUTHENTICATED: "Your session needs to be refreshed.",
};

const INTERNAL_DIAGNOSTIC_SLUG =
  /\b(?:[A-Z0-9]+_)+(?:ERROR|FAILED|UNAVAILABLE|NOT_CONFIGURED|DENIED|TIMEOUT|INVALID_ARGS|REQUIRED|STOPPED|UNAUTHENTICATED)(?:_[A-Z0-9]+)*\b/g;
const INTERNAL_CODE_SLUG = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

/**
 * Persisted renditions can outlive the server release that created them. Keep
 * diagnostic identifiers in the admin audit trail, never in the host thread.
 */
export function ariUserFacingRenditionText(value: string): string {
  let publicText = value
    .replace(
      /\b(?:using|with)\s+the\s+tool\s+`?create_site_draft`?/gi,
      "by preparing a website draft",
    )
    .replace(/`?create_site_draft`?/gi, "prepare a website draft")
    .replace(/`?\/brand\/[0-9a-f-]{36}\/website`?/gi, "the Website screen")
    .replace(
      /`?\/brand\/[0-9a-f-]{36}(?:\/[a-z0-9/_-]+)?`?/gi,
      "the relevant brand screen",
    )
    .replace(/\s*\(([A-Z0-9_]+)\)/g, (match, code: string) => {
      INTERNAL_DIAGNOSTIC_SLUG.lastIndex = 0;
      return PUBLIC_DIAGNOSTIC_COPY[code] || INTERNAL_DIAGNOSTIC_SLUG.test(code)
        ? ""
        : match;
    });
  for (const [code, copy] of Object.entries(PUBLIC_DIAGNOSTIC_COPY)) {
    publicText = publicText.replace(new RegExp(`\\b${code}\\b`, "g"), copy);
  }
  const withoutDiagnostics = publicText
    .replace(
      INTERNAL_DIAGNOSTIC_SLUG,
      (code) => PUBLIC_DIAGNOSTIC_COPY[code] ?? "This step needs attention.",
    )
    .replace(
      INTERNAL_CODE_SLUG,
      (code) => PUBLIC_DIAGNOSTIC_COPY[code] ?? "This step needs attention.",
    )
    .replace(/[^\S\r\n]{2,}/g, " ")
    .replace(/\s+([.,:;!?])/g, "$1")
    .trim();
  return (
    withoutDiagnostics || "This step needs attention before it can continue."
  );
}

/**
 * Assistant prose has no legitimate reason to display implementation-style
 * snake_case identifiers. Keep rendition data values intact (for example a
 * version id such as evt_v42), but apply this final defense to spoken replies.
 */
export function ariUserFacingReplyText(value: string): string {
  return ariUserFacingRenditionText(value).replace(
    /`?\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b`?/g,
    (slug) => slug.replace(/`/g, "").split("_").join(" "),
  );
}

function displayText(value: unknown, max: number): string | null {
  const parsed = text(value, max);
  return parsed ? ariUserFacingRenditionText(parsed) : null;
}

function optionalDisplayText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return displayText(value, max) ?? undefined;
}

const INTERNAL_ROW_LABEL =
  /^(?:id|uuid|slug|created by|created at|updated at|deleted at|(?:brand|user|event|account|operation|pending action) id)$/i;
const INTERNAL_ROW_VALUE =
  /^(?:[0-9a-f]{8}-[0-9a-f-]{27,}|draft-[0-9a-f]{8,})$/i;

function isInternalPresentationRow(value: unknown): boolean {
  const row = record(value);
  const label = text(row?.label, 120);
  const rowValue = text(row?.value, 300);
  return Boolean(
    label &&
    rowValue &&
    (INTERNAL_ROW_LABEL.test(label) || INTERNAL_ROW_VALUE.test(rowValue)),
  );
}

function id(value: unknown): string | null {
  const candidate = text(value, 80);
  return candidate && /^[a-z0-9][a-z0-9:_-]*$/i.test(candidate)
    ? candidate
    : null;
}

function parseOption(value: unknown): AriRenditionOptionV1 | null {
  const raw = record(value);
  if (!raw) return null;
  const optionId = id(raw.id);
  const label = displayText(raw.label, 120);
  if (!optionId || !label) return null;
  return {
    id: optionId,
    label,
    ...(optionalDisplayText(raw.detail, 240)
      ? { detail: optionalDisplayText(raw.detail, 240) }
      : {}),
    ...(typeof raw.selected === "boolean" ? { selected: raw.selected } : {}),
  };
}

function parseField(value: unknown): AriRenditionFieldV1 | null {
  const source = record(value);
  const fieldId = id(source?.id);
  const label = displayText(source?.label, 100);
  const fieldValue =
    typeof source?.value === "string" && source.value.length <= 1000
      ? source.value
      : null;
  if (!fieldId || !label || fieldValue === null) return null;
  return {
    id: fieldId,
    label,
    value: fieldValue,
    ...(optionalText(source?.placeholder, 200)
      ? { placeholder: optionalText(source?.placeholder, 200) }
      : {}),
    ...(typeof source?.editable === "boolean"
      ? { editable: source.editable }
      : {}),
    ...(optionalText(source?.confirmationPhrase, 100)
      ? { confirmationPhrase: optionalText(source?.confirmationPhrase, 100) }
      : {}),
    ...fieldKindProps(source),
  };
}

function fieldKindProps(
  source: Record<string, unknown> | null,
): Pick<AriRenditionFieldV1, "kind" | "countryIso" | "countryPlaceholder"> {
  const kind = source?.kind;
  if (!FIELD_KINDS.has(kind as AriRenditionFieldKind)) return {};
  if (kind !== "phone") return { kind: kind as AriRenditionFieldKind };
  const countryIso =
    typeof source?.countryIso === "string" &&
    /^[A-Z]{2}$/.test(source.countryIso)
      ? source.countryIso
      : undefined;
  const countryPlaceholder = optionalDisplayText(
    source?.countryPlaceholder,
    40,
  );
  return {
    kind: "phone",
    ...(countryIso ? { countryIso } : {}),
    ...(countryPlaceholder ? { countryPlaceholder } : {}),
  };
}
/**
 * Most options a choices block may carry: the 15 canonical party types and the
 * 35 payout countries the Host chooser offers both fit.
 */
export const MAX_CHOICE_OPTIONS = 40;

function parseOptions(
  value: unknown,
  max = 12,
): AriRenditionOptionV1[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > max) return undefined;
  const parsed = value.map(parseOption);
  return parsed.every(
    (option): option is AriRenditionOptionV1 => option !== null,
  )
    ? parsed
    : undefined;
}

function parseAction(value: unknown): AriRenditionActionV1 | null {
  const raw = record(value);
  const rawBehavior = record(raw?.behavior);
  if (!raw || !rawBehavior) return null;
  const actionId = id(raw?.id);
  const label = displayText(raw?.label, 100);
  const style = raw?.style;
  const behaviorType = rawBehavior?.type;
  if (
    !actionId ||
    !label ||
    !ACTION_STYLES.has(style as AriRenditionActionStyle)
  ) {
    return null;
  }

  let behavior: AriRenditionActionBehaviorV1 | null = null;
  if (behaviorType === "reply" || behaviorType === "submit") {
    const message = text(rawBehavior.message, 1000);
    if (message) {
      behavior =
        behaviorType === "reply"
          ? { type: "reply", message }
          : { type: "submit", message };
    }
  } else if (behaviorType === "route") {
    const route = text(rawBehavior.route, 300);
    if (
      route &&
      route.startsWith("/") &&
      !route.startsWith("//") &&
      !route.includes("..") &&
      SAFE_ROUTE_PREFIXES.some(
        (prefix) => route === prefix || route.startsWith(prefix),
      )
    ) {
      behavior = { type: "route", route };
    }
  } else if (behaviorType === "external") {
    const url = text(rawBehavior.url, 1000);
    if (url) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === "https:") {
          behavior = { type: "external", url: parsed.toString() };
        }
      } catch {
        behavior = null;
      }
    }
  } else if (behaviorType === "confirm" || behaviorType === "cancel") {
    const pendingActionId = id(rawBehavior.pending_action_id);
    if (pendingActionId) {
      behavior =
        behaviorType === "confirm"
          ? { type: "confirm", pending_action_id: pendingActionId }
          : { type: "cancel", pending_action_id: pendingActionId };
    }
  } else if (
    behaviorType === "local" &&
    LOCAL_COMMANDS.has(rawBehavior.command as string)
  ) {
    behavior = {
      type: "local",
      command: rawBehavior.command as
        "retry" | "stop" | "resume" | "copy" | "dismiss",
    };
  }
  if (!behavior) return null;
  return {
    id: actionId,
    label,
    style: style as AriRenditionActionStyle,
    behavior,
    ...(typeof raw?.disabled === "boolean" ? { disabled: raw.disabled } : {}),
  };
}

/** Parse one structured block. Invalid or unsupported input renders no controls. */
function parseAriRenditionV1(value: unknown): AriRenditionV1 | null {
  const raw = record(value);
  if (!raw || raw.schema_version !== 1) return null;
  const renditionId = id(raw.rendition_id);
  const kind = id(raw.kind);
  const title = displayText(raw.title, 180);
  const body = displayText(raw.body, 1500);
  if (!renditionId || !kind || !title || !body) {
    return null;
  }

  let rows: AriRenditionRowV1[] | undefined;
  if (raw.rows !== undefined) {
    if (!Array.isArray(raw.rows) || raw.rows.length > 12) return null;
    const parsedRows = raw.rows
      .filter((value) => !isInternalPresentationRow(value))
      .map((value): AriRenditionRowV1 | null => {
        const row = record(value);
        const label = displayText(row?.label, 120);
        const valueText = displayText(row?.value, 300);
        return label && valueText ? { label, value: valueText } : null;
      });
    if (!parsedRows.every((row): row is AriRenditionRowV1 => row !== null)) {
      return null;
    }
    rows = parsedRows;
  }

  let steps: AriRenditionStepV1[] | undefined;
  if (raw.steps !== undefined) {
    if (!Array.isArray(raw.steps) || raw.steps.length > 12) return null;
    const parsedSteps = raw.steps.map((value): AriRenditionStepV1 | null => {
      const step = record(value);
      const stepId = id(step?.id);
      const label = displayText(step?.label, 120);
      const detail = displayText(step?.detail, 300);
      const state = step?.state;
      return stepId &&
        label &&
        detail &&
        STEP_STATES.has(state as AriRenditionStepState)
        ? { id: stepId, label, detail, state: state as AriRenditionStepState }
        : null;
    });
    if (
      !parsedSteps.every((step): step is AriRenditionStepV1 => step !== null)
    ) {
      return null;
    }
    steps = parsedSteps;
  }

  let actions: AriRenditionActionV1[] | undefined;
  if (raw.actions !== undefined) {
    if (!Array.isArray(raw.actions) || raw.actions.length > 3) return null;
    const parsedActions = raw.actions.map(parseAction);
    if (
      !parsedActions.every(
        (action): action is AriRenditionActionV1 => action !== null,
      )
    ) {
      return null;
    }
    actions = parsedActions;
  }

  let field: AriRenditionFieldV1 | undefined;
  if (raw.field !== undefined) {
    const parsed = parseField(raw.field);
    if (!parsed) return null;
    field = parsed;
  }

  const chips = parseOptions(raw.chips);
  const choices = parseOptions(raw.choices);
  const sources = parseOptions(raw.sources);
  if (
    (raw.chips !== undefined && chips === undefined) ||
    (raw.choices !== undefined && choices === undefined) ||
    (raw.sources !== undefined && sources === undefined)
  ) {
    return null;
  }

  const tone = raw.tone;
  if (tone !== undefined && !TONES.has(tone as AriRenditionTone)) return null;
  const visualState = raw.state;
  if (
    visualState !== undefined &&
    !VISUAL_STATES.has(visualState as AriRenditionVisualState)
  ) {
    return null;
  }
  const progress = raw.progress;
  if (
    progress !== undefined &&
    (typeof progress !== "number" ||
      !Number.isFinite(progress) ||
      progress < 0 ||
      progress > 100)
  ) {
    return null;
  }
  const graphic = raw.graphic;
  if (
    graphic !== undefined &&
    !GRAPHICS.has(graphic as AriRenditionGraphicVariant)
  ) {
    return null;
  }

  return {
    schema_version: 1,
    rendition_id: renditionId,
    kind,
    title,
    body,
    ...(optionalDisplayText(raw.eyebrow, 100)
      ? { eyebrow: optionalDisplayText(raw.eyebrow, 100) }
      : {}),
    ...(tone ? { tone: tone as AriRenditionTone } : {}),
    ...(visualState ? { state: visualState as AriRenditionVisualState } : {}),
    ...(optionalDisplayText(raw.transition_label, 160)
      ? { transition_label: optionalDisplayText(raw.transition_label, 160) }
      : {}),
    ...(rows ? { rows } : {}),
    ...(chips ? { chips } : {}),
    ...(choices ? { choices } : {}),
    ...(steps ? { steps } : {}),
    ...(typeof progress === "number" ? { progress } : {}),
    ...(actions ? { actions } : {}),
    ...(field ? { field } : {}),
    ...(optionalText(raw.code, 3000)
      ? { code: optionalText(raw.code, 3000) }
      : {}),
    ...(graphic ? { graphic: graphic as AriRenditionGraphicVariant } : {}),
    ...(sources ? { sources } : {}),
  };
}

function parseRows(value: unknown, max = 12): AriRenditionRowV1[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  const rows = value
    .filter((entry) => !isInternalPresentationRow(entry))
    .map((entry): AriRenditionRowV1 | null => {
      const row = record(entry);
      const label = displayText(row?.label, 120);
      const valueText = displayText(row?.value, 300);
      return label && valueText ? { label, value: valueText } : null;
    });
  return rows.every((row): row is AriRenditionRowV1 => row !== null)
    ? rows
    : null;
}

function parseSteps(value: unknown, max = 12): AriRenditionStepV1[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  const steps = value.map((entry): AriRenditionStepV1 | null => {
    const step = record(entry);
    const stepId = id(step?.id);
    const label = displayText(step?.label, 120);
    const detail = displayText(step?.detail, 300);
    const state = step?.state;
    return stepId &&
      label &&
      detail &&
      STEP_STATES.has(state as AriRenditionStepState)
      ? { id: stepId, label, detail, state: state as AriRenditionStepState }
      : null;
  });
  return steps.every((step): step is AriRenditionStepV1 => step !== null)
    ? steps
    : null;
}

function parseSource(value: unknown): AriRenditionSourceV2 | null {
  const base = parseOption(value);
  const raw = record(value);
  if (!base || !raw) return null;
  let url: string | undefined;
  if (raw.url !== undefined) {
    const candidate = text(raw.url, 1000);
    if (!candidate) return null;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== "https:") return null;
      url = parsed.toString();
    } catch {
      return null;
    }
  }
  return {
    ...base,
    ...(url ? { url } : {}),
    ...(optionalDisplayText(raw.publisher, 120)
      ? { publisher: optionalDisplayText(raw.publisher, 120) }
      : {}),
    ...(optionalText(raw.published_at, 80)
      ? { published_at: optionalText(raw.published_at, 80) }
      : {}),
    ...(optionalText(raw.accessed_at, 80)
      ? { accessed_at: optionalText(raw.accessed_at, 80) }
      : {}),
    ...(optionalDisplayText(raw.excerpt, 500)
      ? { excerpt: optionalDisplayText(raw.excerpt, 500) }
      : {}),
  };
}

function parseMetricDelta(value: unknown): AriMetricDeltaV1 | null {
  const raw = record(value);
  if (!raw) return null;
  const direction = raw.direction;
  const percent = raw.percent;
  const periodLabel = displayText(raw.period_label, 80);
  const good = raw.good;
  if (
    (direction !== "up" && direction !== "down" && direction !== "flat") ||
    typeof percent !== "number" ||
    !Number.isFinite(percent) ||
    percent < 0 ||
    percent > 1_000_000 ||
    !periodLabel ||
    (good !== undefined && good !== "up" && good !== "down")
  ) {
    return null;
  }
  return {
    direction,
    percent,
    period_label: periodLabel,
    ...(good ? { good } : {}),
  };
}

function parseMetricSeries(value: unknown): AriMetricSeriesV1 | null {
  const raw = record(value);
  if (!raw || !Array.isArray(raw.points)) return null;
  const periodLabel = displayText(raw.period_label, 80);
  if (
    !periodLabel ||
    raw.points.length < 2 ||
    raw.points.length > 30 ||
    !raw.points.every(
      (point) => typeof point === "number" && Number.isFinite(point),
    )
  ) {
    return null;
  }
  return { points: raw.points as number[], period_label: periodLabel };
}

function parseHttpsUrl(value: unknown): string | null {
  const candidate = text(value, 1000);
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

const EVENT_ROW_UUID =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EVENT_ROW_STATUSES = new Set([
  "draft",
  "scheduled",
  "live",
  "ended",
  "cancelled",
]);
const EVENT_GROUP_IDS = new Set(["upcoming", "drafts", "past"]);
const EVENT_LIST_MAX_ROWS = 20;

function parseEventListRow(value: unknown): AriEventListRowV1 | null {
  const raw = record(value);
  const ref = record(raw?.ref);
  const rowId = typeof raw?.id === "string" ? raw.id : null;
  const refId = typeof ref?.id === "string" ? ref.id : null;
  const kind = ref?.kind;
  const status = ref?.status;
  const title = displayText(raw?.title, 120);
  const statusLabel = displayText(raw?.status_label, 40);
  if (
    !raw ||
    !rowId ||
    !EVENT_ROW_UUID.test(rowId) ||
    !refId ||
    !EVENT_ROW_UUID.test(refId) ||
    (kind !== "event" && kind !== "trip") ||
    typeof status !== "string" ||
    !EVENT_ROW_STATUSES.has(status) ||
    !title ||
    !statusLabel
  ) {
    return null;
  }
  const optional: [keyof AriEventListRowV1, number][] = [
    ["when", 80],
    ["when_extra", 40],
    ["sold", 40],
    ["place", 60],
  ];
  const row: AriEventListRowV1 = {
    id: rowId,
    ref: {
      kind,
      id: refId,
      status: status as AriEventListRowV1["ref"]["status"],
    },
    title,
    status_label: statusLabel,
  };
  for (const [key, max] of optional) {
    if (raw[key] === undefined) continue;
    const parsed = displayText(raw[key], max);
    if (!parsed) return null;
    (row as unknown as Record<string, string>)[key] = parsed;
  }
  return row;
}

/** #4599 — strict `event_list` parse; any invalid part drops the block. */
function parseEventListBlock(
  raw: Record<string, unknown>,
  blockId: string,
): AriRenditionBlockV2 | null {
  if (
    !Array.isArray(raw.groups) ||
    raw.groups.length < 1 ||
    raw.groups.length > 3
  ) {
    return null;
  }
  const seen = new Set<string>();
  const groups: AriEventListGroupV1[] = [];
  let rowCount = 0;
  for (const entry of raw.groups) {
    const group = record(entry);
    const groupId = group?.id;
    const label = displayText(group?.label, 40);
    if (
      typeof groupId !== "string" ||
      !EVENT_GROUP_IDS.has(groupId) ||
      seen.has(groupId) ||
      !label ||
      !Array.isArray(group?.rows) ||
      group.rows.length === 0
    ) {
      return null;
    }
    seen.add(groupId);
    rowCount += group.rows.length;
    if (rowCount > EVENT_LIST_MAX_ROWS) return null;
    const rows = group.rows.map(parseEventListRow);
    if (rows.some((row) => row === null)) return null;
    groups.push({
      id: groupId as AriEventListGroupV1["id"],
      label,
      rows: rows as AriEventListRowV1[],
    });
  }
  // Number.isInteger is false for every non-number, so it is the type check.
  const total = raw.total as number;
  if (!Number.isInteger(total) || total < rowCount) {
    return null;
  }
  return { type: "event_list", version: 1, id: blockId, total, groups };
}

function parseBlock(value: unknown): AriRenditionBlockV2 | null | "unknown" {
  const raw = record(value);
  if (!raw || raw.version !== 1 || typeof raw.type !== "string") return null;
  if (!BLOCK_TYPES.has(raw.type)) return "unknown";
  const blockId = id(raw.id);
  if (!blockId) return null;
  if (raw.type === "paragraph") {
    const valueText = displayText(raw.text, 2000);
    return valueText
      ? { type: "paragraph", version: 1, id: blockId, text: valueText }
      : null;
  }
  if (raw.type === "list") {
    if (!Array.isArray(raw.items) || raw.items.length > 20) return null;
    const items = raw.items.map((item) => displayText(item, 300));
    const style =
      raw.style === "numbered"
        ? "numbered"
        : raw.style === "bullet"
          ? "bullet"
          : null;
    return style && items.every((item): item is string => item !== null)
      ? {
          type: "list",
          version: 1,
          id: blockId,
          style,
          items,
          ...(optionalDisplayText(raw.title, 120)
            ? { title: optionalDisplayText(raw.title, 120) }
            : {}),
        }
      : null;
  }
  if (raw.type === "key_value") {
    const rows = parseRows(raw.rows);
    return rows ? { type: "key_value", version: 1, id: blockId, rows } : null;
  }
  if (raw.type === "event_list") return parseEventListBlock(raw, blockId);
  if (raw.type === "metrics") {
    if (!Array.isArray(raw.items) || raw.items.length > 8) return null;
    const items = raw.items.map((entry) => {
      const item = record(entry);
      const itemId = id(item?.id);
      const label = displayText(item?.label, 100);
      const valueText = displayText(item?.value, 120);
      if (!itemId || !label || !valueText) return null;
      const delta =
        item?.delta === undefined ? undefined : parseMetricDelta(item.delta);
      const series =
        item?.series === undefined ? undefined : parseMetricSeries(item.series);
      if (
        (item?.delta !== undefined && !delta) ||
        (item?.series !== undefined && !series)
      ) {
        return null;
      }
      return {
        id: itemId,
        label,
        value: valueText,
        ...(optionalDisplayText(item?.detail, 200)
          ? { detail: optionalDisplayText(item?.detail, 200) }
          : {}),
        ...(delta ? { delta } : {}),
        ...(series ? { series } : {}),
      };
    });
    return items.every(
      (item): item is NonNullable<typeof item> => item !== null,
    )
      ? { type: "metrics", version: 1, id: blockId, items }
      : null;
  }
  if (raw.type === "table") {
    if (
      !Array.isArray(raw.columns) ||
      raw.columns.length === 0 ||
      raw.columns.length > 6 ||
      !Array.isArray(raw.rows) ||
      raw.rows.length > 20
    ) {
      return null;
    }
    const columns = raw.columns.map((entry) => {
      const column = record(entry);
      const columnId = id(column?.id);
      const label = displayText(column?.label, 80);
      return columnId && label ? { id: columnId, label } : null;
    });
    if (
      !columns.every(
        (column): column is NonNullable<typeof column> => column !== null,
      )
    ) {
      return null;
    }
    const columnIds = new Set(columns.map((column) => column.id));
    const rows = raw.rows.map((entry) => {
      const row = record(entry);
      const rowId = id(row?.id);
      const cells = record(row?.cells);
      if (!rowId || !cells) return null;
      const parsedCells: Record<string, string> = {};
      for (const [key, cell] of Object.entries(cells)) {
        if (!columnIds.has(key)) return null;
        const cellText = displayText(cell, 240);
        if (!cellText) return null;
        parsedCells[key] = cellText;
      }
      return Object.keys(parsedCells).length === columns.length
        ? { id: rowId, cells: parsedCells }
        : null;
    });
    return rows.every((row): row is NonNullable<typeof row> => row !== null)
      ? { type: "table", version: 1, id: blockId, columns, rows }
      : null;
  }
  if (raw.type === "timeline") {
    const items = parseSteps(raw.items);
    return items ? { type: "timeline", version: 1, id: blockId, items } : null;
  }
  if (raw.type === "progress") {
    return typeof raw.value === "number" &&
      Number.isFinite(raw.value) &&
      raw.value >= 0 &&
      raw.value <= 100
      ? {
          type: "progress",
          version: 1,
          id: blockId,
          value: raw.value,
          ...(optionalDisplayText(raw.label, 120)
            ? { label: optionalDisplayText(raw.label, 120) }
            : {}),
        }
      : null;
  }
  if (raw.type === "choices") {
    // #3355 P7 — a choices block may carry a full canonical list (15 party
    // types). At 12 the whole card was dropped and the owner saw a question
    // with nothing to pick.
    const options = parseOptions(raw.options, MAX_CHOICE_OPTIONS);
    const selection =
      raw.selection === "single"
        ? "single"
        : raw.selection === "multiple"
          ? "multiple"
          : null;
    return options && selection
      ? { type: "choices", version: 1, id: blockId, selection, options }
      : null;
  }
  if (raw.type === "input") {
    const field = parseField(raw.field);
    return field ? { type: "input", version: 1, id: blockId, field } : null;
  }
  if (raw.type === "code") {
    const code = text(raw.code, 5000);
    return code
      ? {
          type: "code",
          version: 1,
          id: blockId,
          code,
          ...(optionalText(raw.language, 40)
            ? { language: optionalText(raw.language, 40) }
            : {}),
        }
      : null;
  }
  if (raw.type === "sources") {
    if (!Array.isArray(raw.items) || raw.items.length > 12) return null;
    const items = raw.items.map(parseSource);
    return items.every(
      (source): source is AriRenditionSourceV2 => source !== null,
    )
      ? { type: "sources", version: 1, id: blockId, items }
      : null;
  }
  if (raw.type === "diff") {
    if (!Array.isArray(raw.rows) || raw.rows.length > 12) return null;
    const rows = raw.rows.map((entry) => {
      const row = record(entry);
      const rowId = id(row?.id);
      const label = displayText(row?.label, 120);
      const before = displayText(row?.before, 500);
      const after = displayText(row?.after, 500);
      return rowId && label && before && after
        ? { id: rowId, label, before, after }
        : null;
    });
    return rows.length > 0 &&
      rows.every((row): row is NonNullable<typeof row> => row !== null)
      ? { type: "diff", version: 1, id: blockId, rows }
      : null;
  }
  if (raw.type === "checklist") {
    if (!Array.isArray(raw.items) || raw.items.length > 12) return null;
    const items = raw.items.map((entry) => {
      const item = record(entry);
      const itemId = id(item?.id);
      const label = displayText(item?.label, 120);
      const state = item?.state;
      return itemId &&
        label &&
        (state === "done" || state === "todo" || state === "blocked")
        ? {
            id: itemId,
            label,
            state: state as "done" | "todo" | "blocked",
            ...(optionalDisplayText(item?.detail, 300)
              ? { detail: optionalDisplayText(item?.detail, 300) }
              : {}),
          }
        : null;
    });
    return items.length > 0 &&
      items.every((item): item is NonNullable<typeof item> => item !== null)
      ? { type: "checklist", version: 1, id: blockId, items }
      : null;
  }
  if (raw.type === "preview") {
    const subject = raw.subject;
    if (
      subject !== "event" &&
      subject !== "ticket" &&
      subject !== "page" &&
      subject !== "discount"
    ) {
      return null;
    }
    if (!Array.isArray(raw.fields) || raw.fields.length > 12) return null;
    const fields = raw.fields.map((entry) => {
      const field = record(entry);
      const fieldId = id(field?.id);
      const label = displayText(field?.label, 120);
      const valueText = displayText(field?.value, 500);
      return fieldId && label && valueText
        ? { id: fieldId, label, value: valueText }
        : null;
    });
    const mediaUrl =
      raw.media_url === undefined ? undefined : parseHttpsUrl(raw.media_url);
    if (
      fields.length === 0 ||
      !fields.every(
        (field): field is NonNullable<typeof field> => field !== null,
      ) ||
      (raw.media_url !== undefined && !mediaUrl)
    ) {
      return null;
    }
    return {
      type: "preview",
      version: 1,
      id: blockId,
      subject,
      fields,
      ...(mediaUrl ? { media_url: mediaUrl } : {}),
    };
  }
  const tone = raw.tone;
  const body = displayText(raw.body, 1000);
  return body && TONES.has(tone as AriRenditionTone)
    ? {
        type: "callout",
        version: 1,
        id: blockId,
        tone: tone as AriRenditionTone,
        body,
        ...(optionalDisplayText(raw.title, 120)
          ? { title: optionalDisplayText(raw.title, 120) }
          : {}),
      }
    : null;
}

function parseAriRenditionV2(value: unknown): AriRenditionV2 | null {
  const raw = record(value);
  if (!raw || raw.schema_version !== 2) return null;
  const renditionId = id(raw.rendition_id);
  const kind = id(raw.kind);
  const title = displayText(raw.title, 180);
  const body = displayText(raw.body, 1500);
  if (
    !renditionId ||
    !kind ||
    !title ||
    !body ||
    !Array.isArray(raw.blocks) ||
    raw.blocks.length > 24
  ) {
    return null;
  }
  const parsedBlocks = raw.blocks.map(parseBlock);
  if (parsedBlocks.some((block) => block === null)) return null;
  const blocks = parsedBlocks.filter(
    (block): block is AriRenditionBlockV2 => block !== "unknown",
  );
  let actions: AriRenditionActionV1[] | undefined;
  if (raw.actions !== undefined) {
    if (!Array.isArray(raw.actions) || raw.actions.length > 3) return null;
    const parsedActions = raw.actions.map(parseAction);
    // Content stays visible when an action is unsupported; unsafe controls do not.
    if (
      parsedActions.every(
        (action): action is AriRenditionActionV1 => action !== null,
      )
    ) {
      actions = parsedActions;
    }
  }
  const tone = raw.tone;
  const visualState = raw.state;
  const graphic = raw.graphic;
  // #4599 — additive: a bad count label is ignored, the card still renders.
  const countLabel = optionalDisplayText(
    raw.count_label,
    ARI_RENDITION_COUNT_LABEL_MAX,
  );
  if (tone !== undefined && !TONES.has(tone as AriRenditionTone)) return null;
  if (
    visualState !== undefined &&
    !VISUAL_STATES.has(visualState as AriRenditionVisualState)
  ) {
    return null;
  }
  if (
    graphic !== undefined &&
    !GRAPHICS.has(graphic as AriRenditionGraphicVariant)
  ) {
    return null;
  }
  return {
    schema_version: 2,
    rendition_id: renditionId,
    kind,
    title,
    body,
    blocks,
    ...(optionalDisplayText(raw.eyebrow, 100)
      ? { eyebrow: optionalDisplayText(raw.eyebrow, 100) }
      : {}),
    ...(tone ? { tone: tone as AriRenditionTone } : {}),
    ...(visualState ? { state: visualState as AriRenditionVisualState } : {}),
    ...(optionalDisplayText(raw.transition_label, 160)
      ? { transition_label: optionalDisplayText(raw.transition_label, 160) }
      : {}),
    ...(graphic ? { graphic: graphic as AriRenditionGraphicVariant } : {}),
    ...(countLabel ? { count_label: countLabel } : {}),
    ...(actions ? { actions } : {}),
  };
}

/** Parse a server rendition. Unknown future versions fall back to message text. */
export function parseAriRendition(value: unknown): AriRendition | null {
  const raw = record(value);
  if (raw?.schema_version === 2) return parseAriRenditionV2(value);
  if (raw?.schema_version === 1) return parseAriRenditionV1(value);
  return null;
}

export function ariRenditionCopyText(
  rendition: AriRendition,
): string | undefined {
  if (rendition.schema_version === 1) return rendition.code;
  return rendition.blocks.find((block) => block.type === "code")?.code;
}

/**
 * #2830 P0 (D-4 interim) — a rendition the owner can still answer: it is not
 * already submitted/disabled and carries at least one action that sends an
 * answer or decides a proposal. Route/external/local actions only navigate.
 */
export function isAnswerableAriRendition(rendition: AriRendition): boolean {
  if (rendition.state === "submitted" || rendition.state === "disabled") {
    return false;
  }
  return (rendition.actions ?? []).some(
    (action) =>
      action.behavior.type === "reply" ||
      action.behavior.type === "submit" ||
      action.behavior.type === "confirm" ||
      action.behavior.type === "cancel",
  );
}

/**
 * #2830 P0 (D-4 interim) — only the NEWEST answerable rendition in a thread
 * accepts submissions; every earlier one is answered or replaced. `entries`
 * are in thread order (oldest first). Returns the live entry's key, or null.
 * [TRANSITIONAL] client-side lock — exit: P3 server `current_artefact_id` +
 * `QUESTION_STALE` make the server the authority on which card is live.
 */
export function newestAnswerableRenditionKey<K>(
  entries: Iterable<readonly [K, AriRendition]>,
): K | null {
  let live: K | null = null;
  for (const [key, rendition] of entries) {
    if (isAnswerableAriRendition(rendition)) live = key;
  }
  return live;
}

/** #2830 — the only taps a superseded card still honours. */
export function isSupersededRenditionTapAllowed(
  action: AriRenditionActionV1,
): boolean {
  // #4599: opening an event from an events-list row is read-only navigation,
  // so it still works on an answered card. Only a row tap builds an `open-…`
  // id; a server receipt's "Open" (#4599 one card) is never answerable, so it
  // is never superseded in the first place.
  if (
    action.behavior.type === "route" &&
    action.id.startsWith("open-") &&
    EVENT_ROW_ROUTE.test(action.behavior.route)
  ) {
    return true;
  }
  return (
    action.behavior.type === "local" &&
    (action.behavior.command === "dismiss" ||
      action.behavior.command === "copy")
  );
}

const EVENT_ROW_ROUTE =
  /^(?:\/(?:event|trip)\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\/edit)?|\/\(tabs\)\/hub\/events)$/i;

/** #2830 P4 — the labels of the options the owner chose on a card. */
export function ariRenditionSelectedLabels(
  rendition: AriRendition,
  selectedOptionIds: readonly string[],
): string[] {
  const options =
    rendition.schema_version === 1
      ? [...(rendition.chips ?? []), ...(rendition.choices ?? [])]
      : rendition.blocks
          .filter((block) => block.type === "choices")
          .flatMap((block) => block.options);
  return options
    .filter((option) => selectedOptionIds.includes(option.id))
    .map((option) => option.label);
}

export function buildAriRenditionSubmission(input: {
  rendition: AriRendition;
  action: AriRenditionActionV1;
  selectedOptionIds: string[];
  fieldValue: string;
  /** Phone fields: the country on the chip, when one is chosen. */
  fieldCountryIso?: string | null;
}): string {
  const options =
    input.rendition.schema_version === 1
      ? [...(input.rendition.chips ?? []), ...(input.rendition.choices ?? [])]
      : input.rendition.blocks
          .filter((block) => block.type === "choices")
          .flatMap((block) => block.options);
  const choiceLabels = options
    .filter((option) => input.selectedOptionIds.includes(option.id))
    .map((option) => option.label);
  return [
    input.action.behavior.type === "submit"
      ? input.action.behavior.message
      : "Continue",
    choiceLabels.length > 0 ? `Choices: ${choiceLabels.join(", ")}` : null,
    typeof input.fieldCountryIso === "string" &&
    /^[A-Z]{2}$/.test(input.fieldCountryIso)
      ? `Country: ${input.fieldCountryIso}`
      : null,
    input.fieldValue.trim() ? `Response: ${input.fieldValue.trim()}` : null,
  ]
    .filter((part): part is string => !!part)
    .join("\n");
}
