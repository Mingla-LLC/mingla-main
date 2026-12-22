// Issue #4226 — host contacts in Mingla Admin, and Everyone means everyone.
//
//   1. People has a "Host contacts, no app" tab fed by the server segment
//      host_contact_no_app, with Name/email, Added by, City (host city),
//      Country, Emails OK and Added; its rows have no account, so they are
//      keyed by person and open no drawer. Folded rows on other tabs carry a
//      "Host contact" marker.
//   2. The Email composer offers a "Host contacts" audience, the App status
//      "Host contact, no app" and a Source filter (Ticket buyer / Host
//      contact).
//   3. Everyone is the whole list; the estimate shows who will receive by
//      group (every group, zeros included) and who is left out by reason.
//   4. The Data room shows host contacts and host contacts who later got an
//      app, and says so instead of showing 0 for an older stored day.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  flattenPersonRow,
  appStatusLabel,
  consentBasisLabel,
} from "../lib/peopleSegments.js";
import { journeyTabFor, tabFilter } from "../lib/peopleFilter.js";
import {
  APP_STATUS_OPTIONS,
  EVERYONE_GROUPS,
  SOURCE_OPTIONS,
  audienceFilterWords,
  audienceSummary,
  exclusionReasons,
  groupBreakdown,
} from "../lib/emailAudience.js";
import { audienceRequest, pickerSections } from "../lib/audienceModel.js";
import { OLD_BUILDER_NOTE } from "../lib/emailDraftAudience.js";
import { hostContactTiles } from "../lib/dataRoomAnalytics.js";
import { restoreDraftAudience } from "../lib/emailDraftAudience.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("#4226 People: the host-contact tab", () => {
  // #4226 Phase 2 (D10): host contacts with no account are the second part
  // of the "No account yet" tab; the old address still lands there.
  it("is the 'Host contact, never bought' part of the No account yet tab", () => {
    const tab = journeyTabFor("host-contacts");
    assert.equal(tab.id, "noaccount");
    assert.equal(tab.stripLabels.no_account_contacts, "Host contact, never bought");
    assert.deepEqual(tabFilter(tab, { strip: "no_account_contacts", filters: { city: "Lagos" } }), { track: "no_account_contacts", city: "Lagos" });
    assert.equal(appStatusLabel("host_contact_no_app"), "No app yet");
  });

  it("flattens a host contact into the table and CSV fields", () => {
    const row = flattenPersonRow({
      id: null,
      person_key: "e:kemi@example.org",
      name: "Kemi Imported",
      email: "kemi@example.org",
      segment: "host_contact_no_app",
      app_status: "host_contact_no_app",
      host_city: "Lagos",
      country: "NG",
      marketing_consent: "yes",
      consent_basis: "host_import_attestation",
      host_brands: [{ id: "b1", name: "We Go Again Exhibition" }, { id: "b2", name: "Ctrl" }],
      host_contact_added_at: "2026-10-01T00:00:00Z",
    });
    assert.equal(row.row_key, "e:kemi@example.org", "no account: keyed by person");
    assert.equal(row.host_brand_names, "We Go Again Exhibition; Ctrl");
    assert.equal(row.emails_ok_label, "Yes");
    assert.equal(row.consent_basis_label, "Host import (host confirmed permission)");
    assert.equal(consentBasisLabel("host_manual_add"), "Added by a host");
    assert.equal(consentBasisLabel("__proto__"), "");
  });

  // #4226 Phase 2 (D10): the details panel shows who added them, which other
  // brands have them, Emails OK and their place with its source.
  it("opens a details panel with who added them, consent and place", () => {
    const drawer = read("components/people/PersonDrawer.jsx");
    for (const label of ["Added by", "In the contacts of", "Emails OK", "City", "Country", "Bought"]) {
      assert.match(drawer, new RegExp(`\\["${label}"`), `detail ${label}`);
    }
    const filterLib = read("lib/peopleFilter.js");
    assert.match(filterLib, /no_account_contact: \["details"\]/, "no-account people get the Details tab only");
  });
});

