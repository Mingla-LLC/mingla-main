// #4856 Spec Amendment 2, Step A — the brand's own past demand, read-only.
//
// Ari works out expected turnout from what the brand has actually drawn before.
// This module reads the authenticated brand's last past published offerings of
// ONE offering type and returns their demand in that type's own unit:
//   • event      → tickets sold × admits_count (valid + used; void excluded)
//   • rsvp       → "going" RSVPs + their plus-ones
//   • experience → bookings per SESSION (one value per past event_dates row)
//
// Service-role and read-only. The brand id always comes from the app-lane auth
// (never from the request input), so another brand's offerings are never read.
// Indexes used: events(brand_id) WHERE deleted_at IS NULL, event_dates(event_id),
// tickets(event_id), event_rsvps(event_id), orders primary key.

export type OfferingType = "event" | "rsvp" | "experience";
export const OFFERING_TYPES: readonly OfferingType[] = ["event", "rsvp", "experience"];

/** Up to this many past offerings feed the history (spec: "last 10"). */
export const BRAND_HISTORY_LIMIT = 10;
/** No-show caution gate: ≥ 2 past RSVPs that scanned, each with ≥ 20 going. */
export const CHECKIN_GATE_MIN_OFFERINGS = 2;
export const CHECKIN_GATE_MIN_GOING = 20;

/** One past offering's demand, already in the type's unit. */
export interface OfferingDemand {
  eventId: string;
  city: string | null;
  endedAt: string; // ISO of the offering's last session end
  /** One value per offering (event/rsvp) or one per past session (experience). */
  values: number[];
  /** Units that were scanned at the door (tickets used / RSVPs checked in). */
  scanned: number;
  /** Total demand units of this offering (sum of values). */
  demand: number;
}

export interface BrandHistory {
  n: number;
  median: number;
  p25: number;
  p75: number;
  min: number;
  max: number;
  same_city_n: number;
  last_at: string | null;
  checkins: { offerings_with_scans: number; scanned: number; demand: number };
  /** Present only when the RSVP no-show gate passes (brand fact, never a benchmark). */
  checkin_rate_pct: number | null;
}

export const EMPTY_BRAND_HISTORY: BrandHistory = {
  n: 0,
  median: 0,
  p25: 0,
  p75: 0,
  min: 0,
  max: 0,
  same_city_n: 0,
  last_at: null,
  checkins: { offerings_with_scans: 0, scanned: 0, demand: 0 },
  checkin_rate_pct: null,
};

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const v = sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  return Math.round(v * 10) / 10;
}

const sameCity = (a: string | null, b: string): boolean =>
  a !== null && a.trim().toLowerCase().split(",")[0] === b.trim().toLowerCase().split(",")[0];

