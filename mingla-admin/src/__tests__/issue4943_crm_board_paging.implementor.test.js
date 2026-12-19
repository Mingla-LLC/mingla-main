// MINGLA-INVARIANT: I-ADMIN-CRM-BOARD-STAMP-GATED | issue #4943 | Between full reads the Admin board asks crm_board_stamp first and reads the board again only when the stamp moved (plus one settle read after a change, and a full read every 10 minutes).
// Issue #4943 (A2): lib/crmBoardLoader.js with injected server calls and clock.
//
//   PAGES     the board is read in pages of 500 following `next`, returned in the crm_board_list shape, a card that
//             moved between pages is shown once, and reading stops at 5,000 cards.
//   STAMP     same stamp: no board read, the same object back; new stamp: one read, then one settle read, then
//             quiet again; a full read every 10 minutes even with no change.
//   FALLBACK  crm_board_page not deployed (not_ready): crm_board_list is used; any other error is thrown.
//   SHARED    two screens asking at once share one request.
//   WIRING    crmService.fetchBoard goes through the loader with the three server functions.
//
// FAILS-ON-REVERT: make loadOnce always reload and "same stamp" goes red; drop the `settle` flag and "settle"
// goes red; drop the dedupe Set and "moved card" goes red.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FULL_RELOAD_MS, MAX_CARDS, PAGE_SIZE, createBoardLoader } from "../lib/crmBoardLoader.js";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function card(i, at = "2026-12-19T10:00:00+00:00") {
  return { id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `Card ${i}`, updated_at: at };
}

// A fake server: `cards` in board order, the stamp, and a log of calls.
function server(cards, { stamp = "7", pageError = null } = {}) {
  const s = { cards, stamp, calls: [] };
  s.page = async (args) => {
    s.calls.push(["page", args]);
    if (pageError) throw pageError;
    let start = 0;
    if (args.p_after_id) start = s.cards.findIndex((c) => c.id === args.p_after_id) + 1;
    const records = s.cards.slice(start, start + args.p_limit);
    const last = records[records.length - 1];
    return {
      pipeline: args.p_pipeline, records, total: s.cards.length, truncated: s.cards.length > 5000, today: "2026-12-19",
      stamp: s.stamp, next: records.length === args.p_limit ? { updated_at: last.updated_at, id: last.id } : null,
    };
  };
  s.stampFn = async () => { s.calls.push(["stamp"]); return s.stamp; };
  s.whole = async (pipeline) => {
    s.calls.push(["whole", pipeline]);
    return { pipeline, records: s.cards.slice(0, 5000), total: s.cards.length, truncated: s.cards.length > 5000, today: "2026-12-19" };
  };
  s.count = (kind) => s.calls.filter((c) => c[0] === kind).length;
  return s;
}
function clock(t = 1_000_000) { return { now: () => t, add: (ms) => { t += ms; } }; }
function loaderFor(s, c = clock()) { return createBoardLoader({ page: s.page, stamp: s.stampFn, whole: s.whole, now: c.now }); }

