// Issue #4943 step 1 (A + B, Discover): the Discover lists, their filter
// counts and the city context, answered from a per-city snapshot instead of
// discover_v2_items / discover_v2_facets / discover_v2_city_context.
//
// The snapshot (serving_discover_snapshots, built by issue_4943_build_discover)
// is per server-defined Discover city and is a SUPERSET: every row a device
// within reach of the city centre could be shown, each with the place facts the
// legacy SQL tests (city names, a point, stop points, online) plus the city
// context's candidates. It is fetched from the CDN route
// https://host.usemingla.com/api/explore/v1/discover?country=&name=.
//
// localizeDiscoverSnapshot applies the person's EXACT coordinates and city name
// with the legacy rules (discover_v2_event_base: city, online or 50 km
// geodesic; the experiences pool: first stop's city or a stop within 50 km;
// venue candidates: city or 50 km, less venues the person's Stays list; Stays
// rooms: city or 100 km; the city context's majority time zone and currency).
// A row on the radius edge closer than the arithmetic can settle throws
// SnapshotCannotAnswer, and the request uses the legacy RPC.
//
// Everything that depends on the moment or the filters is then decided HERE,
// with the legacy SQL's rules term for term:
//   * each card's date for the selected window is the first stored date that
//     starts inside the window and has not ended (discover_v2_items 'dated');
//   * party, vibe and music filters keep an event whose tags overlap the
//     selection (discover_v2_event_base);
//   * a price filter keeps an event whose card-date price option is selected
//     (discover_v2_price_option / discover_v2_price_matches);
//   * every facet option is counted with its own group replaced by that one
//     option, and offered only when it is possible with no filters
//     (discover_v2_facets_exact + discover_v2_option_count);
//   * JSON objects are emitted in jsonb key order, so the answer is the same
//     bytes the RPC returned.
// The windows themselves come from discover_v2_window (a pure function, no
// table reads). A question the snapshot cannot answer exactly throws
// SnapshotCannotAnswer, and the caller uses the legacy RPC for that request.
//
// MINGLA-INVARIANT: I-4943-DISCOVER-A1 | issue #4943 | for the same place, time zone, filters, currency and moment, discoverEventsFacets / discoverEventsItems / discoverContext (and the other kinds) over localizeDiscoverSnapshot(city snapshot built at that moment, place) return the discover_v2_facets / discover_v2_items / discover_v2_city_context answers byte for byte (proven against pg17 in discover-merged-events/__tests__/issue_4943_discover_snapshot_parity.test.ts).

export const DISCOVER_SNAPSHOT_CONTRACT = 2;

/** Place facts: city names (n), a point measured geodesic (g, with error bound u km), points measured haversine (h), the radius (r km), online (o). */
export interface GeoFacts {
  n?: string[];
  g?: [number, number];
  h?: Array<[number, number]>;
  r?: number;
  o?: boolean;
  u?: number;
}

/** A discover_v2_city_context candidate: kind, item, time zone, currency, place facts and the point its distance is measured from. */
export interface SnapshotCtxRow {
  k: string;
  i: string;
  tz?: string;
  cur?: string;
  m?: GeoFacts;
  d?: GeoFacts;
}

/** [startsAtUtc, endsAtUtc, occurrence timezone, listMinor, priceMinMinor, saleMinor, saleEndsAt] */
export type SnapshotDate = [string, string, string | null, number | null, number | null, number | null, string | null];

export interface SnapshotEvent {
  id: string;
  type: string;
  currency: string | null;
  timezone: string | null;
  partyTypes: string[];
  vibeTags: string[];
  musicGenres: string[];
  brand: { id: string | null; slug: string | null; name: string | null; photoUrl: string | null };
  title: string | null;
  coverUrl: string | null;
  coverType: string | null;
  venueOrPlace: string | null;
  slug: string | null;
  dates: SnapshotDate[];
  more: boolean;
  /** Set when the event has more dates than were kept: the kept dates are complete up to here. */
  coveredUntil: string | null;
  geo?: GeoFacts;
}

/** A trip as discover_v2_items('trips') lists it with no filters (the anchor's country). */
export interface SnapshotTrip {
  id: string;
  slug: string | null;
  brand: { id: string | null; slug: string | null; name: string | null; photoUrl: string | null };
  title: string | null;
  coverUrl: string | null;
  coverType: string | null;
  timezone: string | null;
  currency: string | null;
  destination: string | null;
  leavingFrom: string | null;
  destinationText: string | null;
  startsAtUtc: string;
  endsAtUtc: string;
  bookingDeadline: string | null;
  listMinor: number | null;
  saleMinor: number | null;
  saleEndsAt: string | null;
}

/** [startsAtUtc, endsAtUtc, occurrence timezone, listMinor, saleMinor, saleEndsAt, hasFree] */
export type ExperienceDate = [string, string, string | null, number | null, number | null, string | null, boolean | null];

export interface SnapshotExperience {
  id: string;
  slug: string | null;
  brand: { id: string | null; slug: string | null; name: string | null; photoUrl: string | null };
  title: string | null;
  coverUrl: string | null;
  coverType: string | null;
  timezone: string | null;
  currency: string | null;
  intents: string[];
  canCollect: boolean;
  firstPlace: string | null;
  stops: number;
  dates: ExperienceDate[];
  more: boolean;
  coveredUntil: string | null;
  geo?: GeoFacts;
}

/** A venue as issue_4490_discover_venues_filtered lists it, with its card facts rendered at build time. */
export interface SnapshotVenue {
  venueId: string;
  brand: { id: string | null; slug: string | null; name: string | null; photoUrl: string | null };
  venueSlug: string | null;
  venueName: string | null;
  venueType: string | null;
  city: string | null;
  createdAt: string;
  timezone: string | null;
  coverUrl: string | null;
  coverType: string | null;
  coverHue: number | null;
  facts: Record<string, unknown> | null;
  currency?: string | null;
  /** A stay venue with active settings and a live room (venue candidates leave it out when the person's Stays list it). */
  stayLive?: boolean;
  geo?: GeoFacts;
}

/**
 * One legacy eligible_rooms row (venue x room offering x price x policy x cover)
 * with its answers only: `available[checkIn]` is 8 characters, '1' where the
 * row is bookable for that many guests (1-8) with that check-in ('none' = no
 * check-in), computed by discover_v2_stay_room_available at build time. The
 * moments those answers can change bound the snapshot's validity.
 */
