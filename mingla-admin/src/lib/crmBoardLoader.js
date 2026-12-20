// Issue #4943 (A2): the Hosts / Creators board loads in pages and reloads only when the board changed.
//
// createBoardLoader({ page, stamp }) returns load(pipeline):
//   - First load: read crm_board_page in pages of PAGE_SIZE, following `next`, up to MAX_CARDS, and return the
//     shape crm_board_list always returned ({ pipeline, records, total, truncated, today }).
//   - Later loads: ask crm_board_stamp. The stamp changes exactly when a committed write reaches any input of the
//     board (or the day changes), so the same stamp returns the cards already on screen (the same object, no board
//     read) and a new stamp reads the board again.
//   - Each page carries the stamp of its own snapshot. When a write lands between two pages, the pages disagree;
//     the board is read again from the start until they agree. After MAX_ATTEMPTS the read is refused (error
//     token board_busy) and nothing is cached, so the next call reads again.
//
// Every caller of crm.fetchBoard (Pipeline, Grading, Automations) shares one cache per pipeline.

export const PAGE_SIZE = 500;
export const MAX_CARDS = 5000;
export const MAX_ATTEMPTS = 3;

export class BoardBusyError extends Error {
  constructor() {
    super("");
    this.name = "BoardBusyError";
    this.token = "board_busy";
  }
}

export function createBoardLoader({ page, stamp }) {
  const cache = new Map(); // pipeline -> { stamp, data }
  const inflight = new Map();

  async function readOnce(pipeline) {
    const records = [];
    let first = null;
    let consistent = true;
    let after = null;
    for (;;) {
      const res = await page({
        p_pipeline: pipeline,
        p_limit: PAGE_SIZE,
        p_after_updated_at: after ? after.updated_at : null,
        p_after_id: after ? after.id : null,
      });
      if (!first) first = res;
      else if (res.stamp !== first.stamp) { consistent = false; break; }
      for (const r of res.records) {
        if (records.length < MAX_CARDS) records.push(r);
      }
      if (!res.next || records.length >= MAX_CARDS) break;
      after = res.next;
    }
    return {
      consistent,
      stamp: first.stamp,
      data: { pipeline, records, total: first.total, truncated: first.truncated, today: first.today },
    };
  }

  async function reload(pipeline) {
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      const read = await readOnce(pipeline);
      if (read.consistent) {
        cache.set(pipeline, { stamp: read.stamp, data: read.data });
        return read.data;
      }
    }
    cache.delete(pipeline);
    throw new BoardBusyError();
  }

  async function loadOnce(pipeline) {
    const hit = cache.get(pipeline);
    if (!hit) return reload(pipeline);
    const current = await stamp();
    if (current === hit.stamp) return hit.data;
    return reload(pipeline);
  }

  function load(pipeline) {
    // Two screens asking at once share one request.
    if (inflight.has(pipeline)) return inflight.get(pipeline);
    const p = loadOnce(pipeline).finally(() => inflight.delete(pipeline));
    inflight.set(pipeline, p);
    return p;
  }

  return load;
}
