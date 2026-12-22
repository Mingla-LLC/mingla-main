// Issue #4226 — ticket buyers in Mingla Admin.
//
//   1. People has a "Ticket buyers, no app" tab fed by the server segment
//      ticket_buyer_no_app, with Name/email, App status, City, Country,
//      Tickets, Spent, Last purchase and Emails OK; its rows have no account
//      id, so they are keyed by person and do not open the account drawer.
//   2. Ticket facts are in plain words: app status, spend per currency (never
//      summed across currencies), marketing consent.
//   3. The Email composer offers a "Ticket buyers" audience and the App
//      status, Event city, Bought tickets and Brand bought from filters, can
//      address a buyer with no account by email, and shows who is left out
//      and why (including "didn't agree to marketing email").
//   4. The Data room shows ticket buyers, buyers with no app and buyer→app
//      conversion, and says so instead of showing 0 for a day stored before
//      #4226.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  flattenPersonRow,
  spentLabel,
  marketingConsent,
  appStatusLabel,
} from "../lib/peopleSegments.js";
import { JOURNEY_TABS, journeyTabFor, tabFilter } from "../lib/peopleFilter.js";
import {
  audienceSummary,
  audienceFilterWords,
  exclusionReasons,
  isRecipientChosen,
} from "../lib/emailAudience.js";
import { audienceRequest } from "../lib/audienceModel.js";
import { OLD_BUILDER_NOTE } from "../lib/emailDraftAudience.js";
import { ticketBuyerTiles } from "../lib/dataRoomAnalytics.js";
import { restoreDraftAudience } from "../lib/emailDraftAudience.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("#4226 People: the ticket-buyer tab", () => {
  // #4226 Phase 2 (D10): ticket buyers with no account are one part of the
  // "No account yet" tab; the old address still lands there.
  it("is the 'Bought a ticket' part of the No account yet tab", () => {
    const tab = journeyTabFor("ticket-buyers");
    assert.equal(tab.id, "noaccount");
    assert.equal(tab.label, "No account yet");
    assert.equal(tab.stripLabels.no_account_buyers, "Bought a ticket");
    assert.deepEqual(tabFilter(tab, { strip: "no_account_buyers" }), { track: "no_account_buyers" });
    assert.equal(JOURNEY_TABS.filter((t) => t.track === "no_account").length, 1);
  });

  it("flattens a no-account buyer into the table and CSV fields", () => {
    const row = flattenPersonRow({
      id: null,
      person_key: "e:ada@example.org",
      name: "Ada Buyer",
      email: "ada@example.org",
      segment: "ticket_buyer_no_app",
      app_status: "ticket_buyer_no_app",
      event_city: "Lagos",
      country: "NG",
      tickets: 2,
      spent: { NGN: 104500 },
      marketing_consent: "yes",
      brands_bought: [{ id: "b1", name: "We Go Again Exhibition" }, { id: "b2", name: "Ctrl" }],
    });
    assert.equal(row.row_key, "e:ada@example.org", "no account id: keyed by person");
    assert.equal(row.app_status_label, "No app yet");
    assert.match(row.spent_label, /1,045/);
    assert.equal(row.emails_ok_label, "Yes");
    assert.equal(row.brands_bought_names, "We Go Again Exhibition; Ctrl");
    assert.equal(flattenPersonRow({ id: "u1", email: "x@y.z" }).row_key, "u1", "an account keeps its id");
  });

  it("names ticket facts plainly; money is per currency, never summed", () => {
    assert.equal(appStatusLabel("both"), "Host and Explorer");
    assert.equal(appStatusLabel("incomplete"), "Didn't finish sign-up");
    assert.equal(appStatusLabel("__proto__"), "Unknown");
    const two = spentLabel({ USD: 1000, NGN: 50000 });
    assert.match(two, /500/);
    assert.match(two, /\$10/);
    assert.match(two, / \+ /, "two currencies read as two amounts");
    assert.equal(spentLabel({}), "Free");
    assert.equal(spentLabel({ NGN: 0 }), "Free");
    assert.equal(spentLabel(null), "Free");
    assert.deepEqual(marketingConsent("unsubscribed"), { label: "Unsubscribed", variant: "warning" });
    assert.equal(marketingConsent("maybe").label, "No", "anything unknown is not consent");
  });

  // #4226 Phase 2 (D10): no-account rows are listed with what they bought
  // and open a details panel.
  // [TEST-MOD #4847] People on one screen: no tabs; ticket buyers and host contacts are the "Buyers and contacts"
  // view (Who: Ticket buyer, Host contact), in the same columns as everyone; every row opens the panel.
  it("renders the No account yet columns, exports, and opens a panel for every row", () => {
    const page = read("pages/PeoplePage.jsx");
    const filter = read("lib/peopleFilter.js");
    assert.match(filter, /id: "buyers", label: "Buyers and contacts", filter: Object\.freeze\(\{ who: \["buyer", "contact"\] \}\)/);
    assert.match(filter, /"ticket-buyers": \{ who: \["buyer"\] \}/, "the old ticket-buyers address still lands");
    for (const label of ["Person", "Who", "Stage", "Came in via", "Place", "Card", "Email", "Activity"]) {
      assert.match(page, new RegExp(`"${label}"\\]`), `column ${label}`);
    }
    assert.match(page, /onClick=\{\(\) => openPerson\(row\.person_key\)\}/);
    assert.match(page, /const openPerson = \(personKey\) => \{\s*if \(!personKey\) return;\s*listNav\.viewed\("people", `person:\$\{personKey\}`\);\s*go\(\{ filter, personKey \}\);/);
    const drawer = read("components/people/PersonDrawer.jsx");
    assert.match(drawer, /getPersonJourney\(personKey\)/, "the panel reads people with no account by person key");
  });
});

