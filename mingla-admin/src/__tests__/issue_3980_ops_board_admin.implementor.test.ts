// Issue #3980 Wave 1 — the Work board, Agent log and To review in Mingla Admin:
// the menu, who may open them, the one caller of ops_* functions, the pure
// words in lib/opsModel.js, and the layout and state rules of the new screens.
import {
  assert,
  assertEquals,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { NAV_GROUPS } from "../lib/constants.js";
import { PAGE_AREA_OVERRIDES, canOpenPage } from "../lib/access.js";
import {
  agentName,
  agentPromptFor,
  buildWorkSearch,
  logChip,
  opsErrorWords,
  parseLogSearch,
  parseReviewSearch,
  parseWorkSearch,
  runwayLabel,
  sprintLabel,
} from "../lib/opsModel.js";
import { periodRows } from "../lib/workViews.js";

const SRC = new URL("../", import.meta.url);
const read = (relative: string) => Deno.readTextFileSync(new URL(relative, SRC));

function walk(dir: URL, out: string[] = []): string[] {
  for (const entry of Deno.readDirSync(dir)) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    const next = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
    if (entry.isDirectory) walk(next, out);
    else if (/\.(jsx?|tsx?)$/.test(entry.name)) out.push(next.pathname);
  }
  return out;
}

const growth = { email: "g@test.local", role: "growth", status: "active", areas: ["role_home", "crm", "beta_leads"] };
const partner = { email: "p@test.local", role: "partner", status: "active", areas: ["role_home", "crm", "beta_leads"] };
const nocrm = { email: "x@test.local", role: "growth", status: "active", areas: ["role_home"] };

// #4130: Wave 0 menu. Needs you is retired into Work (first column); Work
// sits in Home; the boards, leads, Calendar and Team dashboard in Outreach.
Deno.test("#3980 the Pipeline menu: To review, Work board, Agent log, Calendar, in order", () => {
  const home = NAV_GROUPS.find((g: { label: string | null }) => g.label === "Home");
  assertEquals(
    home?.items.map((i: { id: string; label: string; icon: string }) => `${i.id}:${i.label}:${i.icon}`),
    // #4255 W4: Notifications left the menu for Messages in the top bar.
    // #4517: Messages has its own row under Dashboard.
    ["overview:Dashboard:LayoutDashboard", "messages:Messages:MessageSquareText", "work-board:Work:SquareKanban"],
  );
  const outreach = NAV_GROUPS.find((g: { label: string | null }) => g.label === "Outreach");
  assertEquals(
    outreach?.items.map((i: { id: string; label: string; icon: string }) => `${i.id}:${i.label}:${i.icon}`),
    [
      "outreach:Hosts and creators:Handshake",
      // #4130 + #3872: the Creator Program pages sit under Hosts and creators.
      "program-creators:Creators:BadgeCheck",
      "program-gigs:Gigs:Clapperboard",
      "program-locals:Mingla Locals:MapPin",
      "program-disputes:Disputes:Scale",
      // #4452 A1.8 / §7.0: Inbound leads is the one Leads list, and Forms follows it.
      "inbound:Leads:Inbox",
      "forms:Forms:FileText",
      "content-calendar:Calendar:CalendarClock",
      // [TEST-MOD] #4820: Outreach › Booking, right after Calendar.
      "booking:Booking:CalendarCog",
      "team-dashboard:Team dashboard:BarChart3",
    ],
  );
  assert(!NAV_GROUPS.some((g: { items: { id: string }[] }) => g.items.some((i) => i.id === "drafts")));
});

Deno.test("#3980 every pipeline teammate opens the Work board and Agent log; nobody else", () => {
  assertEquals(PAGE_AREA_OVERRIDES["work-board"], "crm");
  assertEquals(PAGE_AREA_OVERRIDES["agent-log"], "crm");
  for (const a of [growth, partner]) {
    assert(canOpenPage(a, "work-board"), a.role);
    assert(canOpenPage(a, "agent-log"), a.role);
    assert(canOpenPage(a, "drafts"), a.role);
    assert(!canOpenPage(a, "team-dashboard"), a.role);
  }
  assert(!canOpenPage(nocrm, "work-board"));
  assert(!canOpenPage(nocrm, "agent-log"));
});

Deno.test("#3980 the pages are registered and their icons exist in the one icon map", () => {
  const app = read("App.jsx");
  assertMatch(app, /"work-board": WorkBoardPage,/);
  assertMatch(app, /"agent-log": AgentLogPage,/);
  const sidebar = read("components/layout/Sidebar.jsx");
  const map = sidebar.slice(sidebar.indexOf("const ICON_MAP = {"), sidebar.indexOf("};", sidebar.indexOf("const ICON_MAP = {")));
  assertMatch(map, /\bSquareKanban,/);
  // [TEST-MOD-APPROVED #3980] synced Wave 3 (D-11): the Agent log left the menu, so its icon is no longer registered.
  assertNotMatch(map, /\bScrollText,/);
  // #4130: the count moved to Work and holds only this person's own waiting cards.
  assertMatch(sidebar, /item\.id === "work-board" \? reviewCount\.cards/);
});

