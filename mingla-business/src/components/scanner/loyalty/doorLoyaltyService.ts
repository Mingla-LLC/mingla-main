/**
 * #5022 — the guest card at the door. Reading it can never slow or break a
 * check-in: it starts after the result is on screen, gives up after 2 seconds,
 * and answers null for anything it can't use.
 */
import type { LoyaltyDoorCard, LoyaltyRefusalCode } from "@mingla/loyalty-contract";

import { supabase } from "../../../services/supabase";

export const DOOR_CARD_WAIT_MS = 2000;
export const DOOR_GIVE_WAIT_MS = 10000;

const STATES: ReadonlySet<string> = new Set(["nothing", "no_account", "own", "stamp", "reward", "working"]);
const REWARD_STATES: ReadonlySet<string> = new Set(["ready", "held", "used"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isWord = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const wordOrNull = (value: unknown): string | null => (isWord(value) ? value : null);

function readReward(value: unknown): LoyaltyDoorCard["rewards"][number] | null {
  if (!isObject(value) || !isWord(value.rewardId) || !isWord(value.title)) return null;
  if (typeof value.state !== "string" || !REWARD_STATES.has(value.state)) return null;
  return {
    rewardId: value.rewardId,
    title: value.title,
    state: value.state as "ready" | "held" | "used",
    // When it isn't clear, staff are asked to check.
    checkId: value.checkId !== false && value.checkId !== null && value.checkId !== undefined,
    swapTitle: wordOrNull(value.swapTitle),
    endsOn: wordOrNull(value.endsOn) ?? "",
    expiresAt: wordOrNull(value.expiresAt) ?? "",
    heldUntil: wordOrNull(value.heldUntil),
    canGive: value.canGive === true,
    canUndo: value.canUndo === true,
    whyNot: wordOrNull(value.whyNot) as LoyaltyRefusalCode | null,
  };
}

/** The card if it's one the door can show, or null. Never throws. */
export function readDoorCard(answer: unknown): LoyaltyDoorCard | null {
  if (!isObject(answer) || answer.ok !== true || !isObject(answer.door)) return null;
  const door = answer.door;
  if (typeof door.state !== "string" || !STATES.has(door.state) || door.state === "nothing") return null;
  return {
    state: door.state as LoyaltyDoorCard["state"],
    name: wordOrNull(door.name),
    lines: Array.isArray(door.lines) ? door.lines.filter(isWord) : [],
    programs: [],
    rewards: Array.isArray(door.rewards)
      ? door.rewards.map(readReward).filter((row): row is LoyaltyDoorCard["rewards"][number] => row !== null)
      : [],
    now: wordOrNull(door.now) ?? "",
  };
}

/** Answers with `late` when the wait is over, whatever the call is still doing. */
function within<T>(call: PromiseLike<T>, wait: number, late: T): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(late), wait);
    call.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("door_card_failed"));
      },
    );
  });
}

export type DoorLook =
  | { card: LoyaltyDoorCard; words: null }
  /** Nothing to show, and why, for staff who asked to see it. */
  | { card: null; words: string };

/** Told when a look says whether this guest has a card here. */
export type OnAnswer = (hasCard: boolean) => void;

/** A person pressed a button and is waiting, so this may take longer than after a check-in. */
export async function lookUpDoorCard(
  eventId: string,
  ref: string,
  onAnswer?: OnAnswer,
  wait = DOOR_GIVE_WAIT_MS,
): Promise<DoorLook> {
  try {
    const { data, error } = await within<{ data: unknown; error: unknown }>(
      supabase.rpc("loyalty_door_card", { p_event_id: eventId, p_ref: ref }),
      wait,
      { data: null, error: "late" },
    );
    if (error || !isObject(data)) return { card: null, words: NO_LOOK };
    if (data.ok !== true) return { card: null, words: wordOrNull(data.message) ?? NO_LOOK };
    const card = readDoorCard(data);
    if (card === null) {
      const empty = isObject(data.door) && data.door.state === "nothing";
      if (empty) onAnswer?.(false);
      return { card: null, words: empty ? "They don’t have a loyalty card here yet." : NO_LOOK };
    }
    onAnswer?.(true);
    return { card, words: null };
  } catch {
    return { card: null, words: NO_LOOK };
  }
}

/** After a check-in. The guest is already in: a card that can't load shows nothing. */
export async function fetchDoorCard(eventId: string, ref: string, onAnswer?: OnAnswer): Promise<LoyaltyDoorCard | null> {
  return (await lookUpDoorCard(eventId, ref, onAnswer, DOOR_CARD_WAIT_MS)).card;
}

export type DoorAction = "given" | "cant" | "undo";
export type DoorGave =
  | { door: LoyaltyDoorCard | null; problem: null }
  | {
      door: null;
      problem: string;
      /**
       * refused: tapping again can't help, so look at how things really are.
       * lost: no answer came, so it may have gone through. again: it didn't.
       */
      why: "refused" | "lost" | "again";
    };

const NO_LOOK = "Their card didn’t open. Check your connection and try again.";
const NOT_DONE = "That didn’t go through. Try again.";
export const MAY_BE_DONE = "We didn’t hear back, so that may have gone through.";
const LOST: DoorGave = { door: null, problem: MAY_BE_DONE, why: "lost" };

/** What's still on its way, by guest. It outlives the card, which goes when the next check-in starts. */
const sending = new Map<string, Promise<unknown>>();
export const stillSending = (eventId: string, ref: string): Promise<unknown> | undefined =>
  sending.get(`${eventId}|${ref}`);

/** Staff tapped a button, so this one always says what happened. */
export async function sendDoorAction(
  eventId: string,
  rewardId: string,
  action: DoorAction,
  reason: string | null,
  ref: string,
): Promise<DoorGave> {
  const guest = `${eventId}|${ref}`;
  const call = send(eventId, rewardId, action, reason);
  sending.set(guest, call);
  const answer = await call;
  if (sending.get(guest) === call) sending.delete(guest);
  return answer;
}

async function send(
  eventId: string,
  rewardId: string,
  action: DoorAction,
  reason: string | null,
): Promise<DoorGave> {
  try {
    const { data, error } = await within<{ data: unknown; error: unknown }>(
      supabase.rpc("loyalty_reward_give", {
        p_event_id: eventId,
        p_reward_id: rewardId,
        p_action: action,
        p_reason: reason,
      }),
      DOOR_GIVE_WAIT_MS,
      { data: null, error: "late" },
    );
    // An error with a code is the database saying no. Without one, nobody answered.
    if (error) return isObject(error) && isWord(error.code) ? { door: null, problem: NOT_DONE, why: "again" } : LOST;
    if (!isObject(data)) return LOST;
    if (data.ok !== true) {
      return {
        door: null,
        problem: wordOrNull(data.message) ?? NOT_DONE,
        why: isWord(data.code) && data.code !== "busy" ? "refused" : "again",
      };
    }
    return { door: readDoorCard(data), problem: null };
  } catch {
    return LOST;
  }
}
