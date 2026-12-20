// MINGLA-INVARIANT: I-4847-LISTNAV-EVERY-LIST | issue #4847 | each list that opens a panel or pane (Work board, Support, Email, WhatsApp, Alerts, Calendar week, People, Brands, Gigs, Posts to check, Disputes, Places, Checkout recovery) publishes its rows to lib/listNav in its order and opens its panel bound to that list, so Previous / Next steps it.
// MINGLA-INVARIANT: I-4847-LISTNAV-NEXT-BELOW | issue #4847 | after an action takes the current row out of a list, Next goes to the row below it (else the one above).
// MINGLA-INVARIANT: I-4847-LISTNAV-ONE-STRIP | issue #4847 | Drawer is the single render point of the Previous / Next strip; no list draws its own.
// Issue #4847 M60 (spec 6): the response panel's card states and Grade block, Flows › Responses as the one lead list,
// the retired Leads and beta pages, one Creators view, and the shared Previous / Next (lib/listNav.js).
//
//   L-1  listNav merge / step / gone / next-after-gone / next page / ends / last viewed
//   L-2  the strip's keys are ignored in fields, list boxes, menus and with a modifier; Drawer draws it only with a context
//   R-1  the response panel follows the card state (chip, two-match picker, Grade block, response only, test)
//   R-2  the Grade block disables Make a card while anything is missing and shows the server's missing list again
//   R-3  About you's only card setting is the Cards select (the dead "Make or match a card" toggle is gone)
//   D-1  #/inbound, #/leads, #/beta-leads and #/tool-leads open Flows › Responses; program-creators?creatorId= opens the member
//   C-1  Pipeline has no Program toggle, InboundLeadsPage or ProgramCreatorsPage; New in the programme and the Program
//        filter only with the Gigs access; the creator panel holds the Creator Programme section with the decision bar
//   B-1  no list_beta_leads in the Admin's agent lists; the beta page and helpers are gone
//   N-1  Work › Review (CardReview) uses the shared list, not its own strip
//
// Run: node --test src/__tests__/issue4847_card_links_listnav.implementor.test.js (from mingla-admin).
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listNav, mergeRows, nextAfterGone, position, resetListNav, rowKey, step, lastViewedProps } from "../lib/listNav.js";
import { RESPONSE_STATUS, cardWord, parseResponsePanelId, responseFiltersFromParams, responsePanelId, responsesQuery, CARD_CHOICES, blankStep } from "../lib/flowsModel.js";
import { redirectHash } from "../lib/adminRoutes.js";
import { parsePanelValue } from "../lib/workspacePanels.js";
import { PLAN_TOOLS, PLAN_TOOL_LABELS } from "../lib/opsModel.js";
import { AGENT_ABILITIES } from "../lib/agentConnect.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const row = (id, extra = {}) => ({ kind: "host", id, ...extra });

describe("#4847 M60 L-1 the shared list", () => {
  beforeEach(() => resetListNav());
  it("merges a refresh in place: a row that left stays, marked gone; new rows go at the end; a new key starts again", () => {
    const first = { key: "k", rows: mergeRows(null, "k", [row("a"), row("b"), row("c")]) };
    const after = mergeRows(first, "k", [row("a"), row("c"), row("d")]);
    assert.deepEqual(after.map((r) => [r.id, r.gone]), [["a", false], ["b", true], ["c", false], ["d", false]]);
    assert.deepEqual(mergeRows(first, "k2", [row("x")]).map((r) => r.id), ["x"]);
  });
  it("steps over gone rows and stops at the ends", () => {
    const rows = [row("a"), row("b", { gone: true }), row("c")];
    assert.equal(step(rows, "host:a", 1).id, "c");
    assert.equal(step(rows, "host:c", -1).id, "a");
    assert.equal(step(rows, "host:a", -1), null);
    assert.equal(step(rows, "host:c", 1), null);
    assert.equal(step(rows, "host:zz", 1), null);
  });
  it("I-4847-LISTNAV-NEXT-BELOW: after the current row leaves, Next is the row below it, else above", () => {
    listNav.publish("l", { key: "k", rows: [row("a"), row("b"), row("c")] });
    listNav.markDone("l", "host:b");
    assert.equal(nextAfterGone(listNav.list("l").rows, "host:b").id, "c");
    listNav.markDone("l", "host:c");
    assert.equal(nextAfterGone(listNav.list("l").rows, "host:c").id, "a");
    assert.deepEqual(position(listNav.list("l").rows, "host:b"), { at: 1, total: 3 });
  });
  it("binds a panel to its list, remembers the last viewed row, and carries the next page", () => {
    let paged = 0;
    listNav.publish("l", { key: "k", rows: [row("a")], nextPage: () => { paged += 1; } });
    listNav.bind("host:a", "l");
    assert.equal(listNav.listFor("host:a").id, "l");
    listNav.list("l").nextPage();
    assert.equal(paged, 1);
    listNav.viewed("l", "host:a");
    assert.equal(listNav.lastViewed("l"), "host:a");
    assert.deepEqual(Object.keys(lastViewedProps("host:a", row("a"))), ["data-last-viewed", "style"]);
    assert.deepEqual(lastViewedProps("host:a", row("b")), {});
    assert.equal(rowKey(row("a")), "host:a");
  });
});