Deno.test("#3980 opsService.js is the only browser caller of ops_ functions", () => {
  const callers = walk(SRC).filter((file) => /\.rpc\(\s*["']ops_/.test(Deno.readTextFileSync(file)));
  assertEquals(callers.map((f) => f.slice(f.indexOf("/src/") + 5)), ["services/opsService.js"]);
});

Deno.test("#3980 runway words for every band", () => {
  // [TEST-MOD-APPROVED #3980] synced Wave 3 rework (D10): the runway line uses the four plain states.
  assertEquals(runwayLabel({ band: "full", lead_days: 30 }), "Ready to promote · live 30 days ahead");
  assertEquals(runwayLabel({ band: "tight", lead_days: 24 }), "Promote now · live 24 days ahead");
  assertEquals(runwayLabel({ band: "organic", lead_days: 10 }), "Too late for promo · live 10 days ahead");
  assertEquals(runwayLabel({ band: "not_live", go_live_by: "2026-11-02" }), "Not live yet · go live by 2 Nov");
  assertEquals(runwayLabel({ band: "missed" }), "Too late for promo · not live by the 3-week line");
  assertEquals(runwayLabel(null), "No date yet");
});

Deno.test("#3980 names, prompts, sprints and the board's address", () => {
  assertEquals(agentName("Seth", "claude"), "Seth's Claude");
  assertEquals(agentName("Seth", "codex"), "Seth's Codex");
  assertEquals(agentName("Seth", null), "Seth");
  assertEquals(
    agentPromptFor({ title: "Collect the menu", number: 12 }),
    'Do card "Collect the menu" (Card 12) in Mingla. Check the agent log first, claim it, follow the instructions, and close it with proof or push back with a reason.',
  );
  assertEquals(sprintLabel("2026-10-19"), "Sprint 19 to 25 Oct");
  assertEquals(sprintLabel("2026-10-26"), "Sprint 26 Oct to 1 Nov");
  const id = "0f0e0d0c-0b0a-4908-8706-050403020100";
  // #4255: the dead group param is gone (WorkGroups was never drawn).
  const parsed = parseWorkSearch(`card=${id}&group=person&who=mine&week=2026-10-21&add=1`);
  assertEquals(parsed, { card: id, cardInvalid: false, who: "mine", week: "2026-10-19", add: true });
  assertEquals(buildWorkSearch(parsed), `card=${id}&who=mine&week=2026-10-19&add=1`);
  assertEquals(parseWorkSearch("card=nope&group=nope&who=nope").cardInvalid, true);
  assertEquals(parseLogSearch("who=mine").who, "mine");
  assertEquals(parseLogSearch("who=x").who, "all");
  assertEquals(parseReviewSearch("tab=spend").tab, "spend");
  assertEquals(parseReviewSearch("").tab, "messages");
});

Deno.test("#3980 refusals in plain words, including the server's list of fixes", () => {
  assertEquals(opsErrorWords({ token: "network" }), "You’re offline. Reconnect and try again.");
  assertEquals(opsErrorWords({ token: "stale_write", message: "x" }), "This card changed. Showing the latest.");
  assertEquals(opsErrorWords({ token: "undo_expired" }), "That change can no longer be undone.");
  assertEquals(
    opsErrorWords({ token: "invalid_card", fixes: [{ field: "title", message: "Title is missing." }, { field: "owners", message: "No owner." }] }),
    "Title is missing. No owner.",
  );
  assertEquals(
    opsErrorWords({ token: "claimed", message: "Seth's Claude is working on this host since 10:00 UTC." }),
    "Seth's Claude is working on this host since 10:00 UTC.",
  );
  assertEquals(opsErrorWords({ token: "forbidden" }), "Your account can’t do this.");
  assertEquals(opsErrorWords({ token: "unknown" }), "That didn’t work. Try again, and if it keeps happening tell an admin.");
});

Deno.test("#3980 log chips and board groups", () => {
  assertEquals(logChip({ outcome: "stopped", action: "draft_stopped" }), { label: "Stopped", tone: "error" });
  assertEquals(logChip({ outcome: "ok", action: "closed" }), { label: "Closed", tone: "success" });
  assertEquals(logChip({ outcome: "ok", action: "claimed" }), { label: "Working", tone: "default" });
  assertEquals(logChip({ outcome: "ok", action: "card_added" }), { label: "Added", tone: "brand" });
  const cards = [
    { id: "a", status: "todo", owners: [{ email: "x", name: "Xi" }], anchor: null },
    // #4270: a card that needs a person is a To do card with a tag.
    { id: "b", status: "todo", person_reason: "send", owners: [{ email: "x", name: "Xi" }, { email: "y", name: "Yo" }], anchor: { kind: "event", id: "e", title: "Night", start_on: "2026-11-02" } },
  ];
  // #4255: the grouped board is gone; by person is the period views' rows (a
  // card with two owners is under both; a To do card is in no list).
  const win = { view: "today", from: new Date(0), to: new Date(8.64e15), dueBy: "2999-12-31" };
  const { rows } = periodRows(cards, win, []);
  assertEquals(rows.map((r: { name: string; waiting: unknown[] }) => `${r.name}:${r.waiting.length}`), ["Xi:1", "Yo:1"]);
});

Deno.test("#3980 the new screens: two columns, Undo, offline words, tokens only, no overlays", () => {
  const board = read("pages/WorkBoardPage.jsx");
  const log = read("pages/AgentLogPage.jsx");
  const two = read("components/ops/TwoColumn.jsx");
  assertMatch(two, /grid min-w-0 grid-cols-1 gap-4 min-\[1180px\]:grid-cols-\[minmax\(0,1fr\)_minmax\(360px,440px\)\]/);
  assertMatch(two, /min-\[1180px\]:sticky min-\[1180px\]:top-4/);
  // [TEST-MOD-APPROVED #3980] synced Wave 3 (R7, R8): Work is columns with tabs; Agent activity (the old log) keeps two columns.
  // #4255 W2: the board is WorkBoard (columns are statuses).
  assertMatch(board, /<WorkBoard\b/);
  assertMatch(read("components/ops/AgentActivity.jsx"), /<TwoColumn/);
  // [TEST-MOD #4794] ReviewQueue.jsx is deleted with the retired Drafts page.
  // [TEST-MOD-APPROVED #3980] synced Wave 3 (D-11, R7, R8): Work, the Agent log page that opens Agent activity, Needs you.
  assertMatch(board, /You’re offline\. You can read Work; adding and changes need a connection\./);
  assertMatch(board, /title="Work"/);
  assertMatch(log, /title="Agent activity"/);
  // [TEST-MOD #4794] the Needs you page (pages/DraftsPage.jsx) is deleted with team drafts.
  const detail = read("components/ops/WorkDetail.jsx");
  assertMatch(detail, /label: "Undo"/);
  assertMatch(detail, /This card changed\. Showing the latest\./);
  // [TEST-MOD-APPROVED #3980] synced Wave 3 (R9): the last owner is kept by the people field, which says why.
  assertMatch(read("lib/peopleField.js"), /A card always keeps one owner\. Add someone else first, then remove this one\./);
  // [TEST-MOD-APPROVED #3980] synced Wave 3 rework (D5): the last owner is kept on automatic cards too, once the card has an owner.
  assertMatch(detail, /label="Owners" value=\{ownerEmails\}[\s\S]{0,240}?min=\{1\} max=\{10\}/  /* #4571 W1: 1 to 10 owners, the last one always kept */);
  assertMatch(detail, /Prompt copied\./);
  const opsFiles = [...Deno.readDirSync(new URL("components/ops/", SRC))].map((e) => read(`components/ops/${e.name}`));
  for (const source of [board, log, ...opsFiles]) {
    assertNotMatch(source, /bg-white|text-black/);
    // [TEST-MOD-APPROVED #3980] synced Wave 3 (D-12): a work card opens in the right-side Drawer over the board; only
    // the Work page and WorkCardDrawer may open it, and nothing opens a Modal.
    // [TEST-MOD-APPROVED #4255] Work board v2 (design contract v7, approved 10 Nov): the close-with-proof
    // sheet, the archive-column dialog and the picture viewer are dialogs; the sprint planner and the
    // card's thread are panels in the PanelStack beside the card drawer.
    if (!/export function CloseCardDialog|export function ImageViewer/.test(source)) {
      assertNotMatch(source, /from "\.\.\/(?:\.\.\/)?(?:components\/)?ui\/Modal"|from "\.\/Modal"/);
    }
    // [TEST-MOD #4677] the Support list and a request are panels in the PanelStack too (each a docked Drawer).
    if (!/export function WorkCardDrawer|export function WorkBoardPage|export function SprintPlanner|export function CardThread|export function CloseCardDialog|export function ImageViewer|export function SupportPanel/.test(source)) {
      assertNotMatch(source, /from "\.\.\/(?:\.\.\/)?(?:components\/)?ui\/(?:Modal|Drawer)"|from "\.\/(?:Modal|Drawer)"/);
    }
    assertNotMatch(source, /#[0-9a-fA-F]{6}\b/);
  }
});

Deno.test("#3980 host and creator card notices carry none of the banned words", () => {
  const notice = read("components/crm/RecentTouchNotice.jsx");
  for (const word of ["Drafts to send", "Draft, not sent", "@mention", "mention", "will get an email", "Getting started"]) {
    assert(!notice.includes(word), word);
  }
  assertMatch(notice, /Allow one more message/);
  assertMatch(notice, /Allowed for 24 hours\./);
  assertMatch(read("components/crm/RecordPanel.jsx"), /<RecentTouchNotice /);
});
