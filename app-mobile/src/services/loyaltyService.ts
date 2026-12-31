/**
 * #5022 — a guest's loyalty calls. Each answers `{ ok: true, … }` or a refusal
 * with a code; a refusal is thrown as `LoyaltyRefusedError` so screens show it
 * by code in the reader's language and never the server's English.
 *
 * Off means invisible: a database without these calls yet reads as "no cards"
 * and "no offer", never as an error.
 */
import type {
  LoyaltyCalls,
  LoyaltyGuestCard,
  LoyaltyGuestReward,
  LoyaltyOffer,
  LoyaltyRefusalCode,
  LoyaltyRequest,
  MyLoyaltyCards,
} from "@mingla/loyalty-contract";

import { hasReward } from "../utils/loyaltyModel";
import { supabase } from "./supabase";

export class LoyaltyRefusedError extends Error {
  readonly code: LoyaltyRefusalCode;
  constructor(code: LoyaltyRefusalCode) {
    super(`loyalty_refused:${code}`);
    this.name = "LoyaltyRefusedError";
    this.code = code;
  }
}

/** The database doesn't have the loyalty calls (yet). */
export class LoyaltyMissingError extends Error {
  constructor() {
    super("loyalty_calls_missing");
    this.name = "LoyaltyMissingError";
  }
}

/** Nobody answered, and the card couldn't be read either: it may have gone through. */
export class LoyaltyUnsureError extends Error {
  constructor() {
    super("loyalty_unsure");
    this.name = "LoyaltyUnsureError";
  }
}

type GuestCall =
  | "my_loyalty_cards"
  | "loyalty_card"
  | "loyalty_offer"
  | "loyalty_reward_use"
  | "loyalty_reward_missing"
  | "loyalty_request";
type Good<N extends GuestCall> = Extract<LoyaltyCalls[N]["answer"], { ok: true }>;

const MISSING_CALL_CODES = new Set(["PGRST202", "42883"]);

async function call<N extends GuestCall>(
  name: N,
  args: LoyaltyCalls[N]["args"],
): Promise<Good<N>> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    if (MISSING_CALL_CODES.has(error.code)) throw new LoyaltyMissingError();
    throw new Error(error.message);
  }
  const answer = data as LoyaltyCalls[N]["answer"] | null;
  if (answer === null || typeof answer !== "object") {
    throw new Error("loyalty_answer_unreadable");
  }
  if (answer.ok !== true) throw new LoyaltyRefusedError(answer.code);
  return answer as Good<N>;
}

/**
 * A newer server can have a kind of card this version has no words or sums for.
 * It's left out, so it's never shown as points.
 */
const known = <T extends { kind: string }>(programs: T[]): T[] =>
  programs.filter(({ kind }) => kind === "visits" || kind === "points");

export async function getMyLoyaltyCards(): Promise<MyLoyaltyCards> {
  try {
    const { cards, rewardsReady, on } = await call("my_loyalty_cards", {});
    // An older server doesn't say; only a plain "no" is a no.
    return { on: on !== false, cards, rewardsReady };
  } catch (error) {
    if (error instanceof LoyaltyMissingError) return { on: false, cards: [], rewardsReady: 0 };
    throw error;
  }
}

export async function getLoyaltyCard(cardId: string): Promise<LoyaltyGuestCard> {
  try {
    const { card } = await call("loyalty_card", { p_card_id: cardId });
    return { ...card, programs: known(card.programs) };
  } catch (error) {
    if (error instanceof LoyaltyMissingError) throw new LoyaltyRefusedError("not_available");
    throw error;
  }
}

/** Null when this brand (or this event) adds nothing for them and they have no reward waiting. */
export async function getLoyaltyOffer(
  brandId: string,
  eventId: string | null,
): Promise<LoyaltyOffer | null> {
  try {
    const { offer } = await call("loyalty_offer", {
      p_brand_id: brandId,
      p_event_id: eventId,
    });
    return offer !== null && (offer.counts || hasReward(offer.mine)) ? { ...offer, programs: known(offer.programs) } : null;
  } catch (error) {
    if (error instanceof LoyaltyMissingError || error instanceof LoyaltyRefusedError) return null;
    throw error;
  }
}

export type LoyaltyUseTarget =
  | { rewardId: string }
  | { programId: string; rewardKey: string };

export async function holdLoyaltyReward(
  target: LoyaltyUseTarget,
): Promise<{ reward: LoyaltyGuestReward; now: string }> {
  const { reward, now } = await call(
    "loyalty_reward_use",
    "rewardId" in target
      ? { p_reward_id: target.rewardId }
      : { p_program_id: target.programId, p_reward_key: target.rewardKey },
  );
  return { reward, now };
}

export async function sayRewardMissing(
  rewardId: string,
): Promise<{ reward: LoyaltyGuestReward; now: string }> {
  const { reward, now } = await call("loyalty_reward_missing", { p_reward_id: rewardId });
  return { reward, now };
}

export async function askAboutStamp(
  cardId: string,
  on: string,
  words: string | null,
): Promise<LoyaltyRequest[]> {
  return (
    await call("loyalty_request", {
      p_action: "ask",
      p_card_id: cardId,
      p_on: on,
      p_words: words,
    })
  ).requests;
}
