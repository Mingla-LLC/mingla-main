import { escapeHtml } from "../_shared/email/escape.ts";
import { sanitizeAdminRichText } from "../_shared/email/genericBody.ts";
import type { EmailContentBlock } from "../_shared/email/types.ts";

export const PERSONALIZATION_TOKENS = [
  "first_name",
  "display_name",
  "username",
  "country",
  "language",
  "joined_date",
] as const;

export type PersonalizationToken = typeof PERSONALIZATION_TOKENS[number];

export interface RecipientProfile {
  id?: string | null;
  email?: string | null;
  first_name?: string | null;
  display_name?: string | null;
  username?: string | null;
  country?: string | null;
  preferred_language?: string | null;
  created_at?: string | null;
  segment?: string | null;
  /** #4226: People app status, staff/test flag and marketing consent. */
  app_status?: string | null;
  is_internal?: boolean | null;
  marketing_consent?: string | null;
}

export interface SnapshotOptions {
  /** Leave staff and test people out (every bulk send). */
  excludeInternal?: boolean;
  /** True when this recipient may only be sent marketing with consent 'yes'. */
  requireConsent?: (profile: RecipientProfile) => boolean;
}

export function normalizedValidEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.toLowerCase().trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/**
 * #3720 — create one deterministic recipient snapshot from the complete
 * paginated audience. Invalid addresses, global suppressions, and duplicate
 * normalized addresses remain visible in review counts without entering the
 * provider delivery queue.
 */
export function snapshotAudience(
  profiles: RecipientProfile[],
  suppressed: Set<string>,
  options: SnapshotOptions = {},
) {
  const seen = new Set<string>();
  let noContact = 0;
  let duplicate = 0;
  let skippedOptOut = 0;
  let noConsent = 0;
  let internalExcluded = 0;
  // #4226: who will receive, by People app status (the Everyone breakdown).
  const byGroup: Record<string, number> = {};
  const deliveries: Array<{
    profile_id: string | null;
    recipient_email: string;
    personalization: RecipientProfile;
    status: "pending" | "skipped_opt_out";
  }> = [];
  for (const profile of profiles) {
    // #4226: staff and test never join a bulk send; counted, not queued.
    if (options.excludeInternal && profile.is_internal === true) {
      internalExcluded += 1;
      continue;
    }
    const email = normalizedValidEmail(profile.email);
    if (!email) {
      noContact += 1;
      continue;
    }
    if (seen.has(email)) {
      duplicate += 1;
      continue;
    }
    seen.add(email);
    const isSuppressed = suppressed.has(email) ||
      profile.marketing_consent === "unsubscribed";
    // #4226: a ticket buyer reached for marketing needs a recorded 'yes'.
    if (
      !isSuppressed && options.requireConsent?.(profile) &&
      profile.marketing_consent !== "yes"
    ) {
      noConsent += 1;
      continue;
    }
    if (isSuppressed) skippedOptOut += 1;
    else {
      const group = profile.app_status || "unknown";
      byGroup[group] = (byGroup[group] ?? 0) + 1;
    }
    deliveries.push({
      profile_id: profile.id ?? null,
      recipient_email: email,
      personalization: profile,
      status: isSuppressed ? "skipped_opt_out" : "pending",
    });
  }
  return {
    deliveries,
    matched: profiles.length,
    willReceive: deliveries.length - skippedOptOut,
    skippedOptOut,
    noContact,
    duplicate,
    noConsent,
    internalExcluded,
    byGroup,
  };
}

