/**
 * #4420 — plan activity in the Team chat folds into one card.
 *
 * A quiet plan line is a system message with no sender (#4270: "Mingla added
 * “Last call” to the plan for Tue 25 Nov."). Plan lines that follow each other
 * on the same day, with nothing between them, become ONE card ("Mingla added
 * 11 items to the plan") instead of eleven grey lines. Same rule as Admin's
 * foldThread (mingla-admin/src/lib/brandGroupInbox.js): a day change or any
 * other message ends the run. Pure: no React, no services.
 */
import type { BrandGroupClusterInput } from "./brandGroupThreadModel";

export interface BrandPlanLineInput extends BrandGroupClusterInput {
  content: string;
}

/**
 * #4734 — one entry of the Brand group thread before the Host chat kit groups
 * it: a message, or a run of plan lines folded into one card.
 */
export type BrandThreadEntry<T extends BrandPlanLineInput> =
  | { kind: "message"; key: string; message: T }
  | { kind: "plan"; key: string; lines: T[] };

/** A quiet plan line: a system message nobody sent. */
export function isBrandPlanLine(message: { message_type?: string | null; sender_id: string | null }): boolean {
  return message.message_type === "system" && !message.sender_id;
}

function localDay(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
}

/** Oldest-first messages → the same, with each same-day run of plan lines folded into one card. */
export function foldBrandPlanEntries<T extends BrandPlanLineInput>(oldestFirst: readonly T[]): BrandThreadEntry<T>[] {
  const out: BrandThreadEntry<T>[] = [];
  for (const message of oldestFirst) {
    if (isBrandPlanLine(message)) {
      const previous = out[out.length - 1];
      if (previous && previous.kind === "plan" && localDay(previous.lines[0].created_at) === localDay(message.created_at)) {
        previous.lines.push(message);
      } else {
        out.push({ kind: "plan", key: `plan-${message.id}`, lines: [message] });
      }
      continue;
    }
    out.push({ kind: "message", key: message.id, message });
  }
  return out;
}

/** "Mingla added 11 items to the plan" when one person added them all, else "3 plan updates". */
export function brandPlanActivityTitle(
  t: (key: string, variables?: Record<string, string | number>) => string,
  lines: readonly { content: string }[],
): string {
  const n = lines.length;
  const names = lines.map((line) => /^(.+?) added “/.exec(line.content ?? "")?.[1] ?? null);
  const name = names[0];
  if (n > 0 && name && names.every((item) => item === name)) {
    return n === 1 ? t("messages.plan_card_by_one", { name }) : t("messages.plan_card_by", { name, n });
  }
  return n === 1 ? t("messages.plan_card_update_one") : t("messages.plan_card_updates", { n });
}

/** How many lines the card shows before "Show all". */
export const BRAND_PLAN_CARD_PREVIEW = 3;
