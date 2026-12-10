// Issue #4637 — the one-read fast lane. The intent read selects one closed
// read; the answer call sees its result. It cannot choose or execute a write.

import { classifyOfferingIntent, hasCreateCue } from "./ariFlows/index.ts";
import { asksAboutBrands } from "./ariOwnerCopy.ts";

export { asksAboutBrands };

export const ARI_DIRECT_READ_TOOLS = [
  "list_events",
  "list_discounts",
  "list_brands",
  "get_brand_site",
  "get_site_workspace",
  "get_event_settings",
] as const;

export type AriDirectReadTool = typeof ARI_DIRECT_READ_TOOLS[number];

/**
 * #4599 W3 (spec §1, R2): the one-read fast lane answers with no tools, so
 * it is only for a message that carries no possible write. When intent is
 * unclear or a write is possible, tools stay available.
 */
export function ariDirectReadEligible(args: {
  rolloutOn: boolean;
  source: "model" | "hints";
  intent: string;
  confidence: number;
  difficultyReasons: readonly string[];
  deterministicReasons: readonly string[];
  /** The host's message. */
  text: string;
  /** The intent read's wants_action. */
  wantsAction?: boolean;
  /** The turn's start-flow hint (classifyOfferingIntent or the read). */
  startFlowHint?: string | null;
}): boolean {
  return args.rolloutOn && args.source === "model" &&
    args.intent === "question" && args.confidence >= 0.8 &&
    !args.difficultyReasons.includes("multi_part") &&
    !args.deterministicReasons.includes("multi_part") &&
    args.wantsAction !== true &&
    !args.startFlowHint &&
    !hasCreateCue(args.text) &&
    classifyOfferingIntent(args.text) === null;
}

export function ariDirectReadCall(args: {
  target: string | null;
  brandId: string | null;
  eventId?: string | null;
  /** #4599 W4: the host's message, for the list_brands rule. */
  text?: string;
}): { name: AriDirectReadTool; args: Record<string, unknown> } | null {
  if (
    !(ARI_DIRECT_READ_TOOLS as readonly string[]).includes(args.target ?? "")
  ) {
    return null;
  }
  const target = args.target as AriDirectReadTool;
  if (target === "list_brands") {
    // #4599 W4: with a brand selected, list the others only when asked.
    if (args.brandId && !asksAboutBrands(args.text)) return null;
    return { name: target, args: { limit: 20 } };
  }
  if (target === "get_event_settings") {
    return args.eventId
      ? { name: target, args: { event_id: args.eventId } }
      : null;
  }
  if (!args.brandId) return null;
  if (target === "list_events") {
    return {
      name: target,
      args: { brand_id: args.brandId, upcoming_only: false, limit: 50 },
    };
  }
  return { name: target, args: { brand_id: args.brandId } };
}