export interface AudienceDefinition {
  /**
   * #4452 A1.5: "leads" (a Leads list selection) and "lead_reply" (one lead).
   * #4226 Phase 2: "people" — the People page's filter (admin_people_filter),
   * so Email's matched count equals the People count for the same filter.
   */
  mode: "everyone" | "segment" | "person" | "leads" | "lead_reply" | "people" | "audience";
  /** #4226 Phase 2: the shared People filter (mode "people"). */
  people?: FilterObject;
  /**
   * #4959: a saved audience or play (kind "saved") or a list (kind "list") at the revision the composer counted,
   * plus up to 5 filters added in the composer. The server expands it (never trusted from the client).
   */
  base?: AudienceBase;
  rules?: FilterObject[];
  /** #4959: set by the server only, after expandAudience; normalizeAudience never reads it from a request. */
  expanded?: ExpandedAudience;
  profileId?: string;
  /** #4452: the Leads list selection (admin_lead_selection_create). */
  selectionId?: string;
  /** #4452: the lead a one-to-one reply goes to. */
  leadId?: string;
  /** #4226: a person with no account is addressed by email. */
  email?: string;
  filters?: {
    userType?: "all" | "host" | "explorer" | "ticket_buyers" | "host_contacts";
    appStatus?:
      | "all"
      | "explorer"
      | "host"
      | "both"
      | "incomplete"
      | "ticket_buyer_no_app"
      | "host_contact_no_app";
    /** #4226: narrow to ticket buyers or host contacts. */
    source?: "all" | "ticket_buyer" | "host_contact";
    city?: string;
    boughtTickets?: "all" | "yes" | "no";
    brandId?: string;
    country?: string;
    onboarding?: "all" | "completed" | "incomplete";
    accountStatus?: "all" | "active" | "inactive";
    emailStatus?: "all" | "verified" | "unverified";
    language?: string;
    beta?: "all" | "beta" | "non_beta";
    joinedFrom?: string;
    joinedTo?: string;
  };
}

export function fallbackPersonalization(
  profile: RecipientProfile,
): Record<PersonalizationToken, string> {
  const rawFirstName = profile.first_name?.trim() ?? "";
  const rawDisplayName = profile.display_name?.trim() ?? "";
  const rawUsername = (profile.username?.trim() ?? "").replace(/^@+/, "");
  const firstName = rawFirstName || rawDisplayName.split(/\s+/)[0] ||
    rawUsername || "there";
  const displayName = rawDisplayName || rawFirstName ||
    (rawUsername ? `@${rawUsername}` : "") || "Mingla member";
  const username = rawUsername
    ? `@${rawUsername}`
    : rawDisplayName || rawFirstName || "Mingla member";
  const countryCode = profile.country?.trim().toUpperCase() ?? "";
  const languageCode = profile.preferred_language?.trim().toLowerCase() ?? "";
  let country = "your area";
  let language = "English";
  try {
    if (countryCode) {
      country = new Intl.DisplayNames(["en"], { type: "region" }).of(
        countryCode,
      ) || country;
    }
    if (languageCode) {
      language = new Intl.DisplayNames(["en"], { type: "language" }).of(
        languageCode,
      ) || language;
    }
  } catch {
    country = countryCode || country;
    language = languageCode || language;
  }
  return {
    first_name: firstName,
    display_name: displayName,
    username,
    country,
    language,
    joined_date: profile.created_at
      ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      })
        .format(new Date(profile.created_at))
      : "recently",
  };
}

export function personalizeText(
  value: string,
  profile: RecipientProfile,
): string {
  const values = fallbackPersonalization(profile);
  return value.replace(
    /\{(first_name|display_name|username|country|language|joined_date|name)\}/g,
    (_match, key) => {
      if (key === "name") return values.first_name;
      return values[key as PersonalizationToken];
    },
  );
}

export function personalizeDocument(
  document: EmailContentBlock[],
  profile: RecipientProfile,
): EmailContentBlock[] {
  const values = fallbackPersonalization(profile);
  const replaceHtmlTokens = (value: string) =>
    value.replace(
      /\{(first_name|display_name|username|country|language|joined_date|name)\}/g,
      (_match, key) =>
        escapeHtml(
          key === "name"
            ? values.first_name
            : values[key as PersonalizationToken],
        ),
    );

  return document.map((block) => {
    if (block.type === "rich_text") {
      return { ...block, html: replaceHtmlTokens(block.html) };
    }
    if (block.type === "image") {
      return { ...block, alt: personalizeText(block.alt, profile) };
    }
    return block;
  });
}

