// #4943 step 1 — gate G4 for the Discover CDN route (api/explore/v1/discover.js).
//
// MINGLA-INVARIANT: I-4943-B3 | issue #4943 | a built Discover snapshot from /api/explore/v1/discover is CDN-cacheable for everyone (cache-control public max-age=0; cdn-cache-control and vercel-cdn-cache-control "s-maxage=…, stale-while-revalidate=…" summing to at most 30 s; a vercel-cache-tag naming the city; vary on accept-encoding only) unless it expires within 30 s; it never depends on cookies or authorization; an unbuilt or expired city is an uncached 503, bad input an uncached 400 with no database call, and only the documented fields are forwarded.
//
// FAILS-ON-REVERT: delete the route and every test reds; drop a header, an input bound or the
// field projection and the matching test reds.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const HANDLER = "../explore/v1/discover.js";

const load = (rpcImpl) => {
  delete require.cache[require.resolve(HANDLER)];
  const original = Module._load;
  Module._load = function (request) {
    if (request === "../../../server/supabaseRpc") return { requestRpcJson: rpcImpl, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "y" };
    return original.apply(this, arguments);
  };
  try { return require(HANDLER); } finally { Module._load = original; }
};
const mockRes = () => {
  const headers = {};
  return { statusCode: 0, body: null, headers, setHeader(k, v) { headers[k.toLowerCase()] = v; }, end(b) { this.body = b; } };
};
const EVENT = {
  id: "e1", type: "event", currency: "USD", timezone: "America/New_York", partyTypes: ["rave"], vibeTags: [], musicGenres: [],
  brand: { id: "b1", slug: "b", name: "B", photoUrl: null }, title: "T", coverUrl: null, coverType: null, venueOrPlace: null,
  slug: "t", dates: [["2026-12-18T20:00:00+00:00", "2026-12-18T23:00:00+00:00", "America/New_York", 3000, 3000, null, null]],
  more: false, coveredUntil: null,
};
const SNAPSHOT = {
  context: { supplyTz: "America/New_York", majorityCurrency: "USD" }, cityKey: "raleigh|US", totals: { trips: 0 },
  venuesKind: false, nearestCity: null, staysEnabled: true, events: [EVENT],
};
const VALID_UNTIL = new Date(Date.now() + 9 * 60_000).toISOString();
const built = (extra = {}) => async () => ({ contract: 1, state: "built", version: 3, builtAt: "2026-12-17T00:00:00Z",
  validUntil: VALID_UNTIL, snapshot: SNAPSHOT, ...extra });
const Q = { country: "US", lat: "35.8", lng: "-78.65", name: "Raleigh" };
const call = async (query, rpc = built(), extra = {}) => {
  const calls = [];
  const handler = load(async (fn, args) => { calls.push({ fn, args }); return rpc(fn, args); });
  const res = mockRes();
  await handler({ method: "GET", query, headers: {}, ...extra }, res);
  return { res, calls };
};

test("G4D-1 a built city is served through the one anon read with the float anchor", async () => {
  const { res, calls } = await call(Q);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, [{ fn: "issue_4943_serving_discover", args: { p_name: "Raleigh", p_country: "US", p_lat: 35.8, p_lng: -78.65 } }]);
  assert.deepEqual(JSON.parse(res.body).snapshot, SNAPSHOT);
});

test("G4D-2 shared-cacheable for at most 30 s, tagged by city, varying only on encoding", async () => {
  const { res } = await call(Q);
  assert.equal(res.headers["cache-control"], "public, max-age=0, must-revalidate");
  for (const h of ["cdn-cache-control", "vercel-cdn-cache-control"]) {
    const m = /^s-maxage=(\d+), stale-while-revalidate=(\d+)$/.exec(res.headers[h]);
    assert.ok(m, h);
    assert.ok(Number(m[1]) + Number(m[2]) <= 30);
  }
  assert.equal(res.headers["vercel-cache-tag"], "discover:US:35.8:-78.65");
  assert.equal(res.headers.vary, "accept-encoding");
});

test("G4D-3 near expiry: served, not cached", async () => {
  const { res } = await call(Q, built({ validUntil: new Date(Date.now() + 10_000).toISOString() }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["cdn-cache-control"], "no-store");
});

test("G4D-4 unbuilt or expired: an uncached 503", async () => {
  for (const state of ["unbuilt", "expired"]) {
    const { res } = await call(Q, async () => ({ contract: 1, state, snapshot: null }));
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["cdn-cache-control"], "no-store");
    assert.equal(JSON.parse(res.body).state, state);
  }
});

test("G4D-5 input bounds: anything else is a 400 before any database call", async () => {
  for (const q of [
    {}, { ...Q, name: "" }, { ...Q, name: " Raleigh" }, { ...Q, name: "x".repeat(81) }, { ...Q, name: "Ral\u0000eigh" },
    { ...Q, country: "us" }, { ...Q, country: "USA" }, { ...Q, lat: "91" }, { ...Q, lng: "-181" }, { ...Q, lat: "1e-7" },
    { ...Q, lat: "abc" }, { ...Q, extra: "1" }, { name: "Raleigh", lat: "1" },
    // Coordinates finer than the 0.05-degree grid (a raw device position) are refused.
    { ...Q, lat: "35.7796" }, { ...Q, lng: "-78.6382" }, { ...Q, lat: "35.81" }, { ...Q, lng: "-78.66" }, { ...Q, lat: "35.800" },
  ]) {
    const { res, calls } = await call(q);
    assert.equal(res.statusCode, 400, JSON.stringify(q));
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(calls.length, 0);
  }
  const noCountry = await call({ lat: "1.05", lng: "2", name: "Somewhere" });
  assert.equal(noCountry.res.statusCode, 200);
  assert.equal(noCountry.calls[0].args.p_country, null);
});

