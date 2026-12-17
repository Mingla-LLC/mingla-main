// #4943 step 1 — gate G4 for the "near you" CDN route (api/explore/v1/places.js).
//
// MINGLA-INVARIANT: I-4943-B2 | issue #4943 | the public route forwards only contract, signal, cell, state, version, builtAt and 10-field order-only rows; any other field (a score, contributions) is dropped and a row of any other shape is a 502 that is never cached.
// MINGLA-INVARIANT: I-4943-B1 | issue #4943 | a successful /api/explore/v1/places answer (a built or empty cell) is CDN-cacheable for everyone (cache-control public max-age=0, cdn-cache-control and vercel-cdn-cache-control "s-maxage=…, stale-while-revalidate=…" summing to at most 30 s, a vercel-cache-tag naming cell:<signal>:<cell>, vary on accept-encoding only) and never depends on cookies or authorization; bad requests, unknown signals, out-of-grid cells, extra query keys, unbuilt cells and upstream errors are no-store, and invalid input never reaches the database.
//
// FAILS-ON-REVERT: delete the route or its cache headers and G4-1/G4-2 red; let it read a
// cookie or accept an extra query key and G4-3/G4-4 red; cache an error and G4-5 reds.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const HANDLER = "../explore/v1/places.js";

const load = (rpcImpl) => {
  delete require.cache[require.resolve(HANDLER)];
  const original = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "../../../server/supabaseRpc") {
      return { requestRpcJson: rpcImpl, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "y" };
    }
    return original.apply(this, arguments);
  };
  try { return require(HANDLER); } finally { Module._load = original; }
};

const mockRes = () => {
  const headers = {};
  return {
    statusCode: 0, body: null, headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(b) { this.body = b; },
  };
};

const SNAPSHOT = {
  contract: 2, signal: "drinks", cell: "0:357:-787", state: "built", version: 41, builtAt: "2026-12-17T15:00:00Z",
  rows: [["d1b5d1a0-0000-4000-a000-000000000001", 35.78, -78.64, 7812.441, 20, 1, "active", 1000, 4000, "USD"]],
};

const call = async (query, rpc = async () => SNAPSHOT, extra = {}) => {
  const calls = [];
  const handler = load(async (fn, args) => { calls.push({ fn, args }); return rpc(fn, args); });
  const res = mockRes();
  await handler({ method: "GET", query, headers: {}, ...extra }, res);
  return { res, calls };
};

test("G4-1 a hit returns the snapshot through the one anon read", async () => {
  const { res, calls } = await call({ cell: "0:357:-787", signal: "drinks" });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), SNAPSHOT);
  assert.deepEqual(calls, [{ fn: "issue_4943_serving_place_cell", args: { p_signal_id: "drinks", p_cell_id: "0:357:-787" } }]);
});

test("G4-2 a hit is shared-cacheable at the CDN with stale-while-revalidate and an entity tag", async () => {
  const { res } = await call({ cell: "0:357:-787", signal: "drinks" });
  assert.equal(res.headers["cache-control"], "public, max-age=0, must-revalidate");
  for (const h of ["cdn-cache-control", "vercel-cdn-cache-control"]) {
    assert.match(res.headers[h], /^s-maxage=\d+, stale-while-revalidate=\d+$/, `${h}: ${res.headers[h]}`);
    const sMaxAge = Number(/s-maxage=(\d+)/.exec(res.headers[h])[1]);
    const swr = Number(/stale-while-revalidate=(\d+)/.exec(res.headers[h])[1]);
    // Seth's approved freshness on #4943 is 1-2 minutes end to end: the builder
    // tick (up to 60 s) plus the build plus this window must stay inside it.
    assert.ok(sMaxAge + swr <= 30, `${h} keeps a copy for at most 30 s without a purge`);
  }
  assert.equal(res.headers["vercel-cache-tag"], "cell:drinks:0:357:-787");
  assert.equal(res.headers.vary, "accept-encoding");
});

test("G4-3 the answer never depends on who asks (cookies and authorization are ignored)", async () => {
  const anon = await call({ cell: "0:357:-787", signal: "drinks" });
  const signedIn = await call({ cell: "0:357:-787", signal: "drinks" }, undefined, {
    headers: { cookie: "sb-access-token=abc", authorization: "Bearer user-jwt" },
  });
  assert.equal(signedIn.res.body, anon.res.body);
  assert.deepEqual(signedIn.res.headers, anon.res.headers);
  assert.deepEqual(signedIn.calls, anon.calls);
  assert.doesNotMatch(String(anon.res.headers.vary), /cookie|authorization/i);
  const src = require("node:fs").readFileSync(require.resolve(HANDLER), "utf8")
    .split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(src, /req\.headers|cookie|authorization/i, "the handler must not read request headers");
});