describe("#4226 Email: host contacts and Everyone", () => {
  // [TEST-MOD-APPROVED #4959] The preset tabs are gone (spec §8): host contacts are the built-in play
  // "Host contacts, never bought", a database row the picker lists under "No Mingla account yet".
  it("offers Host contacts as a built-in play", async () => {
    const seed = fs.readFileSync(path.join(SRC, "../../supabase/migrations/20290302004959_issue_4959_email_audiences.sql"), "utf8");
    assert.match(seed, /'Host contacts, never bought',[\s\S]*?'\{"track":"no_account_contacts"\}'/);
    const sections = pickerSections({
      groups: [{ id: "g3", name: "No Mingla account yet", position: 30 }],
      audiences: [{ id: "p10", kind: "play", name: "Host contacts, never bought", group_id: "g3", built_in: true, revision: 1 }],
      lists: [],
    });
    assert.deepEqual(sections.map((sec) => sec.title), ["Plays · No Mingla account yet", ""]);
    assert.equal(audienceSummary("audience", {}, { will_receive: 270 }), "270 people");
  });

  it("adds the 'Host contact, no app' status and the Source filter", () => {
    assert.ok(APP_STATUS_OPTIONS.some((o) => o.value === "host_contact_no_app" && o.label === "Host contact, no app"));
    assert.deepEqual(SOURCE_OPTIONS.map((o) => [o.value, o.label]), [["ticket_buyer", "Ticket buyer"], ["host_contact", "Host contact"]]);
    assert.deepEqual(
      audienceFilterWords({ userType: "host_contacts", appStatus: "host_contact_no_app", source: "host_contact" }),
      ["host contacts", "Host contact, no app", "source: host contact"],
    );
  });

  it("Everyone is the whole list and is broken down by every group", () => {
    assert.deepEqual(audienceRequest({ type: "everyone" }), { mode: "everyone" });
    assert.deepEqual(EVERYONE_GROUPS.map((g) => g.key), [
      "explorer", "host", "both", "incomplete", "ticket_buyer_no_app", "host_contact_no_app", "lead_no_app",
    ]);
    const groups = groupBreakdown({ groups: { explorer: 80, host: 60, both: 6, incomplete: 30, ticket_buyer_no_app: 247 } });
    assert.deepEqual(groups.map((g) => `${g.label}: ${g.count}`), [
      "Explorers: 80", "Hosts: 60", "Host and Explorer: 6", "Didn't finish sign-up: 30",
      "Ticket buyers, no app: 247", "Host contacts, no app: 0", "Leads, no app: 0",
    ], "a missing group shows as 0, never disappears");
    assert.deepEqual(groupBreakdown(null), []);
    assert.equal(audienceSummary("everyone", {}, { will_receive: 690 }), "Everyone (690)");
    assert.doesNotMatch(read("lib/emailAudience.js"), /Everyone with a Mingla app/, "no old 'app users only' Everyone");
    assert.deepEqual(
      exclusionReasons({ opted_out: 3, no_consent: 20, internal: 37, no_contact: 1, duplicate: 2 }).map((r) => r.key),
      ["opted_out", "no_consent", "internal", "no_contact", "duplicate"],
    );
  });

  // [TEST-MOD-APPROVED #4959] The segment grid is gone; Everyone keeps its breakdown by group.
  it("the composer keeps the Everyone breakdown by group", () => {
    const composer = read("components/email/EmailComposer.jsx");
    assert.match(composer, /const byGroup = groupBreakdown\(estimate\);/);
    assert.match(composer, /byGroup\.map/);
    assert.match(composer, /selection\?\.type === "everyone" && byGroup\.length > 0/);
    assert.doesNotMatch(composer, /Everyone with the Host or Explorer app/);
  });

  it("a saved Host contacts draft restores with nothing chosen (never pre-selects marketing)", () => {
    const restored = restoreDraftAudience({ audienceMode: "segment", filters: { userType: "host_contacts" } });
    assert.equal(restored.selection, null);
    assert.equal(restored.note, OLD_BUILDER_NOTE);
  });
});

describe("#4226 Data room: host contacts", () => {
  it("shows host contacts, no app, and those who later got an app", () => {
    const tiles = hostContactTiles({ contacts: 293, no_app: 280, no_app_no_ticket: 276, with_app: 13, added_before_account: 285, converted: 5, conversion_rate: 0.0175 });
    assert.deepEqual(tiles.map((t) => t.label), ["Host contacts", "Host contacts with no app", "Later got an app", "Host contact → app conversion"]);
    assert.equal(tiles[0].value, "293");
    assert.match(tiles[0].note, /276 with no account and no ticket/);
    assert.equal(tiles[2].value, "5");
    assert.equal(tiles[3].value, "1.8%");
    assert.equal(hostContactTiles({ contacts: 0, conversion_rate: null })[3].value, "–");
    assert.equal(hostContactTiles(undefined), null);
    const overview = read("components/dataRoom/DataRoomOverview.jsx");
    assert.match(overview, /<HostContacts users=\{users\} \/>/);
    assert.match(overview, /Host contact numbers start with snapshots taken after this release/);
  });
});
