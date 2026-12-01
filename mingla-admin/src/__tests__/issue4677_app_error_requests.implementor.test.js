// MINGLA-INVARIANT: I-4677-APP-ERROR-REQUESTS-LIVE | issue #4677 | the Support panel and the Work board follow app error reports by realtime (ops_app_error_signals on the request list channel, one refetch per burst, removed on close) with the poll as the fallback (A-1 here; RLS in the #4677 SQL suite T-LIVE).
// MINGLA-INVARIANT: I-4677-APP-ERROR-SIGHTINGS-BY-RPC | issue #4677 | Admin reads app error sightings and searches requests only through the staff RPCs issue_4677_app_error_sightings and issue_4677_request_search, never from the tables, and shows the search box to Support staff only (A-4 here; refusals in the #4677 SQL suite T-SIGHT, T-SEARCH).
//
// Issue #4677, app error requests after the live demo (Seth's four calls), Admin side:
//   A-1  realtime: the request list channel also follows ops_app_error_signals;
//        a report is one refetch; cleanup removes the channel
//   A-2  search words: the query sent, the exact reference that opens by
//        itself (any case, one result only), why a result matched
//   A-3  sightings words: who (and brand, team marked), reference, cause,
//        version and platform, where; seen counts; the code list
//   A-4  wiring: the panel calls the two RPCs, the Work page opens a result
//        with its sighting marked, nothing reads the app error tables, the
//        search box is for Support staff only, the request title carries no
//        "(ref ...)" suffix
//
// Run: node --test src/__tests__/issue4677_app_error_requests.implementor.test.js (from mingla-admin).
import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { APP_ERROR_SIGNAL_TABLE, REQUEST_LIST_CHANNEL, subscribeRequestList } from "../lib/supportLive.js";
import {
  appErrorCodeLines,
  exactReferenceResult,
  looksLikeReference,
  noSearchResultWords,
  platformWords,
  requestSearchQuery,
  searchMatchWords,
  seenWords,
  sightingLines,
  sightingWho,
  versionWords,
} from "../lib/supportRequests.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, "..", rel), "utf8");
const readRepo = (rel) => fs.readFileSync(path.join(here, "..", "..", "..", rel), "utf8");

function fakeClient() {
  const channels = [];
  const removed = [];
  return {
    channels,
    removed,
    channel(name) {
      const ch = {
        name, handlers: [],
        on(type, filter, cb) { this.handlers.push({ type, filter, cb }); return this; },
        subscribe() { return this; },
      };
      channels.push(ch);
      return ch;
    },
    removeChannel(ch) { removed.push(ch); return Promise.resolve("ok"); },
  };
}

describe("#4677 app error requests A-1: live like host conversations", () => {
  it("the request list channel follows the app error signal table", () => {
    const client = fakeClient();
    const stop = subscribeRequestList(client, () => {});
    const ch = client.channels[0];
    assert.equal(ch.name, REQUEST_LIST_CHANNEL);
    assert.equal(APP_ERROR_SIGNAL_TABLE, "ops_app_error_signals");
    assert.ok(ch.handlers.some((h) => h.type === "postgres_changes" && h.filter.table === "ops_app_error_signals" && h.filter.event === "*" && h.filter.schema === "public"));
    stop();
    assert.deepEqual(client.removed, [ch]);
  });
  it("app error reports and conversation changes together are one refetch; none after close", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const client = fakeClient();
      let n = 0;
      const stop = subscribeRequestList(client, () => { n += 1; }, { waitMs: 500 });
      const ch = client.channels[0];
      const signal = ch.handlers.find((h) => h.filter.table === "ops_app_error_signals");
      const tickets = ch.handlers.find((h) => h.filter.table === "support_tickets");
      signal.cb({ eventType: "UPDATE" });
      signal.cb({ eventType: "UPDATE" });
      tickets.cb({ eventType: "UPDATE" });
      mock.timers.tick(500);
      assert.equal(n, 1);
      signal.cb({ eventType: "INSERT" });
      stop();
      mock.timers.tick(500);
      assert.equal(n, 1);
    } finally {
      mock.timers.reset();
    }
  });
});

describe("#4677 app error requests A-2: search words", () => {
  it("sends 2 to 80 characters, spaces tidied", () => {
    assert.equal(requestSearchQuery("  SDTHRC "), "SDTHRC");
    assert.equal(requestSearchQuery("Ada   Host"), "Ada Host");
    assert.equal(requestSearchQuery("x"), "");
    assert.equal(requestSearchQuery(""), "");
    assert.equal(requestSearchQuery("a".repeat(81)), "");
    assert.equal(looksLikeReference("SDTHRC"), true);
    assert.equal(looksLikeReference("Ada Host"), false);
  });
  it("only the one exact reference (any case) opens by itself", () => {
    const answer = { rows: [{ card_id: "c1", match: "reference", matched: "SDTHRC", sighting_id: 7 }] };
    assert.deepEqual(exactReferenceResult(answer, "sdthrc"), answer.rows[0]);
    assert.equal(exactReferenceResult(answer, "SDTH"), null, "the start of a reference is a list to pick from");
    assert.equal(exactReferenceResult({ rows: [{ card_id: "c1", match: "host", matched: "SDTHRC" }] }, "SDTHRC"), null);
    assert.equal(exactReferenceResult({ rows: [...answer.rows, { card_id: "c2", match: "reference", matched: "sdthrc" }] }, "SDTHRC"), null, "two requests: pick");
    assert.equal(exactReferenceResult(null, "SDTHRC"), null);
  });
  it("says why a result matched", () => {
    assert.equal(searchMatchWords({ match: "reference", matched: "SDTHRC" }), "Reference SDTHRC");
    assert.equal(searchMatchWords({ match: "host", matched: "Ada Host" }), "Host: Ada Host");
    assert.equal(searchMatchWords({ match: "brand", matched: "Harmattan Club" }), "Brand: Harmattan Club");
    assert.equal(noSearchResultWords(" SDTXYZ "), "No request matches “SDTXYZ”.");
  });
});

