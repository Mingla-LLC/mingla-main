/**
 * #4599 live check (2026-12-11): Ari can answer "which brands do I have"
 * from the brand list in its prompt (the first 20) without calling
 * list_brands, so the fact check had no brand total to compare with and
 * kept "20 brands" when the host has 74. When a reply states a brand count
 * and no list_brands read ran this turn, the fact check is given the read
 * list_brands would return: the caller's first 20 brands, the real total
 * and whether there are more.
 */

import type { AgentLoopObservation } from "./agentLoop.ts";
import {
  BRAND_TOTAL_SENTENCE,
  hostAsksAllBrands,
  replyRetractsBrandCount,
} from "./ariClaimCheck.ts";

/**
 * A sentence stating the host's brand total ("You have access to 18
 * brands"); subsets ("3 of your brands have live events") never fetch.
 */
export const BRAND_COUNT_IN_REPLY = BRAND_TOTAL_SENTENCE;

/** list_brands' default page size (agentTools.ts). */
const BRAND_PAGE = 20;

export interface ScopedBrand {
  id: string;
  name: string;
  role?: string | null;
}

export async function withBrandScopeRead(args: {
  text: string;
  observations: readonly AgentLoopObservation[];
  /** The caller's brands, the same list list_brands reads. */
  resolveBrands: () => Promise<readonly ScopedBrand[]>;
  /**
   * The host's latest message. When given, the read is added only if it
   * asks about all their brands, or the reply takes back an earlier brand
   * figure (the fact check checks nothing else).
   */
  ownerText?: string;
}): Promise<readonly AgentLoopObservation[]> {
  // Gemini bolds figures ("You have **20 brands**"); markdown is not text.
  const plain = args.text.replace(/\*\*|__|`|\*/g, "");
  // #4599 live check 2: a reply taking back an earlier brand figure is
  // checked on any turn ("I said you have 75 brands, but … 19 brands").
  const retracts = replyRetractsBrandCount(args.text);
  if (
    !retracts && args.ownerText !== undefined &&
    !hostAsksAllBrands(args.ownerText)
  ) return args.observations;
  if (!retracts && !BRAND_COUNT_IN_REPLY.test(plain)) {
    return args.observations;
  }
  if (
    args.observations.some((item) => item.tool === "list_brands" && !item.error)
  ) return args.observations;
  try {
    const scope = await args.resolveBrands();
    const read: AgentLoopObservation = {
      tool: "list_brands",
      args: {},
      result: {
        brands: scope.slice(0, BRAND_PAGE).map((brand) => ({
          id: brand.id,
          name: brand.name,
          role: brand.role ?? null,
        })),
        total: scope.length,
        has_more: scope.length > BRAND_PAGE,
      },
      elapsedMs: 0,
    };
    return [...args.observations, read];
  } catch (error) {
    console.warn(
      "[ari] brand scope for the fact check",
      JSON.stringify({
        issue: "4599",
        error: error instanceof Error ? error.message : "unknown",
      }),
    );
    return args.observations;
  }
}
