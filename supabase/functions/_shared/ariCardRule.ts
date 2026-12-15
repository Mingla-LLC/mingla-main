// Issue #4599 card spec (I-ARI-CARD-ONLY-WHEN-IT-EARNS-IT): Ari answers in
// text; a card is attached only when it does something text can't. This
// module is the pure part: the card decision, the Mingla records a reply may
// link to, the links themselves, one-line money, and which receipts carry an
// Open button. agent-chat and agent-confirm-action apply it at their single
// commit points, so no caller can attach a card around it.

/** A Mingla record Ari read this turn, by the name it shows the host. */
export interface AriLinkTarget {
  name: string;
  path: string;
}

/** One link in a reply: the exact words and the Host screen they open. */
export interface AriReplyLink {
  text: string;
  path: string;
}

/** More rows than this is a list worth a card; this many or fewer is bullets. */
export const ARI_CARD_LIST_MIN_ROWS = 6;
/** A figures card needs at least this many figures. */
export const ARI_CARD_MIN_FIGURES = 3;
const MAX_LINKS = 8;
const MAX_TARGETS = 400;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "How many …", "how much …", and yes/no questions: the answer is a sentence. */
const ASKS_COUNT_OR_YES_NO =
  /\bhow\s+(?:many|much)\b|^\s*(?:is|are|was|were|did|does|do|has|have|had|can|could|will|would|should)\b/i;
/** The host asked to see or go through a set of things. */
const ASKS_TO_SEE =
  /\b(?:list|show|see|view|which|what\s+are|what's\s+on|give\s+me|tell\s+me\s+about|walk\s+me\s+through|all\s+(?:of\s+)?(?:my|our)|my\s+(?:events|brands|codes|discounts|orders|guests|tickets|trips|experiences))\b/i;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function blocksOf(
  rendition: Record<string, unknown>,
): Record<string, unknown>[] {
  return Array.isArray(rendition.blocks)
    ? rendition.blocks.flatMap((block) => {
      const item = record(block);
      return item ? [item] : [];
    })
    : [];
}

/** How many rows a list-like card holds ("and N more" counts its N). */
function listRows(blocks: readonly Record<string, unknown>[]): number {
  let rows = 0;
  for (const block of blocks) {
    if (block.type === "list" && Array.isArray(block.items)) {
      for (const item of block.items) {
        const more = typeof item === "string"
          ? /^and\s+(\d[\d,]*)\s+more$/i.exec(item.trim())
          : null;
        rows += more ? Number(more[1].replace(/,/g, "")) : 1;
      }
    } else if (block.type === "event_list") {
      rows += typeof block.total === "number"
        ? block.total
        : Array.isArray(block.groups)
        ? block.groups.reduce(
          (sum: number, group: unknown) =>
            sum + (Array.isArray(record(group)?.rows)
              ? (record(group)?.rows as unknown[]).length
              : 0),
          0,
        )
        : 0;
    } else if (block.type === "table" && Array.isArray(block.rows)) {
      rows += block.rows.length;
    }
  }
  return rows;
}

function figureCount(blocks: readonly Record<string, unknown>[]): number {
  return blocks.reduce(
    (sum, block) =>
      sum +
      (block.type === "metrics" && Array.isArray(block.items)
        ? block.items.length
        : 0),
    0,
  );
}

export type AriCardDecision =
  | { keep: true; reason: string }
  | { keep: false; reason: string };

/**
 * #4599 C1: whether an answer's card is shown. Writes, receipts and guided
 * setup steps are decided where they are made (a confirm card is always
 * shown; a receipt only when there is something to open). An answer's read
 * card is shown only for a list of more than five the host asked to see, 3
 * or more figures, a checklist, or cited research; never for a count, a
 * yes/no, a single figure, a short list, a label/value dump, the generic
 * workspace card, or an agent-run plan card.
 */
export function ariCardDecision(args: {
  ownerText: string;
  rendition: unknown;
}): AriCardDecision {
  const rendition = record(args.rendition);
  if (!rendition) return { keep: false, reason: "no_card" };
  const kind = typeof rendition.kind === "string" ? rendition.kind : "";
  if (
    kind === "proposal" || kind === "receipt" || /-setup$/.test(kind) ||
    kind === "website-setup"
  ) return { keep: true, reason: "decided_elsewhere" };
  if (kind === "plan" || kind === "blocked") {
    return { keep: false, reason: "agent_run_card" };
  }
  const blocks = blocksOf(rendition);
  if (blocks.some((block) => block.type === "sources")) {
    return { keep: true, reason: "cited_research" };
  }
  if (kind !== "result" && kind !== "research") {
    return { keep: true, reason: "other_kind" };
  }
  if (
    rendition.title === "From your Mingla workspace" ||
    blocks.length === 0
  ) return { keep: false, reason: "generic_workspace_card" };
  const owner = args.ownerText ?? "";
  if (ASKS_COUNT_OR_YES_NO.test(owner)) {
    return { keep: false, reason: "count_or_yes_no" };
  }
  if (blocks.some((block) => block.type === "checklist")) {
    return { keep: true, reason: "checklist" };
  }
  const figures = figureCount(blocks);
  if (figures >= ARI_CARD_MIN_FIGURES) {
    return { keep: true, reason: "figures" };
  }
  const rows = listRows(blocks);
  if (rows >= ARI_CARD_LIST_MIN_ROWS && ASKS_TO_SEE.test(owner)) {
    return { keep: true, reason: "list_to_browse" };
  }
  return {
    keep: false,
    reason: rows > 0 ? "short_or_unasked_list" : "text_carries_it",
  };
}

