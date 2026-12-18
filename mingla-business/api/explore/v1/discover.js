// Issue #4943 step 1 (B, Discover): the CDN-served read of one Discover
// city's snapshot. GET /api/explore/v1/discover?country=&name=
//
// WHY. Discover's lists, filter counts and the city context were computed from
// scratch on every open (the filter sheet averaged 3.6 s). They are built ahead
// of time per server-defined Discover city (serving_discover_snapshots: the
// seeded cities, rebuilt when what they show changes and refreshed every
// 10 minutes) and handed out here. discover-merged-events fetches this URL,
// applies the person's exact place (every row carries the place facts the
// legacy SQL tests) and then the filters.
//
// CACHING (gate G4). A built snapshot is shared by everyone: `cdn-cache-control:
// s-maxage=20, stale-while-revalidate=10` and a `vercel-cache-tag` naming the
// city. A snapshot within 30 s of expiry is served but not cached. A city not
// built yet (or expired) is a 503 that is never cached; a name that is not a
// Discover city is a 404 cached for a minute. The edge function answers both
// from the legacy RPC. The handler never reads cookies or authorization and
// varies only on encoding.
//
// INPUT BOUNDS. name 1-80 characters with no control characters and a
// two-letter upper-case country, nothing else: anything else is a 400 before
// any database call. No coordinates are accepted, so the cache holds one entry
// per city.
//
// PUBLIC PAYLOAD. Only the fields the client needs are forwarded; anything else
// the database might add is dropped.
const { requestRpcJson } = require("../../../server/supabaseRpc");

const firstQueryValue = (value) => (Array.isArray(value) ? value[0] : value);

const ALLOWED_PARAMS = new Set(["country", "name"]);
const COUNTRY = /^[A-Z]{2}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const CDN_SHARED = "s-maxage=20, stale-while-revalidate=10";
const CDN_UNKNOWN = "s-maxage=60";

const EVENT_KEYS = ["id", "type", "currency", "timezone", "partyTypes", "vibeTags", "musicGenres", "brand",
  "title", "coverUrl", "coverType", "venueOrPlace", "slug", "dates", "more", "coveredUntil"];
const BRAND_KEYS = ["id", "slug", "name", "photoUrl"];
const TRIP_KEYS = ["id", "slug", "brand", "title", "coverUrl", "coverType", "timezone", "currency", "destination",
  "leavingFrom", "destinationText", "startsAtUtc", "endsAtUtc", "bookingDeadline", "listMinor", "saleMinor", "saleEndsAt"];
const EXPERIENCE_KEYS = ["id", "slug", "brand", "title", "coverUrl", "coverType", "timezone", "currency", "intents",
  "canCollect", "firstPlace", "stops", "dates", "more", "coveredUntil"];
const META_KEYS = ["id", "label"];
// Stays: answers only (bookable yes/no per guests and check-in), never inventory.
const STAY_KEYS = ["venueId", "brand", "venueSlug", "venueName", "city", "coverMediaUrl", "coverMediaType", "currency",
  "createdAt", "propertyKind", "timezone", "offeringId", "amountMinor", "coverPath"];
const STAY_ANSWER_KEYS = ["none", "tonight", "tomorrow", "weekend"];
const stayAnswers = (a) => Object.fromEntries(STAY_ANSWER_KEYS.map((k) => [k,
  a && typeof a[k] === "string" && /^[01]{8}$/.test(a[k]) ? a[k] : "00000000"]));
const VENUE_KEYS = ["venueId", "brand", "venueSlug", "venueName", "venueType", "city", "createdAt", "timezone",
  "currency", "coverUrl", "coverType", "coverHue", "facts"];

const pick = (source, keys) => Object.fromEntries(keys.map((key) => [key, source == null ? null : source[key] ?? null]));
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pair = (v) => (Array.isArray(v) && v.length === 2 && num(v[0]) !== null && num(v[1]) !== null ? [v[0], v[1]] : null);
// Place facts: city names, a point (geodesic), points (haversine), the radius,
// online, and the error bound of a rounded point. Nothing else.
const geo = (g) => {
  if (!g || typeof g !== "object") return null;
  const out = {};
  if (Array.isArray(g.n)) out.n = g.n.filter((x) => typeof x === "string");
  if (pair(g.g)) out.g = pair(g.g);
  if (Array.isArray(g.h)) out.h = g.h.map(pair).filter(Boolean);
  if (num(g.r) !== null) out.r = g.r;
  if (g.o === true) out.o = true;
  if (num(g.u) !== null) out.u = g.u;
  return out;
};
const ctxRow = (c) => {
  const out = { k: typeof c?.k === "string" ? c.k : null, i: typeof c?.i === "string" ? c.i : null };
  if (typeof c?.tz === "string") out.tz = c.tz;
  if (typeof c?.cur === "string") out.cur = c.cur;
  if (c?.m) out.m = geo(c.m);
  if (c?.d) out.d = geo(c.d);
  return out;
};
const withBrand = (keys) => (row) => ({ ...pick(row, keys), brand: pick(row && row.brand, BRAND_KEYS) });
const withGeo = (keys) => (row) => ({ ...withBrand(keys)(row), geo: geo(row && row.geo) });

