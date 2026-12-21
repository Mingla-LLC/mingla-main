// Issue #4847 B1 — host card Contacts (Host · Team), the host library (card tab, side panel, file preview panel,
// Work › Library) and Brand group chat files in the library, pinned in source and in the pure models (CI has no browser).
//
//   C-1  Contacts sits just above Brands · Offerings · Venues · Library, tabbed Host · Team (Host first); the old
//        "Brand / Main brand" block and the bottom Files section are gone from host cards (creators keep Files)
//   C-2  team rows are a name and a role, never an email or a phone; the Card button opens their own card
//   C-3  edit in place: the person (M29 save), the identifiers editor, the contact rule; followers inline; Esc = Done
//   L-1  the model: kinds and per-kind limits (pictures 15 MB, documents 25 MB, video 100 MB), refusal words before any
//        bytes move, groups in the design's order, meter (60 GB, amber at 40 GB, never a refusal), host usage
//   L-2  Library is the 4th card tab and the last Work tab; library and file are workspace and side panel kinds
//   L-3  uploads: a stored thumbnail made in the browser (no Image Transformations), prepare -> upload -> finish
//   L-4  the preview panel: rename, Move to, Download, 5-minute staff-only Copy link, Delete with a reason, Restore
//   L-5  Brand group: chat file cards with a stored thumbnail, "In library", Save to Brand assets; rail Uploads with
//        Open library; no "Saving to Drive"
//   L-6  Brands page Team tab: a member with no name is "Team member", never their email
//
// Run: node --test src/__tests__/issue4847_host_library.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GB, MAX_BYTES, MB, MOVE_TARGETS, agoWords, defaultTarget, fileMeta, filtersToSend, folderCounts, groupFiles, groupWords,
  hostUsage, initials, libraryFileProblem, libraryKind, libraryMime, meterState, reasonProblem, senderWords, setupWords,
  sharedWords, sizeLabel, splitTarget, targetOf, typeTile,
} from "../lib/hostLibraryModel.js";
import { contactsCountWords, hostRoleLine, teamLine } from "../lib/hostContactsModel.js";
import { DEFAULT_WORK_VIEW, WORK_VIEWS } from "../lib/workViews.js";
import { WORKSPACE_KINDS, WORKSPACE_KIND_WORDS, parsePanelValue } from "../lib/workspacePanels.js";
import { SIDE_KINDS, sideHref } from "../lib/panelStack.js";
import { sideAllowed } from "../lib/brandGroupSideAccess.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const PANEL = read("components/crm/RecordPanel.jsx");
const CONTACTS = read("components/crm/HostContacts.jsx");
const BOX = read("components/crm/HostBrandsOfferings.jsx");
const TAB = read("components/crm/HostLibraryTab.jsx");
const LIBPANEL = read("components/library/HostLibraryPanel.jsx");
const PREVIEW = read("components/library/FilePreviewPanel.jsx");
const PAGE = read("components/library/LibraryPage.jsx");
const SERVICE = read("services/hostLibraryService.js");
const CRM = read("services/crmService.js");
const THUMBS = read("lib/libraryThumbs.js");
const SIDE = read("components/panels/SidePanel.jsx");
const THREAD = read("components/community/BrandGroupThread.jsx");
const RAIL = read("components/community/BrandGroupRail.jsx");
const GROUPS = read("components/community/BrandGroupsPanel.jsx");
const DRAWER = read("components/brands/BrandDrawer.jsx");
const WORK = read("pages/WorkBoardPage.jsx");

const file = (o) => ({ id: o.id || "f", kind: "image", group: "brand_assets", sub_label: "photos", name: "a.jpg", size_bytes: 1000, ...o });

