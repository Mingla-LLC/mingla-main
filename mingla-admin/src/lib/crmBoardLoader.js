// Issue #4943 (A2): the Hosts / Creators board loads in pages and reloads only when something changed.
//
// createBoardLoader({ page, stamp, whole, now }) returns load(pipeline):
//   - First load, or a full refresh due (every FULL_RELOAD_MS): read crm_board_page in pages of PAGE_SIZE,
//     following `next`, up to MAX_CARDS, and return the same shape crm_board_list always returned
//     ({ pipeline, records, total, truncated, today }).
//   - Otherwise ask crm_board_stamp first. Same stamp as the last load: return the cards already on screen
//     (the same object, no board read). A new stamp: read the board again.
//   - After a reload caused by a new stamp, the next call reloads once more ("settle"): the stamp moves the
//     moment a writer asks for it, a little before its rows are committed, so one more read covers a write
//     that was still landing.
//   - crm_board_page not deployed yet (token not_ready): fall back to crm_board_list for that pipeline.
//
// Every caller of crm.fetchBoard (Pipeline, Grading, Automations) shares one cache per pipeline, so a stamp
// that moved reloads once for all of them.

export const PAGE_SIZE = 500;
export const MAX_CARDS = 5000;
export const FULL_RELOAD_MS = 10 * 60_000;

export function createBoardLoader({ page, stamp, whole, now = () => Date.now() }) {
  const cache = new Map(); // pipeline -> { stamp, data, at, settle, paged }
  const inflight = new Map();

  async function readPaged(pipeline) {
    const records = [];
    const seen = new Set();
    let first = null;
    let after = null;
    for (let i = 0; i < Math.ceil(MAX_CARDS / PAGE_SIZE) + 1; i += 1) {
      const res = await page({
        p_pipeline: pipeline,
        p_limit: PAGE_SIZE,
        p_after_updated_at: after ? after.updated_at : null,
        p_after_id: after ? after.id : null,
      });
      if (!first) first = res;
      for (const r of res?.records || []) {
        // A card edited while the pages were read can move; never show it twice.
        if (r && !seen.has(r.id) && records.length < MAX_CARDS) { seen.add(r.id); records.push(r); }
      }
      const next = res?.next;
      if (!next || !next.id || records.length >= MAX_CARDS) break;
      after = next;
    }
    const total = Number(first?.total) || records.length;
    return {
      stamp: first?.stamp ?? null,
      data: { pipeline, records, total, truncated: total > MAX_CARDS, today: first?.today ?? null },
    };
  }

  async function reload(pipeline, { settle }) {
    try {
      const { stamp: s, data } = await readPaged(pipeline);
      cache.set(pipeline, { stamp: s, data, at: now(), settle, paged: true });
      return data;
    } catch (err) {
      if (err?.token !== "not_ready") throw err;
      const data = await whole(pipeline);
      cache.set(pipeline, { stamp: null, data, at: now(), settle: false, paged: false });
      return data;
    }
  }

  async function loadOnce(pipeline) {
    const hit = cache.get(pipeline);
    if (!hit || !hit.paged || hit.settle || now() - hit.at >= FULL_RELOAD_MS || hit.stamp == null) {
      return reload(pipeline, { settle: false });
    }
    const current = await stamp();
    if (current != null && String(current) === String(hit.stamp)) return hit.data;
    return reload(pipeline, { settle: true });
  }

  function load(pipeline) {
    // Two screens asking at once share one request.
    if (inflight.has(pipeline)) return inflight.get(pipeline);
    const p = loadOnce(pipeline).finally(() => inflight.delete(pipeline));
    inflight.set(pipeline, p);
    return p;
  }

  load.forget = (pipeline) => { if (pipeline) cache.delete(pipeline); else cache.clear(); };
  return load;
}
