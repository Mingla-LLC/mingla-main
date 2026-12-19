// MINGLA-INVARIANT: I-ADMIN-CRM-BOARD-STAMP-GATED | issue #4943 | Once loaded, the Admin board asks crm_board_stamp first and reads the board again only when the stamp moved; a board read whose pages disagree on the stamp is read again, never cached.
// Issue #4943 (A2): lib/crmBoardLoader.js with injected server calls.
//
//   PAGES     the board is read in pages of 500 following `next`, returned in the old whole-board shape, and
//             reading stops at 5,000 cards.
//   STAMP     same stamp: no board read, the same object back; new stamp: one read, then quiet again.
//   SNAPSHOT  pages that disagree on the stamp are read again from the start; three disagreeing reads are refused
//             (board_busy) and nothing is cached.
//   ERRORS    a page or stamp error is thrown; there is no other read to fall back to.
//   SHARED    two screens asking at once share one request.
//   WIRING    crmService.fetchBoard goes through the loader with crm_board_page and crm_board_stamp only.
//
// FAILS-ON-REVERT: make loadOnce always reload and "same stamp" goes red; drop the page stamp comparison and
// "snapshot" goes red.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_ATTEMPTS, MAX_CARDS, PAGE_SIZE, createBoardLoader } from "../lib/crmBoardLoader.js";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function card(i, at = "2026-12-19T10:00:00+00:00") {
  return { id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `Card ${i}`, updated_at: at };
}

// A fake server: `cards` in board order, the stamp, and a log of calls. `onPage` may change things between pages.
function server(cards, { stamp = "7:2026-12-19", pageError = null, onPage = null } = {}) {
  const s = { cards, stamp, calls: [] };
  s.page = async (args) => {
    s.calls.push(["page", args]);
    if (pageError) throw pageError;
    let start = 0;
    if (args.p_after_id) start = s.cards.findIndex((c) => c.id === args.p_after_id) + 1;
    const records = s.cards.slice(start, start + args.p_limit);
    const last = records[records.length - 1];
    const res = {
      pipeline: args.p_pipeline, records, total: s.cards.length, truncated: s.cards.length > 5000, today: "2026-12-19",
      stamp: s.stamp, next: records.length === args.p_limit ? { updated_at: last.updated_at, id: last.id } : null,
    };
    if (onPage) onPage(s, args);
    return res;
  };
  s.stampFn = async () => { s.calls.push(["stamp"]); return s.stamp; };
  s.count = (kind) => s.calls.filter((c) => c[0] === kind).length;
  return s;
}
const loaderFor = (s) => createBoardLoader({ page: s.page, stamp: s.stampFn });

describe("#4943 board pages", () => {
  it("reads every page following next and returns the whole-board shape", async () => {
    const s = server(Array.from({ length: 1234 }, (_, i) => card(i)));
    const data = await loaderFor(s)("hosts");
    assert.equal(PAGE_SIZE, 500);
    assert.equal(s.count("page"), 3);
    assert.deepEqual(Object.keys(data).sort(), ["pipeline", "records", "today", "total", "truncated"]);
    assert.deepEqual(data.records.map((r) => r.id), s.cards.map((r) => r.id));
    assert.equal(data.total, 1234);
    assert.equal(data.truncated, false);
    assert.equal(data.today, "2026-12-19");
    assert.equal(s.calls[0][1].p_after_id, null);
    assert.equal(s.calls[1][1].p_after_id, s.cards[499].id);
    assert.equal(s.calls[1][1].p_after_updated_at, s.cards[499].updated_at);
  });
  it("stops at 5,000 cards and says the board is truncated", async () => {
    const s = server(Array.from({ length: 5300 }, (_, i) => card(i)));
    const data = await loaderFor(s)("hosts");
    assert.equal(data.records.length, MAX_CARDS);
    assert.equal(data.truncated, true);
    assert.equal(s.count("page"), 10);
  });
});