export interface SnapshotStayRow {
  venueId: string;
  brand: { id: string | null; slug: string | null; name: string | null; photoUrl: string | null };
  venueSlug: string | null;
  venueName: string | null;
  city: string | null;
  coverMediaUrl: string | null;
  coverMediaType: string | null;
  currency: string | null;
  createdAt: string;
  propertyKind: string | null;
  timezone: string;
  offeringId: string;
  amountMinor: number;
  coverPath: string | null;
  available: Record<string, string>;
  geo?: GeoFacts;
}

export interface DiscoverSnapshot {
  context: { supplyTz: string | null; majorityCurrency: string | null };
  /** The city snapshot's centre and how far from it a device is answered (absent once localized). */
  city?: { lat: number; lng: number; reachKm: number };
  ctx?: SnapshotCtxRow[];
  stays?: SnapshotStayRow[] | null;
  venues?: SnapshotVenue[] | null;
  venueChipKeys?: string[];
  trips?: SnapshotTrip[];
  tripMeta?: Record<string, unknown>;
  experiences?: SnapshotExperience[];
  cityKey: string;
  totals: Record<string, number>;
  venuesKind: boolean;
  /** Undefined in a localized city snapshot: a city with nothing to show uses the legacy RPC. */
  nearestCity?: unknown;
  staysEnabled: boolean;
  events: SnapshotEvent[];
}

export class SnapshotCannotAnswer extends Error {}

/** discover_v2_nearest_city is not in a city snapshot: a city showing nothing is answered by the legacy RPC. */
function nearestCity(snap: DiscoverSnapshot): unknown {
  if (snap.nearestCity === undefined) throw new SnapshotCannotAnswer('nothing to show here: nearest city needed');
  return snap.nearestCity ?? null;
}

/** Windows as discover_v2_window returns them (tstzrange text), by 'when'. */
export interface DiscoverWindows {
  tm_horizon_120: string;
  tomorrow: string;
  weekend: string;
  this_month?: string;
  next_month?: string;
}

type Range = { lo: number; hi: number };

export function parseRange(value: string): Range {
  const m = /^[[(]"?([^",]+)"?,"?([^"\])]+)"?[\])]$/.exec(value);
  if (!m) throw new SnapshotCannotAnswer(`unreadable window ${value}`);
  return { lo: parsePgTimestamp(m[1]), hi: parsePgTimestamp(m[2]) };
}

/** PostgreSQL timestamptz text ("2026-12-18 05:00:00.123456+00", or jsonb "…T…+00:00") to epoch ms. */
export function parsePgTimestamp(text: string): number {
  let t = text.trim().replace(' ', 'T');
  const tz = /([+-]\d{2})(:?\d{2})?$/.exec(t);
  if (tz && !tz[2]) t = `${t}:00`;
  // Keep microseconds as a fraction of a millisecond.
  const frac = /\.(\d+)/.exec(t);
  const ms = Date.parse(t.replace(/\.\d+/, ''));
  if (!Number.isFinite(ms)) throw new SnapshotCannotAnswer(`unreadable timestamp ${text}`);
  return frac ? ms + Number(`0.${frac[1]}`) * 1000 : ms;
}

/** jsonb object key order: shorter keys first, then bytewise. */
export function jsonbOrder<T>(value: T): T {
  if (Array.isArray(value)) return value.map(jsonbOrder) as unknown as T;
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => {
      const la = new TextEncoder().encode(a).length;
      const lb = new TextEncoder().encode(b).length;
      if (la !== lb) return la - lb;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  return Object.fromEntries(entries.map(([k, v]) => [k, jsonbOrder(v)])) as T;
}

type Filters = Record<string, unknown>;

const PARTY = ['birthday-party','rooftop-party','club-night','house-party','warehouse-party','beach-party','pool-party','boat-party','themed-party','corporate-event','graduation-party','holiday-party','networking-event','rave','festival','exhibition','opening','talk','workshop','screening','class','kids-family','market','tour','performance','tasting'];
const VIBE = ['energetic','chill','intimate','wild','classy','casual','upscale','underground','mainstream','artsy','social','exclusive','laid-back','vibrant','retro','futuristic'];
const MUSIC = ['electronic-edm','house','hiphop-rap','pop','rock','latin','afrobeats','afro-house','amapiano','gospel','rnb-soul','disco-funk','reggae-dancehall','indie','country','jazz','classical','mixed-variety'];
/** The events facet groups exactly as discover_v2_facets_exact lists them (pinned by the pg17 suite). */
export const EVENT_FACET_GROUPS: ReadonlyArray<{ id: string; key: string; multi: boolean; candidates: readonly string[] }> = [
  { id: 'when', key: 'when', multi: false, candidates: ['tomorrow', 'weekend'] },
  { id: 'partyType', key: 'partyTypes', multi: true, candidates: PARTY },
  { id: 'vibe', key: 'vibeTags', multi: true, candidates: VIBE },
  { id: 'music', key: 'musicGenres', multi: true, candidates: MUSIC },
];

function arr(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v)) : [];
}

/** discover_v2_price_option, for events. */
export function priceOption(
  kind: 'events' | 'experiences', eventType: string, currency: string | null,
  priceMinor: number | null, hasFree: boolean, catalog: unknown,
): string | null {
  if (eventType === 'rsvp') return 'free_rsvp';
  if (hasFree) return kind === 'experiences' ? 'free' : 'free_ticket';
  if (priceMinor === null || priceMinor === undefined || !currency) return null;
  const edges = (catalog as Record<string, Record<string, unknown>> | null)?.[kind]?.[currency.toUpperCase()];
  // As in SQL: a currency missing from the catalog (SQL NULL) falls through to
  // band_1 (jsonb_typeof(NULL) <> 'array' is NULL, not true); a present
  // non-array value returns no option.
  if (edges === undefined) return 'band_1';
  if (!Array.isArray(edges)) return null;
  const band = edges.filter((edge) => priceMinor >= Math.trunc(Number(edge))).length + 1;
  return `band_${band}`;
}

interface Ctx {
  now: number;
  windows: Record<string, Range>;
  catalog: unknown;
}

/** The card's date for the window: the first stored date inside it that has not ended. */
function cardDate<D extends [string, string, ...unknown[]]>(
  ev: { id: string; dates: D[]; more: boolean; coveredUntil: string | null },
  window: Range,
  now: number,
  endStrict = false,
): D | null {
  for (const d of ev.dates) {
    const start = parsePgTimestamp(d[0]);
    const end = parsePgTimestamp(d[1]);
    if (start >= window.lo && start < window.hi && (endStrict ? end > now : end >= now)) return d;
  }
  if (ev.more) {
    const covered = ev.coveredUntil ? parsePgTimestamp(ev.coveredUntil) : -Infinity;
    if (window.hi > covered) throw new SnapshotCannotAnswer(`event ${ev.id} has dates past the snapshot in this window`);
  }
  return null;
}

