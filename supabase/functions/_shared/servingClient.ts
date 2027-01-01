// Issue #4943 step 1 (A + B, "near you"): the deck's shared read, served from
// precomputed, location-keyed snapshots through the CDN.
//
// The snapshot (`serving_place_cells`, built by `issue_4943_build_serving`)
// holds, per (signal, grid cell), every servable place scoring at least the
// serving floor, as a compact ordered index. It is fetched from
// `https://host.usemingla.com/api/explore/v1/places?signal=&cell=`, one URL per
// (signal, cell), so everyone standing in the same area shares one CDN copy and
// a CDN hit costs the database nothing.
//
// Everything that depends on the person asking is applied HERE, after the
// snapshot, exactly as the legacy RPC `issue_1384_query_servable_places_by_signal`
// did it in SQL: radius (same haversine expression), mood floor, exclusions,
// price filter, order (score DESC, review_count DESC NULLS LAST, place id) and
// limit. The rows that survive are hydrated with primary-key reads of
// place_pool (the deck already made that read for phone/offset fields), split
// into id batches so the request URL never grows too large, which also
// re-checks servability so a takedown never waits for a rebuild.
//
// Invariant I-4943-A1 (rows equal the legacy RPC's rows in the legacy order) is declared in supabase/migrations/__tests__/issue_4943_serving_place_cells.implementor.pg17.test.sql.

export const SERVING_ORIGIN = 'https://host.usemingla.com';
/** A snapshot fetch slower than this is abandoned and the chip falls back to the legacy RPC. */
export const SERVING_FETCH_TIMEOUT_MS = 1500;
/** Extra rows taken from the snapshot so a place taken down since the build never leaves the deck short. */
export const HYDRATION_OVERFETCH = 10;
/** PostgREST `.in()` puts ids in the URL, which fails past a few hundred: read them in groups. */
export const HYDRATE_ID_BATCH = 100;
const HYDRATE_BATCHES_IN_FLIGHT = 6;
export const PLACE_CELL_SCORE_FLOOR = 80;
/** Radii up to this use level-0 cells (0.1 deg); larger radii use level 1 (0.5 deg). */
export const LEVEL0_MAX_RADIUS_M = 10_000;

const SIGNAL_RE = /^[a-z][a-z0-9_]{0,63}$/;
const CELL_RE = /^[01]:-?[0-9]{1,4}:-?[0-9]{1,4}$/;

/** Mirrors SQL public.issue_4943_cell_id_in_bounds. */
export function cellInBounds(cell: string): boolean {
  if (!CELL_RE.test(cell)) return false;
  const [level, la, lo] = cell.split(':').map(Number);
  return level === 0
    ? la >= -900 && la <= 900 && lo >= -1800 && lo <= 1800
    : la >= -180 && la <= 180 && lo >= -360 && lo <= 360;
}

export function cellSize(level: 0 | 1): number {
  return level === 0 ? 0.1 : 0.5;
}

/** Mirrors SQL public.issue_4943_cell_id (IEEE double division, floor). */
export function cellId(level: 0 | 1, lat: number, lng: number): string {
  const size = cellSize(level);
  return `${level}:${Math.floor(lat / size)}:${Math.floor(lng / size)}`;
}

/**
 * Every cell that can hold a place within `radiusM` metres of (lat, lng).
 * Conservative bounding box (110 km per degree, the widest latitude in the box
 * for longitude), split at the antimeridian.
 */