const send = (res, status, body, cdn, tag) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("vary", "accept-encoding");
  if (cdn) {
    res.setHeader("cache-control", "public, max-age=0, must-revalidate");
    res.setHeader("cdn-cache-control", cdn);
    res.setHeader("vercel-cdn-cache-control", cdn);
    if (tag) res.setHeader("vercel-cache-tag", tag);
  } else {
    res.setHeader("cache-control", "no-store");
    res.setHeader("cdn-cache-control", "no-store");
    res.setHeader("vercel-cdn-cache-control", "no-store");
  }
  res.end(JSON.stringify(body));
};

module.exports = async function exploreDiscoverHandler(req, res) {
  if (req.method && req.method !== "GET" && req.method !== "HEAD") {
    send(res, 405, { error: "method_not_allowed" }, null);
    return;
  }
  const query = req.query || {};
  const extra = Object.keys(query).find((key) => !ALLOWED_PARAMS.has(key));
  const name = firstQueryValue(query.name);
  const country = firstQueryValue(query.country);
  if (extra || typeof name !== "string" || name.trim() !== name || name.length < 1 || name.length > 80 || CONTROL.test(name) ||
      typeof country !== "string" || !COUNTRY.test(country)) {
    send(res, 400, { error: "bad_request" }, null);
    return;
  }
  const tag = `discover:${country}:${encodeURIComponent(name)}`;
  try {
    const data = await requestRpcJson("issue_4943_serving_discover", { p_name: name, p_country: country });
    if (!data || data.contract !== 2) {
      send(res, 502, { error: "upstream_unavailable" }, null);
      return;
    }
    if (data.state === "unknown") {
      send(res, 404, { error: "not_a_discover_city" }, CDN_UNKNOWN, tag);
      return;
    }
    const s = data.snapshot;
    if (data.state !== "built" || !s || !Array.isArray(s.events) || !Array.isArray(s.ctx) || !s.city) {
      send(res, 503, { error: "not_ready", state: data.state === "expired" ? "expired" : "unbuilt" }, null);
      return;
    }
    const body = {
      contract: 2,
      state: "built",
      version: data.version ?? null,
      builtAt: data.builtAt ?? null,
      validUntil: data.validUntil ?? null,
      snapshot: {
        city: pick(s.city, ["lat", "lng", "reachKm"]),
        cityKey: s.cityKey ?? null,
        venuesKind: s.venuesKind === true,
        staysEnabled: s.staysEnabled === true,
        ctx: s.ctx.map(ctxRow),
        events: s.events.map(withGeo(EVENT_KEYS)),
        ...(Array.isArray(s.trips) ? { trips: s.trips.map(withBrand(TRIP_KEYS)) } : {}),
        ...(s.tripMeta && typeof s.tripMeta === "object" ? {
          tripMeta: {
            destination: (Array.isArray(s.tripMeta.destination) ? s.tripMeta.destination : []).map((o) => pick(o, META_KEYS)),
            leavingFrom: (Array.isArray(s.tripMeta.leavingFrom) ? s.tripMeta.leavingFrom : []).map((o) => pick(o, META_KEYS)),
          },
        } : {}),
        ...(Array.isArray(s.experiences) ? { experiences: s.experiences.map(withGeo(EXPERIENCE_KEYS)) } : {}),
        // The venue card facts are the public venue card (issue_4490_venue_card_facts), forwarded whole.
        ...(Array.isArray(s.venues) ? { venues: s.venues.map((v) => ({ ...withGeo(VENUE_KEYS)(v), stayLive: v && v.stayLive === true })) } : {}),
        ...(Array.isArray(s.stays) ? { stays: s.stays.map((r) => ({ ...withGeo(STAY_KEYS)(r),
          available: stayAnswers(r.available) })) } : { stays: null }),
        ...(Array.isArray(s.venueChipKeys) ? { venueChipKeys: s.venueChipKeys.filter((k) => typeof k === "string") } : {}),
      },
    };
    const remainingMs = Date.parse(String(data.validUntil)) - Date.now();
    send(res, 200, body, remainingMs > 30_000 ? CDN_SHARED : null, tag);
  } catch {
    send(res, 502, { error: "upstream_unavailable" }, null);
  }
};