function overlaps(tags: string[], selected: string[]): boolean {
  return selected.length === 0 || tags.some((t) => selected.includes(t));
}

/** The event and its card date when it is in the list for these filters, else null. */
function match(ev: SnapshotEvent, f: Filters, ctx: Ctx): SnapshotDate | null {
  if (!overlaps(ev.partyTypes, arr(f.partyTypes))) return null;
  if (!overlaps(ev.vibeTags, arr(f.vibeTags))) return null;
  if (!overlaps(ev.musicGenres, arr(f.musicGenres))) return null;
  const when = typeof f.when === 'string' && f.when !== '' ? f.when : 'tm_horizon_120';
  const window = ctx.windows[when];
  if (!window) throw new SnapshotCannotAnswer(`no window for ${when}`);
  const d = cardDate(ev, window, ctx.now);
  if (!d) return null;
  const price = arr(f.price);
  if (price.length > 0) {
    const option = priceOption('events', ev.type, ev.currency, d[3], d[4] === 0, f._priceCatalog ?? {});
    if (option === null || !price.includes(option)) return null;
  }
  return d;
}

function count(snap: DiscoverSnapshot, f: Filters, ctx: Ctx): number {
  let n = 0;
  for (const ev of snap.events) if (match(ev, f, ctx)) n += 1;
  return n;
}

function makeCtx(now: Date, windows: DiscoverWindows): Ctx {
  return {
    now: now.getTime(),
    windows: Object.fromEntries(Object.entries(windows).map(([k, v]) => [k, parseRange(v)])),
    catalog: null,
  };
}

/** discover_v2_city_context(names, lat, lng, r, deviceTz). */
export function discoverContext(snap: DiscoverSnapshot, deviceTz: string | null | undefined) {
  const device = deviceTz && deviceTz !== '' ? deviceTz : null;
  return jsonbOrder({
    tz: snap.context.supplyTz ?? device ?? 'UTC',
    tzSource: snap.context.supplyTz ? 'supply' : device ? 'device' : 'utc',
    majorityCurrency: snap.context.majorityCurrency ?? null,
  });
}

function card(ev: SnapshotEvent, d: SnapshotDate) {
  const rsvp = ev.type === 'rsvp';
  return {
    source: 'mingla',
    kind: rsvp ? 'rsvp' : 'event',
    id: ev.id,
    brand: ev.brand,
    title: ev.title,
    coverUrl: ev.coverUrl,
    coverType: ev.coverType,
    coverHue: 24,
    startsAtUtc: d[0],
    endsAtUtc: d[1],
    timezone: d[2] ?? ev.timezone ?? 'UTC',
    meta: { venueOrPlace: ev.venueOrPlace },
    price: {
      currency: ev.currency,
      listMinor: d[3],
      saleMinor: d[5],
      saleEndsAt: d[6],
      isFree: rsvp || d[4] === 0,
      unit: 'each',
    },
    route: { pathname: rsvp ? '/rsvp/[slug]' : '/event/[slug]', params: { slug: ev.slug } },
  };
}

/** discover_v2_items('events', …, filters, offset, limit). */
export function discoverEventsItems(
  snap: DiscoverSnapshot,
  args: { filters: Filters; now: Date; windows: DiscoverWindows; offset: number; limit: number },
) {
  const ctx = makeCtx(args.now, args.windows);
  const rows: Array<{ ev: SnapshotEvent; d: SnapshotDate; start: number }> = [];
  for (const ev of snap.events) {
    const d = match(ev, args.filters, ctx);
    if (d) rows.push({ ev, d, start: parsePgTimestamp(d[0]) });
  }
  rows.sort((a, b) => a.start - b.start || (a.ev.id < b.ev.id ? -1 : a.ev.id > b.ev.id ? 1 : 0));
  const offset = Math.max(args.offset, 0);
  const limit = Math.min(Math.max(args.limit, 1), 50);
  const page = rows.slice(offset, offset + limit);
  return jsonbOrder({
    items: page.map(({ ev, d }) => card(ev, d)),
    total: page.length > 0 ? rows.length : 0,
    facetOptions: {},
  });
}

/** discover_v2_facets(names, lat, lng, r, tz, 'events', filters, currency). */
export function discoverEventsFacets(
  snap: DiscoverSnapshot,
  args: { filters: Filters; now: Date; windows: DiscoverWindows; currency: string },
) {
  const ctx = makeCtx(args.now, args.windows);
  const f = args.filters;
  const base: Filters = { _countryCode: f._countryCode ?? null, _priceCatalog: f._priceCatalog ?? {} };
  const replace = (from: Filters, key: string, option: string, multi: boolean): Filters => {
    const next: Filters = { ...from };
    delete next[key];
    next[key] = multi ? [option] : option;
    return next;
  };

  const kinds = kindTotals(snap, base, ctx);
  const allZero = Object.values(kinds).every((k) => k.total <= 0);
  const selected = count(snap, f, ctx);

  const groups: unknown[] = [];
  for (const g of EVENT_FACET_GROUPS) {
    const options: unknown[] = [];
    for (const option of g.candidates) {
      if (count(snap, replace(base, g.key, option, g.multi), ctx) > 0) {
        options.push({ id: option, count: count(snap, replace(f, g.key, option, g.multi), ctx) });
      }
    }
    if (options.length > 0) groups.push({ id: g.id, multi: g.multi, options });
  }
  const priceOptions: unknown[] = [];
  const priceIds = ['free_rsvp', 'free_ticket'];
  const edges = (f._priceCatalog as Record<string, Record<string, unknown>> | undefined)?.events?.[args.currency.toUpperCase()];
  if (Array.isArray(edges)) for (let i = 1; i <= edges.length + 1; i += 1) priceIds.push(`band_${i}`);
  for (const option of priceIds) {
    if (count(snap, replace(base, 'price', option, true), ctx) > 0) {
      priceOptions.push({ id: option, count: count(snap, replace(f, 'price', option, true), ctx) });
    }
  }
  if (priceOptions.length > 0) groups.push({ id: 'price', multi: true, options: priceOptions });

  return jsonbOrder({
    cityKey: snap.cityKey,
    kinds,
    selected: { kind: 'events', total: selected, minglaTotal: selected },
    groups,
    nearestCity: allZero ? nearestCity(snap) : null,
    stays: { enabled: snap.staysEnabled },
  });
}

