/**
 * #5022 — numbers and dates from the server, put into words. Nothing here works
 * out a loyalty number: every one arrives from the database.
 */
import type {
  LoyaltyDeal,
  LoyaltyHostCard,
  LoyaltyHostProgram,
  LoyaltyPerson,
  LoyaltyProgramKind,
  LoyaltyRewardKind,
  LoyaltyStage,
} from "@mingla/loyalty-contract";

/**
 * A sentence that wraps never leaves a scrap alone on its last line: its last
 * few short words, up to about 20 letters, hold together.
 */
export function keepLastWords(text: string): string {
  if (text.length < 24) return text;
  const words = text.split(" ");
  let tail = words.pop() as string;
  while (words.length > 1 && tail.length < 12 && tail.length + words[words.length - 1].length < 20) {
    tail = `${words.pop() as string}\u00a0${tail}`;
  }
  return `${words.join(" ")} ${tail.replace(/\bcheck-in/g, "check\u2011in")}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** Days arrive as YYYY-MM-DD on the host's calendar and are never shifted by a zone. */
export function loyaltyDay(ymd: string, today: string): string {
  const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
  const words = `${MONTHS[m - 1]}\u00a0${d}`;
  return y === Number(today.slice(0, 4)) ? words : `${words},\u00a0${y}`;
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
export const people = (n: number): string => count(n, "person", "people");

/** 486 → "4.9%", 1000 → "10%". */
export function percent(bps: number): string {
  return `${Math.round(bps / 10) / 10}%`;
}

export const kindName = (kind: LoyaltyProgramKind): string => (kind === "visits" ? "Visits" : "Points");

/** "A free cocktail" in the middle of a sentence. */
export const midTitle = (title: string): string => title.replace(/^(A|An|The|Your) /, (word) => word.toLowerCase());

export function dealLine(deal: LoyaltyDeal): string {
  if (deal.kind === "visits") {
    const reward = deal.rewards[0];
    return reward && deal.visitsNeeded !== null ? `${reward.title} at ${deal.visitsNeeded} visits` : "";
  }
  const cheapest = [...deal.rewards].sort((a, b) => Number(a.price) - Number(b.price))[0];
  if (!cheapest) return "";
  const more = deal.rewards.length - 1;
  return `${cheapest.title} at ${Number(cheapest.price).toLocaleString("en-US")} points${more > 0 ? ` and ${more} more` : ""}`;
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
): { label: string; tone: "live" | "paused" | "waiting" | "ended" | "action" } {
  switch (stage) {
    case "draft":
      return { label: "Not started", tone: "waiting" };
    case "live":
      return { label: "Live", tone: "live" };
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