describe("#4943 change stamp", () => {
  it("same stamp: no board read, the same object back", async () => {
    const s = server([card(1), card(2)]);
    const load = loaderFor(s);
    const a = await load("hosts");
    const b = await load("hosts");
    const c = await load("hosts");
    assert.equal(a, b);
    assert.equal(b, c);
    assert.equal(s.count("page"), 1);
    assert.equal(s.count("stamp"), 2);
  });
  it("a new stamp reads once, then goes quiet (no timer, no extra read)", async () => {
    const s = server([card(1)]);
    const load = loaderFor(s);
    await load("hosts");
    s.stamp = "8:2026-12-19";
    s.cards = [card(2), card(1)];
    const after = await load("hosts");
    assert.deepEqual(after.records.map((r) => r.name), ["Card 2", "Card 1"]);
    assert.equal(s.count("page"), 2);
    for (let i = 0; i < 5; i += 1) await load("hosts");
    assert.equal(s.count("page"), 2);
  });
  it("a new day is a new stamp", async () => {
    const s = server([card(1)]);
    const load = loaderFor(s);
    await load("hosts");
    s.stamp = "7:2026-12-20";
    await load("hosts");
    assert.equal(s.count("page"), 2);
  });
  it("each pipeline keeps its own stamp and cards", async () => {
    const s = server([card(1)]);
    const load = loaderFor(s);
    await load("hosts");
    await load("creators");
    await load("hosts");
    await load("creators");
    assert.equal(s.count("page"), 2);
  });
});

describe("#4943 snapshot agreement", () => {
  it("a write between pages: the board is read again from the start", async () => {
    let bumped = false;
    const s = server(Array.from({ length: 700 }, (_, i) => card(i)), {
      onPage: (srv, args) => { if (!bumped && !args.p_after_id) { bumped = true; srv.stamp = "8:2026-12-19"; } },
    });
    const load = loaderFor(s);
    const data = await load("hosts");
    // read 1: page 1 (stamp 7), page 2 (stamp 8) -> disagree; read 2: two pages at stamp 8.
    assert.equal(s.count("page"), 4);
    assert.equal(data.records.length, 700);
    await load("hosts");
    assert.equal(s.count("page"), 4, "cached at the agreed stamp");
  });
  it("pages that keep disagreeing are refused and not cached", async () => {
    let n = 0;
    const s = server(Array.from({ length: 700 }, (_, i) => card(i)), {
      onPage: (srv) => { n += 1; srv.stamp = `${n}:2026-12-19`; },
    });
    const load = loaderFor(s);
    await assert.rejects(load("hosts"), (e) => e.token === "board_busy");
    assert.equal(s.count("page"), MAX_ATTEMPTS * 2);
    await assert.rejects(load("hosts"), (e) => e.token === "board_busy");
    assert.equal(s.count("stamp"), 0, "nothing was cached, so no stamp check");
  });
});

describe("#4943 errors and sharing", () => {
  it("a page error is thrown, with no other read behind it", async () => {
    const s = server([card(1)], { pageError: Object.assign(new Error(""), { token: "not_ready" }) });
    await assert.rejects(loaderFor(s)("hosts"), (e) => e.token === "not_ready");
  });
  it("a stamp error is thrown, never a silent stale board", async () => {
    const s = server([card(1)]);
    let fail = false;
    const load = createBoardLoader({
      page: s.page,
      stamp: async () => { if (fail) throw Object.assign(new Error(""), { token: "network" }); return s.stamp; },
    });
    await load("hosts");
    fail = true;
    await assert.rejects(load("hosts"), (e) => e.token === "network");
  });
  it("two screens asking at once share one request", async () => {
    const s = server([card(1)]);
    const load = loaderFor(s);
    const [a, b] = await Promise.all([load("hosts"), load("hosts")]);
    assert.equal(a, b);
    assert.equal(s.count("page"), 1);
  });
});

describe("#4943 wiring", () => {
  it("crmService.fetchBoard goes through the loader with the paged read and the stamp only", () => {
    const svc = fs.readFileSync(path.join(SRC, "services", "crmService.js"), "utf8");
    assert.match(svc, /import \{ createBoardLoader \} from "\.\.\/lib\/crmBoardLoader";/);
    assert.match(svc, /page: \(args\) => call\(\(\) => supabase\.rpc\("crm_board_page", args\)\)/);
    assert.match(svc, /stamp: \(\) => call\(\(\) => supabase\.rpc\("crm_board_stamp"\)\)/);
    assert.doesNotMatch(svc, /crm_board_list/);
    assert.match(svc, /export function fetchBoard\(pipeline\) \{\n {2}return loadBoard\(pipeline\);\n\}/);
  });
  it("the loader stays a pure module with no timer and no fallback read", () => {
    const src = fs.readFileSync(path.join(SRC, "lib", "crmBoardLoader.js"), "utf8");
    assert.equal((src.match(/^import\s/m) || []).length, 0);
    assert.doesNotMatch(src, /Date\.now|setTimeout|setInterval|whole|not_ready/);
  });
});