// ── Fetching the snapshot through the CDN route ─────────────────────────────

export const DISCOVER_SNAPSHOT_ORIGIN = 'https://host.usemingla.com';
export const DISCOVER_SNAPSHOT_TIMEOUT_MS = 1500;

export interface DiscoverCityKey {
  name: string;
  country: string;
}

export class SnapshotUnavailable extends Error {
  constructor(message: string, readonly notReady = false) {
    super(message);
  }
}

export function discoverSnapshotUrl(origin: string, city: DiscoverCityKey): string {
  const q = new URLSearchParams();
  q.set('country', city.country);
  q.set('name', city.name);
  return `${origin}/api/explore/v1/discover?${q.toString()}`;
}

/**
 * The city snapshot, or SnapshotUnavailable (route error, timeout, unreadable
 * body, not a Discover city, not built yet or expired) so the caller answers
 * from the legacy RPC.
 */
export async function fetchDiscoverSnapshot(
  city: DiscoverCityKey,
  deps: { fetch?: (url: string, init?: RequestInit) => Promise<Response>; origin?: string; timeoutMs?: number; now?: () => number } = {},
): Promise<DiscoverSnapshot> {
  const url = discoverSnapshotUrl(deps.origin ?? DISCOVER_SNAPSHOT_ORIGIN, city);
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(deps.timeoutMs ?? DISCOVER_SNAPSHOT_TIMEOUT_MS),
    });
  } catch (err) {
    throw new SnapshotUnavailable(`discover snapshot fetch failed: ${(err as Error)?.name ?? 'error'}`);
  }
  if (res.status === 404) throw new SnapshotUnavailable('not a discover city');
  if (res.status === 503) throw new SnapshotUnavailable('discover snapshot not ready', true);
  if (!res.ok) throw new SnapshotUnavailable(`discover snapshot ${res.status}`);
  let body: any;
  try {
    body = await res.json();
  } catch {
    throw new SnapshotUnavailable('discover snapshot body unreadable');
  }
  const snap = body?.snapshot;
  if (body?.contract !== DISCOVER_SNAPSHOT_CONTRACT || body.state !== 'built' || !snap ||
    !Array.isArray(snap.events) || !Array.isArray(snap.ctx) || !snap.city ||
    !Number.isFinite(snap.city.lat) || !Number.isFinite(snap.city.lng) || !Number.isFinite(snap.city.reachKm)) {
    throw new SnapshotUnavailable(`discover snapshot not usable (state ${String(body?.state)})`, body?.state !== 'built');
  }
  const validUntil = Date.parse(String(body.validUntil));
  if (!Number.isFinite(validUntil) || validUntil <= (deps.now ?? Date.now)()) {
    throw new SnapshotUnavailable('discover snapshot expired', true);
  }
  return snap as DiscoverSnapshot;
}

// ── The person's place over a city snapshot ─────────────────────────────────

const toRad = (deg: number) => deg * (Math.PI / 180);

/** The legacy SQL haversine, term for term: 6371.0*2.0*asin(sqrt(power(sin(radians(lat2-lat1)/2.0),2)+cos(radians(lat1))*cos(radians(lat2))*power(sin(radians(lng2-lng1)/2.0),2))). */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const a = Math.sin(toRad(lat2 - lat1) / 2.0) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(toRad(lng2 - lng1) / 2.0) ** 2;
  return 6371.0 * 2.0 * Math.asin(Math.sqrt(a));
}

/**
 * The WGS84 geodesic distance in km (Vincenty's inverse formula), which is what
 * PostGIS ST_DWithin / ST_Distance measure on geography (to well under a
 * millimetre at these distances). NaN when it does not converge.
 */
export function geodesicKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const b = a * (1 - f);
  if (lat1 === lat2 && lng1 === lng2) return 0;
  const L = toRad(lng2 - lng1);
  const U1 = Math.atan((1 - f) * Math.tan(toRad(lat1)));
  const U2 = Math.atan((1 - f) * Math.tan(toRad(lat2)));
  const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1), sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);
  let lambda = L;
  for (let i = 0; i < 200; i += 1) {
    const sinL = Math.sin(lambda), cosL = Math.cos(lambda);
    const sinSigma = Math.sqrt((cosU2 * sinL) ** 2 + (cosU1 * sinU2 - sinU1 * cosU2 * cosL) ** 2);
    if (sinSigma === 0) return 0;
    const cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosL;
    const sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = (cosU1 * cosU2 * sinL) / sinSigma;
    const cos2Alpha = 1 - sinAlpha * sinAlpha;
    const cos2SigmaM = cos2Alpha === 0 ? 0 : cosSigma - (2 * sinU1 * sinU2) / cos2Alpha;
    const C = (f / 16) * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha));
    const prev = lambda;
    lambda = L + (1 - C) * f * sinAlpha * (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
    if (Math.abs(lambda - prev) < 1e-12) {
      const uSq = (cos2Alpha * (a * a - b * b)) / (b * b);
      const A = 1 + (uSq / 16384) * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
      const B = (uSq / 1024) * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
      const dSigma = B * sinSigma * (cos2SigmaM + (B / 4) * (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
        (B / 6) * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)));
      return (b * A * (sigma - dSigma)) / 1000;
    }
  }
  return NaN;
}

/** How close to a radius a distance must be before the snapshot refuses to decide. */
const GEODESIC_TOL_KM = 0.001;
const HAVERSINE_TOL_KM = 1e-9;

export interface DiscoverPlace {
  name: string;
  lat: number;
  lng: number;
}

/** A distance as an interval [lo, hi] km (exact values are a point widened by the arithmetic tolerance). */
type Span = { lo: number; hi: number };

function geodesicSpan(place: DiscoverPlace, p: [number, number], u = 0): Span {
  const d = geodesicKm(place.lat, place.lng, p[0], p[1]);
  if (!Number.isFinite(d)) throw new SnapshotCannotAnswer('distance did not converge');
  return { lo: d - u - GEODESIC_TOL_KM, hi: d + u + GEODESIC_TOL_KM };
}

function haversineSpan(place: DiscoverPlace, p: [number, number]): Span {
  const d = haversineKm(place.lat, place.lng, p[0], p[1]);
  return { lo: d - HAVERSINE_TOL_KM, hi: d + HAVERSINE_TOL_KM };
}