export function validateDocument(input: unknown): EmailContentBlock[] {
  if (
    input && typeof input === "object" && !Array.isArray(input) &&
    (input as Record<string, unknown>).version === 1
  ) {
    input = (input as Record<string, unknown>).blocks;
  }
  if (!Array.isArray(input) || input.length === 0 || input.length > 100) {
    throw new Error("email_document_invalid");
  }
  if (
    input.filter((candidate) =>
      candidate && typeof candidate === "object" &&
      (candidate as Record<string, unknown>).type === "blog_post"
    ).length > 3
  ) {
    throw new Error("email_block_blog_post_limit");
  }
  return input.map((candidate, index) => {
    if (!candidate || typeof candidate !== "object") {
      throw new Error(`email_block_invalid:${index}`);
    }
    const block = candidate as Record<string, unknown>;
    const id = typeof block.id === "string" ? block.id.slice(0, 80) : undefined;
    if (block.type === "divider") return { id, type: "divider" };
    if (block.type === "rich_text") {
      if (typeof block.html !== "string" || block.html.length > 100_000) {
        throw new Error(`email_rich_text_invalid:${index}`);
      }
      return {
        id,
        type: "rich_text",
        html: sanitizeAdminRichText(block.html),
      };
    }
    if (block.type === "image") {
      if (
        typeof block.url !== "string" || typeof block.alt !== "string" ||
        !block.alt.trim()
      ) {
        throw new Error(`email_image_invalid:${index}`);
      }
      let url: URL;
      try {
        url = new URL(block.url);
      } catch {
        throw new Error(`email_image_url_invalid:${index}`);
      }
      if (url.protocol !== "https:") {
        throw new Error(`email_image_url_invalid:${index}`);
      }
      let link: string | null = null;
      if (typeof block.link === "string" && block.link.trim()) {
        let parsedLink: URL;
        try {
          parsedLink = new URL(block.link);
        } catch {
          throw new Error(`email_image_link_invalid:${index}`);
        }
        if (parsedLink.protocol !== "https:") {
          throw new Error(`email_image_link_invalid:${index}`);
        }
        link = parsedLink.toString();
      }
      return {
        id,
        type: "image",
        url: url.toString(),
        alt: block.alt.trim().slice(0, 500),
        link,
      };
    }
    if (block.type === "blog_post") {
      const postId = typeof block.postId === "string"
        ? block.postId.trim()
        : "";
      const style = block.style;
      const buttonText = typeof block.buttonText === "string"
        ? block.buttonText.trim()
        : "";
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
          .test(postId)
      ) {
        throw new Error(`email_block_blog_post_id_invalid:${index}`);
      }
      if (!new Set(["card", "row", "link"]).has(String(style))) {
        throw new Error(`email_block_blog_post_style_invalid:${index}`);
      }
      if (
        !buttonText || buttonText.length > 40 || /[{}\r\n]/.test(buttonText)
      ) {
        throw new Error(`email_block_blog_post_button_invalid:${index}`);
      }
      const snapshot = block.snapshot && typeof block.snapshot === "object"
        ? block.snapshot as Extract<
          EmailContentBlock,
          { type: "blog_post" }
        >["snapshot"]
        : undefined;
      return {
        id,
        type: "blog_post",
        postId,
        style: style as "card" | "row" | "link",
        buttonText,
        snapshot,
      };
    }
    throw new Error(`email_block_type_unsupported:${String(block.type)}`);
  });
}

export function versionedDocument(document: EmailContentBlock[]) {
  return { version: 1 as const, blocks: document };
}

export function assertSupportedPersonalization(
  subject: string,
  document: EmailContentBlock[],
) {
  const allowed = new Set<string>([...PERSONALIZATION_TOKENS, "name"]);
  const values = [
    subject,
    ...document.flatMap((block) =>
      block.type === "rich_text"
        ? [block.html]
        : block.type === "image"
        ? [block.alt]
        : []
    ),
  ];
  for (const value of values) {
    for (const match of value.matchAll(/\{([^{}]+)\}/g)) {
      if (!allowed.has(match[1])) {
        throw new Error(`personalization_token_unsupported:${match[1]}`);
      }
    }
  }
}

export function legacyBodyDocument(body: string): EmailContentBlock[] {
  const paragraphs = body.split(/\n{2,}/).map((paragraph) => paragraph.trim())
    .filter(Boolean);
  return [{
    type: "rich_text",
    html: paragraphs.map((paragraph) =>
      `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`
    ).join(""),
  }];
}