test("G4-4 one canonical URL per snapshot: bad or extra keys are 400 and no-store", async () => {
  for (const q of [
    {}, { cell: "0:357:-787" }, { signal: "drinks" },
    { cell: "2:1:1", signal: "drinks" }, { cell: "0:357:-787", signal: "Drinks" },
    { cell: "0:357:-787", signal: "t4943_a" }, { cell: "0:357:-787", signal: "zz_unknown" },
    { cell: "0:9999:1", signal: "drinks" }, { cell: "0:-901:1", signal: "drinks" },
    { cell: "1:181:1", signal: "drinks" }, { cell: "1:1:-361", signal: "drinks" },
    { cell: "0:357:-787", signal: "drinks", v: "9" }, { cell: "0:357:-787", signal: "drinks; select" },
  ]) {
    const { res, calls } = await call(q);
    assert.equal(res.statusCode, 400, JSON.stringify(q));
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["cdn-cache-control"], "no-store");
    assert.equal(res.headers["vercel-cache-tag"], undefined);
    assert.equal(calls.length, 0);
  }
});

test("G4-5 an upstream error or a wrong contract is never cached", async () => {
  for (const rpc of [async () => { throw new Error("down"); }, async () => null, async () => ({ contract: 1, rows: [] })]) {
    const { res } = await call({ cell: "0:357:-787", signal: "drinks" }, rpc);
    assert.equal(res.statusCode, 502);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["cdn-cache-control"], "no-store");
    assert.equal(res.headers["vercel-cdn-cache-control"], "no-store");
  }
});

test("G4-6 only GET and HEAD", async () => {
  const { res } = await call({ cell: "0:357:-787", signal: "drinks" }, undefined, { method: "POST" });
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers["cache-control"], "no-store");
});

test("G4-7 a cell not built yet is a 503 that is never cached; an empty cell is a cacheable answer", async () => {
  const unbuilt = await call({ cell: "0:357:-787", signal: "drinks" }, async () => ({ ...SNAPSHOT, state: "unbuilt", version: null, rows: [] }));
  assert.equal(unbuilt.res.statusCode, 503);
  assert.equal(unbuilt.res.headers["cache-control"], "no-store");
  assert.equal(unbuilt.res.headers["cdn-cache-control"], "no-store");
  const empty = await call({ cell: "0:357:-787", signal: "drinks" }, async () => ({ ...SNAPSHOT, state: "empty", version: null, rows: [] }));
  assert.equal(empty.res.statusCode, 200);
  assert.match(empty.res.headers["cdn-cache-control"], /^s-maxage=/);
});

test("G4-8 the route accepts exactly the signals the deck serves", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const deck = fs.readFileSync(path.join(__dirname, "../../../supabase/functions/discover-cards/index.ts"), "utf8");
  const deckSignals = [...new Set([...deck.matchAll(/signalIds: \[([^\]]*)\]/g)]
    .flatMap((m) => (m[1].match(/'([a-z_]+)'/g) || []).map((x) => x.slice(1, -1))))].sort();
  const route = fs.readFileSync(require.resolve(HANDLER), "utf8");
  const block = /const SIGNALS = new Set\(\[([\s\S]*?)\]\)/.exec(route)[1];
  const routeSignals = [...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort();
  assert.ok(deckSignals.length >= 10);
  assert.deepEqual(routeSignals, deckSignals);
});

test("G4-9 the public payload carries order only: extra fields are dropped and other row shapes refused", async () => {
  const leaky = await call({ cell: "0:357:-787", signal: "drinks" }, async () => ({ ...SNAPSHOT, score: 150, contributions: { a: 1 } }));
  assert.equal(leaky.res.statusCode, 200);
  assert.deepEqual(Object.keys(JSON.parse(leaky.res.body)).sort(), ["builtAt", "cell", "contract", "rows", "signal", "state", "version"]);
  const oldShape = await call({ cell: "0:357:-787", signal: "drinks" }, async () => ({
    ...SNAPSHOT, rows: [["d1b5d1a0-0000-4000-a000-000000000001", 35.78, -78.64, 150, 20, "active", 1000, 4000, "USD"]],
  }));
  assert.equal(oldShape.res.statusCode, 502);
  assert.equal(oldShape.res.headers["cache-control"], "no-store");
});