describe("#4847 B1 Contacts on the host card", () => {
  it("C-1 Contacts (Host · Team) sits just above the tabbed box; Brand block and host Files are gone", () => {
    const contacts = PANEL.indexOf("<HostContacts record={record}");
    const box = PANEL.indexOf("<HostBrandsOfferings record={record}");
    assert.ok(contacts > 0 && box > contacts, "Contacts comes first");
    assert.match(PANEL, /<div className="flex min-w-0 flex-col gap-3">/);
    assert.match(PANEL, /data-setup-slot=""/);
    assert.ok(!/<HostTeamSection/.test(PANEL));
    assert.match(PANEL, /\{!isHosts && \(\n\s*<div data-record-section="files"/);
    assert.match(CONTACTS, /\[\["host", "Host", routes\.length\], \["team", "Team",/);
    assert.match(CONTACTS, /useState\("host"\)/);
    assert.match(CONTACTS, /role="tablist" aria-label="Contacts"/);
  });
  it("C-2 team rows: name and role, never an address; Card opens their own card", () => {
    assert.equal(teamLine({ source: "brand_team", role: "brand_admin", brand_name: "Lantern Room" }, false), "Admin");
    assert.equal(teamLine({ source: "brand_team", role: "event_manager", brand_name: "Harmattan Club" }, true), "Events · Harmattan Club");
    assert.equal(teamLine({ source: "card", card_stage: "onboarded", brand_name: "Lantern Room" }, false), "Host card · Onboarded");
    assert.ok(!/@/.test(teamLine({ source: "brand_team", role: "x", brand_name: "ada@lanternroom.example" }, true)));
    assert.match(CONTACTS, /aria-label=\{`Open \$\{m\.name\}’s card`\}/);
    assert.match(CONTACTS, /From their brands on Mingla · name and role only/);
    assert.ok(!/member_email|\.email\b/.test(CONTACTS), "the component never reads an email");
    assert.match(CRM, /supabase\.rpc\("crm_host_contacts", \{ p_record: recordId \}\)/);
    assert.equal(contactsCountWords({ team: [{}, {}, {}] }), "1 host · 3 team");
    assert.equal(contactsCountWords({ team: [] }, true), "None yet");
    assert.equal(hostRoleLine({ role: "brand_owner", brands: ["Lantern Room", "Harmattan Club"] }, {}), "Owner · Lantern Room, Harmattan Club");
  });
  it("C-3 edit in place: person, identifiers, contact rule; followers inline; Esc is Done", () => {
    assert.match(CONTACTS, /await setPerson\(record\.id, ch\.changes\)/);
    assert.match(CONTACTS, /<IdentifiersField compact/);
    assert.match(CONTACTS, /<ContactRuleField compact/);
    assert.match(CONTACTS, /Team comes from their brands on Mingla and is not edited here\./);
    assert.match(CONTACTS, /data-followers=""/);
    assert.match(CONTACTS, /e\.key === "Escape"/);
    assert.match(CONTACTS, /You’re offline\. Contacts can be changed once you’re back\./);
    assert.match(PANEL, /\[data-host-contacts\] \[data-contacts-edit-open\]/);
  });
});

describe("#4847 B1 the library model", () => {
  it("L-1 kinds, limits and the words before any bytes move", () => {
    assert.equal(MAX_BYTES.image, 15 * MB);
    assert.equal(MAX_BYTES.video, 100 * MB);
    assert.equal(MAX_BYTES.document, 25 * MB);
    assert.equal(libraryMime({ type: "", name: "menu.PDF" }), "application/pdf");
    assert.equal(libraryKind("video/quicktime"), "video");
    assert.equal(libraryKind("application/zip"), null);
    assert.equal(libraryFileProblem({ name: "a.jpg", type: "image/jpeg", size: 3 * MB }), "");
    assert.match(libraryFileProblem({ name: "big.jpg", type: "image/jpeg", size: 16 * MB }), /pictures can be up to 15 MB/);
    assert.match(libraryFileProblem({ name: "v.mov", type: "video/quicktime", size: 101 * MB }), /videos can be up to 100 MB/);
    assert.match(libraryFileProblem({ name: "x.zip", type: "application/zip", size: 10 }), /isn’t a type the library takes/);
    assert.match(libraryFileProblem({ name: "e.pdf", type: "application/pdf", size: 0 }), /is empty/);
    assert.equal(defaultTarget({ name: "a.png", type: "image/png" }), "brand_assets:photos");
    assert.equal(defaultTarget({ name: "a.pdf", type: "application/pdf" }), "documents");
    assert.deepEqual(splitTarget("brand_assets:menu"), { group: "brand_assets", sub: "menu" });
    assert.equal(targetOf({ group: "brand_assets", sub_label: "logo" }), "brand_assets:logo");
    assert.deepEqual(MOVE_TARGETS.map((t) => t.value), ["brand_assets:logo", "brand_assets:photos", "brand_assets:menu", "documents", "to_sort"]);
    assert.equal(groupWords("brand_assets", "menu"), "Brand assets › Menu and prices");
    assert.equal(sizeLabel(180 * 1024), "180 KB");
    assert.equal(sizeLabel(12.4 * GB), "12.4 GB");
  });
  it("L-1 groups in the design's order, with Brand assets split by label", () => {
    const g = groupFiles([
      file({ id: "1", sub_label: "logo", uploaded_at: "2026-12-02" }),
      file({ id: "2", group: "brand_group", sub_label: null }),
      file({ id: "3", group: "documents", sub_label: null, kind: "document" }),
      file({ id: "4", sub_label: "photos", uploaded_at: "2026-12-05" }),
      file({ id: "5", sub_label: "photos", uploaded_at: "2026-12-01" }),
    ]);
    assert.deepEqual(g.map((x) => x.key), ["brand_assets", "brand_group", "documents", "to_sort"]);
    assert.deepEqual(g[0].subs.map((s) => [s.value, s.files.map((f) => f.id)]), [["logo", ["1"]], ["photos", ["4", "5"]], ["menu", []]]);
    assert.equal(g[3].files.length, 0);
  });
  it("L-1 the meter warns at 40 GB of 60 GB and never refuses; a host past 1 GB is a warning", () => {
    const quiet = meterState({ used_bytes: 12.4 * GB, meter_bytes: 60 * GB, alert_bytes: 40 * GB });
    assert.equal(quiet.amber, false);
    assert.equal(quiet.words, "12.4 GB of 60.0 GB");
    const loud = meterState({ used_bytes: 41 * GB, meter_bytes: 60 * GB, alert_bytes: 40 * GB });
    assert.equal(loud.amber, true);
    assert.match(loud.help, /Uploads still work/);
    assert.equal(hostUsage({ host_bytes: 142 * MB, host_warn_bytes: GB }).words, "142 MB of 1.0 GB used");
    assert.equal(hostUsage({ host_bytes: 2 * GB, host_warn_bytes: GB }).over, true);
  });
  it("L-1 words: meta, folders, setup, sharing, reasons, senders never as addresses", () => {
    assert.equal(fileMeta(file({ source: "setup_link", uploaded_at: "2026-12-02T10:00:00Z", size_bytes: 180 * 1024 })), "Picture · 180 KB · Setup link · 2 Dec");
    assert.equal(fileMeta(file({ group: "brand_group", source: "brand_group", kind: "video", duration_ms: 24000, size_bytes: 38 * MB, brand_name: "Lantern Room", chat: { sender: "Tunde" }, uploaded_at: "2026-12-06T10:00:00Z" })), "Video · 0:24 · 38 MB · Tunde in Lantern Room group · 6 Dec");
    assert.equal(senderWords("sam.ops@usemingla.com"), "Sam");
    assert.equal(senderWords(""), "A teammate");
    assert.equal(folderCounts({ pictures: 9, documents: 3, chat: 2 }), "9 pictures · 3 docs · 2 chat");
    assert.equal(folderCounts({}), "No files yet");
    assert.equal(setupWords({ state: "waiting", done: 3, total: 5 }), "Setup 3 of 5");
    assert.equal(setupWords({ state: "not_sent" }), "Setup not sent");
    assert.equal(sharedWords({ shared_with: [{ name: "Tunde Bello" }] }), "shared with Tunde’s card");
    assert.match(reasonProblem("no"), /3 characters/);
    assert.equal(reasonProblem("Duplicate photo"), "");
    assert.equal(typeTile({ name: "menu.pdf" }), "PDF");
    assert.equal(initials("Ada Okafor"), "AO");
    assert.equal(initials("x", true), "?");
    assert.equal(agoWords(new Date(Date.now() - 2 * 86400000).toISOString()), "2 days ago");
    assert.deepEqual(filtersToSend({ setup: "waiting", files: "", owner: "" }), { setup: "waiting" });
  });
});

describe("#4847 B1 the library screens", () => {
  it("L-2 Library is the 4th card tab and the last Work tab; library and file are panels", () => {
    assert.match(BOX, /\["library", "Library", library\.loading \? null : library\.files\.length\]/);
    assert.ok(!/if \(brands\.length === 0 && places\.length === 0\) return null;/.test(BOX), "the box always shows on a host card");
    assert.deepEqual(WORK_VIEWS.map((v) => v.value).slice(-1), ["library"]);
    assert.equal(DEFAULT_WORK_VIEW, "tasks");
    assert.match(WORK, /view\.view === "library" && <div role="tabpanel" id="tabpanel-library"/);
    for (const k of ["library", "file"]) {
      assert.ok(WORKSPACE_KINDS.includes(k) && SIDE_KINDS.includes(k), k);
      assert.ok(WORKSPACE_KIND_WORDS[k]);
      assert.equal(sideAllowed({ kind: k, id: "x" }, { canHosts: true }), true);
      assert.equal(sideAllowed({ kind: k, id: "x" }, { canHosts: false }), false);
    }
    const id = "4d407130-1c89-44ca-8a8b-a62955896c25";
    assert.deepEqual(parsePanelValue(`library:${id}`), { kind: "library", id, collapsed: false });
    assert.equal(sideHref({ kind: "file", id }), `#/work-board?view=library&panels=file:${id}`);
    assert.match(SIDE, /case "library":\n\s*case "file": \{/);
    assert.match(TAB, /data-open-library=""/);
    assert.match(TAB, /aria-label="Upload files"/);
  });
  it("L-3 uploads: a browser-made thumbnail, prepare, upload, finish; no Image Transformations", () => {
    assert.match(THUMBS, /createImageBitmap\(blob, \{ imageOrientation: "from-image" \}\)/);
    assert.match(THUMBS, /THUMB_PX = 320/);
    assert.match(THUMBS, /"image\/jpeg", 0\.8/);
    const order = ["host_file_prepare", ".upload(prepared.path", "prepared.thumb_path", "host_file_finish"].map((s) => SERVICE.indexOf(s));
    assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), "prepare -> upload -> thumb -> finish");
    assert.ok(!/render\/image|transform:/.test(SERVICE + THUMBS + TAB + LIBPANEL + PREVIEW + PAGE), "no Image Transformations");
    assert.match(SERVICE, /createSignedUrls\(group\.map\(\(r\) => r\.path\), 300\)/);
    assert.match(LIBPANEL, /<DropZone onFiles=/);
    assert.match(LIBPANEL, /Contracts are kept in Drive/);
    assert.match(LIBPANEL, /Call recordings stay in History with Play\./);
    assert.match(LIBPANEL, /restoreHostFile\(f\.id\)/);
  });
  it("L-4 preview: rename, move, download, staff-only Copy link, delete with a reason, restore", () => {
    assert.match(PREVIEW, /renameHostFile\(file\.id, v\)/);
    assert.match(PREVIEW, /moveHostFile\(file\.id, target\)/);
    // #4847 B3: the 5-minute link is "Staff link"; links for anyone outside are share links on files.usemingla.com.
    assert.match(PREVIEW, /Staff link copied: works for 5 minutes/);
    assert.match(PREVIEW, /To send a file to anyone, use Copy share link\./);
    assert.match(PREVIEW, /archiveHostFile\(file\.id, reason\.trim\(\)\)/);
    assert.match(PREVIEW, /disabled=\{reason\.trim\(\)\.length < 3/);
    assert.match(PREVIEW, /It stops showing at once\. You can restore it for 30 days\./);
    assert.match(PREVIEW, /data-preview="pdf"/);
    assert.match(PREVIEW, /data-preview="video"/);
  });
  it("L-4 Work › Library: search, filters, sort, Folders/List, meter, empty state", () => {
    assert.match(PAGE, /Search people, businesses, files/);
    assert.match(PAGE, /data-library-meter=""/);
    assert.match(PAGE, /No host files yet/);
    assert.match(PAGE, /Open Pipeline/);
    assert.match(PAGE, /\["folders", "Folders"\], \["list", "List"\]/);
    // [TEST-MOD #4847] M60: a folder opens bound to the Library list (the shared Previous / Next strip).
    assert.match(PAGE, /openListRow\("library", \{ kind: "library", id: f\.record_id \}, ws\.open\)/);
  });
  it("L-5 Brand group: file cards, In library, Save to Brand assets, Uploads, no Drive words", () => {
    assert.match(THREAD, /function ChatFileCard\(/);
    assert.match(THREAD, /In library · \{where\}/);
    assert.match(THREAD, /Save to Brand assets…/);
    assert.match(RAIL, /media: "Uploads"/);
    assert.match(RAIL, /Photos & videos · \$\{state\.totals\.media\}/);
    assert.match(RAIL, /data-rail-open-library=""/);
    assert.ok(!/Saving to Drive/.test(GROUPS));
    assert.match(GROUPS, /storeThumbFor\(done\.hostFileId, item\.prepared\.file, kind\)/);
  });
  it("L-6 Brands page Team tab: never an email as a name", () => {
    assert.match(DRAWER, /personName\(m\.member_name, "Team member"\)/);
    assert.ok(!/m\.member_email \|\|/.test(DRAWER));
  });
});