export function coverCells(lat: number, lng: number, radiusM: number): string[] {
  const level: 0 | 1 = radiusM <= LEVEL0_MAX_RADIUS_M ? 0 : 1;
  const size = cellSize(level);
  const dLat = radiusM / 110_000;
  const latMin = Math.max(-90, lat - dLat);
  const latMax = Math.min(90, lat + dLat);
  const maxAbsLat = Math.min(89.9, Math.max(Math.abs(latMin), Math.abs(latMax)));
  const dLng = radiusM / (110_000 * Math.cos((maxAbsLat * Math.PI) / 180));
  const segments: Array<[number, number]> = [];
  // Within reach of a pole every longitude is close: cover them all.
  if (dLng >= 180 || Math.max(Math.abs(latMin), Math.abs(latMax)) >= 89.9) {
    segments.push([-180, 180]);
  } else {
    const lo = lng - dLng;
    const hi = lng + dLng;
    if (lo < -180) {
      segments.push([-180, hi], [lo + 360, 180]);
    } else if (hi > 180) {
      segments.push([lo, 180], [-180, hi - 360]);
    } else {
      segments.push([lo, hi]);
    }
  }
  const cells = new Set<string>();
  for (let la = Math.floor(latMin / size); la <= Math.floor(latMax / size); la += 1) {
    for (const [a, b] of segments) {
      for (let lo = Math.floor(a / size); lo <= Math.floor(b / size); lo += 1) {
        cells.add(`${level}:${la}:${lo}`);
      }
    }
  }
  return [...cells].sort();
}

/** The legacy RPC's distance expression, term for term. */
export function legacyDistanceM(lat: number, lng: number, placeLat: number, placeLng: number): number {
  const rad = (deg: number) => deg * (Math.PI / 180);
  return 6371000.0 * 2.0 * Math.asin(Math.sqrt(
    Math.pow(Math.sin(rad(placeLat - lat) / 2.0), 2) +
    Math.cos(rad(lat)) *
    Math.cos(rad(placeLat)) *
    Math.pow(Math.sin(rad(placeLng - lng) / 2.0), 2),
  ));
}

/**
 * One snapshot row: [id, lat, lng, order key, review_count, passes 120 (0/1),
 * price status, min, max, currency]. The public payload carries order only: the
 * order key ranks exactly like the score (a non-public strictly increasing
 * transform) but is not a score. Real scores are read server-side at hydration.
 */
export type CellRow = [
  string, number, number, number, number | null, 0 | 1,
  string | null, number | null, number | null, string | null,
];

/** The chip floors the snapshot can answer: every row passes 80; `r[5]` says 120. */
export const SERVABLE_FLOORS = [80, 120] as const;

export interface CellSnapshot {
  contract: number;
  signal: string;
  cell: string;
  /** 'built' | 'empty' are answers; 'unbuilt' (never served by the route) is not. */
  state: 'built' | 'empty' | 'unbuilt';
  version: number | null;
  builtAt: string | null;
  rows: CellRow[];
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface PriceFilter {
  currency: string | null;
  minMinor: number | null;
  maxMinor: number | null;
  fxSnapshotId: string | null;
}

export interface ServableQuery {
  signalId: string;
  filterMin: number;
  lat: number;
  lng: number;
  radiusM: number;
  exclude: readonly string[];
  limit: number;
  price: PriceFilter;
}

export interface ServingDeps {
  fetch?: FetchLike;
  origin?: string;
  timeoutMs?: number;
  /** Service-role client (rpc + from), used for the FX projection and hydration only. */
  db: any;
}

export class ServingError extends Error {}

export function placesUrl(origin: string, signalId: string, cell: string): string {
  return `${origin}/api/explore/v1/places?cell=${encodeURIComponent(cell)}&signal=${encodeURIComponent(signalId)}`;
}

/** Fetches every cell once per (signal, cell) for one request. */
export class CellCache {
  private readonly pending = new Map<string, Promise<CellRow[]>>();
  constructor(private readonly deps: Pick<ServingDeps, 'fetch' | 'origin' | 'timeoutMs'>) {}