describe("#4847 M60 L-2 one strip, drawn by Drawer", () => {
  const strip = read("components/ui/ListNavStrip.jsx");
  it("keys only in this panel, never in fields, list boxes, menus or with a modifier", () => {
    assert.match(strip, /e\.metaKey \|\| e\.ctrlKey \|\| e\.altKey \|\| e\.shiftKey/);
    assert.match(strip, /input, textarea, select/);
    assert.match(strip, /\[role='listbox'\], \[role='menu'\]/);
    assert.match(strip, /"j", "k", "J", "K", "ArrowDown", "ArrowUp"/);
    for (const a of ["data-list-nav=", "data-list-nav-prev", "data-list-nav-next", "data-list-nav-next-page", "data-list-nav-position"]) assert.ok(strip.includes(a), a);
  });
  it("I-4847-LISTNAV-ONE-STRIP: Drawer renders the strip (only with a context) and resets it for nested drawers", () => {
    const drawer = read("components/ui/Drawer.jsx");
    assert.equal((drawer.match(/<ListNavStrip \/>/g) || []).length, 2);
    assert.match(drawer, /<ListNavContext\.Provider value=\{null\}>/);
    assert.match(strip, /if \(!ctx \|\| !list \|\| !list\.rows\.length\) return null;/);
    assert.match(read("components/ui/WorkspacePanels.jsx"), /<ListNavContext\.Provider value=\{listNavFor\(ws, p, i\)\}>/);
    for (const f of ["components/work/CardReview.jsx", "components/flows/ResponsesTab.jsx", "components/work/PipelineView.jsx"]) {
      assert.doesNotMatch(read(f), /‹ Previous/, `${f} draws no strip of its own`);
    }
  });
});