test("G4D-6 only the documented fields are forwarded", async () => {
  const leaky = { ...SNAPSHOT, secret: 1, events: [{ ...EVENT, description: "x", internalScore: 9, brand: { ...EVENT.brand, email: "x" } }] };
  const { res } = await call(Q, built({ snapshot: leaky, debug: true }));
  const body = JSON.parse(res.body);
  assert.deepEqual(Object.keys(body).sort(), ["builtAt", "contract", "snapshot", "state", "validUntil", "version"]);
  assert.deepEqual(body.snapshot, SNAPSHOT);
});

test("G4D-7 never per viewer; errors never cached; GET only", async () => {
  const a = await call(Q);
  const b = await call(Q, built(), { headers: { cookie: "sb=1", authorization: "Bearer u" } });
  assert.equal(a.res.body, b.res.body);
  const src = require("node:fs").readFileSync(require.resolve(HANDLER), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(src, /req\.headers|cookie|authorization/i);
  for (const rpc of [async () => { throw new Error("down"); }, async () => null, async () => ({ contract: 2 })]) {
    const { res } = await call(Q, rpc);
    assert.equal(res.statusCode, 502);
    assert.equal(res.headers["cache-control"], "no-store");
  }
  const post = await call(Q, built(), { method: "POST" });
  assert.equal(post.res.statusCode, 405);
});

test("G4D-8 trips, trip options and experiences are forwarded with only their documented fields", async () => {
  const brand = { id: "b1", slug: "b", name: "B", photoUrl: null };
  const trip = { id: "t1", slug: "t", brand, title: "T", coverUrl: null, coverType: null, timezone: "UTC", currency: "USD",
    destination: "lisbon|PT", leavingFrom: "raleigh|US", destinationText: "To Lisbon", startsAtUtc: "2027-01-05T00:00:00+00:00",
    endsAtUtc: "2027-01-09T00:00:00+00:00", bookingDeadline: null, listMinor: 51000, saleMinor: null, saleEndsAt: null };
  const exp = { id: "x1", slug: "x", brand, title: "X", coverUrl: null, coverType: null, timezone: "UTC", currency: "USD",
    intents: ["romantic"], canCollect: true, firstPlace: "Stop", stops: 1, dates: [], more: false, coveredUntil: null };
  const tripMeta = { destination: [{ id: "lisbon|PT", label: "Lisbon, PT" }], leavingFrom: [] };
  const leaky = { ...SNAPSHOT,
    trips: [{ ...trip, internal: 1, brand: { ...brand, email: "x" } }],
    tripMeta: { ...tripMeta, destination: [{ id: "lisbon|PT", label: "Lisbon, PT", secret: 1 }], extra: [1] },
    experiences: [{ ...exp, description: "x" }] };
  const { res } = await call(Q, built({ snapshot: leaky }));
  const body = JSON.parse(res.body).snapshot;
  assert.deepEqual(body.trips, [trip]);
  assert.deepEqual(body.tripMeta, tripMeta);
  assert.deepEqual(body.experiences, [exp]);
});

test("G4D-9 venues and venue chip keys are forwarded with only their documented fields", async () => {
  const brand = { id: "b1", slug: "b", name: "B", photoUrl: null };
  const venue = { venueId: "v1", brand, venueSlug: "v", venueName: "V", venueType: "club", city: "Lagos",
    createdAt: "2026-12-01T00:00:00+00:00", timezone: "Africa/Lagos", coverUrl: null, coverType: null, coverHue: 140,
    facts: { venueId: "v1", onTodayLive: false } };
  const { res } = await call(Q, built({ snapshot: { ...SNAPSHOT, venuesKind: true,
    venues: [{ ...venue, ownerEmail: "x", brand: { ...brand, secret: 1 } }], venueChipKeys: ["club", 7, "bar_lounge"] } }));
  const body = JSON.parse(res.body).snapshot;
  assert.deepEqual(body.venues, [venue]);
  assert.deepEqual(body.venueChipKeys, ["club", "bar_lounge"]);
});

test("G4D-10 stays are forwarded as answers only: no inventory, commitments or holds", async () => {
  const brand = { id: "b1", slug: "b", name: "B", photoUrl: null };
  const stay = { venueId: "v1", brand, venueSlug: "v", venueName: "V", city: "Lagos", coverMediaUrl: null, coverMediaType: null,
    currency: "NGN", createdAt: "2026-12-01T00:00:00+00:00", propertyKind: "resort", timezone: "Africa/Lagos",
    offeringId: "o1", amountMinor: 5000000, coverPath: "x.jpg",
    available: { none: "11000000", tonight: "00000000", tomorrow: "10000000", weekend: "11000000" } };
  const { res } = await call(Q, built({ snapshot: { ...SNAPSHOT,
    stays: [{ ...stay, quantity: 3, nights: [{ sellable: 3, holds: [[1, "x"]] }], available: { ...stay.available, tonight: "x", extra: "1" } }] } }));
  const out = JSON.parse(res.body).snapshot.stays;
  assert.deepEqual(out, [{ ...stay, available: { ...stay.available, tonight: "00000000" } }]);
  assert.doesNotMatch(res.body, /holds|sellable|quantity|nights/);
});