describe("#4943 board pages", () => {
  it("reads every page following next and returns the crm_board_list shape", async () => {
    const s = server(Array.from({ length: 1234 }, (_, i) => card(i)));
    const data = await loaderFor(s)("hosts");
    assert.equal(PAGE_SIZE, 500);
    assert.equal(s.count("page"), 3);
    assert.deepEqual(Object.keys(data).sort(), ["pipeline", "records", "today", "total", "truncated"]);
    assert.equal(data.records.length, 1234);
    assert.deepEqual(data.records.map((r) => r.id), s.cards.map((r) => r.id));
    assert.equal(data.total, 1234);
    assert.equal(data.truncated, false);
    const second = s.calls[1][1];
    assert.equal(second.p_after_id, s.cards[499].id);
    assert.equal(second.p_after_updated_at, s.cards[499].updated_at);
    assert.equal(s.calls[0][1].p_after_id, null);
  });
  it("a card that moved between pages is shown once", async () => {
    const s = server(Array.from({ length: 600 }, (_, i) => card(i)));
    const page = s.page;
    s.page = async (args) => {
      const res = await page(args);
      if (args.p_after_id) res.records = [s.cards[10], ...res.records]; // edited mid-read, read again
      return res;
    };
    const data = await createBoardLoader({ page: s.page, stamp: s.stampFn, whole: s.whole, now: clock().now })("hosts");
    assert.equal(data.records.length, 600);
    assert.equal(new Set(data.records.map((r) => r.id)).size, 600);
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
  it("a new stamp reads once, then once more to settle, then goes quiet", async () => {
    const s = server([card(1)]);
    const load = loaderFor(s);
    await load("hosts");
    s.stamp = "8";
    s.cards = [card(2), card(1)];
    const after = await load("hosts");
    assert.deepEqual(after.records.map((r) => r.name), ["Card 2", "Card 1"]);
    assert.equal(s.count("page"), 2);
    await load("hosts"); // settle
    assert.equal(s.count("page"), 3);
    await load("hosts");
    await load("hosts");
    assert.equal(s.count("page"), 3, "quiet again once settled");
  });
  it("reads in full every 10 minutes even with no change", async () => {
    const s = server([card(1)]);
    const c = clock();
    const load = loaderFor(s, c);
    await load("hosts");
    c.add(FULL_RELOAD_MS - 1);
    await load("hosts");
    assert.equal(s.count("page"), 1);
    c.add(1);
    await load("hosts");
    assert.equal(s.count("page"), 2);
  });
  it("each pipeline keeps its own stamp and cards", async () => {
    const s = server([card(1)]);
    const load = loaderFor(s);
    await load("hosts");
    await load("creators");
    assert.equal(s.count("page"), 2);
    await load("hosts");
    await load("creators");
    assert.equal(s.count("page"), 2);
  });
  it("a failing stamp check is an error, never a silent stale board", async () => {
    const s = server([card(1)]);
    let fail = false;
    const load = createBoardLoader({
      page: s.page,
      stamp: async () => { if (fail) throw Object.assign(new Error(""), { token: "network" }); return s.stamp; },
      whole: s.whole,
      now: clock().now,
    });
    await load("hosts");
    fail = true;
    await assert.rejects(load("hosts"), (e) => e.token === "network");
  });
});

describe("#4943 fallback and sharing", () => {
  it("crm_board_page not deployed: crm_board_list answers", async () => {
    const s = server([card(1)], { pageError: Object.assign(new Error(""), { token: "not_ready" }) });
    const load = loaderFor(s);
    const data = await load("hosts");
    assert.equal(data.records.length, 1);
    assert.equal(s.count("whole"), 1);
    await load("hosts");
    assert.equal(s.count("whole"), 2, "no stamp to compare: reads the whole board as before");
    assert.equal(s.count("stamp"), 0);
  });
  it("any other page error is thrown", async () => {
    const s = server([card(1)], { pageError: Object.assign(new Error(""), { token: "forbidden" }) });
    await assert.rejects(loaderFor(s)("hosts"), (e) => e.token === "forbidden");
    assert.equal(s.count("whole"), 0);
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
  it("crmService.fetchBoard goes through the loader with the paged read, the stamp and the old read", () => {
    const svc = fs.readFileSync(path.join(SRC, "services", "crmService.js"), "utf8");
    assert.match(svc, /import \{ createBoardLoader \} from "\.\.\/lib\/crmBoardLoader";/);
    assert.match(svc, /page: \(args\) => call\(\(\) => supabase\.rpc\("crm_board_page", args\)\)/);
    assert.match(svc, /stamp: \(\) => call\(\(\) => supabase\.rpc\("crm_board_stamp"\)\)/);
    assert.match(svc, /whole: \(pipeline\) => call\(\(\) => supabase\.rpc\("crm_board_list", \{ p_pipeline: pipeline \}\)\)/);
    assert.match(svc, /export function fetchBoard\(pipeline\) \{\n {2}return loadBoard\(pipeline\);\n\}/);
  });
  it("the loader stays a pure module", () => {
    const src = fs.readFileSync(path.join(SRC, "lib", "crmBoardLoader.js"), "utf8");
    assert.equal((src.match(/^import\s/m) || []).length, 0);
  });
});