export function documentPlainText(document: EmailContentBlock[]): string {
  return document.map((block) => {
    if (block.type === "divider") return "────────";
    if (block.type === "image") return block.alt;
    if (block.type === "blog_post") return block.snapshot?.title || "Blog post";
    if (block.type === "blog_post_resolved") return block.title;
    return block.html
      .replace(/<br\s*\/?\s*>/gi, "\n")
      .replace(/<\/p>|<\/h2>|<\/h3>|<\/li>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .trim();
  }).filter(Boolean).join("\n\n");
}

/**
 * #4226 Phase 2 / #4847 — the People filter keys (one schema: admin_people_filter_check
 * in migration 20290312104847 and mingla-admin/src/lib/peopleFilter.js). The
 * database validates every value again; this rejects anything else early.
 */
export const PEOPLE_FILTER_KEYS = [
  "track",
  "who",
  "via",
  "upload",
  "card",
  "explorer_stage",
  "host_next_step",
  "stopped_step",
  "source",
  "activity_status",
  "country",
  "city",
  "payout_country",
  "bank_connected",
  "joined_window",
  "joined_from",
  "joined_to",
  "brand_id",
  "emails_ok",
  "search",
] as const;

/**
 * #4847 — the keys that may hold several values (admin_people_filter_check's v_multi). People saves them as an array
 * of strings; the database reads a string or an array. Every other key holds one value.
 */
export const PEOPLE_MULTI_KEYS = [
  "who",
  "explorer_stage",
  "host_next_step",
  "stopped_step",
  "source",
  "activity_status",
  "country",
  "city",
  "via",
  "upload",
  "card",
  "emails_ok",
] as const;

/** One filter value: a string, or (a multi-value key) a list of strings. */
export type FilterValue = string | string[];
export type FilterObject = Record<string, FilterValue>;

/**
 * One cleaned value, the shape admin_people_filter_check accepts: a string (trimmed; blank or "all" = no filter), or
 * for a multi-value key an array of strings (trimmed, no blanks or "all", no repeats, at most 60). Undefined = drop.
 */
function cleanFilterValue(key: string, value: unknown): FilterValue | undefined {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    if (!(PEOPLE_MULTI_KEYS as readonly string[]).includes(key) || value.length > 60) {
      throw new Error(`audience_filter_invalid:${key}`);
    }
    const out: string[] = [];
    for (const item of value) {
      if (item === null || item === undefined) continue;
      if (typeof item !== "string" && typeof item !== "number") throw new Error(`audience_filter_invalid:${key}`);
      const text = String(item).trim();
      if (!text || text === "all") continue;
      if (text.length > 200) throw new Error(`audience_filter_invalid:${key}`);
      if (!out.includes(text)) out.push(text);
    }
    return out.length ? out : undefined;
  }
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error(`audience_filter_invalid:${key}`);
  }
  const text = String(value).trim();
  if (!text || text === "all") return undefined;
  if (text.length > 200) throw new Error(`audience_filter_invalid:${key}`);
  return text;
}

export function normalizePeopleFilter(input: unknown): FilterObject {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new Error("audience_filter_invalid:people");
  }
  const out: FilterObject = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!(PEOPLE_FILTER_KEYS as readonly string[]).includes(key)) {
      throw new Error(`audience_filter_invalid:${key}`);
    }
    const clean = cleanFilterValue(key, value);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

// ─── #4959: saved audiences, plays and lists ───────────────────────────────

export interface AudienceBase {
  kind: "saved" | "list";
  id: string;
  revision: number;
}

/** What admin_audience_resolve reads: list revisions, every rule (stored + added), the goal. */
export interface ExpandedAudience {
  lists: Array<{ id: string; revision: number }>;
  exclude_lists: Array<{ id: string; revision: number }>;
  rules: FilterObject[];
  goal: FilterObject | null;
}

/**
 * #4959 — the five audience-only filter keys (admin_audience_filter_check in migration 20290302004959). They exist
 * in audiences only, never on the People page.
 */
export const AUDIENCE_ONLY_KEYS = [
  "signed_up",
  "stopped_at",
  "upcoming_ticket",
  "language",
  "beta",
] as const;

export const AUDIENCE_FILTER_KEYS = [...PEOPLE_FILTER_KEYS, ...AUDIENCE_ONLY_KEYS] as const;

