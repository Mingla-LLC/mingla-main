/**
 * #5022 — numbers and dates from the server, put into words. Nothing here works
 * out a loyalty number: every one arrives from the database.
 */
import { PixelRatio } from "react-native";
import type {
  LoyaltyDeal,
  LoyaltyHostCard,
  LoyaltyHostProgram,
  LoyaltyPerson,
  LoyaltyProgramKind,
  LoyaltyQuote,
  LoyaltyRewardKind,
  LoyaltyStage,
  LoyaltyStageAction,
} from "@mingla/loyalty-contract";

import { keepLastWords } from "../ui/Words";

export { keepLastWords };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Days arrive as YYYY-MM-DD on the host's calendar and are never shifted by a
 * zone. Never pass a moment (with a time): the server sends the day beside it.
 */
export function loyaltyDay(day: string, today: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const words = `${MONTHS[m - 1]}\u00a0${d}`;
  // At the largest text a day with its year is wider than a phone, so there the year may drop to the next line.
  const gap = PixelRatio.getFontScale() > 2 ? " " : "\u00a0";
  return y === Number(today.slice(0, 4)) ? words : `${words},${gap}${y}`;
}

export function loyaltyMonth(ymd: string, today: string): string {
  const [y, m] = ymd.split("-").map(Number);
  return y === Number(today.slice(0, 4)) ? FULL_MONTHS[m - 1] : `${FULL_MONTHS[m - 1]} ${y}`;
}

/** Today on this device, for "is it this year" and for the latest day you can pick. */
export function localToday(now: Date = new Date()): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

export const PAUSED_VISITS = "Your loyalty card is paused, so visits can’t be added or taken off right now. Everyone keeps what they have.";
export const PAUSED_CARD = "Your loyalty card is paused, so nothing can be earned or used right now. Everyone keeps what they have.";
export const people = (n: number): string => count(n, "person", "people");

/** 486 → "4.9%", 1000 → "10%". */
export function percent(bps: number): string {
  return `${Math.round(bps / 10) / 10}%`;
}

/** No change may leave a card past this and higher than it was. Guests who already hold more keep it. */
export const MOST_BPS = 3000;
/** "about 34%", and never "about 30%" for a card that's past 30%. */
export const aboutPercent = (bps: number): string =>
  bps > MOST_BPS && percent(bps) === percent(MOST_BPS) ? "just over 30%" : `about ${percent(bps)}`;

/** Whether a used reward could be part of the number: only on Visits, and only once one was given. */
export const usedMayCount = (card: LoyaltyHostCard): boolean =>
  card.rewardsGiven > 0 && card.programs.some((program) => program.kind === "visits" && program.stage !== "draft" && program.stage !== "closed");

/** What a new program waits for. Getting under 30% isn't enough: it adds to the card, so it has to fit too. */
const newWaits = (card: LoyaltyHostCard): string =>
  `A new program has to wait until that’s under 30%, and has to fit under it too. It comes down as older deals run out${usedMayCount(card) ? " and used rewards stop counting" : ""}, or when you give back less.`;

/**
 * Why a save is over 30%, from the server's sums. Null when its own words
 * already say it: this deal is over 30% by itself. A running program on a card
 * that was past 30% already can be over by itself and still be saved, as long
 * as it adds nothing, so there the card's own number is the reason.
 */
export function overThirtyWords(
  quote: LoyaltyQuote | null,
  kind: LoyaltyProgramKind,
  running: boolean,
  card: LoyaltyHostCard,
): string | null {
  const mine = quote?.programs.find((row) => row.kind === kind);
  if (!quote || !mine || quote.totalBps <= MOST_BPS) return null;
  if (mine.backBps > MOST_BPS && !(running && quote.beforeBps > MOST_BPS)) return null;
  const now = aboutPercent(quote.beforeBps);
  const then = aboutPercent(quote.totalBps);
  if (quote.beforeBps > MOST_BPS) {
    return running
      ? `Your card already gives back ${now}, and the limit is 30%. This change would add to that. Give back less to save it.`
      : `Your card already gives back ${now}. ${newWaits(card)}`;
  }
  return running
    ? `This change would bring your whole card to ${then}. That counts ${usedMayCount(card) ? "everything on the card, deals guests still have and rewards used lately" : "everything on the card and deals guests still have"}. The most is 30%. Give back less to save it.`
    : `With what’s already on your card, this comes to ${then}. The most is 30%. Give back less to save it.`;
}

/**
 * What to change when a start is refused. Null: the server's words say it.
 * Taking new people again and calling off a closing give no more than before,
 * so the server never refuses those for the 30% limit.
 */
export function stageRefusal(
  action: LoyaltyStageAction,
  code: string,
  card: LoyaltyHostCard,
): { words: string; edit: boolean } | null {
  if (action === "start" && code === "not_free") {
    return {
      words: "People have paid for your recent events, so this can’t start as a free program. Edit it to say what people usually spend, then start it.",
      edit: true,
    };
  }
  if (action === "start" && code === "too_far") {
    return {
      words: "At what people spend now, the first reward is too many visits away. Edit it to add a smaller reward or give back more, then start it.",
      edit: true,
    };
  }
  if (action === "start" && code === "too_many_rewards") {
    return {
      words: "You’ve swapped rewards too many times in 90 days. Edit it to keep some of the ones you have, or start it later.",
      edit: true,
    };
  }
  if (action !== "start" || code !== "over_thirty") return null;
  return card.totalBackBps > MOST_BPS
    ? {
        words: `Your card gives back ${aboutPercent(card.totalBackBps)}. ${newWaits(card)}`,
        edit: false,
      }
    : {
        words: "With everything on your card, this would give back more than 30% of sales. Edit it to give back less, then start it.",
        edit: true,
      };
}

