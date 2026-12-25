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

export async function fetchDoorCard(eventId: string, ref: string): Promise<LoyaltyDoorCard | null> {
  try {
    const answer = await within<{ data: unknown; error: unknown }>(
      supabase.rpc("loyalty_door_card", { p_event_id: eventId, p_ref: ref }),
      DOOR_CARD_WAIT_MS,
      { data: null, error: "late" },
    );
    return answer.error ? null : readDoorCard(answer.data);
  } catch {
    // The guest is already in. A loyalty card that can't load shows nothing.
    return null;
  }
}

export type DoorAction = "given" | "cant" | "undo";
export type DoorGave =
  | { door: LoyaltyDoorCard | null; problem: null }
  /** `settled`: tapping again can't help, so look at how things really are. */
  | { door: null; problem: string; settled: boolean };

const NO_ANSWER = "That didn’t go through. Check your connection and try again.";

/** Staff tapped a button, so this one always says what happened. */
export async function sendDoorAction(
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
    if (error || !isObject(data)) return { door: null, problem: NO_ANSWER, settled: false };
    if (data.ok !== true) {
      return { door: null, problem: wordOrNull(data.message) ?? NO_ANSWER, settled: isWord(data.code) && data.code !== "busy" };
    }
    return { door: readDoorCard(data), problem: null };
  } catch {
    return { door: null, problem: NO_ANSWER, settled: false };
  }
}
