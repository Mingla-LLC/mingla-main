/**
 * #5022 — the thinking behind the loyalty screens, with no React in it: which
 * words go with which numbers, how long a held reward has left, and what became
 * of it. Words are named by key from the `loyalty` namespace; the server's own
 * English lines are never read.
 */
import type {
  LoyaltyCardRow,
  LoyaltyDeal,
  LoyaltyGuestCard,
  LoyaltyGuestReward,
} from "@mingla/loyalty-contract";

export interface LoyaltyWords {
  key: string;
  params?: Record<string, string | number>;
}

/** A sentence that wraps never leaves one short word alone on its last line. */
export function keepLastWords(text: string): string {
  // A date that ends in its own full stop ("2027 г.") doesn't get a second one.
  const tidy = text.replace(/\.\.(?=\s|$)/g, ".");
  return tidy.length < 20 ? tidy : tidy.replace(/ (\S{1,10})$/, "\u00a0$1");
}

/** A date stays on one line, in the same digits as the numbers around it. */
const DATE_DIGITS = { numberingSystem: "latn" } as const;
const wholeDate = (text: string): string => text.replace(/\s/g, "\u00a0");

/** "6th" in English; other languages place the bare number in their own words. */
export function nthVisit(n: number, language: string): string {
  if (language !== "en") return String(n);
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** Dates arrive as YYYY-MM-DD on the host's calendar: never shifted by a zone. */
export function loyaltyDay(ymd: string, locale: string, thisYear?: number): string {
  const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
  const other = thisYear !== undefined && y !== thisYear;
  return wholeDate(
    new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, {
      ...DATE_DIGITS,
      timeZone: "UTC",
      month: "short",
      day: "numeric",
      ...(other ? { year: "numeric" } : {}),
    }),
  );
}

/** A moment (ISO with a time) on the reader's own clock. */
export function loyaltyMoment(iso: string, locale: string, thisYear?: number): string {
  const at = new Date(iso);
  const other = thisYear !== undefined && at.getFullYear() !== thisYear;
  return wholeDate(
    at.toLocaleDateString(locale, {
      ...DATE_DIGITS,
      month: "short",
      day: "numeric",
      ...(other ? { year: "numeric" } : {}),
    }),
  );
}

