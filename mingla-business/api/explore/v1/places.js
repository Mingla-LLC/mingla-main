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
// s-maxage=60, stale-while-revalidate=60` and a `vercel-cache-tag` naming the
// cell, so a CDN hit costs the database nothing. The window keeps a change
// visible within the 1-2 minutes Seth approved on #4943 without a purge (the
// tag is there for the event-driven purge of a later step). The handler never
// reads cookies or authorization and varies only on encoding, so a cached copy
// is valid for every viewer. Errors and bad requests are never cached.
const { requestRpcJson } = require("../../../server/supabaseRpc");

const firstQueryValue = (value) => (Array.isArray(value) ? value[0] : value);

const SIGNAL = /^[a-z][a-z0-9_]{0,63}$/;
const CELL = /^[01]:-?[0-9]{1,4}:-?[0-9]{1,4}$/;
const ALLOWED_PARAMS = new Set(["cell", "signal"]);

const CDN_SHARED = "s-maxage=60, stale-while-revalidate=60";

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
  if (extra || typeof cell !== "string" || !CELL.test(cell) ||
      typeof signal !== "string" || !SIGNAL.test(signal)) {
    send(res, 400, { error: "bad_request" }, null);
    return;
  }
  try {
    const data = await requestRpcJson("issue_4943_serving_place_cell", {
      p_signal_id: signal,
      p_cell_id: cell,
    });
    if (!data || data.contract !== 1 || !Array.isArray(data.rows)) {
      send(res, 502, { error: "upstream_unavailable" }, null);
      return;
    }
    send(res, 200, data, `cell:${signal}:${cell}`);
  } catch {
    send(res, 502, { error: "upstream_unavailable" }, null);
  }
};
