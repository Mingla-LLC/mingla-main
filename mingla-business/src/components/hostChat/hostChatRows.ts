/**
 * #4734 — turns a thread's messages into the rows the inverted list draws.
 * Pure: no React, no platform.
 *
 * Explorer grouping: one sender's messages within 2 minutes of each other, on
 * the same day, are one group (named once, tails on the inner corners). A new
 * day starts a new group and gets a day separator. System lines and internal
 * notes never join a group.
 *
 * The result is NEWEST FIRST, which is what an `inverted` FlatList wants: the
 * newest row is pinned to the bottom edge by construction, so the keyboard can
 * never hide it and nothing ever calls scrollToEnd.
 */
import { chatDayKey, chatDayLabel, type ChatTimeWords } from "./chatTime";

export const GROUP_WINDOW_MS = 2 * 60 * 1000;

/** What the kit needs to know about one message, whatever the screen's own type is. */
export interface HostChatMessageFacts {
  id: string;
  /** Who sent it (the id that decides "same sender"). */
  senderKey: string;
  createdAt: string;
  mine: boolean;
  kind: "message" | "system" | "note";
}

export type HostChatPosition = "solo" | "first" | "middle" | "last";

export type HostChatRow<T> =
  | { type: "day"; key: string; label: string }
  | { type: "system"; key: string; message: T }
  | { type: "note"; key: string; message: T }
  | {
      type: "message";
      key: string;
      message: T;
      position: HostChatPosition;
      /** The sender's name shows once, on the first bubble of a received group. */
      showName: boolean;
      /** The time shows once, under the last bubble of a group. */
      showTime: boolean;
      /** The avatar sits by the last bubble of a received group. */
      showAvatar: boolean;
    };

function positionOf(first: boolean, last: boolean): HostChatPosition {
  if (first && last) return "solo";
  if (first) return "first";
  return last ? "last" : "middle";
}

/** True when `current` continues the group `previous` belongs to. */
export function continuesGroup(previous: HostChatMessageFacts, current: HostChatMessageFacts): boolean {
  if (previous.kind !== "message" || current.kind !== "message") return false;
  if (previous.senderKey !== current.senderKey || previous.mine !== current.mine) return false;
  if (chatDayKey(previous.createdAt) !== chatDayKey(current.createdAt)) return false;
  const gap = new Date(current.createdAt).getTime() - new Date(previous.createdAt).getTime();
  return Number.isFinite(gap) && gap >= 0 && gap <= GROUP_WINDOW_MS;
}

/**
 * @param oldestFirst the messages in the order they were sent.
 * @returns the rows NEWEST FIRST (day separators sit above the day's first row).
 */
export function buildHostChatRows<T>(
  oldestFirst: readonly T[],
  facts: (message: T) => HostChatMessageFacts,
  now: Date = new Date(),
  language = "en",
  words?: ChatTimeWords,
): HostChatRow<T>[] {
  const all = oldestFirst.map(facts);
  const rows: HostChatRow<T>[] = [];
  let previousDay = "";
  // A day shows once: a failed send older than the newest message is appended
  // after the server rows, and must not repeat that day's divider (duplicate key).
  const shownDays = new Set<string>();
  for (let i = 0; i < oldestFirst.length; i += 1) {
    const f = all[i];
    const day = chatDayKey(f.createdAt);
    if (day !== "" && day !== previousDay) {
      if (!shownDays.has(day)) {
        rows.push({ type: "day", key: `day-${day}`, label: chatDayLabel(f.createdAt, now, language, words) });
        shownDays.add(day);
      }
      previousDay = day;
    }
    if (f.kind === "system") {
      rows.push({ type: "system", key: f.id, message: oldestFirst[i] });
      continue;
    }
    if (f.kind === "note") {
      rows.push({ type: "note", key: f.id, message: oldestFirst[i] });
      continue;
    }
    const first = i === 0 || !continuesGroup(all[i - 1], f);
    const last = i === oldestFirst.length - 1 || !continuesGroup(f, all[i + 1]);
    rows.push({
      type: "message",
      key: f.id,
      message: oldestFirst[i],
      position: positionOf(first, last),
      showName: first && !f.mine,
      showTime: last,
      showAvatar: last && !f.mine,
    });
  }
  return rows.reverse();
}

/**
 * What an inverted thread does when its newest row changes. Offset 0 is the
 * newest end. Opening never scrolls (the list already starts there). A message
 * you sent, or any message while you are at the newest end, follows; while you
 * are scrolled up an incoming message leaves the view alone and shows the
 * "New message" pill instead.
 */
export const THREAD_NEWEST_THRESHOLD = 80;

/** Farther than this from the newest end, a thread with a jump label offers "Jump to latest". */
export const THREAD_JUMP_DISTANCE = 400;

export function invertedThreadAction(input: {
  previousNewestId: string | null;
  newestId: string | null;
  offsetY: number;
  newestIsMine: boolean;
}): "none" | "follow" | "pill" {
  if (input.previousNewestId === null || input.newestId === null) return "none";
  if (input.previousNewestId === input.newestId) return "none";
  if (input.newestIsMine || input.offsetY <= THREAD_NEWEST_THRESHOLD) return "follow";
  return "pill";
}