describe("#4847 M60 R-1..R-3 the response panel and Flows › Responses", () => {
  const panel = read("components/flows/ResponsePanel.jsx");
  it("R-1 every card state has its block", () => {
    assert.match(panel, /data-card-chip=\{r\.card\.id\}/);
    assert.match(panel, /Open card/);
    assert.match(panel, /Not their card/);
    assert.match(panel, /Both hold this person&apos;s \{r\.email \? "email" : "phone"\}\. Pick the right one\./);
    assert.match(panel, /Link to this one/);
    assert.match(panel, /data-grade-block=""/);
    assert.match(panel, /links to cards but never makes one\./);
    assert.match(panel, /Grade and make a card/);
    assert.doesNotMatch(panel, /createRecord|linkFormSessionRecord/, "the panel never makes a card itself");
  });
  it("R-2 Make a card is disabled while anything is missing; a needs_grading answer re-renders the missing list", () => {
    assert.match(panel, /disabled=\{!!busy \|\| missing\.length > 0\} data-make-card=""/);
    assert.match(panel, /Answer \{missing\.length\} more to make the card/);
    assert.match(panel, /if \(res\.state === "needs_grading"\) \{ setMissingShown/);
    assert.match(panel, /Made a graded card and linked this response/);
  });
  it("R-1 statuses, Card words, the Source filter and panel ids", () => {
    assert.deepEqual(RESPONSE_STATUS.map((s) => s.id), ["all", "finished", "unfinished", "needs_grading", "two_match", "phone_only"]);
    assert.equal(cardWord({ card_state: "on_card", card: { name: "Kemi" } }), "Kemi");
    assert.equal(cardWord({ card_state: "needs_grading" }), "Needs grading");
    assert.equal(cardWord({ card_state: "two_match" }), "Two cards match");
    assert.equal(cardWord({ card_state: "response_only" }), "Response only");
    assert.equal(responseFiltersFromParams("status=no_card").status, "needs_grading", "the old chip");
    assert.deepEqual(responsesQuery(responseFiltersFromParams("source=free_tools")), { source: "free_tools" });
    assert.equal(responseFiltersFromParams("source=bogus").source, "");
    const id = "11111111-2222-4333-8444-555555555555";
    assert.equal(responsePanelId({ response_id: id, source: "tool_leads" }), `tool_leads:${id}`);
    assert.deepEqual(parseResponsePanelId(`tool_leads:${id}`), { source: "tool_leads", id });
    assert.deepEqual(parseResponsePanelId(id), { source: null, id });
    assert.deepEqual(parsePanelValue(`response:tool_leads:${id}`), { kind: "response", id: `tool_leads:${id}`, collapsed: false });
    assert.deepEqual(parsePanelValue(`response:${id}`), { kind: "response", id, collapsed: false }, "an old response link still opens");
    assert.equal(parsePanelValue(`response:bogus:${id}`), null);
    const tab = read("components/flows/ResponsesTab.jsx");
    assert.match(tab, /<Select label="Source"/);
    assert.match(tab, /<DemosToLink \/>/);
    assert.match(tab, /No new lead in \$\{quiet\.days\} days\./);
  });
  it("R-3 the Cards select replaces the dead toggle", () => {
    const editors = read("components/flows/StepEditors.jsx");
    assert.match(editors, /<Select label="Cards"/);
    assert.doesNotMatch(editors, /Make or match a card/);
    assert.deepEqual(CARD_CHOICES.map((c) => c.value), ["hosts", "creators", "none"]);
    assert.equal(blankStep({ steps: [], audience: "local" }, "details").card, "none");
    assert.equal(blankStep({ steps: [], audience: "creator" }, "details").card, "creators");
    assert.equal("make_or_match_card" in blankStep({ steps: [] }, "details"), false);
  });
});

describe("#4847 M60 D-1 retired addresses", () => {
  it("the Leads list's addresses open Flows › Responses", () => {
    for (const h of ["#/inbound", "#/leads", "#/beta-leads", "#/tool-leads"]) assert.equal(redirectHash(h), "#/flows?tab=responses", h);
  });
  it("an old Creator Program record opens the member's panel on the Creators board", () => {
    const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const out = redirectHash(`#/program-creators?creatorId=${id}`);
    assert.match(out, /^#\/work-board\?/);
    assert.equal(new URLSearchParams(out.split("?")[1]).get("panels"), `program-creator:${id}`);
    assert.equal(new URLSearchParams(out.split("?")[1]).get("tab"), "creators");
  });
  it("Demos to link lives on Flows › Responses and Make a card opens the booking's response panel (C-2)", () => {
    const demos = read("components/flows/DemosToLink.jsx");
    assert.match(demos, /panels\.open\(\{ kind: "response", id: `book_call_leads:\$\{b\.booking_id\}` \}\)/);
    assert.doesNotMatch(demos, /demoCreateRecord/);
    assert.equal(exists("components/leads/DemosToLink.jsx"), false);
  });
});

describe("#4847 M60 C-1 one Creators view", () => {
  const pv = read("components/work/PipelineView.jsx");
  it("no Program toggle, InboundLeadsPage or ProgramCreatorsPage", () => {
    assert.doesNotMatch(pv, /InboundLeadsPage|ProgramCreatorsPage|Back to the creator cards/);
    for (const f of ["pages/InboundLeadsPage.jsx", "pages/ProgramCreatorsPage.jsx", "pages/BetaLeadsPage.jsx", "components/leads/LeadsList.jsx", "components/leads/LeadDrawer.jsx", "lib/reviewQueueNav.js"]) {
      assert.equal(exists(f), false, `${f} is retired`);
    }
  });
  it("New in the programme and the Program filter only with the Gigs page's access", () => {
    assert.match(pv, /const canProgram = tab === "creators" && canOpenPage\(access, "program-gigs"\);/);
    assert.match(pv, /\{canProgram && <ProgramNewColumn/);
    assert.match(pv, /\{canProgram && \(\s*<label data-program-filter=""/);
    assert.match(pv, /New in the programme/);
  });
  it("the creator panel holds the Creator Programme section with its decision bar", () => {
    const section = read("components/programs/CreatorProgramSection.jsx");
    assert.match(section, /export function CreatorProgramSection\(/);
    assert.match(section, /<DecisionBar /);
    assert.match(section, /aria-label="Creator Programme"/);
    assert.match(read("components/crm/RecordPanel.jsx"), /\{pipeline === "creators" && <CreatorProgramOnCard recordId=\{record\.id\} \/>\}/);
    assert.match(read("components/programs/ProgramCreatorPanel.jsx"), /responseId=\{`creator_profiles:\$\{creatorId\}`\}/);
  });
});

describe("#4847 M60 B-1 / N-1", () => {
  it("B-1 no beta tool in the Admin's agent lists", () => {
    assert.equal(PLAN_TOOLS.includes("list_beta_leads"), false);
    assert.equal("list_beta_leads" in PLAN_TOOL_LABELS, false);
    assert.equal(AGENT_ABILITIES.some((a) => a.tool === "list_beta_leads"), false);
    assert.doesNotMatch(read("services/crmService.js"), /crm_beta_|crm_demo_create_record|crm_4847_match_leads|crm_4847_lead_link/);
  });
  it("N-1 Work › Review uses the shared list", () => {
    const review = read("components/work/CardReview.jsx");
    assert.match(review, /from "\.\.\/\.\.\/lib\/listNav"/);
    assert.match(review, /nextAfterGone\(listNav\.list\("work-review"\)\.rows, myKey\)/);
    assert.match(read("pages/WorkReviewPage.jsx"), /listNav\.publish\(REVIEW_LIST,/);
  });
});

// #4847 M60 (spec 6.4) item 4: every list that opens a panel publishes its rows and shows the one strip.
describe("#4847 M60 L-3 Previous / Next on every list", () => {
  const LISTS = [
    ["pages/WorkBoardPage.jsx", "work-board", /openListRow\("work-board", \{ kind: "card", id \}, workspace\.open\)/],
    ["pages/WorkBoardPage.jsx", "support", /<ListNavProvider listId="support" current=\{`request:\$\{side\.id\}`\}/],
    ["components/messages/EmailInbox.jsx", "email-inbox", /<ListNavProvider listId="email-inbox"/],
    ["components/messages/WhatsAppInbox.jsx", "whatsapp-inbox", /<ListNavProvider listId="whatsapp-inbox"/],
    ["components/messages/AlertsInbox.jsx", "alerts", /<ListNavProvider listId="alerts"/],
    ["pages/ContentCalendarPage.jsx", "calendar-week", /<ListNavProvider listId="calendar-week"/],
    ["pages/PeoplePage.jsx", "people", /<ListNavProvider listId="people"/],
    ["pages/BrandsPage.jsx", "brands", /<ListNavProvider listId="brands"/],
    ["pages/ProgramGigsPage.jsx", "gigs", /<ListNavProvider listId="gigs"/],
    ["pages/ProgramGigsPage.jsx", "post-checks", /<ListNavProvider listId="post-checks"/],
    ["pages/ProgramDisputesPage.jsx", "disputes", /<ListNavProvider listId="disputes"/],
    ["pages/PlacePoolManagementPage.jsx", "places", /<ListNavProvider listId="places"/],
    ["pages/CheckoutRecoveryPage.jsx", "checkout-recovery", /<ListNavProvider listId="checkout-recovery"/],
  ];
  for (const [file, id, opens] of LISTS) {
    it(`${id}: published in its order and opened bound to it (${file})`, () => {
      const src = read(file);
      assert.match(src, new RegExp(`usePublishList\\("${id}"`), `${file} publishes ${id}`);
      assert.match(src, opens, `${file} opens ${id}'s rows bound to the list`);
    });
  }
  it("an inline pane draws the strip itself; a drawer gets it from Drawer", () => {
    for (const f of ["components/messages/EmailInbox.jsx", "components/messages/WhatsAppInbox.jsx", "components/messages/AlertsInbox.jsx", "pages/ProgramDisputesPage.jsx", "pages/PlacePoolManagementPage.jsx"]) {
      assert.match(read(f), /<ListNavStrip \/>/, f);
    }
    for (const f of ["pages/PeoplePage.jsx", "pages/BrandsPage.jsx", "pages/ProgramGigsPage.jsx", "pages/CheckoutRecoveryPage.jsx"]) {
      assert.doesNotMatch(read(f), /<ListNavStrip \/>/, `${f} relies on Drawer's one strip`);
    }
  });
  it("after Done on an alert the row below opens (I-4847-LISTNAV-NEXT-BELOW)", () => {
    const src = read("components/messages/AlertsInbox.jsx");
    assert.match(src, /const after = nextAfterGone\(listNav\.list\("alerts"\)\.rows, key\);\s*listNav\.markDone\("alerts", key\);/);
  });
  it("EntityListView hands its rows to the page", () => {
    assert.match(read("components/entity/EntityListView.jsx"), /useEffect\(\(\) => \{ onRowsChange\?\.\(rows\); \}, \[rows, onRowsChange\]\);/);
  });
});

describe("#4847 M60 one city list (Seth, 19 Dec)", () => {
  it("the Grade block's countries are the city list's own, in its order, then Somewhere else; never a fixed NG / US pair", async () => {
    const { countryChoices } = await import("../lib/flowsModel.js");
    const got = countryChoices([{ id: "1", name: "London", country: "GB" }, { id: "2", name: "Lagos", country: "NG" }, { id: "3", name: "Paris", country: "FR" }, { id: "4", name: "Uyo", country: "NG" }]);
    assert.deepEqual(got.map((c) => c.value), ["GB", "NG", "FR", "elsewhere"]);
    assert.equal(got[0].label, "United Kingdom");
    assert.doesNotMatch(read("components/flows/ResponsePanel.jsx"), /label: "United States"/);
    // The free tools' About step (gate and report page) draws its countries from the same server city list.
    assert.match(read("../../mingla-marketing/app/tools/_template/AboutFields.tsx"), /countryChoices\(s\.about\.cities\)/);
    assert.match(read("../../mingla-marketing/app/tools/_preview/PreviewGate.tsx"), /<AboutFieldset s=\{about\} idPrefix="pg" \/>/);
  });
});

describe("#4847 M60 rework (tester P3)", () => {
  it("a card made from the response says so; a pick says by hand; a match names its key", async () => {
    const strip = read("components/flows/ResponsePanel.jsx");
    assert.match(strip, /if \(r\?\.matched_on === "made"\) return "Made from this response\.";\s*if \(r\?\.by_hand\) return "Linked by hand\.";/);
  });
  it("Leads waiting is its own list in Next up", () => {
    const src = read("components/work/NextUp.jsx");
    assert.match(src, /const openWaiting = \(item\) => openListRow\("nextup:waiting", itemRow\(item\), ws\.open\);/);
    assert.match(src, /onOpen=\{openWaiting\}/);
  });
  it("J / K stay with the panel when an action removes the focused button", () => {
    const strip = read("components/ui/ListNavStrip.jsx");
    assert.match(strip, /fellBack && lastPanel === root && root\.isConnected/);
  });
  it("Make a card on a booking opens its response at the Grade block, once", async () => {
    const { askOpenAtGrade, takeOpenAtGrade } = await import("../lib/flowsModel.js");
    askOpenAtGrade("book_call_leads:b1");
    assert.equal(takeOpenAtGrade("book_call_leads:b1"), true);
    assert.equal(takeOpenAtGrade("book_call_leads:b1"), false);
    assert.match(read("components/flows/DemosToLink.jsx"), /askOpenAtGrade\(`book_call_leads:\$\{b\.booking_id\}`\);\s*panels\.open/);
    assert.match(read("components/flows/ResponsePanel.jsx"), /useState\(\(\) => takeOpenAtGrade\(responseId\)\)/);
  });
});
