// Issue #4943 step 1 (B, "near you"): the CDN-served read of one precomputed
// cell snapshot. GET /api/explore/v1/places?cell=<level:lat:lng>&signal=<id>
//
// WHY. Every deck open used to run issue_1384_query_servable_places_by_signal,
// which walks every place worldwide for the signal. The answer depends only on
// WHERE, not WHO, so it is now built ahead of time per grid cell
// (serving_place_cells, rebuilt within about a minute of a place change) and
// handed out here. The discover-cards edge function fetches these URLs and
// applies everything personal (radius, exclusions, price filter, limit) itself.
//
// CACHING (gate G4). A hit is shared by everyone: `cdn-cache-control:
// s-maxage=20, stale-while-revalidate=10` and a `vercel-cache-tag` naming the
// cell, so a CDN hit costs the database nothing. With the builder's one-minute
// tick that keeps a rescore or price edit visible within the 1-2 minutes Seth
// approved on #4943 without a purge (the tag is there for the event-driven
// purge of a later step). The handler never reads cookies or authorization and
// varies only on encoding, so a cached copy is valid for every viewer. Errors,
// bad requests and cells not built yet are never cached; the deck answers
// those chips from the legacy RPC.
//
// INPUT BOUNDS. Only the deck's known signals and in-grid cell ids are
// accepted; anything else is a 400 before any database call.
const { requestRpcJson } = require("../../../server/supabaseRpc");

const firstQueryValue = (value) => (Array.isArray(value) ? value[0] : value);

// The signals the deck serves (discover-cards CATEGORY_TO_SIGNAL; a test keeps
// the two in step).
const SIGNALS = new Set([
  "brunch", "casual_food", "creative_arts", "drinks", "fine_dining", "icebreakers",
  "lively", "movies", "nature", "play", "romantic", "scenic", "theatre",
]);
const CELL = /^([01]):(-?[0-9]{1,4}):(-?[0-9]{1,4})$/;
const ALLOWED_PARAMS = new Set(["cell", "signal"]);

// Mirrors SQL public.issue_4943_cell_id_in_bounds.
const cellInBounds = (cell) => {
  const m = CELL.exec(cell);
  if (!m) return false;
  const la = Number(m[2]);
  const lo = Number(m[3]);
  return m[1] === "0"
    ? la >= -900 && la <= 900 && lo >= -1800 && lo <= 1800
    : la >= -180 && la <= 180 && lo >= -360 && lo <= 360;
};

const CDN_SHARED = "s-maxage=20, stale-while-revalidate=10";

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

module.exports = async function explorePlacesHandler(req, res) {
  if (req.method && req.method !== "GET" && req.method !== "HEAD") {
    send(res, 405, { error: "method_not_allowed" }, null);
    return;
  }
  const query = req.query || {};
  const extra = Object.keys(query).find((key) => !ALLOWED_PARAMS.has(key));
  const cell = firstQueryValue(query.cell);
  const signal = firstQueryValue(query.signal);
  // One canonical URL per snapshot: anything else would split the cache.
  if (extra || typeof cell !== "string" || !cellInBounds(cell) ||
      typeof signal !== "string" || !SIGNALS.has(signal)) {
    send(res, 400, { error: "bad_request" }, null);
    return;
  }
  try {
    const data = await requestRpcJson("issue_4943_serving_place_cell", {
      p_signal_id: signal,
      p_cell_id: cell,
    });
    if (!data || data.contract !== 2 || !Array.isArray(data.rows)) {
      send(res, 502, { error: "upstream_unavailable" }, null);
      return;
    }
    if (data.state !== "built" && data.state !== "empty") {
      // Not built yet: never cached, so the first request after the build
      // gets the real snapshot.
      send(res, 503, { error: "not_ready" }, null);
      return;
    }
    // The public payload carries order only: forward the known fields and the
    // 10-field order-only rows, nothing else the database might add.
    if (!data.rows.every((row) => Array.isArray(row) && row.length === 10)) {
      send(res, 502, { error: "upstream_unavailable" }, null);
      return;
    }
    send(res, 200, {
      contract: data.contract,
      signal: data.signal,
      cell: data.cell,
      state: data.state,
      version: data.version ?? null,
      builtAt: data.builtAt ?? null,
      rows: data.rows,
    }, `cell:${signal}:${cell}`);
  } catch {
    send(res, 502, { error: "upstream_unavailable" }, null);
  }
};
