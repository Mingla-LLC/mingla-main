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
  LoyaltyGuestProgram,
  LoyaltyGuestReward,
  LoyaltyOffer,
  LoyaltyWhenUsable,
} from "@mingla/loyalty-contract";

import { ordinaryDate } from "./ordinaryDate";

export interface LoyaltyWords {
  key: string;
  params?: Record<string, string | number>;
  /** The `{{date}}` in the words, YYYY-MM-DD on the host's calendar. The screen writes it out. */
  day?: string;
}

/** The words that have a form for one ("1 point"), named with "One" on the end. */
export const COUNTED_WORDS: ReadonlySet<string> = new Set([
  "visitsToGo",
  "rewardsReady",
  "pointsToGo",
  "pointsCount",
  "pointsAdded",
  "pointsSpoken",
  "stampsSpoken",
  "atPoints",
  "goodForDays",
  "confirmPoints",
  "pointsTakenBack",
]);

/** French and Portuguese say none the way they say one: "0 point". */
const NONE_IS_ONE = /^(fr|pt)\b/;

/** Picks the form for one, so no screen can forget to. */
export function countedKey(
  key: string,
  params: Record<string, string | number>,
  language: string,
): string {
  if (!COUNTED_WORDS.has(key)) return key;
  const n = Number(params.n ?? params.have);
  const one = n === 1 || (n === 0 && NONE_IS_ONE.test(language) && /^(points|stamps)/.test(key));
  return one ? `${key}One` : key;
}

/** A date that ends in its own full stop ("2027 г.") doesn't get a second one. */
export function oneFullStop(text: string): string {
  return text.replace(/([^.])\.\.(?=\s|$)/g, "$1.");
}

const NBSP = "\u00a0";
/** Holds two letters together without showing. */
const JOIN = "\u2060";
const KATAKANA = /[\u30a1-\u30fa\u30fc]{2,8}/g;
const HANGUL = /\S*[\uac00-\ud7a3]\S*/g;
const THAI = /[\u0e00-\u0e7f]/;
const NO_SPACES = /[\u3040-\u30ff\u3400-\u9fff]/;

/** "3 visits": the number stays with the word it counts. */
const NUMBER_THEN_WORD = /(?<=^| )(\d[\d.,]*) (?=\p{L})/gu;

const joined = (word: string): string => [...word].join(JOIN);

/** Japanese and Chinese: a borrowed word stays whole, and so do the last letters. */
function keepLastLetters(text: string): string {
  const letters = [...text];
  const tail = Math.min(6, Math.floor(letters.length / 2));
  const end = letters.slice(-tail).join("");
  const at = letters.length - tail;
  // A word in Latin letters is already whole; it takes the one before it along.
  if (/[A-Za-z]/.test(end)) return text.replace(/ (?=[^ ]*$)/, NBSP).replace(KATAKANA, joined);
  return [...text.matchAll(KATAKANA)]
    .reduceRight(
      (all, run) => {
        for (let i = run.index + run[0].length - 1; i > run.index; i -= 1) all[i] = JOIN + all[i];
        return all;
      },
      letters.map((letter, i) => (i > at ? JOIN + letter : letter)),
    )
    .join("")
    .replace(/\u2060{2,}/g, JOIN);
}

/** How many ordinary letters wide: a Korean one takes the room of two. */
const lettersWide = (text: string): number => text.length + (text.match(/[\uac00-\ud7a3]/g) ?? []).length;

/** Letters differ in width, so a line may hold a little less or more than it should. */
const GUESSES = [0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25];

/** How much is missing for every line but the last to be well over half full once these words wrap. */
function emptyRoom(words: string[], lineChars: number): number {
  let line = 0;
  let empty = 0;
  for (const word of words) {
    const wide = lettersWide(word);
    if (line > 0 && line + 1 + wide > lineChars) {
      empty += Math.max(0, lineChars * 0.6 - line);
      line = wide;
    } else line += (line > 0 ? 1 : 0) + wide;
  }
  return empty;
}