/** Up to 5 filters a composer adds on top of an audience. */
export const MAX_AUDIENCE_RULES = 5;

const ANY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One audience filter: the People keys plus the five audience keys; the database checks every value again. A
 * multi-value People key keeps its array exactly as People saved it (#4847), so a view saved from People counts and
 * sends the same here.
 */
export function normalizeAudienceFilter(input: unknown): FilterObject {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("audience_filter_invalid:rule");
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > AUDIENCE_FILTER_KEYS.length) throw new Error("audience_filter_invalid:rule");
  const out: FilterObject = {};
  for (const [key, value] of entries) {
    if (!(AUDIENCE_FILTER_KEYS as readonly string[]).includes(key)) {
      throw new Error(`audience_filter_invalid:${key}`);
    }
    const clean = cleanFilterValue(key, value);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

function normalizeAudienceBase(input: unknown): AudienceBase {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("audience_base_invalid");
  const raw = input as Record<string, unknown>;
  const kind = raw.kind === "saved" || raw.kind === "list" ? raw.kind : null;
  const id = typeof raw.id === "string" ? raw.id.trim().toLowerCase() : "";
  const revision = typeof raw.revision === "number" ? raw.revision : Number.NaN;
  if (!kind || !ANY_UUID.test(id)) throw new Error("audience_base_invalid");
  if (!Number.isInteger(revision) || revision < 1 || revision > 1e9) throw new Error("audience_revision_invalid");
  return { kind, id, revision };
}

export function normalizeAudience(input: unknown): AudienceDefinition {
  if (!input || typeof input !== "object") {
    throw new Error("audience_mode_invalid");
  }
  const raw = input as Record<string, unknown>;
  if (raw.mode === "person") {
    const profileId = typeof raw.profileId === "string"
      ? raw.profileId.trim()
      : "";
    // #4226: a ticket buyer with no account has no profile; address by email.
    if (!profileId && typeof raw.email === "string") {
      const email = normalizedValidEmail(raw.email);
      if (!email) throw new Error("recipient_email_invalid");
      return { mode: "person", email };
    }
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(profileId)
    ) {
      throw new Error("recipient_profile_invalid");
    }
    return { mode: "person", profileId };
  }
  if (raw.mode === "everyone") return { mode: "everyone", filters: {} };
  // #4452 A1.5: leads are reached only from the Leads list, by a selection the
  // server stored for this actor, or as a one-to-one reply to one lead.
  if (raw.mode === "leads" || raw.mode === "lead_reply") {
    const key = raw.mode === "leads" ? "selectionId" : "leadId";
    const id = typeof raw[key] === "string" ? String(raw[key]).trim() : "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      throw new Error(raw.mode === "leads" ? "lead_selection_invalid" : "lead_id_invalid");
    }
    return raw.mode === "leads" ? { mode: "leads", selectionId: id.toLowerCase() } : { mode: "lead_reply", leadId: id.toLowerCase() };
  }
  if (raw.mode === "people") {
    return { mode: "people", people: normalizePeopleFilter(raw.people) };
  }
  // #4959: a saved audience, play or list, at the revision the composer counted, plus added filters.
  if (raw.mode === "audience") {
    const base = normalizeAudienceBase(raw.base);
    const rawRules = raw.rules === undefined || raw.rules === null ? [] : raw.rules;
    if (!Array.isArray(rawRules) || rawRules.length > MAX_AUDIENCE_RULES) {
      throw new Error("audience_filter_invalid:rules");
    }
    const rules = rawRules.map(normalizeAudienceFilter).filter((rule) => Object.keys(rule).length > 0);
    return { mode: "audience", base, rules };
  }
  if (raw.mode !== "segment") throw new Error("audience_mode_invalid");
  const source = raw.filters && typeof raw.filters === "object"
    ? raw.filters as Record<string, unknown>
    : {};
  const value = (key: string) =>
    typeof source[key] === "string" ? String(source[key]).trim() : "";
  const enumFilter = <T extends string>(
    key: string,
    allowed: readonly T[],
  ): T | "all" => {
    const rawValue = value(key);
    if (!rawValue || rawValue === "all") return "all";
    if (!allowed.includes(rawValue as T)) {
      throw new Error(`audience_filter_invalid:${key}`);
    }
    return rawValue as T;
  };
  const joinedFrom = value("joinedFrom");
  const joinedTo = value("joinedTo");
  for (
    const [key, dateValue] of [["joinedFrom", joinedFrom], [
      "joinedTo",
      joinedTo,
    ]]
  ) {
    if (dateValue && !/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) {
      throw new Error(`audience_filter_invalid:${key}`);
    }
  }
  if (joinedFrom && joinedTo && joinedFrom > joinedTo) {
    throw new Error("audience_filter_invalid:joined_range");
  }
  const brandId = value("brandId");
  if (
    brandId && brandId !== "all" &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      .test(brandId)
  ) {
    throw new Error("audience_filter_invalid:brandId");
  }
  return {
    mode: "segment",
    filters: {
      userType: enumFilter(
        "userType",
        ["host", "explorer", "ticket_buyers", "host_contacts"] as const,
      ),
      appStatus: enumFilter(
        "appStatus",
        [
          "explorer",
          "host",
          "both",
          "incomplete",
          "ticket_buyer_no_app",
          "host_contact_no_app",
        ] as const,
      ),
      source: enumFilter("source", ["ticket_buyer", "host_contact"] as const),
      city: value("city").slice(0, 120) || "all",
      boughtTickets: enumFilter("boughtTickets", ["yes", "no"] as const),
      brandId: brandId || "all",
      country: value("country") || "all",
      onboarding: enumFilter(
        "onboarding",
        ["completed", "incomplete"] as const,
      ),
      accountStatus: enumFilter(
        "accountStatus",
        ["active", "inactive"] as const,
      ),
      emailStatus: enumFilter(
        "emailStatus",
        ["verified", "unverified"] as const,
      ),
      language: value("language") || "all",
      beta: enumFilter("beta", ["beta", "non_beta"] as const),
      joinedFrom: joinedFrom || undefined,
      joinedTo: joinedTo || undefined,
    },
  };
}