describe("#4226 Email: the Ticket buyers audience", () => {
  // [TEST-MOD-APPROVED #4959] The preset tabs are gone (spec §8): ticket buyers are the built-in play
  // "Ticket buyers, no account", and the upcoming-ticket group is that play plus "Upcoming ticket" (§13).
  it("offers Ticket buyers as a built-in play, narrowed by Upcoming ticket", () => {
    const seed = fs.readFileSync(path.join(SRC, "../../supabase/migrations/20290302004959_issue_4959_email_audiences.sql"), "utf8");
    assert.match(seed, /'Ticket buyers, no account',[\s\S]*?'\{"track":"no_account_buyers"\}'/);
    const base = { type: "saved", id: "49590000-0000-4000-b000-000000000009", revision: 1 };
    assert.deepEqual(audienceRequest(base, [{ key: "upcoming_ticket", value: "yes" }]), {
      mode: "audience",
      base: { kind: "saved", id: base.id, revision: 1 },
      rules: [{ upcoming_ticket: "yes" }],
    });
    assert.equal(audienceSummary("audience", {}, { will_receive: 249 }), "249 people");
  });

  it("addresses one buyer with no account by email", () => {
    assert.deepEqual(audienceRequest({ type: "person", recipient: { profile_id: "u1", email: "x@y.z" } }), { mode: "person", profileId: "u1" });
    assert.deepEqual(audienceRequest({ type: "person", recipient: { profile_id: null, email: "ada@example.org" } }), { mode: "person", email: "ada@example.org" });
    assert.equal(isRecipientChosen({ profile_id: null, email: "ada@example.org" }), true);
    assert.equal(isRecipientChosen(null), false);
  });

  it("shows who is left out and why, hiding zeros", () => {
    assert.deepEqual(
      exclusionReasons({ opted_out: 2, no_consent: 15, internal: 7, no_contact: 0, duplicate: 0 }).map((r) => `${r.count} ${r.label}`),
      ["2 unsubscribed", "15 didn't agree to marketing email", "7 staff and test"],
    );
    assert.deepEqual(exclusionReasons(null), []);
  });

  it("names the ticket-buyer filters in campaign history", () => {
    assert.deepEqual(
      audienceFilterWords({ userType: "ticket_buyers", appStatus: "ticket_buyer_no_app", city: "Lagos", boughtTickets: "yes", brandId: "b1" }),
      ["ticket buyers", "Ticket buyer, no app", "event city Lagos", "bought tickets", "one brand"],
    );
  });

  it("a saved Ticket buyers draft restores with nothing chosen (never pre-selects marketing)", () => {
    const restored = restoreDraftAudience({ audienceMode: "segment", filters: { userType: "ticket_buyers" } });
    assert.equal(restored.selection, null);
    assert.equal(restored.note, OLD_BUILDER_NOTE);
  });

  // [TEST-MOD-APPROVED #4959] The preset tabs and segment grid are gone (spec §8): ticket buyers are the built-in
  // play and "+ Add filter" (Brand bought from, Upcoming ticket); the reasons live in the (why) popover and review.
  it("the composer renders the audience, the filters and the reasons", () => {
    const composer = read("components/email/EmailComposer.jsx");
    const row = read("components/email/AudienceRow.jsx");
    const model = read("lib/audienceModel.js");
    assert.match(composer, /<AudienceRow/);
    assert.match(model, /label: "Brand bought from"/);
    assert.match(model, /label: "Upcoming ticket"/);
    assert.match(row, /reasons\.map/);
    assert.match(model, /Didn't agree to marketing/);
    assert.match(composer, /Didn't agree to marketing/);
    assert.match(composer, /isRecipientChosen\(selection\.recipient\)/);
    assert.doesNotMatch(composer, /!selectedRecipient\?\.profile_id/, "a no-account buyer is a valid choice");
  });
});

describe("#4226 Data room: ticket buyers and conversion", () => {
  it("shows buyers, no app, with app and conversion", () => {
    const tiles = ticketBuyerTiles({ buyers: 275, with_app: 13, no_app: 262, no_account: 257, bought_before_account: 262, converted: 5, conversion_rate: 0.0191 });
    assert.deepEqual(tiles.map((t) => t.label), ["Ticket buyers", "Buyers with no app", "Buyers with an app", "Buyer → app conversion"]);
    assert.equal(tiles[1].value, "262");
    assert.equal(tiles[3].value, "1.9%");
    assert.match(tiles[3].note, /5 of 262/);
    assert.equal(ticketBuyerTiles({ buyers: 0, conversion_rate: null })[3].value, "–", "nothing to convert yet is a dash, not 0%");
  });

  it("a day stored before #4226 says so instead of showing 0", () => {
    assert.equal(ticketBuyerTiles(undefined), null);
    const overview = read("components/dataRoom/DataRoomOverview.jsx");
    assert.match(overview, /<TicketBuyers users=\{users\} \/>/);
    assert.match(overview, /Ticket buyer numbers start with snapshots taken after this release/);
  });
});