/**
 * #4599 (I-ARI-SHORT-LIST-IN-TEXT): when a short list's card is dropped
 * (ariCardDecision "short_or_unasked_list") and the host asked to see the
 * list, the reply itself names the rows as bullets. Live 12-15 (Harmattan
 * Club, 5 events): "List my events" dropped its five-row card and the reply
 * was only "You have 5 events: 2 upcoming, 2 drafts and 1 past." with no
 * event named. Rows the reply already names are not repeated; returns null
 * when nothing needs adding.
 */
export function ariShortListReply(args: {
  ownerText: string;
  rendition: unknown;
  text: string;
}): string | null {
  const owner = args.ownerText ?? "";
  if (!ASKS_TO_SEE.test(owner) || ASKS_COUNT_OR_YES_NO.test(owner)) {
    return null;
  }
  const rendition = record(args.rendition);
  if (!rendition) return null;
  const lines: { title: string; line: string }[] = [];
  for (const block of blocksOf(rendition)) {
    if (block.type === "list" && Array.isArray(block.items)) {
      for (const item of block.items) {
        if (typeof item !== "string") continue;
        const line = item.trim();
        if (!line || /^and\s+\d[\d,]*\s+more$/i.test(line)) continue;
        lines.push({ title: line.split(/ — | · /)[0].trim(), line });
      }
    } else if (block.type === "event_list" && Array.isArray(block.groups)) {
      for (const group of block.groups) {
        const rows = record(group)?.rows;
        if (!Array.isArray(rows)) continue;
        for (const value of rows) {
          const row = record(value);
          const title = typeof row?.title === "string" ? row.title.trim() : "";
          if (!title) continue;
          const parts = [title];
          for (const key of ["when", "status_label"]) {
            const part = row?.[key];
            if (typeof part === "string" && part.trim()) parts.push(part.trim());
          }
          lines.push({ title, line: parts.join(" · ") });
        }
      }
    }
  }
  const text = args.text ?? "";
  const lower = text.toLowerCase();
  const missing = lines.filter(({ title }) =>
    title.length > 0 && !lower.includes(title.toLowerCase())
  );
  if (missing.length === 0) return null;
  const bullets = missing.map(({ line }) => `- ${line}`).join("\n");
  return text.trim() ? `${text.trimEnd()}\n\n${bullets}` : bullets;
}

/**
 * #4599: the Host screen an offering opens on — the same rule as the app's
 * routeForEventRow (mingla-business/src/utils/routeForEventRow.ts): a draft
 * event or trip resumes its editor, an RSVP and an experience have their own
 * screens. A plain /event/{id} for a draft showed "Event not found" (12-13).
 */
export function ariOfferingPath(
  id: string,
  eventType: unknown,
  status: unknown,
): string {
  const draft = status === "draft";
  if (eventType === "trip") return draft ? `/trip/${id}/edit` : `/trip/${id}`;
  if (eventType === "rsvp") return draft ? `/rsvp/${id}/edit` : `/rsvp/${id}`;
  if (eventType === "experience") return `/experience/${id}`;
  return draft ? `/event/${id}/edit` : `/event/${id}`;
}

/**
 * #4599: the records this turn read that have their own Host screen, by the
 * name the host sees. Built only from read results (real ids), so a link can
 * never point at something the model made up.
 */