/**
 * Keeps the end of a sentence together, so its last line is never one or two
 * stray words: joins words from the end until they fill half a line,
 * and never more than about two thirds. Japanese and Chinese have no spaces:
 * their last few letters stay together. A Korean word is never cut in two.
 * In a narrow space (`narrow`) no more are joined than leave the lines above as
 * full as they were.
 */
export function keepLastWords(text: string, lineChars: number, narrow = false): string {
  if (NO_SPACES.test(text)) return keepLastLetters(text);
  const enough = lineChars * 0.5;
  const most = lineChars * 0.7;
  return text
    .split("\n")
    .map((line) => {
      // Words held together that are wider than the line ("200 points", a day with its year) break between them, not inside.
      const words = line
        .replace(NUMBER_THEN_WORD, `$1${NBSP}`)
        .split(" ")
        .flatMap((word) => (lettersWide(word) * 1.25 > lineChars ? word.split(NBSP) : [word]));
      let end = words.pop() ?? "";
      while (words.length > 1 && lettersWide(end) < enough) {
        const longer = `${words[words.length - 1]}${NBSP}${end}`;
        if (lettersWide(longer) > most || narrow && GUESSES.some((much) => emptyRoom([...words.slice(0, -1), longer], lineChars * much) > emptyRoom([...words, end], lineChars * much))) break;
        end = longer;
        words.pop();
      }
      return [...words, end].join(" ");
    })
    .join("\n")
    .replace(HANGUL, joined);
}

/** The longest unbreakable run in a text, in units of its font size. */
export function widestWordEm(text: string): number {
  return Math.max(
    0,
    ...text.split(/[\s-]+/).map((word) => {
      if (NO_SPACES.test(word)) {
        return Math.max(1, ...(word.match(KATAKANA) ?? []).map((run) => run.length));
      }
      const caps = (word.match(/[A-Z$]/g) ?? []).length;
      const letters = [...word].length * (/[\uac00-\ud7a3]/.test(word) ? 0.95 : 0.62) + caps * 0.12;
      // Thai has no spaces either; the phone knows its words, and none is this long.
      return THAI.test(word) ? Math.min(8, letters) : letters;
    }),
  );
}

/** A date stays on one line. */
const wholeDate = (text: string): string => {
  if (NO_SPACES.test(text)) return [...text].join(JOIN);
  // A Korean date is wide, and reads fine across two lines between its words.
  return /[\uac00-\ud7a3]/.test(text) ? text : text.replace(/\s/g, NBSP);
};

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
    ordinaryDate(new Date(Date.UTC(y, m - 1, d)), locale, {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
      ...(other ? { year: "numeric" } : {}),
    }),
  );
}