/** Pure: summarise past offerings (newest first) into the history the model and guardrails read. */
export function summarizeBrandHistory(
  offerings: OfferingDemand[],
  type: OfferingType,
  city: string,
): BrandHistory {
  const recent = [...offerings]
    .sort((a, b) => b.endedAt.localeCompare(a.endedAt))
    .slice(0, BRAND_HISTORY_LIMIT);
  const values = recent.flatMap((o) => o.values).filter((v) => Number.isFinite(v) && v >= 0);
  // A history with no demand at all (e.g. experiences with zero bookings so far)
  // is not usable ground truth: clamping to it would force a "0–0" read.
  if (recent.length === 0 || values.length === 0 || values.every((v) => v === 0)) {
    return { ...EMPTY_BRAND_HISTORY };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const scannedOfferings = recent.filter((o) => o.scanned > 0);
  const gated = type === "rsvp"
    ? scannedOfferings.filter((o) => o.demand >= CHECKIN_GATE_MIN_GOING)
    : [];
  const gatedDemand = gated.reduce((s, o) => s + o.demand, 0);
  const checkin_rate_pct = gated.length >= CHECKIN_GATE_MIN_OFFERINGS && gatedDemand > 0
    ? Math.min(100, Math.round((gated.reduce((s, o) => s + o.scanned, 0) / gatedDemand) * 100))
    : null;
  return {
    // n counts offerings for event/rsvp and sessions for experiences (the unit's sample size).
    n: values.length,
    median: quantile(sorted, 0.5),
    p25: quantile(sorted, 0.25),
    p75: quantile(sorted, 0.75),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    same_city_n: recent.filter((o) => sameCity(o.city, city)).length,
    last_at: recent[0].endedAt,
    checkins: {
      offerings_with_scans: scannedOfferings.length,
      scanned: scannedOfferings.reduce((s, o) => s + o.scanned, 0),
      demand: scannedOfferings.reduce((s, o) => s + o.demand, 0),
    },
    checkin_rate_pct,
  };
}

// deno-lint-ignore no-explicit-any
type ServiceClient = any;
type Row = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

async function rows(query: PromiseLike<{ data: unknown; error: unknown }>, label: string): Promise<Row[]> {
  const { data, error } = await query;
  if (error) {
    // Constitution 3: logged, never silent. The caller treats history as absent.
    throw new Error(`[turnoutBrandHistory] ${label} read failed: ${String((error as { message?: string }).message ?? error)}`);
  }
  return Array.isArray(data) ? (data as Row[]) : [];
}

/**
 * Read the brand's past offerings of `type` and summarise them. Throws on a read
 * error (the caller logs it and proceeds without history — never invents one).
 */
export async function loadBrandHistory(
  supabase: ServiceClient,
  brandId: string,
  type: OfferingType,
  city: string,
  now = Date.now(),
): Promise<BrandHistory> {
  const events = await rows(
    supabase
      .from("events")
      .select("id,city,brand_id,event_type,status")
      .eq("brand_id", brandId)
      .eq("event_type", type)
      .in("status", ["live", "scheduled"])
      .is("deleted_at", null)
      .not("published_at", "is", null)
      .order("published_at", { ascending: false })
      .limit(50),
    "events",
  );
  // Belt and braces: never count a row that is not this brand's or this type's.
  const own = events.filter((e) => e.brand_id === brandId && e.event_type === type && str(e.id) !== null);
  if (own.length === 0) return { ...EMPTY_BRAND_HISTORY };
  const ids = own.map((e) => e.id as string);

  const dates = await rows(
    supabase.from("event_dates").select("id,event_id,end_at,status").in("event_id", ids),
    "event_dates",
  );
  const nowIso = new Date(now).toISOString();
  const datesByEvent = new Map<string, Row[]>();
  for (const d of dates) {
    const eid = str(d.event_id);
    if (eid === null || d.status === "cancelled") continue;
    (datesByEvent.get(eid) ?? datesByEvent.set(eid, []).get(eid)!).push(d);
  }
  // Past = the offering's LAST session has ended.
  const past = own
    .map((e) => {
      const ds = datesByEvent.get(e.id as string) ?? [];
      const ends = ds.map((d) => str(d.end_at)).filter((v): v is string => v !== null).sort();
      const last = ends[ends.length - 1];
      return last !== undefined && last < nowIso ? { e, ds, last } : null;
    })
    .filter((x): x is { e: Row; ds: Row[]; last: string } => x !== null)
    .sort((a, b) => b.last.localeCompare(a.last))
    .slice(0, BRAND_HISTORY_LIMIT);
  if (past.length === 0) return { ...EMPTY_BRAND_HISTORY };
  const pastIds = past.map((p) => p.e.id as string);

  const offerings: OfferingDemand[] = [];
  if (type === "rsvp") {
    const rsvps = await rows(
      supabase
        .from("event_rsvps")
        .select("event_id,plus_count,checked_in_at,rsvp_status")
        .in("event_id", pastIds)
        .eq("rsvp_status", "going"),
      "event_rsvps",
    );
    for (const p of past) {
      const mine = rsvps.filter((r) => r.event_id === p.e.id && r.rsvp_status === "going");
      const demand = mine.reduce((s, r) => s + 1 + Math.max(0, num(r.plus_count, 0)), 0);
      const scanned = mine
        .filter((r) => str(r.checked_in_at) !== null)
        .reduce((s, r) => s + 1 + Math.max(0, num(r.plus_count, 0)), 0);
      offerings.push({ eventId: p.e.id as string, city: str(p.e.city), endedAt: p.last, values: [demand], scanned, demand });
    }
  } else {
    const tickets = await rows(
      supabase
        .from("tickets")
        .select("event_id,order_id,admits_count,status,used_at")
        .in("event_id", pastIds)
        .in("status", ["valid", "used"]),
      "tickets",
    );
    const counted = tickets.filter((t) => t.status === "valid" || t.status === "used");
    let sessionOf = new Map<string, string>();
    if (type === "experience") {
      const orderIds = [...new Set(counted.map((t) => str(t.order_id)).filter((v): v is string => v !== null))];
      if (orderIds.length > 0) {
        const orders = await rows(
          supabase.from("orders").select("id,event_date_id").in("id", orderIds),
          "orders",
        );
        sessionOf = new Map(
          orders
            .filter((o) => str(o.id) !== null && str(o.event_date_id) !== null)
            .map((o) => [o.id as string, o.event_date_id as string]),
        );
      }
    }
    for (const p of past) {
      const mine = counted.filter((t) => t.event_id === p.e.id);
      const units = (t: Row) => Math.max(1, num(t.admits_count, 1));
      const demand = mine.reduce((s, t) => s + units(t), 0);
      const scanned = mine.filter((t) => t.status === "used" || str(t.used_at) !== null)
        .reduce((s, t) => s + units(t), 0);
      let values = [demand];
      if (type === "experience") {
        const pastSessions = p.ds.filter((d) => (str(d.end_at) ?? "9999") < nowIso);
        values = pastSessions.map((d) =>
          mine.filter((t) => sessionOf.get(String(t.order_id)) === d.id).reduce((s, t) => s + units(t), 0)
        );
      }
      offerings.push({ eventId: p.e.id as string, city: str(p.e.city), endedAt: p.last, values, scanned, demand });
    }
  }
  return summarizeBrandHistory(offerings, type, city);
}
