// Issue #4599 — Ari's event-aware read cards.
//
// Production (Harmattan Club, 30 Nov 2026): "list my events" showed a
// decorative EVENT PLAN banner over a "Label: value" field dump, and the
// follow-up sales question showed the events list again because the card was
// built from the LAST read of the turn (a lookup), not the read that answered.
//
// This module is pure (no I/O). It decides which read of a turn answers it
// (`selectAnsweringRead`), and builds the two event cards: the events list
// (`eventListCard`, an additive `event_list` block with a plain `list`
// fallback for clients that do not advertise it) and the ticket-sales card
// (`eventSalesCard`, titled only from the event id the read covered).

/** Toolset negotiation and capability search: private reasoning, never a card. */
export const INTERNAL_REASONING_TOOLS: ReadonlySet<string> = new Set([
  "search_capabilities",
  "search_mingla_guide",
  "request_tools",
]);

/**
 * How strongly a read answers the host. 3: answers about one thing. 1: a
 * lookup that usually resolves identity first. 0: never a card. Any read not
 * listed ranks 2 (see `answerReadRank`).
 */
export const ARI_ANSWER_READ_RANK: Readonly<Record<string, 0 | 1 | 3>> = Object
  .freeze({
    get_event_order_reconciliation: 3,
    get_event_settings: 3,
    list_event_orders: 3,
    list_ticket_types: 3,
    get_brand_analytics: 3,
    get_listing_conversion: 3,
    get_reservation_metrics: 3,
    get_growth_tool_report: 3,
    get_brand_readiness: 3,
    get_brand_site: 3,
    list_events: 1,
    list_brands: 1,
    search_capabilities: 0,
    search_mingla_guide: 0,
    request_tools: 0,
  });

export function answerReadRank(tool: string): number {
  if (INTERNAL_REASONING_TOOLS.has(tool)) return 0;
  return ARI_ANSWER_READ_RANK[tool] ?? 2;
}

/** Reads whose dedicated card is used on every path, shapes on or off. */
export const EVENT_CARD_TOOLS: ReadonlySet<string> = new Set([
  "list_events",
  "get_event_order_reconciliation",
]);

export interface AriTurnRead {
  tool: string;
  result?: unknown;
  error?: unknown;
}

function failed(read: AriTurnRead): boolean {
  return Boolean(read.error);
}

/**
 * The one read of a turn whose card attaches, or null. `reads` is every read
 * of the turn in execution order (failed ones included).
 * 1. Rank-0 reads are ignored. 2. `top` is the highest rank attempted.
 * 3. A failed read at `top` means no card (a lookup card never stands in for
 * a failed answer read). 4. Otherwise the last successful read at `top`.
 */
export function selectAnsweringRead<T extends AriTurnRead>(
  reads: readonly T[],
): T | null {
  const ranked = reads.filter((read) => answerReadRank(read.tool) > 0);
  if (ranked.length === 0) return null;
  const top = Math.max(...ranked.map((read) => answerReadRank(read.tool)));
  const atTop = ranked.filter((read) => answerReadRank(read.tool) === top);
  if (atTop.some(failed)) return null;
  const succeeded = atTop.filter((read) =>
    !failed(read) && read.result !== undefined
  );
  if (succeeded.length === 0) return null;
  const last = succeeded[succeeded.length - 1];
  return last.tool === "list_brands" && succeeded.length > 1
    ? mergedBrandPages(succeeded, last)
    : last;
}

/**
 * #4599 card spec: a turn that read the host's brands page by page answers
 * from all of them, so its one card shows the pages it read (first to last),
 * not only the last page. Brands are kept once each, in page order.
 */