/** Whether a row is in the legacy scope for this place; SnapshotCannotAnswer when a point sits on the radius edge. */
export function placeMatches(geo: GeoFacts | undefined, place: DiscoverPlace): boolean {
  if (!geo || typeof geo !== 'object') throw new SnapshotCannotAnswer('row without place facts');
  if (geo.o === true) return true;
  if (Array.isArray(geo.n) && geo.n.includes(place.name)) return true;
  const r = geo.r;
  const spans: Span[] = [];
  if (geo.g) spans.push(geodesicSpan(place, geo.g, geo.u ?? 0));
  for (const p of geo.h ?? []) spans.push(haversineSpan(place, p));
  if (spans.length === 0) return false;
  if (typeof r !== 'number') throw new SnapshotCannotAnswer('row without a radius');
  if (spans.some((s) => s.hi <= r)) return true;
  if (spans.some((s) => s.lo <= r)) throw new SnapshotCannotAnswer('a place sits on the radius edge');
  return false;
}

/** The distance discover_v2_city_context measures for a candidate (min over its points), or null. */
function candidateDistance(row: { k: string; m?: GeoFacts; d?: GeoFacts }, place: DiscoverPlace): Span | null {
  if (row.k === 'event' || row.k === 'trip') {
    return row.d?.g ? geodesicSpan(place, row.d.g, row.d.u ?? 0) : null;
  }
  const points = row.m?.h ?? [];
  if (points.length === 0) return null;
  const spans = points.map((p) => haversineSpan(place, p));
  return { lo: Math.min(...spans.map((s) => s.lo)), hi: Math.min(...spans.map((s) => s.hi)) };
}

const NAME_ORDER = new Intl.Collator('en-US');

