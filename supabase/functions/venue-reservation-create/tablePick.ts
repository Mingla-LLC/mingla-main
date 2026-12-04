// #4490 P5 — the guest's table pick, read from the same map the guest sees
// (pg_venue_available_tables). Co-located so it is unit-testable without
// importing the serve()-on-load entry.
// #4490 P5: the picked table's state at that time on the guest map
// ('free' | 'taken' | 'not_pickable' | 'not_fit' | 'table_pick_unavailable' |
// 'not_found').
type RpcClient = {
  rpc: (
    name: string,
    params: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

export const TABLE_HOLD_PAYMENT_MAX_MINOR = 2147483647;

/** The database owns the hold amount; the edge only enforces one-payment size. */
export function tableHoldCharge(raw: unknown): {
  amountMinor: number;
  error: "amount_too_large" | null;
} {
  const hold = Number(raw);
  if (Number.isFinite(hold) && hold > TABLE_HOLD_PAYMENT_MAX_MINOR) {
    return { amountMinor: 0, error: "amount_too_large" };
  }
  return {
    amountMinor: Number.isFinite(hold) && hold > 0 ? Math.round(hold) : 0,
    error: null,
  };
}

/** #3729: a guest may pick up to 100 tables (the party size is the real bound). */
export const TABLE_IDS_MAX = 100;

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * #3729 — the body's `tableIds`: absent/null → [], else 1..100 uuids,
 * lower-cased and de-duplicated in the order given (the first table is the
 * booking's table). Anything else is `table_ids_invalid`.
 */
export function parseTableIds(
  raw: unknown,
): { ids: string[]; error: "table_ids_invalid" | null } {
  if (raw === undefined || raw === null) return { ids: [], error: null };
  if (
    !Array.isArray(raw) || raw.length < 1 || raw.length > TABLE_IDS_MAX ||
    raw.some((id) => typeof id !== "string" || !UUID_SHAPE.test(id))
  ) {
    return { ids: [], error: "table_ids_invalid" };
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of raw as string[]) {
    const lower = id.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    ids.push(lower);
  }
  return { ids, error: null };
}

const PICK_CODES = [
  "table_taken",
  "table_not_pickable",
  "table_pick_unavailable",
  "table_not_fit",
  "table_not_found",
] as const;
export type TablePickCode = typeof PICK_CODES[number];

/**
 * #3729 — the pick (one table, a preset pair or a table group) checked by the
 * database's own rule: a dry run of `issue_4490_resolve_table_pick` (the same
 * function the writer runs under the table lock), so the edge and the
 * database never disagree. "free" when it would book.
 */
export async function tablePickCheck(
  supabase: RpcClient,
  venueId: string,
  reservedForIso: string,
  partySize: number,
  tableIds: string[],
): Promise<"free" | TablePickCode> {
  const { data, error } = await supabase.rpc("issue_4490_resolve_table_pick", {
    p_venue_id: venueId,
    p_reserved_for: reservedForIso,
    p_party_size: partySize,
    p_table_ids: tableIds,
  });
  if (error !== null) {
    const msg = String((error as { message?: unknown }).message ?? "");
    const code = PICK_CODES.find((c) => msg.includes(c));
    if (code !== undefined) return code;
    console.error("[venue-reservation-create] table pick check failed", error);
    return "table_pick_unavailable";
  }
  return Array.isArray(data) && data.length > 0 ? "free" : "table_not_fit";
}