export const kindName = (kind: LoyaltyProgramKind): string => (kind === "visits" ? "Visits" : "Points");

export function dealLine(deal: LoyaltyDeal): string {
  if (deal.kind === "visits") {
    const reward = deal.rewards[0];
    return reward && deal.visitsNeeded !== null ? `${reward.title} at ${count(deal.visitsNeeded, "visit", "visits")}` : "";
  }
  const cheapest = [...deal.rewards].sort((a, b) => Number(a.price) - Number(b.price))[0];
  if (!cheapest) return "";
  const more = deal.rewards.length - 1;
  return `${cheapest.title} at ${count(Number(cheapest.price), "point", "points")}${more > 0 ? ` and ${more} more` : ""}`;
}

export const REWARD_KINDS: { kind: LoyaltyRewardKind; label: string; example: string; worth: string }[] = [
  { kind: "item", label: "Something from the menu", example: "A free cocktail", worth: "What it sells for" },
  { kind: "money_off", label: "Money off", example: "Money off a ticket", worth: "How much off" },
  { kind: "percent_off", label: "A percentage off", example: "20% off a ticket", worth: "The most they can save" },
  { kind: "ticket", label: "A free ticket", example: "A free ticket", worth: "What the ticket sells for" },
  { kind: "upgrade", label: "An upgrade", example: "An upgrade to VIP", worth: "The gap between the two tickets" },
  { kind: "goods", label: "Anything else", example: "A T-shirt", worth: "What it’s worth" },
];
export const rewardKindOf = (kind: LoyaltyRewardKind): (typeof REWARD_KINDS)[number] =>
  REWARD_KINDS.find((row) => row.kind === kind) ?? REWARD_KINDS[5];

export function stageTag(
  stage: LoyaltyStage,
  /** The whole card is paused: nothing live can be earned or used. */
  paused = false,
): { label: string; tone: "live" | "paused" | "waiting" | "ended" | "action" } {
  switch (stage) {
    case "draft":
      return { label: "Not started", tone: "waiting" };
    case "live":
      return paused ? { label: "Paused", tone: "paused" } : { label: "Live", tone: "live" };
    case "stopped":
      return { label: "No new people", tone: "paused" };
    case "closing":
      return { label: "Closing", tone: "action" };
    case "closed":
      return { label: "Closed", tone: "ended" };
    default: {
      const never: never = stage;
      return never;
    }
  }
}

export function programLine(program: LoyaltyHostProgram): string {
  if (program.stage === "draft") return dealLine(program.deal);
  return `${people(program.people)} · ${dealLine(program.deal)}`;
}

export function countsLine(counts: LoyaltyDeal["counts"]): string {
  if (counts.all) return "Everything";
  const parts = [
    counts.eventIds.length > 0 ? count(counts.eventIds.length, "event", "events") : null,
    counts.ticketTypeIds.length > 0 ? count(counts.ticketTypeIds.length, "ticket type", "ticket types") : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? "Nothing picked yet" : `Only ${parts.join(" and ")}`;
}

/** Kinds with no program running or being set up: a closed one can be started afresh. */
export function kindsToAdd(card: LoyaltyHostCard): LoyaltyProgramKind[] {
  if (!card.on || !card.can.edit) return [];
  return (["visits", "points"] as const).filter(
    (kind) => !card.programs.some((program) => program.kind === kind && program.stage !== "closed"),
  );
}

export function whyStopped(by: LoyaltyHostProgram["stoppedBy"]): string {
  if (by === "refusals") return "New people are paused because rewards were refused. Contact Mingla to start again.";
  if (by === "mingla") return "Mingla paused new people on this program. Contact Mingla to start again.";
  return "New people can’t join. Everyone already collecting carries on.";
}

/** What a person has on one program: "Round 2 · 3 visits to go". */
export function personProgramLine(program: LoyaltyPerson["programs"][number]): string {
  const left = Math.max(0, program.need - program.have);
  if (program.kind === "points") {
    return left === 0
      ? `${count(program.have, "point", "points")}, enough for a reward`
      : `${count(program.have, "point", "points")} · ${left.toLocaleString("en-US")} to go`;
  }
  return `Round ${program.round} · ${count(left, "visit", "visits")} to go`;
}

export function howWords(how: LoyaltyPersonHistoryHow): string {
  switch (how) {
    case "ticket":
      return "Ticket checked in";
    case "rsvp":
      return "RSVP checked in";
    case "guest":
      return "Came as a guest";
    case "hand":
      return "Added by hand";
    case "head_start":
      return "Head start";
    default: {
      const never: never = how;
      return never;
    }
  }
}
type LoyaltyPersonHistoryHow = "ticket" | "rsvp" | "guest" | "hand" | "head_start";

/** The Loyalty row in Blast. */
export function loyaltyRowWords(card: LoyaltyHostCard): string {
  if (card.programs.length === 0) return "Your card for regulars";
  if (card.programs.every((program) => program.stage === "draft")) return "Not started yet";
  const owed = card.rewardsOwed > 0 ? ` · ${count(card.rewardsOwed, "reward", "rewards")} owed` : "";
  return `${people(card.people)}${owed}`;
}