describe("#4677 app error requests A-3: sightings", () => {
  it("one sighting reads who, brand, reference, cause, version and where", () => {
    const l = sightingLines({ person_name: "Ada Host", person_kind: "host", brand_name: "Harmattan Club", reference: "SDTHRC",
      cause: "Permission refused by the database", app_version: "1.3.2", platform: "web", route: "/event/abc/dates" });
    assert.deepEqual(l, { who: "Ada Host · Harmattan Club", reference: "SDTHRC", cause: "Permission refused by the database",
      where: "/event/abc/dates", version: "version 1.3.2 on Web" });
  });
  it("a teammate is marked, a nameless host still reads, and missing parts are left out", () => {
    assert.equal(sightingWho({ person_name: "Kunle", person_kind: "team" }), "Kunle (team)");
    assert.equal(sightingWho({ person_kind: "host" }), "A host");
    assert.equal(sightingLines({}).cause, "An error with no plain name yet");
    assert.equal(versionWords({ platform: "ios" }), "iOS");
    assert.equal(versionWords({ app_version: "1.3.0" }), "version 1.3.0");
    assert.equal(versionWords({}), "");
    assert.equal(platformWords("android"), "Android");
  });
  it("seen counts and the code list inside the request", () => {
    assert.equal(seenWords(1), "Seen once");
    assert.equal(seenWords(3), "Seen 3 times");
    assert.equal(seenWords(undefined), "Seen 0 times");
    assert.deepEqual(appErrorCodeLines({ codes: [
      { code: "pg_42501", code_label: "Permission refused by the database", seen_count: 2 },
      { code: "unrecognised_error", code_label: null, seen_count: 1 },
    ] }), [
      { code: "pg_42501", label: "Permission refused by the database", count: 2 },
      { code: "unrecognised_error", label: "An error with no plain name yet", count: 1 },
    ]);
    assert.deepEqual(appErrorCodeLines(null), []);
  });
});

describe("#4677 app error requests A-4: wiring", () => {
  const panel = read("components/ops/SupportPanel.jsx");
  const page = read("pages/WorkBoardPage.jsx");
  const service = read("services/opsService.js");
  it("the service calls the two staff RPCs", () => {
    assert.match(service, /rpc\("issue_4677_app_error_sightings", \{ p_card_id: cardId \}\)/);
    assert.match(service, /rpc\("issue_4677_request_search", \{ p_query: query \}\)/);
  });
  it("the panel searches and lists sightings through them, the box for Support staff only", () => {
    assert.match(panel, /ops\.searchRequests\(query\)/);
    assert.match(panel, /ops\.listAppErrorSightings\(cardId\)/);
    assert.match(panel, /read\?\.data\?\.support && <RequestSearchBox/);
    assert.match(panel, /exactReferenceResult\(answer, query\)/);
    assert.match(panel, /data-sighting-highlight/);
    assert.match(panel, /Error sightings/);
  });
  it("the Work page opens a result with its sighting marked, in every request panel", () => {
    assert.match(page, /onOpenSearchResult=\{openSearchResult\}/);
    assert.equal((page.match(/highlight=\{markFor\(/g) || []).length, 2);
    assert.match(page, /stack\.openSide\(\{ kind: "request", id: r\.card_id \}, \{ fresh: true \}\)/);
  });
  it("nothing in Admin reads the app error tables directly", () => {
    const files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== "__tests__" && e.name !== "node_modules") walk(p); }
        else if (/\.(jsx?|tsx?)$/.test(e.name)) files.push(p);
      }
    };
    walk(path.join(here, ".."));
    const offenders = files.filter((f) => /\.from\(\s*["'`]ops_app_error_(hits|reports|groups)/.test(fs.readFileSync(f, "utf8")));
    assert.deepEqual(offenders, []);
  });
  it("the server titles a request by its screen with no ref suffix", () => {
    const sql = readRepo("supabase/migrations/20281218004677_issue_4677_app_error_requests.sql");
    const body = sql.slice(sql.indexOf("CREATE FUNCTION public.report_app_error"), sql.indexOf("REVOKE ALL ON FUNCTION public.report_app_error"));
    assert.ok(body.length > 1000);
    assert.doesNotMatch(body, /\(ref /);
    assert.match(sql, /WHEN 'event_dates_load' THEN 'Event dates couldn''t load'/);
  });
});
