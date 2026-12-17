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
}

/** One legacy eligible_rooms row (venue x room offering x price x policy x cover), with its room nights. */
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
  checkInTime: string;
  horizonDays: number;
  offeringId: string;
  minGuests: number;
  maxGuests: number;
  quantity: number;
  maxAdvanceDays: number | null;
  minNoticeMinutes: number;
  amountMinor: number;
  coverPath: string | null;
  windowStart: string;
  windowDays: number;
  nights: Array<{ date: string; sellable: number; stopSell: boolean; minNights: number; maxNights: number | null;
    committed: number; reconciling: number; holds: Array<[number, string]> }>;
  sellableAfter: boolean;
}

export interface DiscoverSnapshot {
  context: { supplyTz: string | null; majorityCurrency: string | null };
  stays?: SnapshotStayRow[] | null;
  venues?: SnapshotVenue[] | null;
  venueChipKeys?: string[];
  trips?: SnapshotTrip[];
  tripMeta?: Record<string, unknown>;
  experiences?: SnapshotExperience[];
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
    nearestCity: allZero ? snap.nearestCity ?? null : null,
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
    nearestCity: allZero ? snap.nearestCity ?? null : null,
    stays: { enabled: snap.staysEnabled },
  });
}


// ── Stays ───────────────────────────────────────────────────────────────────

/** The local calendar date and ISO weekday of an instant in a time zone. */
export function localDay(tz: string, ms: number): { date: string; isodow: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' })
    .formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, isodow: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')) + 1 };
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** The instant of a local wall time in a time zone (as PostgreSQL's AT TIME ZONE for ordinary times). */
export function zonedInstant(date: string, time: string, tz: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm, ss] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm, Math.floor(ss || 0));
  let guess = wall;
  for (let i = 0; i < 3; i += 1) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(guess));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
    const shown = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    guess += wall - shown;
  }
  return guess;
}

/** discover_v2_window('checkin_*', tz, now) as local check-in / check-out dates. */
export function checkInDates(when: string, tz: string, now: number): { checkIn: string; checkOut: string } {
  const today = localDay(tz, now);
  if (when === 'tonight') return { checkIn: today.date, checkOut: addDays(today.date, 1) };
  if (when === 'tomorrow') return { checkIn: addDays(today.date, 1), checkOut: addDays(today.date, 2) };
  if (when === 'weekend') {
    if (today.isodow === 6) return { checkIn: today.date, checkOut: addDays(today.date, 1) };
    const toFriday = today.isodow === 7 ? 5 : 5 - today.isodow;
    const checkIn = addDays(today.date, toFriday);
    return { checkIn, checkOut: addDays(checkIn, 2) };
  }
  throw new SnapshotCannotAnswer(`unknown check-in ${when}`);
}

/** discover_v2_stay_room_available for one snapshot row. */
function roomAvailable(r: SnapshotStayRow, checkIn: string | null, checkOut: string | null, rooms: number, now: number): boolean {
  if (!(rooms >= 1 && r.quantity >= rooms)) return false;
  const today = localDay(r.timezone, now).date;
  const futureNight = r.nights.some((n) => n.date >= today && !n.stopSell && n.sellable > 0) || r.sellableAfter;
  if (!futureNight) return false;
  if (checkIn === null || checkOut === null) return true;
  const nights = dayDiff(checkIn, checkOut);
  if (!(checkOut > checkIn && nights >= 1 && nights <= 365)) return false;
  if (checkIn < today) return false;
  const advance = Math.min(r.horizonDays, r.maxAdvanceDays ?? r.horizonDays);
  if (checkIn > addDays(today, advance)) return false;
  if (zonedInstant(checkIn, r.checkInTime, r.timezone) < now + r.minNoticeMinutes * 60_000) return false;
  const windowEnd = addDays(r.windowStart, r.windowDays);
  for (let d = checkIn; d < checkOut; d = addDays(d, 1)) {
    if (d >= windowEnd || d < r.windowStart) throw new SnapshotCannotAnswer(`stay night ${d} is outside the snapshot window`);
    const n = r.nights.find((x) => x.date === d);
    if (!n || n.stopSell || nights < n.minNights || (n.maxNights !== null && nights > n.maxNights)) return false;
    const held = n.holds.reduce((sum, [q, exp]) => sum + (parsePgTimestamp(exp) > now ? q : 0), 0);
    if (n.sellable - held - n.reconciling - n.committed < rooms) return false;
  }
  return true;
}

interface StayProperty { first: SnapshotStayRow; amount: number; cover: string | null }

function stayProperties(snap: DiscoverSnapshot, f: Filters, ctx: Ctx): StayProperty[] {
  if (snap.stays === undefined) throw new SnapshotCannotAnswer('no stays section');
  const rows = snap.stays ?? [];
  const g = f.guests === undefined || f.guests === null ? 2 : Number(f.guests);
  const kinds = arr(f.propertyKinds);
  const byVenue = new Map<string, Array<{ r: SnapshotStayRow }>>();
  for (const r of rows) {
    if (kinds.length > 0 && !kinds.includes(String(r.propertyKind))) continue;
    const req = Math.max(1, Math.ceil(g / Math.max(r.maxGuests, 1)));
    if (!(r.minGuests * req <= g && r.maxGuests * req >= g)) continue;
    let checkIn: string | null = null;
    let checkOut: string | null = null;
    if (typeof f.checkIn === 'string' && f.checkIn !== '') ({ checkIn, checkOut } = checkInDates(f.checkIn, r.timezone, ctx.now));
    if (!roomAvailable(r, checkIn, checkOut, req, ctx.now)) continue;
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
  return stayProperties(snap, f, ctx).length;
}

/** discover_v2_items('stays'). */
export function discoverStaysItems(snap: DiscoverSnapshot, args: { filters: Filters; now: Date; windows: DiscoverWindows; offset: number; limit: number }) {
  const ctx = makeCtx(args.now, args.windows);
  const props = stayProperties(snap, args.filters, ctx).map((p) => ({ p, created: parsePgTimestamp(p.first.createdAt) }));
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
    nearestCity: allZero ? snap.nearestCity ?? null : null,
    stays: { enabled: snap.staysEnabled },
  });
}