// ─── #4419: the exact copy, the campaign's state, failures in plain codes ───

/**
 * #4419 — the one sample person. The composer preview, the exact copy saved
 * when a campaign starts, the Rebuilt view and a test send's fallback all
 * render for her, so they cannot drift. Never a real person.
 */
export const SAMPLE_RECIPIENT: Readonly<RecipientProfile> = Object.freeze({
  email: "member@example.com",
  first_name: "Maya",
  display_name: "Maya Okafor",
  username: "mayaexplores",
  // orch-strict-grep-allow stripe-country-out-of-scope — recipient preview country, unrelated to Stripe account availability
  country: "NG",
  preferred_language: "en",
  created_at: "2026-01-15T12:00:00.000Z",
});

export type CampaignState =
  | "scheduled"
  | "sending"
  | "sent"
  | "partial"
  | "failed"
  | "cancelled"
  | "unknown";

export interface CampaignStateRow {
  status?: string | null;
  started_at?: string | null;
}

/**
 * #4419 — what Admin calls a campaign row. A campaign between batches is
 * `queued` again with `started_at` set, so it is still Sending; `queued`
 * before its first batch is Sending too, labelled Starting. pending / draft
 * are never guessed: Unknown. issue_4419_admin_email_list says the same in SQL.
 */
export function campaignState(
  row: CampaignStateRow,
): { state: CampaignState; label: string } {
  const status = row.status ?? "";
  switch (status) {
    case "scheduled":
      return { state: "scheduled", label: "Scheduled" };
    case "sending":
      return { state: "sending", label: "Sending" };
    case "queued":
      return row.started_at
        ? { state: "sending", label: "Sending" }
        : { state: "sending", label: "Starting" };
    case "completed":
    case "sent":
      return { state: "sent", label: "Sent" };
    case "partial":
      return { state: "partial", label: "Partially sent" };
    case "failed":
      return { state: "failed", label: "Failed" };
    case "cancelled":
      return { state: "cancelled", label: "Cancelled" };
    default:
      return { state: "unknown", label: "Unknown" };
  }
}

export type DeliveryFailureCode =
  | "rate_limited"
  | "provider_key"
  | "invalid_address"
  | "provider_down"
  | "other";