export function lastSeenText(updatedAt: number, nowMs: number, locale: string): string {
  const at = new Date(updatedAt);
  const sameDay = at.toDateString() === new Date(nowMs).toDateString();
  return at.toLocaleString(locale, {
    ...DATE_DIGITS,
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** What the card gives, from the deal's own numbers. */
export function dealWords(deal: LoyaltyDeal, language: string): LoyaltyWords | null {
  if (deal.kind === "visits") {
    const reward = deal.rewards[0];
    if (!reward || deal.visitsNeeded === null) return null;
    return {
      key: "onVisit",
      params: { reward: reward.title, nth: nthVisit(deal.visitsNeeded, language) },
    };
  }
  const nearest = [...deal.rewards]
    .filter((reward) => reward.price !== null)
    .sort((a, b) => Number(a.price) - Number(b.price))[0];
  if (!nearest) return null;
  return { key: "atPoints", params: { reward: nearest.title, n: Number(nearest.price) } };
}

export function visitsWords(n: number): LoyaltyWords {
  return n === 1 ? { key: "visitsToGoOne" } : { key: "visitsToGo", params: { n } };
}

/** The line under a card's name in the list. */
export function cardRowWords(row: LoyaltyCardRow): LoyaltyWords {
  switch (row.state) {
    case "ready":
      return { key: "ready" };
    case "held":
      return { key: "inUse" };
    case "closed":
      return { key: "closed" };
    case "host_left":
      return { key: "hostLeft" };
    case "collecting":
    case "closing": {
      if (row.toGo === null || row.toGoUnit === null) {
        return { key: row.state === "closing" ? "closing" : "cardTitle" };
      }
      return row.toGoUnit === "visits"
        ? visitsWords(row.toGo)
        : { key: "pointsToGo", params: { n: row.toGo } };
    }
    default: {
      const never: never = row.state;
      return never;
    }
  }
}

export function rewardsReadyWords(n: number): LoyaltyWords | null {
  if (n <= 0) return null;
  return n === 1 ? { key: "rewardReadyOne" } : { key: "rewardsReady", params: { n } };
}

/** The event a ticket can still earn for: paid or going, and not over yet. */
export function loyaltyTicketEventId(
  order: { eventId: string; paymentStatus: string; cancelledAt: string | null } | null,
  rsvp: { eventId: string; status: string } | null,
  endsAt: string | null,
  nowMs: number = Date.now(),
): string | null {
  if (endsAt !== null && Date.parse(endsAt) < nowMs) return null;
  if (order !== null) {
    const live = order.paymentStatus === "paid" || order.paymentStatus === "partial_refund";
    return live && order.cancelledAt === null ? order.eventId : null;
  }
  return rsvp !== null && rsvp.status === "going" ? rsvp.eventId : null;
}

// ── A held reward ──────────────────────────────────────────────────────────

/**
 * Milliseconds left, on the server's clock: its `now`, plus the time that has
 * passed here since that answer landed. A phone set to the wrong time changes
 * nothing.
 */
export function holdLeftMs(
  heldUntil: string,
  serverNow: string,
  answeredAtMs: number,
  phoneNowMs: number,
): number {
  const serverNowNow = Date.parse(serverNow) + Math.max(0, phoneNowMs - answeredAtMs);
  return Math.max(0, Date.parse(heldUntil) - serverNowNow);
}

/** "9:05" */
export function clockText(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export type HoldEnding = "given" | "ran_out" | "refused";

/**
 * What became of a reward this phone last saw held. Null while it's still held,
 * or when it's too long ago to be news.
 */
export function holdEnding(
  last: Pick<LoyaltyGuestReward, "rewardId" | "heldUntil">,
  card: Pick<LoyaltyGuestCard, "rewards" | "now">,
): HoldEnding | null {
  const current = card.rewards.find((reward) => reward.rewardId === last.rewardId);
  if (current?.state === "held" || last.heldUntil === null) return null;
  const heldUntil = Date.parse(last.heldUntil);
  const now = Date.parse(card.now);
  if (now - heldUntil > 24 * 60 * 60 * 1000) return null;
  if (current?.state === "used") return "given";
  return now >= heldUntil ? "ran_out" : "refused";
}

// ── Missing a stamp ────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
const ASK_BACK_DAYS = 30;

/** The days someone can ask about, newest first. */
export function daysToAskAbout(
  card: Pick<LoyaltyGuestCard, "programs" | "requests" | "visits">,
  now: Date,
): string[] {
  const taken = new Set([
    ...card.programs.flatMap((program) => program.stampDays),
    ...card.visits.filter((visit) => visit.stamp).map((visit) => visit.on),
    ...card.requests.filter((ask) => ask.answer !== "not_found").map((ask) => ask.visitOn),
  ]);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Array.from({ length: ASK_BACK_DAYS }, (_, back) =>
    new Date(today - back * DAY_MS).toISOString().slice(0, 10),
  ).filter((day) => !taken.has(day));
}

// ── Refusals ───────────────────────────────────────────────────────────────

/** The refusals a guest can meet; anything else gets the plain fallback. */
const GUEST_REFUSALS = new Set([
  "not_available",
  "day_taken",
  "too_late",
  "already_asked",
  "expired",
  "blackout",
  "not_enough_points",
  "already_held",
  "already_used",
  "clock_stopped",
]);

export function refusalKey(code: string | null): string {
  if (code === "not_signed_in") return "signedOutTitle";
  return code !== null && GUEST_REFUSALS.has(code) ? `refused_${code}` : "refused_other";
}

/** White words on a host's own colour: how much black goes over it. */
export function heroShade(color: string | null, hasPhoto: boolean): number {
  if (hasPhoto) return 0.58;
  const match = /^#([0-9a-f]{6})$/i.exec(color ?? "");
  if (match === null) return 0;
  const value = parseInt(match[1], 16);
  const light =
    (0.299 * (value >> 16) + 0.587 * ((value >> 8) & 255) + 0.114 * (value & 255)) / 255;
  return light > 0.3 ? 0.6 : 0;
}