  rows(signalId: string, cell: string): Promise<CellRow[]> {
    if (!SIGNAL_RE.test(signalId) || !cellInBounds(cell)) {
      return Promise.reject(new ServingError(`invalid serving key ${signalId}/${cell}`));
    }
    const key = `${signalId}|${cell}`;
    let hit = this.pending.get(key);
    if (!hit) {
      const doFetch = this.deps.fetch ?? fetch;
      const url = placesUrl(this.deps.origin ?? SERVING_ORIGIN, signalId, cell);
      const timeoutMs = this.deps.timeoutMs ?? SERVING_FETCH_TIMEOUT_MS;
      hit = (async () => {
        const attempt = () =>
          doFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
        let res: Response;
        try {
          // A thrown fetch (timeout, cold route, dropped connection) is tried once
          // more; an answer the route did give is never re-asked.
          res = await attempt().catch(() => attempt());
        } catch (err) {
          throw new ServingError(`serving fetch failed for ${signalId}/${cell}: ${(err as Error)?.name ?? 'error'}`);
        }
        if (!res.ok) throw new ServingError(`serving ${res.status} for ${signalId}/${cell}`);
        let body: CellSnapshot;
        try {
          body = await res.json() as CellSnapshot;
        } catch {
          throw new ServingError(`serving body unreadable for ${signalId}/${cell}`);
        }
        if (body?.contract !== 2 || !Array.isArray(body.rows) || (body.state !== 'built' && body.state !== 'empty')) {
          throw new ServingError(`serving snapshot not usable for ${signalId}/${cell} (state ${String(body?.state)})`);
        }
        return body.rows;
      })();
      this.pending.set(key, hit);
    }
    return hit;
  }
}

function compareRows(a: CellRow, b: CellRow): number {
  if (a[3] !== b[3]) return b[3] - a[3];
  const ar = a[4];
  const br = b[4];
  if (ar !== br) {
    if (ar === null) return 1;
    if (br === null) return -1;
    return br - ar;
  }
  return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
}

interface Projected {
  status: string | null;
  currency: string | null;
  min: number | null;
  max: number | null;
}

function passesPrice(p: Projected, f: PriceFilter): boolean {
  if (p.status !== 'active' || p.currency !== f.currency) return false;
  if (p.max !== null && p.max < (f.minMinor ?? 0)) return false;
  if (f.maxMinor !== null && (p.min === null || p.min > f.maxMinor)) return false;
  return true;
}

/**
 * The legacy price predicate. Rows priced in the filter currency are decided
 * from the snapshot; rows in another currency are projected with the same
 * database function the legacy RPC used (place_discovery_range_for_viewer, via
 * its batch form), bounded to the candidates already inside the radius.
 */
async function applyPriceFilter(rows: CellRow[], f: PriceFilter, db: any): Promise<CellRow[]> {
  if (f.currency === null) return rows;
  const foreign = rows.filter((r) => r[6] === 'active' && r[9] !== f.currency).map((r) => r[0]);
  const projected = new Map<string, Projected>();
  if (foreign.length > 0) {
    const { data, error } = await db.rpc('place_discovery_ranges_for_viewer', {
      p_place_pool_ids: foreign,
      p_display_currency: f.currency,
      p_snapshot: f.fxSnapshotId,
    });
    if (error) throw new ServingError(`price projection failed: ${error.message ?? 'unknown'}`);
    for (const item of Array.isArray(data) ? data : []) {
      projected.set(item.place_pool_id, {
        status: item.price_range_status ?? null,
        currency: item.display_currency_code ?? item.source_currency_code ?? null,
        min: item.display_min_minor ?? item.source_min_minor ?? null,
        max: item.display_max_minor ?? item.source_max_minor ?? null,
      });
    }
  }
  return rows.filter((r) => {
    if (r[6] !== 'active') return false;
    if (r[9] === f.currency) {
      return passesPrice({ status: r[6], currency: r[9], min: r[7], max: r[8] }, f);
    }
    const p = projected.get(r[0]);
    return p !== undefined && passesPrice(p, f);
  });
}

/** Snapshot rows -> the legacy RPC's candidate rows, ordered and limited (no hydration). */
export async function selectServableRows(
  q: ServableQuery,
  cache: CellCache,
  db: any,
  overfetch = 0,
): Promise<CellRow[]> {
  if (!(SERVABLE_FLOORS as readonly number[]).includes(q.filterMin)) {
    throw new ServingError(`filter_min ${q.filterMin} is not a floor the snapshot answers (${SERVABLE_FLOORS.join(', ')})`);
  }
  const needs120 = q.filterMin === 120;
  const cells = coverCells(q.lat, q.lng, q.radiusM);
  const perCell = await Promise.all(cells.map((cell) => cache.rows(q.signalId, cell)));
  const exclude = new Set(q.exclude);
  const inRange: CellRow[] = [];
  for (const rows of perCell) {
    for (const r of rows) {
      if (needs120 && r[5] !== 1) continue;
      if (exclude.has(r[0])) continue;
      if (!(legacyDistanceM(q.lat, q.lng, r[1], r[2]) <= q.radiusM)) continue;
      inRange.push(r);
    }
  }
  const priced = await applyPriceFilter(inRange, q.price, db);
  priced.sort(compareRows);
  return priced.slice(0, Math.max(0, q.limit) + Math.max(0, overfetch));
}

const HYDRATE_COLUMNS = [
  'id', 'google_place_id', 'name', 'address', 'lat', 'lng', 'rating', 'review_count',
  'price_level', 'price_range_start_cents', 'price_range_end_cents', 'opening_hours',
  'website', 'photos', 'stored_photo_urls', 'types', 'primary_type', 'generative_summary',
  'ai_signal_scores', 'utc_offset_minutes', 'national_phone_number', 'country_code',
  'is_servable', 'is_active',
].join(', ');

/** Same rule as SQL public.issue_4490_place_is_servable. */
export function placeIsServable(p: { is_servable?: unknown; is_active?: unknown; stored_photo_urls?: unknown }): boolean {
  const photos = p.stored_photo_urls;
  return p.is_servable === true && p.is_active === true && Array.isArray(photos) && photos.length > 0 &&
    !(photos.length === 1 && photos[0] === '__backfill_failed__');
}

function aiScoreRaw(slice: unknown): number | null {
  if (!slice || typeof slice !== 'object') return null;
  const v = (slice as Record<string, unknown>).score_0_to_100;
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

type Limit = <T>(run: () => PromiseLike<T>) => Promise<T>;

/**
 * Lets at most `max` of the runs handed to it be in flight at once. Once a run
 * fails, nothing still queued is started: it fails with that first error.
 */
function inFlightLimit(max: number): Limit {
  let free = max;
  const waiting: Array<() => void> = [];
  let failed: { error: unknown } | null = null;
  return async (run) => {
    if (free > 0) free -= 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      if (failed) throw failed.error;
      return await run();
    } catch (error) {
      failed ??= { error };
      throw error;
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}

/**
 * Runs `read` over `ids` in groups of at most HYDRATE_ID_BATCH, under the
 * caller's shared in-flight limit, and returns every group's answer in id order.
 * Rejects on the first group that throws, or answers with an error (as a
 * ServingError starting with `failure`).
 */
export function readInIdBatches<T extends { error?: { message?: string } | null }>(
  ids: readonly string[],
  failure: string,
  read: (batch: string[]) => PromiseLike<T>,
  limit: Limit = inFlightLimit(HYDRATE_BATCHES_IN_FLIGHT),
): Promise<T[]> {
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += HYDRATE_ID_BATCH) batches.push(ids.slice(i, i + HYDRATE_ID_BATCH));
  return Promise.all(batches.map((batch) =>
    limit(async () => {
      const answer = await read(batch);
      if (answer.error) throw new ServingError(`${failure}: ${answer.error.message ?? 'unknown'}`);
      return answer;
    })
  ));
}

/**
 * Primary-key reads of place_pool for every selected row of every chip and
 * place_scores reads per signal for exactly that signal's kept places (both in
 * id batches), then the legacy RPC's row shape. Scores come from here, never
 * from the public snapshot. Any failed batch fails the whole lookup.
 */
export async function hydrateServableRows(
  db: any,
  selections: Array<{ signalId: string; filterMin?: number; rows: CellRow[] }>,
): Promise<Array<Array<Record<string, unknown>>>> {
  const ids = [...new Set(selections.flatMap((s) => s.rows.map((r) => r[0])))];
  const byId = new Map<string, Record<string, unknown>>();
  const scoreOf = new Map<string, { score: number; contributions: unknown }>();
  if (ids.length > 0) {
    // Scores: one read per signal, for exactly the places kept under it.
    const idsBySignal = new Map<string, Set<string>>();
    for (const s of selections) {
      const set = idsBySignal.get(s.signalId) ?? new Set<string>();
      for (const r of s.rows) set.add(r[0]);
      idsBySignal.set(s.signalId, set);
    }
    // One limit for the whole lookup: places and every signal's scores share it.
    const limit = inFlightLimit(HYDRATE_BATCHES_IN_FLIGHT);
    const [placeReads, scoreReads] = await Promise.all([
      readInIdBatches<any>(ids, 'hydration failed', (batch) => db.from('place_pool').select(HYDRATE_COLUMNS).in('id', batch), limit),
      Promise.all([...idsBySignal.entries()].map(([signal, set]) =>
        readInIdBatches<any>([...set], 'score read failed', (batch) =>
          db.from('place_scores').select('place_id, signal_id, score, contributions').eq('signal_id', signal).in('place_id', batch), limit)
      )),
    ]) as [any[], any[][]];
    const scoreRows: any[] = [];
    for (const scores of scoreReads.flat()) {
      scoreRows.push(...(Array.isArray(scores.data) ? scores.data : []));
    }
    for (const places of placeReads) {
      for (const p of Array.isArray(places.data) ? places.data : []) byId.set(p.id, p);
    }
    for (const sc of scoreRows) {
      const key = `${sc.signal_id}|${sc.place_id}`;
      const score = Number(sc.score);
      const prev = scoreOf.get(key);
      if (!prev || score > prev.score) scoreOf.set(key, { score, contributions: sc.contributions ?? null });
    }
  }
  return selections.map(({ signalId, filterMin, rows }) => rows.flatMap((r) => {
    const p = byId.get(r[0]);
    if (!p || !placeIsServable(p)) return [];
    const sc = scoreOf.get(`${signalId}|${r[0]}`);
    // A score removed or lowered below the chip floor since the build is not served.
    if (!sc || sc.score < (filterMin ?? PLACE_CELL_SCORE_FLOOR)) return [];
    const slice = (p.ai_signal_scores as Record<string, unknown> | null)?.[signalId] ?? null;
    return [{
      place_id: p.id,
      google_place_id: p.google_place_id ?? null,
      name: p.name ?? null,
      address: p.address ?? null,
      lat: p.lat,
      lng: p.lng,
      rating: p.rating ?? null,
      review_count: p.review_count ?? null,
      price_level: p.price_level ?? null,
      price_range_start_cents: p.price_range_start_cents ?? null,
      price_range_end_cents: p.price_range_end_cents ?? null,
      opening_hours: p.opening_hours ?? null,
      website: p.website ?? null,
      photos: p.photos ?? null,
      stored_photo_urls: p.stored_photo_urls ?? null,
      types: p.types ?? null,
      primary_type: p.primary_type ?? null,
      generative_summary: p.generative_summary ?? null,
      signal_score: sc.score,
      signal_contributions: sc.contributions,
      ai_reasoning: slice,
      ai_score_raw: aiScoreRaw(slice),
      utc_offset_minutes: p.utc_offset_minutes ?? null,
      national_phone_number: p.national_phone_number ?? null,
      country_code: p.country_code ?? null,
    }];
  }));
}
