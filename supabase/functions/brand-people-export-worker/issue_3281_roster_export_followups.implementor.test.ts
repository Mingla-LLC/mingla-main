// issue #3281 export follow-ups: the guest file keeps the sort the host chose,
// and a guest with no person record gets their own form answers.
//
// Hermetic: the real worker over an in-memory service. The SQL side
// (ord, rosterKey, unlinked answers and their privacy rule) is proven in
// issue_3281_roster_export_followups.implementor.pg17.test.sql.
//
// FAILS ON REVERT: sort roster rows by personId again -> "keeps the order the
// host chose" fails; read answers only by person -> "a guest with no person
// record" fails; print rosterKey or ord -> "never printed" fails.
import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handleExportWorkerRequest,
  rosterFormAnswers,
  rosterRowsInOrder,
} from "./index.ts";

const KEY = "service-key";
type Row = Record<string, unknown>;

function service(
  kind: "offering_guest_roster" | "brand_book",
  rows: Row[],
  feed: unknown = { columns: [], rows: {}, unlinked: {} },
  keyed: "ok" | { message: string; code?: string } = "ok",
  oldRows: Row[] | null = null,
) {
  const calls: string[] = [];
  const uploads: string[] = [];
  let failedWith: string | null = null;
  const empty = {
    select() {
      return this;
    },
    in() {
      return this;
    },
    or() {
      return this;
    },
    limit() {
      return Promise.resolve({ data: [], error: null });
    },
  };
  const svc = {
    from() {
      return empty;
    },
    storage: {
      from() {
        return {
          upload(_path: string, bytes: Uint8Array) {
            uploads.push(new TextDecoder().decode(bytes));
            return Promise.resolve({ data: {}, error: null });
          },
        };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push(name);
      if (name === "biz_claim_brand_people_export_jobs") {
        return Promise.resolve({
          data: [{ id: "job-1", brand_id: "brand-a", export_kind: kind }],
          error: null,
        });
      }
      if (name === "issue_3281_roster_export_rows_keyed") {
        if (keyed !== "ok") return Promise.resolve({ data: null, error: keyed });
        return Promise.resolve({
          data: rows.map((row_data) => ({ row_data })),
          error: null,
        });
      }
      if (name === "biz_brand_people_export_rows") {
        // The old feed: the same rows without the two new keys.
        return Promise.resolve({
          data: (kind === "brand_book" ? rows : oldRows ?? rows.map((row) => {
            const { rosterKey: _k, ord: _o, ...rest } = row;
            return rest;
          })).map((row_data) => ({ row_data })),
          error: null,
        });
      }
      if (name === "issue_3281_roster_export_omitted") {
        return Promise.resolve({ data: 0, error: null });
      }
      if (name === "brand_form_roster_export_answers") {
        return Promise.resolve({ data: feed, error: null });
      }
      if (name === "issue_4830_roster_export_free") {
        return Promise.resolve({ data: {}, error: null });
      }
      if (name === "biz_retry_or_fail_brand_people_export") {
        failedWith = String(
          args.p_safe_error_code ?? args.p_error_code ?? "failed",
        );
        return Promise.resolve({ data: "failed", error: null });
      }
      return Promise.resolve({ data: true, error: null });
    },
  };
  return {
    svc,
    calls,
    csv: () => uploads[uploads.length - 1] ?? "",
    failed: () => failedWith,
  };
}

async function run(s: ReturnType<typeof service>) {
  return await handleExportWorkerRequest(
    new Request("https://x/worker", {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}` },
    }),
    {
      createService: () => s.svc,
      envGet: (n) => n === "SUPABASE_URL" ? "https://db" : KEY,
      randomUUID: () => "worker-1",
    },
  );
}

const names = (csv: string): string[] =>
  csv.trim().split("\r\n").slice(1).map((line) =>
    line.slice(1, line.indexOf(`"`, 1))
  );

// Twelve rows whose person ids sort the opposite way to their place, so the
// old personId sort would turn the file upside down; 10+ rows prove ord is
// compared as a number (10 after 9, not after 1).
const ORDERED: Row[] = Array.from({ length: 12 }, (_, i) => ({
  personId: i % 3 === 0 ? null : `p-${String(99 - i).padStart(2, "0")}`,
  name: `Guest ${String(i + 1).padStart(2, "0")}`,
  rosterKey: i % 3 === 0 ? `order:o-${i}` : `person:p-${99 - i}`,
  ord: i + 1,
}));
const shuffled = (rows: Row[]): Row[] =>
  [5, 11, 0, 9, 3, 10, 1, 7, 2, 8, 4, 6].map((i) => rows[i]);
const IN_ORDER = ORDERED.map((row) => String(row.name));

Deno.test("R-3281-F1: the file keeps the order the host chose, whatever order the rows arrive in", async () => {
  const s = service("offering_guest_roster", shuffled(ORDERED));
  const res = await run(s);
  assertEquals(res.status, 200);
  assertEquals(s.failed(), null);
  assertEquals(names(s.csv()), IN_ORDER);
});

Deno.test("R-3281-F2: with the database function from before the change, rows stay in the order it returned them", async () => {
  // No ord, no rosterKey, no unlinked: the old shape. Person ids are in
  // reverse, so the old worker would have flipped these.
  const old: Row[] = [
    { personId: "p-9", name: "First" },
    { personId: null, name: "Second" },
    { personId: "p-1", name: "Third" },
  ];
  for (
    const missing of [
      { message: "Could not find the function", code: "PGRST202" },
      { message: "function does not exist", code: "42883" },
    ]
  ) {
    const s = service(
      "offering_guest_roster",
      [],
      { columns: [], rows: {} },
      missing,
      old,
    );
    const res = await run(s);
    assertEquals(res.status, 200);
    assertEquals(s.failed(), null);
    assertEquals(names(s.csv()), ["First", "Second", "Third"]);
    assertEquals(
      s.calls.filter((c) => c.endsWith("export_rows") || c.endsWith("_keyed")),
      ["issue_3281_roster_export_rows_keyed", "biz_brand_people_export_rows"],
    );
  }
});

Deno.test("R-3281-F2b: a roster job reads the keyed feed and not the old one; the brand book never asks for it", async () => {
  const roster = service("offering_guest_roster", shuffled(ORDERED));
  await run(roster);
  assert(roster.calls.includes("issue_3281_roster_export_rows_keyed"));
  assertFalse(roster.calls.includes("biz_brand_people_export_rows"));
  const book = service("brand_book", [{ personId: "p-1", name: "First" }]);
  await run(book);
  assertFalse(book.calls.includes("issue_3281_roster_export_rows_keyed"));
  assert(book.calls.includes("biz_brand_people_export_rows"));
});

Deno.test("R-3281-F2c: any other error from the keyed feed fails the job instead of falling back", async () => {
  for (
    const error of [
      { message: "guest_roster_export_disabled", code: "42501" },
      { message: "canceling statement due to statement timeout", code: "57014" },
      { message: "boom" },
    ]
  ) {
    const s = service("offering_guest_roster", ORDERED, undefined, error);
    const res = await run(s);
    assertEquals((await res.json()).failed, 1, error.message);
    assertEquals(s.failed(), "export_provider_failed");
    assertEquals(s.csv(), "");
    assertFalse(s.calls.includes("biz_brand_people_export_rows"));
  }
  // The provider's own "not ready" still reads as not ready through the keyed feed.
  const notReady = service("offering_guest_roster", ORDERED, undefined, {
    message: "export_provider_not_ready",
    code: "P0001",
  });
  await run(notReady);
  assertEquals(notReady.failed(), "export_provider_not_ready");
});

Deno.test("R-3281-F3: a numbering that cannot be trusted leaves the database's order alone", () => {
  const a = { name: "a", ord: 2 }, b = { name: "b", ord: 1 };
  assertEquals(rosterRowsInOrder([a, b]), [b, a]);
  for (
    const bad of [
      [{ name: "a", ord: 2 }, { name: "b" }], // one row without
      [{ name: "a", ord: 2 }, { name: "b", ord: 2 }], // a duplicate
      [{ name: "a", ord: 2 }, { name: "b", ord: "1" }], // text
      [{ name: "a", ord: 2 }, { name: "b", ord: 1.5 }], // not whole
      [{ name: "a", ord: 2 }, { name: "b", ord: 0 }], // below 1
      [{ name: "a", ord: 2 }, { name: "b", ord: null }],
      [{ name: "a", ord: 2 }, { name: "b", ord: Number.NaN }],
    ] as Row[][]
  ) {
    assertEquals(rosterRowsInOrder(bad).map((r) => r.name), ["a", "b"]);
  }
  // A duplicate among rows that are out of order: arrival order is kept.
  assertEquals(
    rosterRowsInOrder([
      { name: "a", ord: 2 },
      { name: "b", ord: 1 },
      { name: "c", ord: 2 },
    ]).map((r) => r.name),
    ["a", "b", "c"],
  );
  assertEquals(rosterRowsInOrder([]), []);
  // The input is never reordered in place.
  const input = [a, b];
  rosterRowsInOrder(input);
  assertEquals(input, [a, b]);
});

Deno.test("R-3281-F4: the brand book still sorts by person id and refuses roster keys", async () => {
  const book = service("brand_book", [
    { personId: "p-2", name: "Second" },
    { personId: "p-1", name: "First" },
  ]);
  await run(book);
  const lines = book.csv().trim().split("\r\n").slice(1);
  assert(lines[0].startsWith(`"p-1"`) && lines[1].startsWith(`"p-2"`), book.csv());
  for (const key of ["rosterKey", "ord"]) {
    const refused = service("brand_book", [{ personId: "p-1", [key]: 1 }]);
    await run(refused);
    assertEquals(refused.failed(), "export_provider_rows_invalid", key);
    assertEquals(refused.csv(), "");
  }
});

Deno.test("R-3281-F5: rosterKey and ord are never printed", async () => {
  const s = service("offering_guest_roster", [{
    personId: null,
    name: "Ada",
    contact: null,
    status: "Bought ticket",
    invitation: "",
    partySize: 1,
    tickets: 1,
    checkedIn: 0,
    paymentMethod: "",
    bookedStart: "",
    day: "",
    lastActivityAt: "2026-12-10T20:00:00+00:00",
    free: 0,
    outsideCapacity: 0,
    rosterKey: "order:0b0b0b0b-0000-4000-8000-000000000001",
    ord: 1,
  }]);
  await run(s);
  assertEquals(
    s.csv().trim().split("\r\n"),
    [
      `"Name","Contact","Status","Invitation","Party size","Tickets","Checked in","Payment method","Booked start","Day","Last activity","Free","Outside capacity"`,
      `"Ada","","Bought ticket","","1","1","0","","","","2026-12-10T20:00:00+00:00","0","0"`,
    ],
  );
  assertFalse(s.csv().includes("order:0b0b"));
});

const FEED = {
  formId: "form-w",
  columns: [
    { key: "1:q1", header: "Would you like to perform?" },
    { key: "1:q2", header: "What will you do?" },
  ],
  rows: { "p-wes": { "1:q1": "Yes", "1:q2": "Juggle" } },
  unlinked: {
    "order:o-1": { "1:q1": "No", "1:q2": "=cmd" },
    "rsvp:r-1": { "1:q1": "Maybe" },
    // A roster key that is also Wes's: a person's row never reads this map.
    "person:p-wes": { "1:q1": "WRONG", "1:q2": "WRONG" },
  },
};

Deno.test("R-3281-F6: a guest with no person record gets their own answers; a guest with one reads by person", async () => {
  const s = service("offering_guest_roster", [
    { personId: "p-wes", name: "Wes Answer", rosterKey: "person:p-wes", ord: 1 },
    { personId: null, name: "Ola Order", rosterKey: "order:o-1", ord: 2 },
    { personId: null, name: "Rae Rsvp", rosterKey: "rsvp:r-1", ord: 3 },
    { personId: null, name: "Nia None", rosterKey: "order:o-2", ord: 4 },
    { personId: "p-val", name: "Val Linked", rosterKey: "order:o-1", ord: 5 },
    { personId: null, name: "Kay Keyless", ord: 6 },
  ], FEED);
  const res = await run(s);
  assertEquals(res.status, 200);
  const [header, ...lines] = s.csv().trim().split("\r\n");
  assert(header.endsWith(`"Would you like to perform?","What will you do?"`), header);
  const line = (name: string) => lines.find((l) => l.startsWith(`"${name}"`)) ?? "";
  assert(line("Wes Answer").endsWith(`"Yes","Juggle"`), line("Wes Answer"));
  assert(line("Ola Order").endsWith(`"No","'=cmd"`), line("Ola Order")); // formula guard
  assert(line("Rae Rsvp").endsWith(`"Maybe",""`), line("Rae Rsvp"));
  assert(line("Nia None").endsWith(`"",""`), line("Nia None"));
  // A row with a person never borrows a roster-key answer, even with that key.
  assert(line("Val Linked").endsWith(`"",""`), line("Val Linked"));
  assert(line("Kay Keyless").endsWith(`"",""`), line("Kay Keyless"));
  assertFalse(s.csv().includes("WRONG"));
});

Deno.test("R-3281-F7: no unlinked answers (the old database function) is fine; a malformed one fails the export", async () => {
  for (const unlinked of [undefined, null, {}]) {
    const out = await rosterFormAnswers(
      service("offering_guest_roster", [], { ...FEED, unlinked }).svc,
      "job-1",
    );
    assertEquals(out.byRosterKey.size, 0);
    assertEquals(out.byPerson.get("p-wes"), {
      "Would you like to perform?": "Yes",
      "What will you do?": "Juggle",
    });
  }
  for (const unlinked of [[], "x", 7, true]) {
    const s = service("offering_guest_roster", [
      { personId: null, name: "Ola Order", rosterKey: "order:o-1", ord: 1 },
    ], { ...FEED, unlinked });
    const res = await run(s);
    assertEquals((await res.json()).failed, 1, JSON.stringify(unlinked));
    assertEquals(s.csv(), "");
  }
  // One guest's malformed entry is skipped, not fatal (as for people).
  const out = await rosterFormAnswers(
    service("offering_guest_roster", [], {
      ...FEED,
      unlinked: { "order:o-1": "nope", "order:o-2": ["x"], "rsvp:r-1": { "1:q1": 5, "9:zz": "x" } },
    }).svc,
    "job-1",
  );
  assertEquals([...out.byRosterKey.keys()], ["rsvp:r-1"]);
  assertEquals(out.byRosterKey.get("rsvp:r-1"), {});
});

Deno.test("R-3281-F8: the same rows give the same file, byte for byte, whatever order they arrive in", async () => {
  const a = service("offering_guest_roster", shuffled(ORDERED), FEED);
  const b = service("offering_guest_roster", [...ORDERED].reverse(), FEED);
  await run(a);
  await run(b);
  assert(a.csv().length > 0);
  assertEquals(a.csv(), b.csv());
});