/** The first name in the database's order (ICU en-US); refused when byte order would disagree. */
function firstByName(names: string[]): string {
  const sorted = [...names].sort(NAME_ORDER.compare);
  const bytes = [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (sorted[0] !== bytes[0]) throw new SnapshotCannotAnswer('context tie broken by a name whose order depends on collation');
  return sorted[0];
}

/**
 * discover_v2_city_context's choice: the value with the most candidates, then
 * the nearest, then by name. Two distances the arithmetic cannot order throw
 * SnapshotCannotAnswer.
 */
function majority(cands: Array<{ value: string | undefined | null; dist: Span | null }>): string | null {
  const by = new Map<string, { n: number; near: Span | null }>();
  for (const c of cands) {
    if (c.value === undefined || c.value === null || c.value === '') continue;
    const cur = by.get(c.value) ?? { n: 0, near: null };
    cur.n += 1;
    if (c.dist) cur.near = cur.near ? { lo: Math.min(cur.near.lo, c.dist.lo), hi: Math.min(cur.near.hi, c.dist.hi) } : c.dist;
    by.set(c.value, cur);
  }
  if (by.size === 0) return null;
  const top = Math.max(...[...by.values()].map((v) => v.n));
  const tied = [...by.entries()].filter(([, v]) => v.n === top);
  if (tied.length === 1) return tied[0][0];
  const located = tied.filter(([, v]) => v.near !== null);
  // NULLS LAST: with no distance at all, the name decides.
  if (located.length === 0) return firstByName(tied.map(([value]) => value));
  const best = located.reduce((a, b) => (b[1].near!.hi < a[1].near!.hi ? b : a));
  const near = located.filter(([, v]) => v.near!.lo <= best[1].near!.hi);
  if (near.length === 1) return best[0];
  // The same distance exactly (the same point): the name decides, as in SQL.
  if (near.every(([, v]) => v.near!.lo === best[1].near!.lo && v.near!.hi === best[1].near!.hi)) {
    return firstByName(near.map(([value]) => value));
  }
  throw new SnapshotCannotAnswer('context tie on distance');
}

/**
 * The snapshot as the legacy SQL sees it for this place: rows outside the
 * person's scope dropped, the venues their Stays list removed, and the city
 * context computed for the place. Throws SnapshotUnavailable when the place is
 * not this city (another name, or beyond reach), and SnapshotCannotAnswer when
 * a row or the context cannot be settled exactly.
 */
export function localizeDiscoverSnapshot(city: DiscoverSnapshot, place: DiscoverPlace): DiscoverSnapshot {
  if (!city.city || !Array.isArray(city.ctx)) throw new SnapshotUnavailable('not a city snapshot');
  if (!Number.isFinite(place.lat) || !Number.isFinite(place.lng)) throw new SnapshotUnavailable('no place');
  const fromCentre = haversineKm(city.city.lat, city.city.lng, place.lat, place.lng);
  if (!(fromCentre <= city.city.reachKm - HAVERSINE_TOL_KM)) throw new SnapshotUnavailable('outside the city');
  const events = city.events.filter((ev) => placeMatches(ev.geo, place));
  const experiences = city.experiences?.filter((x) => placeMatches(x.geo, place));
  const stays = Array.isArray(city.stays) ? city.stays.filter((r) => placeMatches(r.geo, place)) : city.stays;
  let venues = city.venues;
  if (Array.isArray(venues)) {
    const scoped = venues.filter((v) => placeMatches(v.geo, place));
    // issue_4490_stays_listed_venue_ids: the Stays list with no filters.
    const listed = new Set(Array.isArray(stays)
      ? stayProperties({ ...city, stays }, {}).map((p) => p.first.venueId)
      : []);
    venues = scoped.filter((v) => !(v.stayLive === true && listed.has(v.venueId)));
  }
  const cands: Array<{ tz?: string | null; cur?: string | null; dist: Span | null }> = [];
  const seen = new Set<string>();
  for (const row of city.ctx) {
    if (!placeMatches(row.m, place)) continue;
    const key = JSON.stringify([row.k, row.i, row.tz ?? null, row.cur ?? null]);
    if (seen.has(key)) continue;
    seen.add(key);
    cands.push({ tz: row.tz, cur: row.cur, dist: candidateDistance(row, place) });
  }
  for (const v of venues ?? []) {
    const p = v.geo?.h?.[0];
    cands.push({ tz: v.timezone, cur: v.currency ?? null, dist: p ? haversineSpan(place, p) : null });
  }
  return {
    ...city,
    city: undefined,
    ctx: undefined,
    context: {
      supplyTz: majority(cands.map((c) => ({ value: c.tz, dist: c.dist }))),
      majorityCurrency: majority(cands.map((c) => ({ value: c.cur, dist: c.dist }))),
    },
    totals: {},
    nearestCity: undefined,
    events,
    experiences,
    stays,
    venues,
  };
}


// ── Experiences ─────────────────────────────────────────────────────────────

const EXPERIENCE_GOOD_FOR = ['adventurous', 'first-date', 'romantic', 'group-fun'];

function windowFor(ctx: Ctx, when: unknown): Range {
  const key = typeof when === 'string' && when !== '' ? when : 'tm_horizon_120';
  const w = ctx.windows[key];
  if (!w) throw new SnapshotCannotAnswer(`no window for ${key}`);
  return w;
}

/** discover_v2_items 'experiences': the experience and its card date, or null. */
function matchExperience(x: SnapshotExperience, f: Filters, ctx: Ctx): ExperienceDate | null {
  const goodFor = arr(f.goodFor);
  if (goodFor.length > 0 && !x.intents.some((i) => goodFor.includes(i))) return null;
  const d = cardDate(x, windowFor(ctx, f.when), ctx.now, true);
  if (!d) return null;
  if (!(d[3] === null || x.canCollect)) return null;
  const price = arr(f.price);
  if (price.length > 0) {
    const option = priceOption('experiences', 'experience', x.currency, d[3], d[6] === true, f._priceCatalog ?? {});
    if (option === null || !price.includes(option)) return null;
  }
  return d;
}

function countExperiences(snap: DiscoverSnapshot, f: Filters, ctx: Ctx): number {
  let n = 0;
  for (const x of snap.experiences ?? []) if (matchExperience(x, f, ctx)) n += 1;
  return n;
}

function experienceCard(x: SnapshotExperience, d: ExperienceDate) {
  return {
    source: 'mingla', kind: 'experience', id: x.id, brand: x.brand, title: x.title, coverUrl: x.coverUrl,
    coverType: x.coverType, coverHue: 274, startsAtUtc: d[0], endsAtUtc: d[1], timezone: d[2] ?? x.timezone ?? 'UTC',
    meta: { venueOrPlace: x.firstPlace, stops: x.stops },
    price: { currency: x.currency, listMinor: d[3], saleMinor: d[4], saleEndsAt: d[5], isFree: d[6], unit: 'each' },
    route: { pathname: '/experience/[slug]', params: { slug: x.slug } },
  };
}

// ── Trips ───────────────────────────────────────────────────────────────────

function matchTrip(t: SnapshotTrip, f: Filters, ctx: Ctx): boolean {
  if (parsePgTimestamp(t.endsAtUtc) < ctx.now) return false;
  if (t.bookingDeadline !== null && parsePgTimestamp(t.bookingDeadline) < ctx.now) return false;
  if (typeof f.destination === 'string' && f.destination !== '' && t.destination !== f.destination) return false;
  if (typeof f.leavingFrom === 'string' && f.leavingFrom !== '' && t.leavingFrom !== f.leavingFrom) return false;
  if (typeof f.when === 'string' && f.when !== '') {
    const w = ctx.windows[f.when];
    if (!w) throw new SnapshotCannotAnswer(`no window for ${f.when}`);
    const start = parsePgTimestamp(t.startsAtUtc);
    if (!(start >= w.lo && start < w.hi)) return false;
  }
  return true;
}

function countTrips(snap: DiscoverSnapshot, f: Filters, ctx: Ctx): number {
  let n = 0;
  for (const t of snap.trips ?? []) if (matchTrip(t, f, ctx)) n += 1;
  return n;
}

function tripCard(t: SnapshotTrip) {
  return {
    source: 'mingla', kind: 'trip', id: t.id, brand: t.brand, title: t.title, coverUrl: t.coverUrl, coverType: t.coverType,
    coverHue: 194, startsAtUtc: t.startsAtUtc, endsAtUtc: t.endsAtUtc, timezone: t.timezone,
    meta: { venueOrPlace: t.destinationText },
    price: { currency: t.currency, listMinor: t.listMinor, saleMinor: t.saleMinor, saleEndsAt: t.saleEndsAt,
      isFree: t.listMinor === null, unit: 'each' },
    route: { pathname: '/trip/[slug]', params: { slug: t.slug } },
  };
}

function page<T>(rows: Array<{ start: number; id: string; card: T }>, offset: number, limit: number) {
  rows.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const o = Math.max(offset, 0);
  const l = Math.min(Math.max(limit, 1), 50);
  const p = rows.slice(o, o + l);
  return { items: p.map((r) => r.card), total: p.length > 0 ? rows.length : 0 };
}

/** discover_v2_items for 'experiences' or 'trips'. */
export function discoverKindItems(
  snap: DiscoverSnapshot,
  kind: 'experiences' | 'trips',
  args: { filters: Filters; now: Date; windows: DiscoverWindows; offset: number; limit: number },
) {
  const ctx = makeCtx(args.now, args.windows);
  if (kind === 'experiences') {
    if (!snap.experiences) throw new SnapshotCannotAnswer('no experiences section');
    const rows = [];
    for (const x of snap.experiences) {
      const d = matchExperience(x, args.filters, ctx);
      if (d) rows.push({ start: parsePgTimestamp(d[0]), id: x.id, card: experienceCard(x, d) });
    }
    return jsonbOrder({ ...page(rows, args.offset, args.limit), facetOptions: {} });
  }
  if (!snap.trips || !snap.tripMeta) throw new SnapshotCannotAnswer('no trips section');
  const rows = [];
  for (const t of snap.trips) {
    if (matchTrip(t, args.filters, ctx)) rows.push({ start: parsePgTimestamp(t.startsAtUtc), id: t.id, card: tripCard(t) });
  }
  return jsonbOrder({ ...page(rows, args.offset, args.limit), facetOptions: snap.tripMeta });
}

/** discover_v2_facets for 'experiences' or 'trips'. */
export function discoverKindFacets(
  snap: DiscoverSnapshot,
  kind: 'experiences' | 'trips',
  args: { filters: Filters; now: Date; windows: DiscoverWindows; currency: string },
) {
  if (kind === 'experiences' && !snap.experiences) throw new SnapshotCannotAnswer('no experiences section');
  if (kind === 'trips' && (!snap.trips || !snap.tripMeta)) throw new SnapshotCannotAnswer('no trips section');
  const ctx = makeCtx(args.now, args.windows);
  const f = args.filters;
  const base: Filters = { _countryCode: f._countryCode ?? null, _priceCatalog: f._priceCatalog ?? {} };
  const replace = (from: Filters, key: string, option: string, multi: boolean): Filters => {
    const next: Filters = { ...from };
    delete next[key];
    next[key] = multi ? [option] : option;
    return next;
  };
  const count = (filters: Filters) => kind === 'experiences' ? countExperiences(snap, filters, ctx) : countTrips(snap, filters, ctx);
  const kinds = kindTotals(snap, base, ctx);
  const allZero = Object.values(kinds).every((k) => k.total <= 0);
  const selected = count(f);
  const groups: unknown[] = [];
  const group = (id: string, key: string, multi: boolean, candidates: Array<{ id: string; label?: unknown }>, labelled: boolean) => {
    const options: unknown[] = [];
    for (const c of candidates) {
      if (count(replace(base, key, c.id, multi)) > 0) {
        options.push(labelled ? { id: c.id, label: c.label ?? null, count: count(replace(f, key, c.id, multi)) }
          : { id: c.id, count: count(replace(f, key, c.id, multi)) });
      }
    }
    if (options.length > 0) groups.push({ id, multi, options });
  };
  if (kind === 'experiences') {
    group('when', 'when', false, [{ id: 'tomorrow' }, { id: 'weekend' }], false);
    group('goodFor', 'goodFor', true, EXPERIENCE_GOOD_FOR.map((id) => ({ id })), false);
    const ids = ['free'];
    const edges = (f._priceCatalog as Record<string, Record<string, unknown>> | undefined)?.experiences?.[args.currency.toUpperCase()];
    if (Array.isArray(edges)) for (let i = 1; i <= edges.length + 1; i += 1) ids.push(`band_${i}`);
    group('price', 'price', true, ids.map((id) => ({ id })), false);
  } else {
    const meta = snap.tripMeta as Record<string, Array<{ id: string; label: unknown }>>;
    for (const side of ['destination', 'leavingFrom']) {
      const list = Array.isArray(meta[side]) ? meta[side] : [];
      // The SQL walks the option ids and looks the label up by id (first match).
      group(side, side, false, list.map((o) => ({ id: String(o.id), label: list.find((x) => String(x.id) === String(o.id))?.label })), true);
    }
    group('when', 'when', false, [{ id: 'this_month' }, { id: 'next_month' }], false);
  }
  return jsonbOrder({
    cityKey: snap.cityKey,
    kinds,
    selected: { kind, total: selected, minglaTotal: selected },
    groups,
    nearestCity: allZero ? nearestCity(snap) : null,
    stays: { enabled: snap.staysEnabled },
  });
}

/** The kinds block of discover_v2_facets_exact, from the snapshot. */
function kindTotals(snap: DiscoverSnapshot, base: Filters, ctx: Ctx) {
  const kinds: Record<string, { total: number; available: boolean }> = {};
  const put = (k: string, total: number) => { kinds[k] = { total, available: total > 0 }; };
  put('events', count(snap, base, ctx));
  put('experiences', snap.experiences ? countExperiences(snap, base, ctx) : Number(snap.totals.experiences ?? 0));
  put('trips', snap.trips ? countTrips(snap, base, ctx) : Number(snap.totals.trips ?? 0));
  put('stays', snap.stays !== undefined ? countStays(snap, base, ctx) : Number(snap.totals.stays ?? 0));
  if (snap.venuesKind) put('venues', Array.isArray(snap.venues) ? snap.venues.length : Number(snap.totals.venues ?? 0));
  return kinds;
}


// ── Venues ──────────────────────────────────────────────────────────────────

function venuesOf(snap: DiscoverSnapshot): SnapshotVenue[] {
  if (!snap.venuesKind) return [];
  if (!Array.isArray(snap.venues) || !Array.isArray(snap.venueChipKeys)) throw new SnapshotCannotAnswer('no venues section');
  return snap.venues;
}

function filterVenues(snap: DiscoverSnapshot, f: Filters): SnapshotVenue[] {
  const keys = snap.venueChipKeys ?? [];
  const raw = f.venueTypes ?? [];
  if (!Array.isArray(raw) || raw.some((v) => typeof v !== 'string' || !keys.includes(v))) {
    throw new SnapshotCannotAnswer('invalid venue filter');
  }
  const types = raw as string[];
  return venuesOf(snap).filter((v) => types.length === 0 || types.includes(String(v.venueType)));
}

/** discover_v2_items('venues'). */
export function discoverVenuesItems(snap: DiscoverSnapshot, args: { filters: Filters; offset: number; limit: number }) {
  const rows = filterVenues(snap, args.filters).map((v) => {
    const facts = v.facts ?? {};
    const live = facts.onTodayLive === true;
    const startsAt = typeof facts.onTodayStartsAt === 'string' ? facts.onTodayStartsAt : null;
    return { v, live, startsAt, start: startsAt === null ? null : parsePgTimestamp(startsAt), created: parsePgTimestamp(v.createdAt) };
  });
  rows.sort((a, b) => {
    if (a.live !== b.live) return a.live ? -1 : 1;
    if (a.start !== b.start) {
      if (a.start === null) return 1;
      if (b.start === null) return -1;
      return a.start - b.start;
    }
    if (a.created !== b.created) return b.created - a.created;
    return a.v.venueId < b.v.venueId ? -1 : a.v.venueId > b.v.venueId ? 1 : 0;
  });
  const o = Math.max(args.offset, 0);
  const l = Math.min(Math.max(args.limit, 1), 50);
  const page = rows.slice(o, o + l);
  return jsonbOrder({
    items: page.map(({ v, startsAt }) => ({
      source: 'mingla', kind: 'venue', id: v.venueId, brand: v.brand, title: v.venueName, coverUrl: v.coverUrl,
      coverType: v.coverType, coverHue: v.coverHue ?? 140, startsAtUtc: startsAt, endsAtUtc: null,
      timezone: (v.facts?.timezone as string | null | undefined) ?? v.timezone ?? 'UTC',
      meta: { venueOrPlace: v.city }, price: null, venue: v.facts,
      route: { pathname: '/venue/[slug]', params: { slug: v.venueSlug, venueSlug: v.venueSlug } },
    })),
    total: page.length > 0 ? rows.length : 0,
    facetOptions: {},
  });
}

/** discover_v2_facets(…, 'venues', …). */
export function discoverVenuesFacets(
  snap: DiscoverSnapshot,
  args: { filters: Filters; now: Date; windows: DiscoverWindows; currency: string },
) {
  const ctx = makeCtx(args.now, args.windows);
  const f = args.filters;
  const base: Filters = { _countryCode: f._countryCode ?? null, _priceCatalog: f._priceCatalog ?? {} };
  const kinds = kindTotals(snap, base, ctx);
  const allZero = Object.values(kinds).every((k) => k.total <= 0);
  const selected = filterVenues(snap, f).length;
  const keys = snap.venueChipKeys ?? [];
  const counts = new Map<string, number>();
  for (const v of venuesOf(snap)) {
    if (keys.includes(String(v.venueType))) counts.set(String(v.venueType), (counts.get(String(v.venueType)) ?? 0) + 1);
  }
  const options = keys.filter((k) => counts.has(k)).map((k) => ({ id: k, count: counts.get(k) }));
  const groups = options.length > 0 ? [{ id: 'venueType', multi: true, options }] : [];
  return jsonbOrder({
    cityKey: snap.cityKey,
    kinds,
    selected: { kind: 'venues', total: selected, minglaTotal: selected },
    groups,
    nearestCity: allZero ? nearestCity(snap) : null,
    stays: { enabled: snap.staysEnabled },
  });
}


// ── Stays ───────────────────────────────────────────────────────────────────

interface StayProperty { first: SnapshotStayRow; amount: number; cover: string | null }

function stayProperties(snap: DiscoverSnapshot, f: Filters): StayProperty[] {
  if (snap.stays === undefined) throw new SnapshotCannotAnswer('no stays section');
  const rows = snap.stays ?? [];
  const g = f.guests === undefined || f.guests === null ? 2 : Number(f.guests);
  const kinds = arr(f.propertyKinds);
  const byVenue = new Map<string, Array<{ r: SnapshotStayRow }>>();
  for (const r of rows) {
    if (kinds.length > 0 && !kinds.includes(String(r.propertyKind))) continue;
    if (!Number.isInteger(g) || g < 1 || g > 8) throw new SnapshotCannotAnswer(`guests ${g} is outside 1-8`);
    const key = typeof f.checkIn === 'string' && f.checkIn !== '' ? f.checkIn : 'none';
    const bits = r.available?.[key];
    if (typeof bits !== 'string' || bits.length !== 8) throw new SnapshotCannotAnswer(`no stay answer for ${key}`);
    if (bits[g - 1] !== '1') continue;
    const list = byVenue.get(r.venueId) ?? [];
    list.push({ r });
    byVenue.set(r.venueId, list);
  }
  return [...byVenue.values()].map((list) => {
    const sorted = [...list].sort((a, b) => a.r.amountMinor - b.r.amountMinor || (a.r.offeringId < b.r.offeringId ? -1 : a.r.offeringId > b.r.offeringId ? 1 : 0));
    return { first: list[0].r, amount: Math.min(...list.map((x) => x.r.amountMinor)), cover: sorted[0].r.coverPath };
  });
}

function countStays(snap: DiscoverSnapshot, f: Filters, ctx: Ctx): number {
  return stayProperties(snap, f).length;
}

/** discover_v2_items('stays'). */
export function discoverStaysItems(snap: DiscoverSnapshot, args: { filters: Filters; now: Date; windows: DiscoverWindows; offset: number; limit: number }) {
  const ctx = makeCtx(args.now, args.windows);
  const props = stayProperties(snap, args.filters).map((p) => ({ p, created: parsePgTimestamp(p.first.createdAt) }));
  props.sort((a, b) => b.created - a.created || (a.p.first.venueId < b.p.first.venueId ? -1 : a.p.first.venueId > b.p.first.venueId ? 1 : 0));
  const o = Math.max(args.offset, 0);
  const l = Math.min(Math.max(args.limit, 1), 50);
  const page = props.slice(o, o + l);
  return jsonbOrder({
    items: page.map(({ p }) => ({
      source: 'mingla', kind: 'stay', id: p.first.venueId, brand: p.first.brand, title: p.first.venueName,
      coverUrl: p.first.coverMediaUrl ?? p.cover, coverType: p.first.coverMediaType ?? 'image', coverHue: 140,
      startsAtUtc: null, endsAtUtc: null, timezone: p.first.timezone ?? 'UTC', meta: { venueOrPlace: p.first.city },
      price: { currency: p.first.currency, listMinor: p.amount, saleMinor: null, saleEndsAt: null, isFree: false, unit: 'per_night' },
      route: { pathname: '/stay/[slug]', params: { slug: p.first.venueSlug } },
    })),
    total: page.length > 0 ? props.length : 0,
    facetOptions: {},
  });
}

/** discover_v2_facets(…, 'stays', …). */
export function discoverStaysFacets(snap: DiscoverSnapshot, args: { filters: Filters; now: Date; windows: DiscoverWindows; currency: string }) {
  const ctx = makeCtx(args.now, args.windows);
  const f = args.filters;
  const base: Filters = { _countryCode: f._countryCode ?? null, _priceCatalog: f._priceCatalog ?? {} };
  const replace = (from: Filters, key: string, option: unknown): Filters => {
    const next: Filters = { ...from };
    delete next[key];
    next[key] = option;
    return next;
  };
  const kinds = kindTotals(snap, base, ctx);
  const allZero = Object.values(kinds).every((k) => k.total <= 0);
  const selected = countStays(snap, f, ctx);
  const groups: unknown[] = [];
  const checkIn = ['tonight', 'tomorrow', 'weekend']
    .filter((o) => countStays(snap, replace(base, 'checkIn', o), ctx) > 0)
    .map((o) => ({ id: o, count: countStays(snap, replace(f, 'checkIn', o), ctx) }));
  if (checkIn.length > 0) groups.push({ id: 'checkIn', multi: false, options: checkIn });
  const kindsOpts = ['hotel', 'resort', 'guest_house', 'lodge', 'serviced_apartment', 'short_stay_apartment', 'other']
    .filter((o) => countStays(snap, replace(base, 'propertyKinds', [o]), ctx) > 0)
    .map((o) => ({ id: o, count: countStays(snap, replace(f, 'propertyKinds', [o]), ctx) }));
  if (kindsOpts.length > 0) groups.push({ id: 'propertyKind', multi: true, options: kindsOpts });
  groups.push({ id: 'guests', multi: false, options: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ id: String(i), count: countStays(snap, replace(f, 'guests', i), ctx) })) });
  return jsonbOrder({
    cityKey: snap.cityKey,
    kinds,
    selected: { kind: 'stays', total: selected, minglaTotal: selected },
    groups,
    nearestCity: allZero ? nearestCity(snap) : null,
    stays: { enabled: snap.staysEnabled },
  });
}
