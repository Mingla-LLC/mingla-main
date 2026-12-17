// Issue #4943 step 1 (A + B, Discover): the Discover Events list, its filter
// counts and the city context, answered from a per-city snapshot instead of
// discover_v2_items / discover_v2_facets / discover_v2_city_context.
//
// The snapshot (serving_discover_snapshots, built by issue_4943_build_discover)
// holds, per city anchor, every event the Events list could show there with
// its filter fields and its buyable dates (with the card price on each date),
// plus the other kinds' unfiltered totals, the city key, the nearest city and
// the supply time zone and currency. It is fetched from the CDN route
// https://host.usemingla.com/api/explore/v1/discover.
//
// Everything that depends on the moment or the filters is decided HERE, with
// the legacy SQL's rules term for term:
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
// table reads). A question the snapshot cannot answer exactly (an event with
// more dates than were stored, before the selected window ends) throws
// SnapshotCannotAnswer, and the caller uses the legacy RPC for that request.
//
// MINGLA-INVARIANT: I-4943-DISCOVER-A1 | issue #4943 | for the same anchor, time zone, filters, currency and moment, discoverEventsFacets / discoverEventsItems / discoverContext over a snapshot built at that moment return the discover_v2_facets / discover_v2_items('events') / discover_v2_city_context answers byte for byte (proven against pg17 in discover-merged-events/__tests__/issue_4943_discover_snapshot_parity.test.ts).

export const DISCOVER_SNAPSHOT_CONTRACT = 1;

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
}

export interface DiscoverSnapshot {
  context: { supplyTz: string | null; majorityCurrency: string | null };
  cityKey: string;
  totals: Record<string, number>;
  venuesKind: boolean;
  nearestCity: unknown;
  staysEnabled: boolean;
  events: SnapshotEvent[];
}

export class SnapshotCannotAnswer extends Error {}

/** Windows as discover_v2_window returns them (tstzrange text), by 'when'. */
export interface DiscoverWindows {
  tm_horizon_120: string;
  tomorrow: string;
  weekend: string;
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
function cardDate(ev: SnapshotEvent, window: Range, now: number): SnapshotDate | null {
  for (const d of ev.dates) {
    const start = parsePgTimestamp(d[0]);
    if (start >= window.lo && start < window.hi && parsePgTimestamp(d[1]) >= now) return d;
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

  const kinds: Record<string, { total: number; available: boolean }> = {};
  const eventsTotal = count(snap, base, ctx);
  kinds.events = { total: eventsTotal, available: eventsTotal > 0 };
  const order = ['experiences', 'trips', 'stays', ...(snap.venuesKind ? ['venues'] : [])];
  for (const kind of order) {
    const total = Number(snap.totals[kind] ?? 0);
    kinds[kind] = { total, available: total > 0 };
  }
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
    nearestCity: allZero ? snap.nearestCity ?? null : null,
    stays: { enabled: snap.staysEnabled },
  });
}

// ── Fetching the snapshot through the CDN route ─────────────────────────────

export const DISCOVER_SNAPSHOT_ORIGIN = 'https://host.usemingla.com';
export const DISCOVER_SNAPSHOT_TIMEOUT_MS = 1500;

export interface DiscoverAnchorKey {
  name: string;
  country: string | null;
  lat: number;
  lng: number;
}

export class SnapshotUnavailable extends Error {
  constructor(message: string, readonly notReady = false) {
    super(message);
  }
}

export function discoverSnapshotUrl(origin: string, anchor: DiscoverAnchorKey): string {
  const q = new URLSearchParams();
  if (anchor.country) q.set('country', anchor.country);
  q.set('lat', String(anchor.lat));
  q.set('lng', String(anchor.lng));
  q.set('name', anchor.name);
  return `${origin}/api/explore/v1/discover?${q.toString()}`;
}

/**
 * The snapshot for this anchor, or SnapshotUnavailable (route error, timeout,
 * unreadable body, not built yet or expired: notReady) so the caller answers
 * from the legacy RPC.
 */
export async function fetchDiscoverSnapshot(
  anchor: DiscoverAnchorKey,
  deps: { fetch?: (url: string, init?: RequestInit) => Promise<Response>; origin?: string; timeoutMs?: number; now?: () => number } = {},
): Promise<DiscoverSnapshot> {
  const url = discoverSnapshotUrl(deps.origin ?? DISCOVER_SNAPSHOT_ORIGIN, anchor);
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(deps.timeoutMs ?? DISCOVER_SNAPSHOT_TIMEOUT_MS),
    });
  } catch (err) {
    throw new SnapshotUnavailable(`discover snapshot fetch failed: ${(err as Error)?.name ?? 'error'}`);
  }
  if (res.status === 503) throw new SnapshotUnavailable('discover snapshot not ready', true);
  if (!res.ok) throw new SnapshotUnavailable(`discover snapshot ${res.status}`);
  let body: any;
  try {
    body = await res.json();
  } catch {
    throw new SnapshotUnavailable('discover snapshot body unreadable');
  }
  if (body?.contract !== DISCOVER_SNAPSHOT_CONTRACT || body.state !== 'built' || !body.snapshot ||
    !Array.isArray(body.snapshot.events)) {
    throw new SnapshotUnavailable(`discover snapshot not usable (state ${String(body?.state)})`, body?.state !== 'built');
  }
  const validUntil = Date.parse(String(body.validUntil));
  if (!Number.isFinite(validUntil) || validUntil <= (deps.now ?? Date.now)()) {
    throw new SnapshotUnavailable('discover snapshot expired', true);
  }
  return body.snapshot as DiscoverSnapshot;
}
