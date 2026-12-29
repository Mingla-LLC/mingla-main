// MINGLA-INVARIANT: I-5073-ADMIN-NAMES-THE-AUDIENCE | issue #5073 | Admin never shows another audience's number, or 0, for a push to creators and Locals when the server sent no count.
// Issue #5073 — a push for creators and Mingla Locals only: the choice, who
// and how many it says, and the quiet line when a push to every explorer is
// about creators.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { audienceApps, audienceLabel, opensLabel, pushReach, sendsToExplorers, sendsToHosts } from "../lib/pushDestinations.js";
import { LAGOS, audienceWords, blankPush, creatorsHint, dayAgenda, formFromPush, previewApps, pushPayload, pushSub, pushTestPayload, reachWords, sentSub, speedWords } from "../lib/pushPage.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const COUNTS = { hosts: 142, explorers: 1490, both: 1510, creators: 15 };
const OLD = { hosts: 142, explorers: 1490, both: 1510 }; // a server from before #5073
const form = (over = {}) => ({ ...blankPush(), title: "Hi", body: "There", audience: "creators", ...over });

describe("who gets it", () => {
  it("says who and how many, from its own count", () => {
    assert.equal(reachWords("creators", COUNTS), "Creators and Locals, 15 people");
    assert.equal(reachWords("creators", { ...COUNTS, creators: 1 }), "Creators and Locals, 1 person");
    assert.deepEqual(pushReach("creators", COUNTS, 12), { people: 15, rows: 15, minutes: 2 });
    assert.equal(speedWords("creators", COUNTS, 12), "Everyone has it in a few minutes.");
  });
  it("without a count it says so: never 0, never another audience's number", () => {
    for (const counts of [OLD, null, { ...OLD, creators: null }]) {
      assert.equal(reachWords("creators", counts), "Creators and Locals. No count yet");
      assert.deepEqual(pushReach("creators", counts, 12), { people: null, rows: null, minutes: null });
      assert.equal(speedWords("creators", counts, 12), "");
    }
    assert.deepEqual(pushReach("someone_new", COUNTS, 12), { people: null, rows: null, minutes: null }, "an audience Admin doesn't know is never Both");
  });
  it("hosts, explorers and both are what they were", () => {
    for (const counts of [COUNTS, OLD]) {
      assert.deepEqual(["hosts", "explorers", "both"].map((a) => pushReach(a, counts, 12).rows), [142, 1490, 1632]);
      assert.equal(reachWords("explorers", counts), "1,490 people in the Explorer app");
      assert.equal(reachWords("both", counts), "Everyone, in the app they use. Hosts get both.");
    }
    assert.equal(reachWords("explorers", null), "Everyone in the Explorer app");
  });
});

describe("it is an Explorer push", () => {
  it("opens the Explorer app only, and nothing about hosts applies", () => {
    assert.deepEqual([sendsToExplorers("creators"), sendsToHosts("creators")], [true, false]);
    assert.deepEqual(previewApps("creators"), ["explorer"]);
    assert.equal(opensLabel({ audience: "creators", explorer_target: "profile", host_target: "payments" }), "Profile in the Explorer app");
    assert.equal(pushPayload(form({ alsoEmail: true }), null).also_email, false);
    assert.equal(pushTestPayload(form()).audience, "creators");
    assert.equal(formFromPush({ id: "p", revision: 1, audience: "creators" }).audience, "creators");
    assert.equal(audienceApps("creators"), "Explorer app");
  });
  it("is called the same thing everywhere, and is listed under Explorers", () => {
    assert.deepEqual([audienceLabel("creators"), audienceWords("creators")], ["Creators and Locals", "Creators and Locals"]);
    const push = { id: "p", title: "Hi", status: "scheduled", audience: "creators", scheduled_for: "2026-12-24T18:00:00Z", people: 15 };
    const schedule = { now: "2026-12-24T08:00:00Z", zone: LAGOS, pushes: [push], alerts: [] };
    assert.equal(pushSub(push, schedule), "Creators and Locals · 15 people");
    assert.equal(sentSub({ sent_at: "2026-12-24T18:00:00Z", audience: "creators" }, schedule.now), "24 Dec, 7:00 PM · Creators and Locals");
    assert.deepEqual(["everyone", "explorers", "hosts", "team"].map((who) => dayAgenda(schedule, "2026-12-24", who).length), [1, 1, 0, 0]);
  });
});

describe("the quiet line", () => {
  const LINE = "This goes to every explorer. For creators only, choose Creators and Locals.";
  it("shows when every explorer would get something about creators", () => {
    for (const audience of ["explorers", "both"]) {
      assert.equal(creatorsHint({ audience, title: "Creators, new gigs", body: "x" }), LINE);
      assert.equal(creatorsHint({ audience, title: "x", body: "Are you a CREATOR?" }), LINE);
      assert.equal(creatorsHint({ audience, title: "Lagos tonight", body: "Be creative" }), null);
    }
    for (const audience of ["hosts", "creators"]) assert.equal(creatorsHint({ audience, title: "Creators", body: "creator" }), null);
  });
  it("is only words: no save, test or send looks at it", () => {
    const drawer = read("components/push/PushDrawer.jsx");
    assert.equal(drawer.match(/\bhint\b/g).length, 3, "worked out once and shown once");
    assert.match(drawer, /<div role="status">\{hint \? <p [^>]*>\{hint\}<\/p> : null\}<\/div>/);
  });
});

describe("the drawer", () => {
  it("offers four choices, on lines that never cut or break a name", () => {
    const drawer = read("components/push/PushDrawer.jsx");
    assert.match(drawer, /const WHO = \[\{ id: "hosts", label: "Hosts" \}, \{ id: "explorers", label: "Explorers" \}, \{ id: "both", label: "Both" \}, \{ id: "creators", label: "Creators and Locals" \}\];/);
    assert.match(drawer, /<Choice label="Who gets it" options=\{WHO\} flow /);
    assert.match(read("components/push/parts.jsx"), /flow \? "flex-auto whitespace-nowrap" : "flex-1"/);
  });
  it("the review says who and how many", () => {
    assert.match(read("components/push/PushDrawer.jsx"), /<p>\{reachWords\(form\.audience, counts\)\}\. \{speed\}<\/p>/);
  });
});