function mergedBrandPages<T extends AriTurnRead>(
  reads: readonly T[],
  last: T,
): T {
  const pages = reads
    .filter((read) => read.tool === "list_brands")
    .map((read) => {
      const result = read.result as
        | { brands?: unknown; total?: unknown; offset?: unknown }
        | null
        | undefined;
      return {
        offset: typeof result?.offset === "number" ? result.offset : 0,
        total: typeof result?.total === "number" ? result.total : null,
        brands: Array.isArray(result?.brands) ? result.brands : [],
      };
    })
    .sort((a, b) => a.offset - b.offset);
  const seen = new Set<string>();
  const brands: unknown[] = [];
  for (const page of pages) {
    for (const brand of page.brands) {
      const id = (brand as { id?: unknown } | null)?.id;
      const key = typeof id === "string" ? id : JSON.stringify(brand);
      if (seen.has(key)) continue;
      seen.add(key);
      brands.push(brand);
    }
  }
  const total = pages.find((page) => page.total !== null)?.total ?? null;
  const first = pages[0]?.offset ?? 0;
  return {
    ...last,
    result: {
      brands,
      ...(total !== null ? { total } : {}),
      has_more: total !== null ? total > first + brands.length : false,
      ...(first > 0 ? { offset: first } : {}),
    },
  };
}

/**
 * #4599: the turn's bounded second read failed after the first one succeeded.
 * True when the first read is still the answering read over both, so its
 * answer and card stand (a sales read followed by a failed guest-list read).
 * False when the failed read was the answer (a lookup followed by a failed
 * sales read, or two reads of the same rank): the turn reports the failure.
 */
export function firstReadStillAnswers(
  first: AriTurnRead,
  failedTool: string,
): boolean {
  return selectAnsweringRead([first, { tool: failedTool, error: true }]) ===
    first;
}

/** The reply when a read the answer needed failed. Read-only wording. */
export function failedAnswerReadText(failedTool: string): string {
  return failedTool === "get_event_settings"
    ? "I couldn't confirm the requested event settings, and nothing changed. Which event should I check next?"
    : "I couldn't finish checking that, so I can't answer it yet. Want me to try again?";
}

// ── shared formatting ───────────────────────────────────────────────────────

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

/** Minor units to a display amount, e.g. NGN 30000 → ₦300. */
export function formatCurrencyMinor(
  minor: number,
  currency: string,
  locale: string,
  display: "symbol" | "narrowSymbol" = "symbol",
): string | null {
  if (!Number.isFinite(minor) || !/^[A-Za-z]{3}$/.test(currency)) return null;
  try {
    return new Intl.NumberFormat(locale || "en", {
      style: "currency",
      currency: currency.toUpperCase(),
      currencyDisplay: display,
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(minor / 100);
  } catch {
    return `${currency.toUpperCase()} ${(minor / 100).toFixed(2)}`;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENT_STATUSES = new Set([
  "draft",
  "scheduled",
  "live",
  "ended",
  "cancelled",
]);

function zoneName(date: Date, timeZone: string): string | null {
  if (timeZone === "Africa/Lagos") return "WAT";
  try {
    const part = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "short",
    }).formatToParts(date).find((item) => item.type === "timeZoneName");
    // A raw IANA id never appears on the card.
    return part?.value && !part.value.includes("/") ? part.value : null;
  } catch {
    return null;
  }
}

function yearIn(date: Date, timeZone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" })
      .format(date);
  } catch {
    return null;
  }
}

/** `Sat 19 Dec, 9:00 PM WAT` in the event's own zone; year only when not now's. */
export function formatEventInstant(
  iso: string,
  timeZone: string,
  now: Date,
): string | null {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return null;
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }).formatToParts(date).map((part) => [part.type, part.value]),
    );
    const zone = zoneName(date, timeZone);
    if (!zone) return null;
    const year = parts.year !== yearIn(now, timeZone) ? ` ${parts.year}` : "";
    return `${parts.weekday} ${parts.day} ${parts.month}${year}, ${parts.hour}:${parts.minute} ${
      String(parts.dayPeriod).toUpperCase()
    } ${zone}`;
  } catch {
    return null;
  }
}