export function lastSeenText(updatedAt: number, nowMs: number, locale: string): string {
  const at = new Date(updatedAt);
  const sameDay = at.toDateString() === new Date(nowMs).toDateString();
  return ordinaryDate(at, locale, {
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
  return { key: "visitsToGo", params: { n } };
}

/** Null for a kind of card this version hasn't met: its numbers aren't points. */
function leftWords(kind: string | undefined, left: number): LoyaltyWords | null {
  if (kind === "visits") return visitsWords(left);
  return kind === "points" ? { key: "pointsToGo", params: { n: left } } : null;
}

type Counted = { have: number | null; held?: number; need: number | null };

/** While a reward is waiting to be handed over, no other can be started, so nothing is ready. */
const isHeld = (row: Counted): boolean => (row.held ?? 0) > 0;

/** Why a reward someone has can't be used now. Null when nothing we know of stands in the way. */
export function notNowWords({ reason, nextOn }: LoyaltyWhenUsable): LoyaltyWords | null {
  switch (reason) {
    case "clock_stopped":
      return { key: "pausedTitle" };
    case "already_held":
      return { key: "inUse" };
    case "blackout":
      return nextOn ? { key: "useFrom", day: nextOn } : { key: "refused_blackout" };
    default:
      return null;
  }
}

/** They have a reward, whether or not it can be used now. */
export const hasReward = (mine: LoyaltyOffer["mine"]): boolean =>
  mine?.state === "ready" || mine?.state === "held" || mine?.state === "not_today";

/** The line under a card's name in the list. */
export function cardRowWords(row: LoyaltyCardRow): LoyaltyWords {
  // While the host is paused nothing can be earned or used, whatever is on the card.
  if (row.reason === "clock_stopped") return { key: "pausedTitle" };
  switch (row.state) {
    case "not_today":
      return notNowWords(row) ?? { key: "cardTitle" };
    case "ready":
      return { key: isHeld(row) ? "inUse" : "ready" };
    case "held":
      return { key: "inUse" };
    case "closed":
      return { key: "closed" };
    case "host_left":
      return { key: "hostLeft" };
    case "collecting":
    case "closing": {
      if (isHeld(row)) return { key: "inUse" };
      // The dots are drawn from have and need, so the words come from them too.
      const counted = row.kind != null && row.have != null && row.need != null;
      const left = counted ? Math.max(0, Number(row.need) - Number(row.have)) : row.toGo;
      const unit = counted ? row.kind : row.toGoUnit;
      if (left == null || unit == null) {
        return { key: row.state === "closing" ? "closing" : "cardTitle" };
      }
      return leftWords(unit, left) ?? { key: row.state === "closing" ? "closing" : "cardTitle" };
    }
    default: {
      // A newer server can send a state this version hasn't met.
      const unknown: never = row.state;
      void unknown;
      return { key: "cardTitle" };
    }
  }
}

/** What an event or brand page says about someone's card: the reward they have, or how far along they are. */
export function progressWords(mine: LoyaltyOffer["mine"]): LoyaltyWords | null {
  if (mine?.state === "ready") return { key: "ready" };
  if (mine?.state === "held") return { key: "inUse" };
  if (mine?.state === "not_today") return notNowWords(mine);
  // An older server sends only its own English line.
  if (typeof mine?.have !== "number" || typeof mine.need !== "number") return null;
  if (isHeld(mine)) return { key: "inUse" };
  const left = mine.need - mine.have;
  if (left > 0) return leftWords(mine.kind, left);
  // Enough isn't the same as usable: only a server that sends no state leaves it to the numbers.
  return mine.state === undefined ? { key: "ready" } : null;
}

/** A host's title inside an English sentence: "for a free cocktail", not "for A free cocktail". */
export function insideSentence(title: string, language: string): string {
  if (!/^en\b/.test(language)) return title;
  return title.replace(/^(An?|The|Free) (?=\S)/, (word) => word.toLowerCase());
}

export function rewardsReadyWords(n: number): LoyaltyWords | null {
  return n <= 0 ? null : { key: "rewardsReady", params: { n } };
}

/**
 * What a guest loses if they stay away, and when. A program that ends sooner
 * says its own day in its own note, so it's left out here. Null when that's all.
 * "Any visit keeps them going" is said only where it's true, and never why not.
 */
export function quietWords(
  card: Pick<LoyaltyGuestCard, "quietEndsOn" | "programs">,
): { key: `${"quietEnd" | "lastsUntil"}${"" | "Stamps" | "Points"}`; on: string } | null {
  const on = card.quietEndsOn;
  if (on === null) return null;
  const kinds = new Set(
    card.programs
      .filter((program) => {
        if (program.stage === "closed" || Number(program.have) <= 0) return false;
        // Stamps are no use after the last day to earn; points are, until the last day to spend.
        const last = program.kind === "visits" ? program.lastEarnOn : program.lastUseOn;
        return program.stage !== "closing" || last === null || on < last;
      })
      .map((program) => program.kind),
  );
  if (kinds.size === 0) return null;
  // One visit that counts on any program starts the year again for the whole card. So the promise
  // stands while theirs still count on one of them, right up to that day. If not, only the day is said.
  const visitKeeps = card.programs.some(
    (program) =>
      program.stage !== "closed" &&
      program.canEarn !== false &&
      (program.lastEarnOn === null || on <= program.lastEarnOn),
  );
  const what = kinds.size > 1 ? "" : kinds.has("visits") ? "Stamps" : "Points";
  return { key: `${visitKeeps ? "quietEnd" : "lastsUntil"}${what}`, on };
}

/** When a closing program stops adding stamps or points, or that it already has. Null while it goes on. */
export function earningEndWords(
  program: Pick<LoyaltyGuestProgram, "kind" | "stage" | "lastEarnOn" | "canEarn">,
  now: string,
): LoyaltyWords | null {
  if (program.stage === "closed") return { key: "programClosed" };
  if (program.stage !== "closing" || program.lastEarnOn === null) return null;
  const at = new Date(now);
  const two = (n: number): string => String(n).padStart(2, "0");
  const today = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  // The day is the host's, the clock this phone's: a server that says they can still earn is right.
  if (program.lastEarnOn < today && program.canEarn !== true) return { key: "programClosed" };
  return { key: program.kind === "visits" ? "stampsEnd" : "pointsEnd", day: program.lastEarnOn };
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

export type HoldEnding = "given" | "ran_out" | "refused" | "points_taken_back";

/**
 * What became of a reward this phone last saw held. Null while it's still held,
 * or when it's too long ago to be news. The server says how it ended; a server
 * that doesn't say yet leaves it to the state and the clock.
 */
export function holdEnding(
  last: Pick<LoyaltyGuestReward, "rewardId" | "heldUntil">,
  card: Pick<LoyaltyGuestCard, "rewards" | "now"> & Partial<Pick<LoyaltyGuestCard, "lastHold">>,
): HoldEnding | null {
  const current = card.rewards.find((reward) => reward.rewardId === last.rewardId);
  if (current?.state === "held" || last.heldUntil === null) return null;
  const heldUntil = Date.parse(last.heldUntil);
  const now = Date.parse(card.now);
  if (now - heldUntil > 24 * 60 * 60 * 1000) return null;
  if (card.lastHold?.rewardId === last.rewardId) return card.lastHold.reason ?? card.lastHold.ended;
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

/** The refusals a guest can meet; for any other, the fault is ours. */
const GUEST_REFUSALS = new Set([
  "not_available",
  "day_taken",
  "too_late",
  "already_asked",
  "already_answered",
  "expired",
  "blackout",
  "not_enough_points",
  "already_held",
  "already_used",
  "clock_stopped",
  "busy",
]);

export function refusalKey(code: string | null): string {
  // No answer at all is the only time the connection is to blame.
  if (code === null) return "refused_other";
  if (code === "not_signed_in") return "signedOutTitle";
  if (code === "off") return "refused_not_available";
  return GUEST_REFUSALS.has(code) ? `refused_${code}` : "errorBody";
}

/** White words on a host's own colour: how much black goes over it. */
export function heroShade(color: string | null): number {
  const match = /^#([0-9a-f]{6})$/i.exec(color ?? "");
  if (match === null) return 0;
  const value = parseInt(match[1], 16);
  const light =
    (0.299 * (value >> 16) + 0.587 * ((value >> 8) & 255) + 0.114 * (value & 255)) / 255;
  return light > 0.3 ? 0.6 : 0;
}

/**
 * The last day to use what's on a program that is ending, or null: with nothing
 * to use now or held there is no day to say. A reward that
 * was put back can be good for longer than the program was: then it is that day.
 */
export function lastUseDay(card: LoyaltyGuestCard, program: LoyaltyGuestProgram): string | null {
  if ((program.stage !== "closing" && program.stage !== "closed") || program.lastUseOn === null) return null;
  const ends = card.rewards
    .filter((reward) => reward.programId === program.programId && (reward.state === "ready" || reward.state === "held"))
    .map((reward) => reward.endsOn)
    .sort();
  if (program.stage === "closed") return ends[0] ?? null;
  if (ends.length > 0) return ends[0] > program.lastUseOn ? ends[0] : program.lastUseOn;
  const enough = card.pointsChoices.some((one) => one.programId === program.programId && one.shortBy <= 0);
  return enough ? program.lastUseOn : null;
}
