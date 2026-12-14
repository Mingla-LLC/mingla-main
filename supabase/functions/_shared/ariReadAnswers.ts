/**
 * Issue #4599 (P2) — every read tool has a one-sentence answer of its own.
 *
 * Production: when a read's model follow-up failed or came back empty, the
 * floor was "I checked X. The current details are in the card below." That
 * points at the card instead of answering. Each read tool now has a formatter
 * here that states what the read returned in one plain sentence; the card can
 * carry the rows, but the words always answer.
 *
 * Coverage is checked by a registry test: every read tool in agentTools.ts
 * (and every read action of a multi-action tool) has an entry below.
 */

export interface AriReadAnswerContext {
  brandName: string | null;
}

export interface AriReadAnswerFormatter {
  /** What was read, in the host's words ("the website", "your payouts"). */
  subject: string;
  /** The plural noun for the read's rows ("pages", "discount codes"). */
  noun: string;
  /** The result key holding the rows, when it is not a common one. */
  key?: string;
  /** A specific sentence from the result, or null to use the generic one. */
  sentence?: (
    result: Record<string, unknown>,
    ctx: AriReadAnswerContext,
  ) => string | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function plural(count: number, noun: string): string {
  if (count !== 1) return `${count} ${noun}`;
  const singular = noun.endsWith("ies")
    ? `${noun.slice(0, -3)}y`
    : noun.endsWith("ses")
    ? noun.slice(0, -2)
    : noun.endsWith("s")
    ? noun.slice(0, -1)
    : noun;
  return `1 ${singular}`;
}

function forBrand(ctx: AriReadAnswerContext): string {
  const brand = ctx.brandName?.trim();
  return brand ? ` for ${brand}` : "";
}

function brandOr(ctx: AriReadAnswerContext, fallback: string): string {
  return ctx.brandName?.trim() || fallback;
}

const websiteSentence = (
  result: Record<string, unknown>,
  ctx: AriReadAnswerContext,
): string | null => {
  const brand = brandOr(ctx, "This brand");
  const state = typeof result.website_state === "string"
    ? result.website_state
    : null;
  const pages = Array.isArray(result.pages) ? result.pages.length : null;
  if (state === "not_available") {
    return typeof result.reply === "string" && result.reply.trim()
      ? result.reply.trim()
      : "Websites are opening brand by brand, and this brand doesn't have one yet.";
  }
  if (state === "not_set_up") {
    return `${brand} doesn't have a Mingla website yet.`;
  }
  const pageText = pages !== null ? `, with ${plural(pages, "pages")}` : "";
  if (state === "draft") {
    return `${brand}'s website is still being built and isn't live yet${pageText}.`;
  }
  if (state === "published" || state === "live") {
    return `${brand}'s website is live${pageText}.`;
  }
  return pages !== null
    ? `${brand}'s website has ${plural(pages, "pages")}.`
    : null;
};

const readinessSentence = (
  result: Record<string, unknown>,
  ctx: AriReadAnswerContext,
): string | null => {
  const root = record(result.readiness) ?? result;
  if (result.unavailable === true) {
    return `I couldn't read ${
      brandOr(ctx, "this brand")
    }'s setup checklist just now.`;
  }
  const counts = record(root.counts);
  if (!counts) return null;
  const blocking = num(counts.blocking) ?? 0;
  const canWait = num(counts.can_wait) ?? 0;
  const done = num(counts.done) ?? 0;
  const brand = brandOr(ctx, "This brand");
  if (blocking === 0) {
    return `${brand} has nothing left that blocks it, with ${
      plural(done, "items")
    } done and ${plural(canWait, "items")} that can wait.`;
  }
  return `${brand} has ${plural(blocking, "things")} to finish before it's ready, ${
    plural(canWait, "items")
  } that can wait, and ${plural(done, "items")} done.`;
};

const payoutSentence = (
  result: Record<string, unknown>,
  ctx: AriReadAnswerContext,
): string | null => {
  const brand = brandOr(ctx, "This brand");
  const canSell = result.can_sell ?? record(result.money)?.can_sell;
  const canPay = result.can_be_paid_out ??
    record(result.money)?.can_be_paid_out;
  if (canSell === true && canPay === true) {
    return `${brand} can take payments and be paid out.`;
  }
  if (canSell === true && canPay === false) {
    return `${brand} can take payments, but payouts aren't set up yet.`;
  }
  if (canSell === false) {
    return `${brand} can't take payments yet.`;
  }
  return null;
};

const guideSentence = (result: Record<string, unknown>): string | null => {
  const rows = Array.isArray(result.results)
    ? result.results
    : Array.isArray(result.entries)
    ? result.entries
    : null;
  if (!rows) return null;
  if (rows.length === 0) return "The Mingla guide has nothing on that.";
  const first = record(rows[0]);
  const title = typeof first?.title === "string" ? first.title.trim() : "";
  return title
    ? `The Mingla guide covers this under "${title}".`
    : `I found ${plural(rows.length, "guide entries")} on that.`;
};

/**
 * One formatter per read tool. Keyed by tool name; a null-prototype object so
 * a name such as "constructor" is never a formatter.
 */
export const ARI_READ_ANSWER_FORMATTERS: Readonly<
  Record<string, AriReadAnswerFormatter>
> = Object.freeze(Object.assign(Object.create(null), {
  build_host_onboarding_blueprint: {
    subject: "your setup plan",
    noun: "steps",
  },
  draft_gig_script: { subject: "the gig script", noun: "lines" },
  extract_listing_candidates: {
    subject: "that listing page",
    noun: "listings",
  },
  fetch_public_listing_page: { subject: "that listing page", noun: "items" },
  get_ad_budget_guidance: { subject: "the ad budget guidance", noun: "items" },
  get_ad_campaign_report: { subject: "the ad's results", noun: "results" },
  get_block_catalog: { subject: "the website blocks", noun: "blocks" },
  get_brand_analytics: { subject: "your brand's numbers", noun: "results" },
  get_brand_balances_reports: { subject: "your balances", noun: "reports" },
  get_brand_readiness: {
    subject: "the setup checklist",
    noun: "items",
    sentence: readinessSentence,
  },
  get_brand_site: {
    subject: "the website",
    noun: "pages",
    key: "pages",
    sentence: websiteSentence,
  },
  get_buyer_notice_status: {
    subject: "the guest notice",
    noun: "messages",
  },
  get_campaign_draft: { subject: "the campaign draft", noun: "messages" },
  get_campaign_report: { subject: "the campaign's results", noun: "results" },
  get_capability_inventory: { subject: "what Ari can do", noun: "tools" },
  get_event_order_reconciliation: {
    subject: "the event's sales",
    noun: "orders",
  },
  get_event_settings: { subject: "the event settings", noun: "tiers" },
  get_experience: { subject: "the experience", noun: "stops" },
  get_growth_tool_report: { subject: "the growth report", noun: "results" },
  get_listing_conversion: { subject: "the listing's visits", noun: "results" },
  get_listing_type_capabilities: {
    subject: "what each listing type can do",
    noun: "listing types",
  },
  get_market_rules: { subject: "the market rules", noun: "rules" },
  get_onboarding_plan: {
    subject: "your setup plan",
    noun: "steps",
    key: "steps",
  },
  get_operator_snapshot: { subject: "your workspace", noun: "offerings" },
  get_order_refund_preview: { subject: "the refund", noun: "items" },
  get_partner_status: { subject: "the partner status", noun: "partners" },
  get_payout_status: {
    subject: "your payouts",
    noun: "payouts",
    sentence: payoutSentence,
  },
  get_reservation_metrics: { subject: "your reservations", noun: "results" },
  get_site_design_brief: { subject: "the website design", noun: "items" },
  get_site_operation_status: {
    subject: "the website change",
    noun: "steps",
  },
  get_site_page: { subject: "the website page", noun: "sections" },
  get_site_plan: { subject: "the website plan", noun: "steps" },
  get_site_tokens: { subject: "the website's look", noun: "styles" },
  get_site_workspace: { subject: "the website", noun: "pages", key: "pages" },
  get_tax_status: { subject: "your tax setup", noun: "items" },
  get_trip_order_money: { subject: "the trip's money", noun: "orders" },
  get_venue_listing_status: { subject: "the venue listing", noun: "items" },
  inspect_public_social_profile: {
    subject: "that social profile",
    noun: "posts",
  },
  list_ad_audiences: { subject: "your ad audiences", noun: "audiences" },
  list_brand_audit_log: { subject: "the brand's history", noun: "changes" },
  list_brand_team: { subject: "the brand team", noun: "team members" },
  list_brands: { subject: "your brands", noun: "brands", key: "brands" },
  list_discounts: {
    subject: "the discount codes",
    noun: "discount codes",
    key: "discounts",
  },
  list_event_orders: { subject: "the event orders", noun: "orders" },
  list_events: { subject: "your events", noun: "events", key: "events" },
  list_guest_roster: { subject: "the guest list", noun: "guests" },
  list_memory_notes: {
    subject: "your saved Ari notes",
    noun: "saved Ari notes",
  },
  list_partner_brand_links: {
    subject: "your partner brands",
    noun: "partner brands",
  },
  list_partner_splits: { subject: "your partner splits", noun: "splits" },
  list_referral_offers: {
    subject: "your referral offers",
    noun: "referral offers",
  },
  list_site_designs: { subject: "the website designs", noun: "designs" },
  list_site_pages: { subject: "the website pages", noun: "pages" },
  list_site_versions: { subject: "the website versions", noun: "versions" },
  list_trip_installments: { subject: "the trip instalments", noun: "payments" },
  list_venue_claim_feedback: {
    subject: "the venue claim feedback",
    noun: "notes",
  },
  list_venue_listings: { subject: "your venue listings", noun: "listings" },
  manage_agent_job: { subject: "the setup job", noun: "steps" },
  open_handoff: { subject: "that screen", noun: "steps" },
  quote_stay: { subject: "the stay price", noun: "nights" },
  read_public_url: { subject: "that page", noun: "sections" },
  record_brand_context_finding: { subject: "that finding", noun: "notes" },
  request_tools: { subject: "the tools for this", noun: "tools" },
  run_site_design_checks: { subject: "the website checks", noun: "checks" },
  search_capabilities: { subject: "what Ari can do", noun: "matches" },
  search_mingla_guide: {
    subject: "the Mingla guide",
    noun: "guide entries",
    sentence: guideSentence,
  },
  search_public_web: { subject: "the web", noun: "sources", key: "sources" },
  start_brand_completeness_job: { subject: "the setup job", noun: "steps" },
  start_door_sale: { subject: "the door sale", noun: "tickets" },
  start_payments_onboarding: { subject: "payments setup", noun: "steps" },
  validate_site_draft: { subject: "the website draft", noun: "issues" },
  // Multi-action tools whose list/get actions are reads.
  manage_brand_discovery_currency: {
    subject: "the brand's currency",
    noun: "currencies",
  },
  manage_stay_inventory: { subject: "the stay's rooms", noun: "rooms" },
  manage_brand_people: { subject: "the brand's people", noun: "people" },
  manage_event_group_chat: { subject: "the event chat", noun: "messages" },
  manage_event_door_sale: { subject: "the door sales", noun: "sales" },
  manage_event_waitlist: { subject: "the waitlist", noun: "people" },
  manage_event_scanners: { subject: "the door scanners", noun: "scanners" },
  manage_marketing_audiences: { subject: "your audiences", noun: "audiences" },
  manage_marketing_templates: {
    subject: "your message templates",
    noun: "templates",
  },
  manage_ari_history: { subject: "your Ari history", noun: "conversations" },
  manage_business_notifications: {
    subject: "your notifications",
    noun: "notifications",
  },
  manage_support_inbox: { subject: "your support inbox", noun: "messages" },
  manage_venue_gallery: { subject: "the venue gallery", noun: "photos" },
}));

/** Rows the read returned, from its own key or a common one. */
export function ariReadRows(
  result: unknown,
  key?: string,
): unknown[] | null {
  if (Array.isArray(result)) return result;
  const root = record(result);
  if (!root) return null;
  const keys = [
    ...(key ? [key] : []),
    "rows",
    "items",
    "events",
    "brands",
    "orders",
    "discounts",
  ];
  for (const name of keys) {
    if (Array.isArray(root[name])) return root[name] as unknown[];
  }
  return null;
}

/** A plain word for a result key, or null when the key is not a plain word. */
function keyNoun(key: string): string | null {
  if (!/^[a-z]+(?:_[a-z]+)?$/.test(key)) return null;
  if (/(?:^|_)(?:id|ids|json|key|keys|url|urls|raw|meta)$/.test(key)) {
    return null;
  }
  return key.replace(/_/g, " ");
}

/** "3 pages and 2 versions" from the arrays a result carries, or null. */
function collectionFacts(root: Record<string, unknown>): string | null {
  const facts = Object.entries(root).flatMap(([key, value]) => {
    if (!Array.isArray(value)) return [];
    const noun = keyNoun(key);
    return noun ? [plural(value.length, noun)] : [];
  }).slice(0, 3);
  if (facts.length === 0) return null;
  if (facts.length === 1) return facts[0];
  return `${facts.slice(0, -1).join(", ")} and ${facts[facts.length - 1]}`;
}

/**
 * MINGLA-INVARIANT: I-ARI-READ-ANSWERS-IN-WORDS | issue #4599 | Every read tool's deterministic answer is one sentence stating what the read returned (a count, a state, or that it found none); it never only points at the card ("The details are in the card below.").
 */
export function ariReadAnswerSentence(
  toolName: string,
  result: unknown,
  ctx: AriReadAnswerContext,
): string {
  const formatter: AriReadAnswerFormatter = ARI_READ_ANSWER_FORMATTERS[
    toolName
  ] ?? { subject: "your workspace", noun: "records" };
  const root = record(result);
  if (root && formatter.sentence) {
    const specific = formatter.sentence(root, ctx);
    if (specific) return specific;
  }
  const rows = ariReadRows(result, formatter.key);
  if (rows) {
    if (rows.length === 0) {
      return toolName === "list_brands"
        ? `I couldn't find any ${formatter.noun}.`
        : `I couldn't find any ${formatter.noun}${forBrand(ctx)}.`;
    }
    return `I checked ${formatter.subject}${
      toolName === "list_brands" ? "" : forBrand(ctx)
    } and found ${plural(rows.length, formatter.noun)}.`;
  }
  if (result === null || result === undefined) {
    return `I checked ${formatter.subject}, but there was nothing saved to show.`;
  }
  const facts = root ? collectionFacts(root) : null;
  return facts
    ? `I checked ${formatter.subject}${forBrand(ctx)}: ${facts}.`
    : `I checked ${formatter.subject}${forBrand(ctx)}.`;
}