/** #4419 — one delivery's provider error as a code (SQL twin: issue_4419_admin_email_delivery_summary). */
export function deliveryFailureCode(message: string | null | undefined): DeliveryFailureCode {
  const text = String(message ?? "");
  if (/^Resend 429/.test(text)) return "rate_limited";
  if (/^Resend 40[13]/.test(text)) return "provider_key";
  if (/^Resend 422/.test(text)) return "invalid_address";
  if (
    /^Resend 5\d\d/.test(text) ||
    /(timed out|timeout|fetch failed|network|connection (reset|refused|closed))/i.test(text)
  ) return "provider_down";
  return "other";
}

/** #4419 — a campaign-level last_error as a code, or null when there is none. */
export function campaignFailureCode(lastError: string | null | undefined): string | null {
  const text = String(lastError ?? "").trim();
  if (!text) return null;
  for (
    const code of [
      "blog_post_not_published",
      "email_snapshot_failed",
      "campaign_recipient_snapshot_failed",
    ]
  ) {
    if (text.startsWith(code)) return code;
  }
  return "other";
}

/** #4419 — a one-person send's address for a teammate who is not an admin: maya.o@… */
export function maskEmail(email: string | null | undefined): string | null {
  const value = typeof email === "string" ? email.trim() : "";
  const at = value.indexOf("@");
  if (at < 1) return null;
  return `${value.slice(0, Math.min(6, at))}@…`;
}

/** #4419 — a search term as an ILIKE pattern with %, _ and \ taken literally. */
export function subjectSearchPattern(term: unknown): string | null {
  const text = typeof term === "string" ? term.trim().slice(0, 100) : "";
  if (!text) return null;
  return `%${text.replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * #4419 — the Rebuilt view of an email sent before Admin kept a copy: a blog
 * block that stored its display snapshot at create time is drawn from that
 * snapshot (closest to what went out). For Admin's eyes only; never mailed
 * (I-4137-EMAIL-BLOG-RESOLVED-SERVER-SIDE is about mail).
 */
export function rebuildFromStoredSnapshots(
  document: EmailContentBlock[],
): { document: EmailContentBlock[]; fromSnapshot: number; withoutSnapshot: number } {
  let fromSnapshot = 0;
  let withoutSnapshot = 0;
  const rebuilt = document.map((block): EmailContentBlock => {
    if (block.type !== "blog_post") return block;
    const snap = block.snapshot;
    if (!snap || !snap.slug || !snap.title) {
      withoutSnapshot += 1;
      return block;
    }
    fromSnapshot += 1;
    return {
      id: block.id,
      type: "blog_post_resolved",
      postId: block.postId,
      style: block.style,
      buttonText: block.buttonText,
      url: `https://usemingla.com/blog/${snap.slug}`,
      title: snap.title,
      summary: snap.summary ?? "",
      categoryLabel: snap.categoryLabel || "Mingla",
      readMinutes: Number(snap.readMinutes || 1),
      coverUrl: snap.coverUrl ?? null,
      coverAlt: snap.coverAlt ?? "",
      versionId: snap.versionId ?? "",
    };
  });
  return { document: rebuilt, fromSnapshot, withoutSnapshot };
}

const STORED_BLOCK_TYPES = new Set([
  "rich_text",
  "image",
  "divider",
  "blog_post",
  "blog_post_resolved",
]);

/**
 * #4419 — read back admin_email_log.rendered_document: the blog-resolved
 * document this server rendered and froze at send start. It is our own
 * output (validated before it was resolved), so it is only shape-checked;
 * anything else is refused rather than guessed.
 */
export function storedRenderedDocument(input: unknown): EmailContentBlock[] {
  const blocks = input && typeof input === "object" && !Array.isArray(input) &&
      (input as Record<string, unknown>).version === 1
    ? (input as Record<string, unknown>).blocks
    : input;
  if (!Array.isArray(blocks) || blocks.length === 0 || blocks.length > 100) {
    throw new Error("email_snapshot_document_invalid");
  }
  for (const block of blocks) {
    if (
      !block || typeof block !== "object" ||
      !STORED_BLOCK_TYPES.has(String((block as Record<string, unknown>).type))
    ) {
      throw new Error("email_snapshot_document_invalid");
    }
  }
  return blocks as EmailContentBlock[];
}