export function ariLinkTargets(
  observations: ReadonlyArray<
    { tool: string; args?: unknown; result?: unknown; error?: unknown }
  >,
): AriLinkTarget[] {
  const out: AriLinkTarget[] = [];
  const seen = new Set<string>();
  const add = (name: unknown, path: string) => {
    if (typeof name !== "string") return;
    const clean = name.trim();
    if (clean.length < 3 || clean.length > 160) return;
    const key = `${clean.toLowerCase()}|${path}`;
    if (seen.has(key) || out.length >= MAX_TARGETS) return;
    seen.add(key);
    out.push({ name: clean, path });
  };
  for (const item of observations) {
    if (item.error) continue;
    const result = record(item.result);
    if (!result) continue;
    const brandId = record(item.args)?.brand_id;
    if (item.tool === "list_brands" && Array.isArray(result.brands)) {
      for (const raw of result.brands) {
        const brand = record(raw);
        if (typeof brand?.id === "string" && UUID.test(brand.id)) {
          add(brand.name, `/brand/${brand.id}`);
        }
      }
      continue;
    }
    if (
      (item.tool === "list_discounts" || item.tool === "get_discount") &&
      typeof brandId === "string" && UUID.test(brandId)
    ) {
      const rows = Array.isArray(result.discounts)
        ? result.discounts
        : Array.isArray(result.codes)
        ? result.codes
        : [];
      for (const raw of rows) {
        const row = record(raw);
        add(row?.code, `/brand/${brandId}/discounts`);
        add(row?.name, `/brand/${brandId}/discounts`);
      }
      continue;
    }
    // Offerings: event lists, a single event read, sales and settings reads.
    const events = Array.isArray(result.events) ? result.events : [];
    for (const raw of events) {
      const event = record(raw);
      if (typeof event?.id === "string" && UUID.test(event.id)) {
        add(
          event.title,
          ariOfferingPath(event.id, event.event_type, event.status),
        );
      }
    }
    const single = record(result.event) ?? record(result.experience);
    const singleId = single?.id ?? result.event_id;
    if (typeof singleId === "string" && UUID.test(singleId)) {
      add(
        single?.title ?? result.event_title ?? result.title,
        ariOfferingPath(
          singleId,
          single?.event_type ?? result.event_type,
          single?.status ?? result.status,
        ),
      );
    }
  }
  return out;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * #4599: the first mention of each read record in the final reply, longest
 * names first, never overlapping, at most eight. The reply text itself is
 * not changed (copy and share stay plain); the client underlines these.
 */
export function ariReplyLinks(
  text: string,
  targets: readonly AriLinkTarget[],
): AriReplyLink[] {
  const taken: Array<[number, number]> = [];
  const links: Array<AriReplyLink & { at: number }> = [];
  const byLength = [...targets].sort((a, b) => b.name.length - a.name.length);
  for (const target of byLength) {
    if (links.length >= MAX_LINKS) break;
    const match = new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(target.name)}(?![\\p{L}\\p{N}])`,
      "u",
    ).exec(text);
    if (!match) continue;
    const start = match.index;
    const end = start + match[0].length;
    if (taken.some(([a, b]) => start < b && end > a)) continue;
    if (links.some((link) => link.path === target.path)) continue;
    taken.push([start, end]);
    links.push({ text: match[0], path: target.path, at: start });
  }
  return links.sort((a, b) => a.at - b.at).map(({ text, path }) => ({
    text,
    path,
  }));
}

/**
 * #4599: a money amount never breaks across lines. The currency code or
 * symbol and the figure are joined by a no-break space (a symbol directly).
 */
export function ariMoneyOneLine(text: string): string {
  return text
    .replace(
      /\b(NGN|USD|GBP|EUR|GHS|KES|ZAR|CAD|AUD)[ \t]+(?=[-+]?[\d₦$£€])/g,
      "$1\u00a0",
    )
    .replace(/([₦$£€])[ \t]+(?=\d)/g, "$1");
}

/**
 * #4599 C1 (receipts): the Host screen a confirmed write created, or null
 * when it made nothing to open (a plain save is a sentence, not a card).
 */
export function ariReceiptOpenPath(
  toolName: string,
  result: unknown,
  toolArgs: unknown,
): string | null {
  const top = record(result);
  if (!top) return null;
  const OFFERING_TYPE: Record<string, string> = {
    create_event: "event",
    create_rsvp: "rsvp",
    create_trip: "trip",
    create_experience: "experience",
  };
  if (OFFERING_TYPE[toolName]) {
    const event = record(top.event) ?? record(top.experience) ??
      record(top.trip) ?? record(top.rsvp);
    const id = event?.id ?? top.event_id ?? top.id;
    if (typeof id !== "string" || !UUID.test(id)) return null;
    const type = typeof event?.event_type === "string"
      ? event.event_type
      : OFFERING_TYPE[toolName];
    // Ari creates offerings as drafts; a status the result states wins.
    const status = event?.status ?? top.status ?? "draft";
    return ariOfferingPath(id, type, status);
  }
  if (toolName === "create_brand") {
    const id = record(top.brand)?.id ?? top.brand_id ?? top.id;
    return typeof id === "string" && UUID.test(id) ? `/brand/${id}` : null;
  }
  if (toolName === "create_discount") {
    const brandId = record(toolArgs)?.brand_id ?? top.brand_id ??
      record(top.discount)?.brand_id;
    return typeof brandId === "string" && UUID.test(brandId)
      ? `/brand/${brandId}/discounts`
      : null;
  }
  return null;
}