function clock12(value: string): string | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${match[2]} ${
    hour < 12 ? "AM" : "PM"
  }`;
}

function draftWhen(
  when: Record<string, unknown> | null,
  rowZone: string | null,
  now: Date,
): string | null {
  const date = typeof when?.date === "string" ? when.date : null;
  if (!date) return "No date yet";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const noon = new Date(`${date}T12:00:00.000Z`);
  if (!Number.isFinite(noon.getTime())) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).formatToParts(noon).map((part) => [part.type, part.value]),
  );
  const zone = typeof when?.timezone === "string" && when.timezone
    ? when.timezone
    : rowZone;
  const nowYear = yearIn(now, zone ?? "UTC");
  const day = `${parts.weekday} ${parts.day} ${parts.month}${
    parts.year !== nowYear ? ` ${parts.year}` : ""
  }`;
  const doors = typeof when?.doorsOpen === "string"
    ? clock12(when.doorsOpen)
    : null;
  if (!doors) return day;
  const doorsZone = zone ? zoneName(noon, zone) : null;
  return doorsZone ? `${day}, doors ${doors} ${doorsZone}` : day;
}

// ── 2a. the events list ─────────────────────────────────────────────────────

export type AriEventGroupId = "upcoming" | "drafts" | "past";

export interface AriEventListRow {
  id: string;
  ref: { kind: "event" | "trip"; id: string; status: string };
  title: string;
  when?: string;
  when_extra?: string;
  status_label: string;
  sold?: string;
  place?: string;
}

export interface AriEventListGroup {
  id: AriEventGroupId;
  label: string;
  rows: AriEventListRow[];
}

export interface AriEventListModel {
  /** Every renderable row the read returned, in group order. */
  groups: AriEventListGroup[];
  total: number;
  counts: { upcoming: number; drafts: number; past: number };
}

const GROUP_LABEL: Readonly<Record<AriEventGroupId, string>> = {
  upcoming: "Upcoming",
  drafts: "Drafts",
  past: "Past",
};
export const ARI_EVENT_LIST_MAX_ROWS = 20;
const FALLBACK_MAX_ITEMS = 12;

interface Occurrence {
  start: number;
  end: number;
  startIso: string;
}

function occurrences(value: unknown): Occurrence[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const item = record(entry);
    const startIso = typeof item?.start_at === "string" ? item.start_at : null;
    const start = startIso ? Date.parse(startIso) : NaN;
    const endRaw = typeof item?.end_at === "string"
      ? Date.parse(item.end_at)
      : NaN;
    if (!startIso || !Number.isFinite(start)) return [];
    return [{
      start,
      end: Number.isFinite(endRaw) ? endRaw : start,
      startIso,
    }];
  }).sort((a, b) => a.start - b.start);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function soldText(tickets: Record<string, unknown> | null): string | null {
  // Never `tickets.count`: on the legacy path it counts ticket TYPES.
  if (!tickets || tickets.tickets_sold_known !== true) return null;
  const sold = tickets.tickets_sold;
  if (typeof sold !== "number" || !Number.isInteger(sold) || sold < 0) {
    return null;
  }
  const verb = tickets.all_free === true ? "claimed" : "sold";
  const capacity = tickets.total_capacity;
  const number = (value: number) =>
    new Intl.NumberFormat("en-US").format(value);
  return typeof capacity === "number" && Number.isInteger(capacity) &&
      capacity > 0
    ? `${number(sold)} of ${number(capacity)} ${verb}`
    : `${number(sold)} ${verb}`;
}

function placeText(event: Record<string, unknown>): string | null {
  const city = typeof event.city === "string" && event.city.trim()
    ? event.city.trim()
    : null;
  const online = event.is_online === true;
  if (city && online) return `${city} + online`;
  if (online) return "Online";
  return city;
}

interface SortableRow {
  group: AriEventGroupId;
  sortKey: number | null;
  index: number;
  row: AriEventListRow;
}

/** The events-list model from a `list_events` result, or null when it has no rows. */
export function eventListModel(
  result: unknown,
  now: Date,
): AriEventListModel | null {
  const events = record(result)?.events;
  if (!Array.isArray(events)) return null;
  const nowMs = now.getTime();
  const sortable: SortableRow[] = [];
  events.forEach((entry, index) => {
    const event = record(entry);
    if (!event) return;
    const title = typeof event.title === "string" && event.title.trim()
      ? clip(event.title.trim(), 120)
      : null;
    const kind = event.event_type;
    const id = typeof event.id === "string" && UUID.test(event.id)
      ? event.id
      : null;
    const status = typeof event.status === "string" &&
        EVENT_STATUSES.has(event.status)
      ? event.status
      : null;
    if (!title || !id || !status || (kind !== "event" && kind !== "trip")) {
      return;
    }
    const zone = typeof event.timezone === "string" && event.timezone
      ? event.timezone
      : null;
    const hidden = event.visibility === "hidden";
    const row: AriEventListRow = {
      id,
      ref: { kind, id, status },
      title,
      status_label: "",
    };
    let group: AriEventGroupId;
    let sortKey: number | null = null;
    if (status === "draft") {
      group = "drafts";
      row.status_label = "Draft";
      const when = draftWhen(record(event.when), zone, now);
      if (when) row.when = clip(when, 80);
    } else {
      const dates = occurrences(event.when);
      const upcoming = status !== "cancelled" &&
        (status === "live" || dates.some((date) => date.end > nowMs));
      group = upcoming ? "upcoming" : "past";
      const anchor = upcoming
        ? dates.find((date) => date.end > nowMs) ?? dates[dates.length - 1]
        : dates[dates.length - 1];
      if (anchor) {
        sortKey = anchor.start;
        const when = zone
          ? formatEventInstant(anchor.startIso, zone, now)
          : null;
        if (when) row.when = clip(when, 80);
        if (upcoming) {
          const more = dates.filter((date) => date.start > anchor.start).length;
          if (more > 0) {
            row.when_extra = more === 1 ? "1 more date" : `${more} more dates`;
          }
        }
      }
      row.status_label = upcoming
        ? status === "live" ? "Live now" : "Scheduled"
        : status === "cancelled"
        ? "Cancelled"
        : "Ended";
      if (hidden) row.status_label += " · Hidden";
      // #4599: a guest-list event says so in the host's words (app shows the lock).
      else if (event.visibility === "private") row.status_label += " · Guest list only";
      const sold = soldText(record(event.tickets));
      if (sold) row.sold = clip(sold, 40);
    }
    const place = placeText(event);
    if (place) row.place = clip(place, 60);
    sortable.push({ group, sortKey, index, row });
  });
  if (sortable.length === 0) return null;
  const inGroup = (group: AriEventGroupId): AriEventListRow[] => {
    const rows = sortable.filter((item) => item.group === group);
    if (group === "upcoming") {
      rows.sort((a, b) =>
        (a.sortKey ?? Infinity) - (b.sortKey ?? Infinity) || a.index - b.index
      );
    } else if (group === "past") {
      rows.sort((a, b) =>
        (b.sortKey ?? -Infinity) - (a.sortKey ?? -Infinity) ||
        a.index - b.index
      );
    }
    return rows.map((item) => item.row);
  };
  const groups = (["upcoming", "drafts", "past"] as const).map((id) => ({
    id,
    label: GROUP_LABEL[id],
    rows: inGroup(id),
  })).filter((group) => group.rows.length > 0);
  const count = (id: AriEventGroupId) =>
    groups.find((group) => group.id === id)?.rows.length ?? 0;
  return {
    groups,
    total: sortable.length,
    counts: {
      upcoming: count("upcoming"),
      drafts: count("drafts"),
      past: count("past"),
    },
  };
}

function countParts(model: AriEventListModel): string[] {
  return [
    model.counts.upcoming > 0 ? `${model.counts.upcoming} upcoming` : null,
    model.counts.drafts > 0
      ? plural(model.counts.drafts, "draft", "drafts")
      : null,
    model.counts.past > 0 ? `${model.counts.past} past` : null,
  ].filter((part): part is string => part !== null);
}

/** Header meta: `9 events · 3 upcoming · 3 drafts · 3 past`. */
export function eventListMeta(model: AriEventListModel): string {
  return [plural(model.total, "event", "events"), ...countParts(model)].join(
    " · ",
  );
}

/** The reply sentence: `You have 9 events: 3 upcoming, 3 drafts and 3 past.` */
export function eventListSentence(model: AriEventListModel): string {
  const parts = countParts(model);
  const joined = parts.length <= 1
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `You have ${plural(model.total, "event", "events")}${
    joined ? `: ${joined}` : ""
  }.`;
}

/** The events-list rows, capped at 20 in group order. */
function cappedGroups(model: AriEventListModel): AriEventListGroup[] {
  let left = ARI_EVENT_LIST_MAX_ROWS;
  return model.groups.flatMap((group) => {
    if (left <= 0) return [];
    const rows = group.rows.slice(0, left);
    left -= rows.length;
    return [{ ...group, rows }];
  });
}

function fallbackItem(row: AriEventListRow): string {
  const head = row.when
    ? `${row.title} — ${row.when}${
      row.when_extra ? ` · ${row.when_extra}` : ""
    }`
    : row.title;
  return [head, row.status_label, row.sold, row.place].filter(Boolean).join(
    " · ",
  );
}

function fallbackBlocks(
  model: AriEventListModel,
): Record<string, unknown>[] {
  let left = FALLBACK_MAX_ITEMS;
  const blocks: Record<string, unknown>[] = [];
  for (const group of model.groups) {
    if (left <= 0) break;
    const rows = group.rows.slice(0, left);
    left -= rows.length;
    blocks.push({
      type: "list",
      version: 1,
      id: `events-${group.id}`,
      title: group.label,
      style: "bullet",
      items: rows.map(fallbackItem),
    });
  }
  const shown = FALLBACK_MAX_ITEMS - Math.max(left, 0);
  const remaining = model.total - shown;
  const last = blocks[blocks.length - 1];
  if (remaining > 0 && last && Array.isArray(last.items)) {
    (last.items as string[]).push(`and ${remaining} more`);
  }
  return blocks;
}

export interface AriEventCard {
  schema_version: 2;
  rendition_id: string;
  kind: "result";
  title: string;
  body: string;
  state: "ready";
  blocks: Record<string, unknown>[];
}

/**
 * The "Your events" card. Clients that advertise `event_list` get the rows
 * block; older clients get one plain bullet list per group. No eyebrow and
 * no graphic either way.
 */
export function eventListCard(
  result: unknown,
  caps: { features?: { extra_blocks?: readonly string[] } } | null,
  now: Date,
): AriEventCard | null {
  const model = eventListModel(result, now);
  if (!model) return null;
  const rich = caps?.features?.extra_blocks?.includes("event_list") === true;
  return {
    schema_version: 2,
    rendition_id: "read:list_events",
    kind: "result",
    title: "Your events",
    body: eventListMeta(model),
    state: "ready",
    blocks: rich
      ? [{
        type: "event_list",
        version: 1,
        id: "events",
        total: model.total,
        groups: cappedGroups(model),
      }]
      : fallbackBlocks(model),
  };
}

// ── 2b. ticket sales ────────────────────────────────────────────────────────

function eventIdOf(result: unknown): string | null {
  const id = record(result)?.event_id;
  return typeof id === "string" && UUID.test(id) ? id : null;
}

function titleIn(
  tool: string,
  result: unknown,
  into: Map<string, string>,
): void {
  const top = record(result);
  if (!top) return;
  const put = (id: unknown, title: unknown) => {
    if (
      typeof id === "string" && UUID.test(id) && typeof title === "string" &&
      title.trim() && !into.has(id)
    ) into.set(id, title.trim());
  };
  if (tool === "list_events" && Array.isArray(top.events)) {
    for (const row of top.events) {
      const event = record(row);
      put(event?.id, event?.title);
    }
  } else if (tool === "get_event_settings") {
    const event = record(top.event);
    put(event?.id, event?.title);
  } else if (tool === "get_event_order_reconciliation") {
    // #4683 wraps event-scoped reads with the title of the event whose id
    // the read covered (looked up by id, never from the host's words).
    put(top.event_id, top.event_title);
  }
}

/**
 * Event titles by id, for titling a sales card. This turn's successful reads
 * win, then earlier `tool_results` in the conversation history (newest first).
 */
export function eventTitleLookup(
  reads: readonly AriTurnRead[],
  history: readonly unknown[] = [],
): Map<string, string> {
  const titles = new Map<string, string>();
  for (const read of reads) {
    if (!read.error) titleIn(read.tool, read.result, titles);
  }
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const toolResults = record(record(history[index])?.tool_results);
    if (!toolResults || typeof toolResults.tool_name !== "string") continue;
    titleIn(toolResults.tool_name, toolResults.result, titles);
  }
  return titles;
}

export interface AriEventSales {
  title: string | null;
  sold: number;
  /** Net revenue when exactly one currency, e.g. ₦300. */
  net: string | null;
}

function currencyMap(value: unknown): [string, number][] {
  const source = record(value);
  if (!source) return [];
  return Object.entries(source).filter((entry): entry is [string, number] =>
    /^[A-Z]{3}$/.test(entry[0]) && typeof entry[1] === "number" &&
    Number.isFinite(entry[1])
  ).sort((a, b) => a[0].localeCompare(b[0]));
}

/** The sales facts of a reconciliation result, titled by event id only. */
export function eventSalesFacts(
  result: unknown,
  titles: ReadonlyMap<string, string> = new Map(),
): AriEventSales | null {
  const top = record(result);
  const sold = top?.sold_count;
  if (typeof sold !== "number" || !Number.isInteger(sold) || sold < 0) {
    return null;
  }
  const id = eventIdOf(result);
  const own = typeof top?.event_title === "string" && top.event_title.trim()
    ? top.event_title.trim()
    : null;
  const title = (id ? titles.get(id) : undefined) ?? own;
  const net = currencyMap(top?.net_revenue_cents_by_currency);
  return {
    title,
    sold,
    net: net.length === 1
      ? formatCurrencyMinor(net[0][1], net[0][0], "en", "narrowSymbol")
      : null,
  };
}

/** `{Title} has sold {n} tickets ({net} net), from its orders.` */
export function eventSalesSentence(sales: AriEventSales): string {
  return `${sales.title ?? "That event"} has sold ${
    plural(sales.sold, "ticket", "tickets")
  }${sales.net ? ` (${sales.net} net)` : ""}, from its orders.`;
}

/**
 * The ticket-sales card: Tickets sold, then per currency (at most two)
 * Gross, Refunded (only above zero) and Net revenue. No card when the event
 * id does not resolve to a title: a sales number with no event is unanchored.
 */
export function eventSalesCard(
  result: unknown,
  titles: ReadonlyMap<string, string> = new Map(),
): AriEventCard | null {
  const sales = eventSalesFacts(result, titles);
  if (!sales?.title) return null;
  const top = record(result);
  const gross = currencyMap(top?.revenue_cents_by_currency);
  const refunded = currencyMap(top?.refunded_cents_by_currency);
  const net = currencyMap(top?.net_revenue_cents_by_currency);
  const codes = [...new Set(net.map(([code]) => code))];
  const items: Record<string, unknown>[] = [{
    id: "sold",
    label: "Tickets sold",
    value: new Intl.NumberFormat("en-US").format(sales.sold),
  }];
  if (codes.length >= 1 && codes.length <= 2) {
    const suffix = (code: string) => codes.length > 1 ? ` (${code})` : "";
    const money = (map: [string, number][], code: string) => {
      const amount = map.find(([key]) => key === code)?.[1];
      return typeof amount === "number"
        ? formatCurrencyMinor(amount, code, "en", "narrowSymbol")
        : null;
    };
    for (const code of codes) {
      const grossValue = money(gross, code);
      if (grossValue) {
        items.push({
          id: `gross-${code.toLowerCase()}`,
          label: `Gross${suffix(code)}`,
          value: grossValue,
        });
      }
      const refundedAmount = refunded.find(([key]) => key === code)?.[1] ?? 0;
      const refundedValue = refundedAmount > 0 ? money(refunded, code) : null;
      if (refundedValue) {
        items.push({
          id: `refunded-${code.toLowerCase()}`,
          label: `Refunded${suffix(code)}`,
          value: refundedValue,
        });
      }
      const netValue = money(net, code);
      if (netValue) {
        items.push({
          id: `net-${code.toLowerCase()}`,
          label: `Net revenue${suffix(code)}`,
          value: netValue,
        });
      }
    }
  }
  return {
    schema_version: 2,
    rendition_id: "read:get_event_order_reconciliation",
    kind: "result",
    title: clip(sales.title, 120),
    body: "Ticket sales · from orders",
    state: "ready",
    blocks: [{
      type: "metrics",
      version: 1,
      id: "event-sales",
      items: items.slice(0, 8),
    }],
  };
}
