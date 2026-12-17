// Issue #4943 step 1 (B, Discover): the CDN-served read of one city's Discover
// snapshot. GET /api/explore/v1/discover?country=&lat=&lng=&name=
//
// WHY. Discover's Events list, its filter counts and the city context were
// computed from scratch on every open (the filter sheet averaged 3.6 s). The
// answer depends only on the city, so it is built ahead of time per city
// (serving_discover_snapshots, rebuilt when an event, date or ticket changes
// and refreshed every 10 minutes) and handed out here. discover-merged-events
// fetches this URL and applies the filters itself.
//
// CACHING (gate G4). A built snapshot is shared by everyone: `cdn-cache-control:
// s-maxage=20, stale-while-revalidate=10` and a `vercel-cache-tag` naming the
// city. A snapshot within 30 s of expiry is served but not cached. A city not
// built yet (or expired) is a 503 that is never cached; the edge function then
// answers from the legacy RPC and asks for a build. The handler never reads
// cookies or authorization and varies only on encoding.
//
// INPUT BOUNDS. name 1-80 characters with no control characters, an optional
// two-letter upper-case country, decimal lat/lng in range, and nothing else:
// anything else is a 400 before any database call.
//
// PUBLIC PAYLOAD. Only the fields the client needs are forwarded (the event
// list with tags, dates and card prices, the city context, totals, city key,
// nearest city and the two switches); anything else the database might add is
// dropped.
const { requestRpcJson } = require("../../../server/supabaseRpc");

const firstQueryValue = (value) => (Array.isArray(value) ? value[0] : value);

const ALLOWED_PARAMS = new Set(["country", "lat", "lng", "name"]);
// Anchors sit on the 0.05-degree grid (the edge function snaps them): at most
// two decimals, a multiple of 0.05. Anything finer is refused, so device
// coordinates can never become separate cache entries.
const COORD = /^-?\d{1,3}(\.\d{1,2})?$/;
const onGrid = (n) => Math.abs(n * 20 - Math.round(n * 20)) < 1e-9;
const COUNTRY = /^[A-Z]{2}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const CDN_SHARED = "s-maxage=20, stale-while-revalidate=10";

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
  "coverUrl", "coverType", "coverHue", "facts"];
const withBrand = (keys) => (row) => ({ ...pick(row, keys), brand: pick(row && row.brand, BRAND_KEYS) });

const pick = (source, keys) => Object.fromEntries(keys.map((key) => [key, source == null ? null : source[key] ?? null]));

const send = (res, status, body, tag) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("vary", "accept-encoding");
  if (tag) {
    res.setHeader("cache-control", "public, max-age=0, must-revalidate");
    res.setHeader("cdn-cache-control", CDN_SHARED);
    res.setHeader("vercel-cdn-cache-control", CDN_SHARED);
    res.setHeader("vercel-cache-tag", tag);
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
  const lat = firstQueryValue(query.lat);
  const lng = firstQueryValue(query.lng);
  const latN = Number(lat);
  const lngN = Number(lng);
  if (extra || typeof name !== "string" || name.trim() !== name || name.length < 1 || name.length > 80 || CONTROL.test(name) ||
      (country !== undefined && (typeof country !== "string" || !COUNTRY.test(country))) ||
      typeof lat !== "string" || !COORD.test(lat) || !(latN >= -90 && latN <= 90) || !onGrid(latN) ||
      typeof lng !== "string" || !COORD.test(lng) || !(lngN >= -180 && lngN <= 180) || !onGrid(lngN)) {
    send(res, 400, { error: "bad_request" }, null);
    return;
  }
  try {
    const data = await requestRpcJson("issue_4943_serving_discover", {
      p_name: name, p_country: country ?? null, p_lat: latN, p_lng: lngN,
    });
    if (!data || data.contract !== 1) {
      send(res, 502, { error: "upstream_unavailable" }, null);
      return;
    }
    if (data.state !== "built" || !data.snapshot || !Array.isArray(data.snapshot.events)) {
      send(res, 503, { error: "not_ready", state: data.state === "expired" ? "expired" : "unbuilt" }, null);
      return;
    }
    const s = data.snapshot;
    const body = {
      contract: 1,
      state: "built",
      version: data.version ?? null,
      builtAt: data.builtAt ?? null,
      validUntil: data.validUntil ?? null,
      snapshot: {
        context: pick(s.context, ["supplyTz", "majorityCurrency"]),
        cityKey: s.cityKey ?? null,
        totals: s.totals ?? {},
        venuesKind: s.venuesKind === true,
        nearestCity: s.nearestCity ?? null,
        staysEnabled: s.staysEnabled === true,
        events: s.events.map(withBrand(EVENT_KEYS)),
        ...(Array.isArray(s.trips) ? { trips: s.trips.map(withBrand(TRIP_KEYS)) } : {}),
        ...(s.tripMeta && typeof s.tripMeta === "object" ? {
          tripMeta: {
            destination: (Array.isArray(s.tripMeta.destination) ? s.tripMeta.destination : []).map((o) => pick(o, META_KEYS)),
            leavingFrom: (Array.isArray(s.tripMeta.leavingFrom) ? s.tripMeta.leavingFrom : []).map((o) => pick(o, META_KEYS)),
          },
        } : {}),
        ...(Array.isArray(s.experiences) ? { experiences: s.experiences.map(withBrand(EXPERIENCE_KEYS)) } : {}),
        // The venue card facts are the public venue card (issue_4490_venue_card_facts), forwarded whole.
        ...(Array.isArray(s.venues) ? { venues: s.venues.map(withBrand(VENUE_KEYS)) } : {}),
        ...(Array.isArray(s.stays) ? { stays: s.stays.map((r) => ({ ...withBrand(STAY_KEYS)(r),
          available: stayAnswers(r.available) })) } : {}),
        ...(Array.isArray(s.venueChipKeys) ? { venueChipKeys: s.venueChipKeys.filter((k) => typeof k === "string") } : {}),
      },
    };
    const remainingMs = Date.parse(String(data.validUntil)) - Date.now();
    send(res, 200, body, remainingMs > 30_000 ? `discover:${country ?? ""}:${lat}:${lng}` : null);
  } catch {
    send(res, 502, { error: "upstream_unavailable" }, null);
  }
};
