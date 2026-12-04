/**
 * #3729 — the guest table map read (`pg_venue_available_tables`) and its row
 * mapper. Only the on-intent Guest venue chunk and Explorer's hook read this,
 * so it stays apart from guestTables.ts (read by the eager reservation bar).
 */
import type { GuestTableOption, GuestTableStatus } from "./guestTables";

const SHAPES = ["round", "rect", "booth", "sofa", "high_top"] as const;
const STATUSES: readonly GuestTableStatus[] = ["free", "taken", "not_pickable", "not_fit", "combine"];
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** One map row. An unknown status reads as taken (never pickable by mistake). */
export function mapGuestTableRow(raw: unknown): GuestTableOption | null {
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const ids = strs(r.table_ids);
  if (ids.length === 0) return null;
  const shape = SHAPES.find((s) => s === r.shape) ?? "rect";
  const status = STATUSES.find((s) => s === r.status) ?? "taken";
  return {
    kind: r.option_kind === "join" ? "join" : "table",
    tableIds: ids,
    names: strs(r.names),
    spaceId: typeof r.space_id === "string" ? r.space_id : null,
    spaceName: typeof r.space_name === "string" ? r.space_name : null,
    capacity: num(r.capacity) ?? 0,
    shape,
    planX: num(r.plan_x),
    planY: num(r.plan_y),
    planW: num(r.plan_w),
    planH: num(r.plan_h),
    rotation: num(r.plan_rotation) ?? 0,
    status,
    minSpendMinor: num(r.min_spend_minor) ?? 0,
    holdPerGuestMinor: num(r.hold_minor_per_guest),
    holdMinor: num(r.hold_minor),
  };
}

/** The smallest Supabase-client surface the read needs (each app passes its own client). */
export interface GuestTablesRpcClient {
  rpc: (name: string, params: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
}

export interface GuestTablesInput {
  venueId: string;
  date: string;
  partySize: number;
  slotStartUtc: string;
  spaceId: string | null;
}

/** The guest table map for one time. Throws `tables_request_failed` on any error. */
export async function fetchGuestTables(client: GuestTablesRpcClient, input: GuestTablesInput): Promise<GuestTableOption[]> {
  const { data, error } = await client.rpc("pg_venue_available_tables", {
    p_venue_id: input.venueId,
    p_date: input.date,
    p_party_size: input.partySize,
    p_slot_start: input.slotStartUtc,
    p_space_id: input.spaceId,
  });
  if (error !== null && error !== undefined) throw new Error("tables_request_failed");
  return (Array.isArray(data) ? data : []).map(mapGuestTableRow).filter((o): o is GuestTableOption => o !== null);
}

