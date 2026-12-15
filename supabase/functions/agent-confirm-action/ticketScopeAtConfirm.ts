/**
 * #4599 P7 (I-ARI-TICKET-SCOPE-REMEMBERED) — agent-confirm-action's last
 * check on a discount code the host limited to some tickets. Kept out of
 * index.ts so tests can run it without starting the server (#2113).
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { bindDiscountTicketScope } from "../_shared/agentAri10xTools.ts";
import { ToolError } from "../_shared/agentToolHelpers.ts";
import { ariBriefTicketScope } from "../_shared/ariConversationBrief.ts";
import { DISCOUNT_PROPOSAL_REFUSED_CODE } from "../_shared/ariDiscountArgs.ts";

export interface TicketScopeIssue {
  reason: "would_widen" | "ask";
  message: string;
}

function targetKey(args: Record<string, unknown>): string {
  const targets = Array.isArray(args.targets) ? args.targets : [];
  return JSON.stringify(
    targets.map((raw) => {
      const target = raw && typeof raw === "object"
        ? raw as Record<string, unknown>
        : {};
      return `${String(target.target_kind ?? "")}:${
        String(target.target_id ?? target.listing_kind ?? "")
      }`;
    }).sort(),
  );
}

/**
 * The limit to honour: the conversation brief's (newest), else the one the
 * card was built for (`__proposal_context.stated_ticket_scope`). Null when
 * the host never limited the tickets.
 */
export function rememberedTicketScope(input: {
  brief: unknown;
  brandId: string | null;
  storedArgs: Record<string, unknown>;
}): string | null {
  const fromBrief = ariBriefTicketScope(input.brief, input.brandId);
  if (fromBrief) return fromBrief;
  const context = input.storedArgs.__proposal_context;
  const stated = context && typeof context === "object" &&
      !Array.isArray(context)
    ? (context as Record<string, unknown>).stated_ticket_scope
    : null;
  return typeof stated === "string" && stated.trim() ? stated.trim() : null;
}

/**
 * Null when the code at Confirm honours the remembered limit. Otherwise the
 * plain reason: the same server check that built the card would narrow the
 * code (so it now covers more tickets than the host allowed), or asks.
 */
export async function discountTicketScopeIssueAtConfirm(input: {
  client: SupabaseClient;
  args: Record<string, unknown>;
  brief: unknown;
  brandId: string | null;
  storedArgs: Record<string, unknown>;
  bind?: typeof bindDiscountTicketScope;
}): Promise<TicketScopeIssue | null> {
  const limit = rememberedTicketScope(input);
  if (!limit) return null;
  const bind = input.bind ?? bindDiscountTicketScope;
  try {
    const rebound = await bind(
      "create_discount",
      input.args,
      input.client,
      limit,
      input.brandId,
    );
    if (targetKey(rebound) !== targetKey(input.args)) {
      return {
        reason: "would_widen",
        message:
          "This code covers more tickets than you asked for. Edit it to the tickets you named, or ask me to prepare it again. Nothing was saved.",
      };
    }
    return null;
  } catch (error) {
    if (
      error instanceof ToolError && error.code === DISCOUNT_PROPOSAL_REFUSED_CODE
    ) {
      return { reason: "ask", message: error.message };
    }
    // Fail closed: a check that could not run never lets the code through.
    return {
      reason: "ask",
      message:
        "I couldn't check which tickets this code covers, so nothing was saved. Try again in a moment.",
    };
  }
}
