// Issue #4847 B3 — upload links, share links (files.usemingla.com), "Used on" and the Drive import, pinned in the pure
// model and in source (CI has no browser).
//
//   U-1  upload links: staff pick the group every time (no default target; the select starts on a disabled "Pick…"),
//        the line words, who made it and when, WhatsApp words (a person sends), local links only when the env says so
//   U-2  the Library tab has Get upload link (inline, so the clipped card box never hides it) and the open-link count;
//        the library panel lists Upload links (Copy, Open, Stop with a confirm) and Share links
//   S-1  share links: 1 to 90 days; the file preview panel's "Copy share link"; the 5-minute link is "Staff link"
//   O-1  "Used on": brand and offering uses open their side panel; a Brand asset copy opens the file; setup words stay
//   D-1  Drive import: Work › Library › Import from Drive; the words say Drive is only read and contracts stay;
//        Match all sure ones; Copy files; the service calls brand-group-files import_scan / import_copy
//
// Run: node --test src/__tests__/issue4847_upload_share_links.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  IMPORT_WHY, MOVE_TARGETS, SHARE_DAYS, UPLOAD_TARGETS, importFolderLine, importTotalsLine, linkWhoWords, localWebUrl,
  shareLinkLine, uploadLinkLine, uploadLinkMessage, usedOnItems,
} from "../lib/hostLibraryModel.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(SRC, p), "utf8");

describe("#4847 B3 U-1 upload links in the model", () => {
  it("offers the same five groups as Move to and no default", () => {
    assert.deepEqual(UPLOAD_TARGETS.map((t) => t.value), MOVE_TARGETS.map((t) => t.value));
    assert.equal(UPLOAD_TARGETS.some((t) => t.value === "brand_group" || t.value === "setup"), false);
    const tools = read("components/library/LinkTools.jsx");
    assert.match(tools, /useState\(""\);\s*\n\s*const \[busy/);
    assert.match(tools, /<option value="" disabled>Pick where the files go…<\/option>/);
    assert.match(tools, /if \(!target\) \{ setError\("Pick where the files go\."\)/);
  });
  it("says what came, where it goes and when it ends", () => {
    const now = Date.parse("2026-12-12T18:30:00");
    const line = uploadLinkLine({ files_count: 6, last_upload_at: "2026-12-12T10:20:00", target_words: "To sort", state: "open", expires_at: "2027-01-11T10:00:00" }, now);
    assert.equal(line, "6 files · last 10:20 today · to To sort · ends 11 Jan");
    assert.equal(uploadLinkLine({ files_count: 0, target_words: "Documents", state: "open", expires_at: "2027-01-02T10:00:00" }, now), "No files yet · to Documents · ends 2 Jan");
    assert.equal(linkWhoWords({ created_by_name: "Sam", created_at: "2026-12-12T10:00:00" }), "Made by Sam · 12 Dec");
    assert.equal(linkWhoWords({ created_by_name: "Sam", created_at: "2026-12-12T10:00:00", stopped_at: "2026-12-13T10:00:00", stopped_by_name: "Tao" }), "Made by Sam · 12 Dec · stopped by Tao · 13 Dec");
  });
  it("writes the WhatsApp words with the note and the link (a person presses send)", () => {
    const m = uploadLinkMessage("https://host.usemingla.com/u/Ab3dEf7hJk9m", "Photos for your Valentine's night.", "Ada");
    assert.equal(m, "Hi Ada, Photos for your Valentine's night: https://host.usemingla.com/u/Ab3dEf7hJk9m\nNo sign-in needed. It works for 30 days.");
    assert.match(uploadLinkMessage("https://host.usemingla.com/u/x", "", ""), /^Hi, could you send me your files here\? https:/);
  });
  it("points at the local servers only when the env names them; the copied link is always the real one", () => {
    assert.equal(localWebUrl("https://host.usemingla.com/u/abc", {}), "https://host.usemingla.com/u/abc");
    assert.equal(localWebUrl("https://host.usemingla.com/u/abc", { host: "http://127.0.0.1:54792/" }), "http://127.0.0.1:54792/u/abc");
    assert.equal(localWebUrl("https://files.usemingla.com/f/abc", { files: "http://127.0.0.1:54793" }), "http://127.0.0.1:54793/f/abc");
    const tools = read("components/library/LinkTools.jsx");
    assert.match(tools, /<CopyButton url=\{url\} \/>/);
  });
});

describe("#4847 B3 U-2 where staff find the links", () => {
  it("the card's Library tab has Get upload link inline and the open count", () => {
    const tab = read("components/crm/HostLibraryTab.jsx");
    assert.match(tab, /<UploadLinkMaker[^>]*compact inline \/>/);
    assert.match(tab, /<UploadLinksList recordId=\{record\.id\} compact \/>/);
  });
  it("the library panel lists upload links and share links, with Stop behind a confirm", () => {
    const panel = read("components/library/HostLibraryPanel.jsx");
    assert.match(panel, /title="Upload links"/);
    assert.match(panel, /title="Share links"/);
    assert.match(panel, /buttonLabel="Share a group"/);
    const tools = read("components/library/LinkTools.jsx");
    assert.match(tools, /Stop this link\? The host can’t send more\. Files already sent stay\./);
    assert.match(tools, /role="alertdialog"/);
  });
});

describe("#4847 B3 S-1 share links", () => {
  it("last 1 to 90 days, 7 by default; the line counts opens and downloads", () => {
    assert.deepEqual(SHARE_DAYS.map((d) => d.value), [1, 7, 30, 90]);
    assert.match(read("components/library/LinkTools.jsx"), /const \[days, setDays\] = useState\(7\)/);
    assert.equal(shareLinkLine({ files: 2, opened_count: 3, downloads: 1, state: "open", expires_at: "2026-12-19T10:00:00" }), "2 files · opened 3 times · 1 download · ends 19 Dec");
    assert.equal(shareLinkLine({ files: 1, opened_count: 0, state: "stopped" }), "1 file · not opened yet");
  });
  it("the file preview panel makes one; the 5-minute link is labelled Staff link", () => {
    const fp = read("components/library/FilePreviewPanel.jsx");
    assert.match(fp, /<ShareLinkMaker recordId=\{recordId\} fileIds=\{\[file\.id\]\}/);
    assert.match(fp, />Staff link<\/button>/);
    assert.doesNotMatch(fp, />Copy link<\/button>/);
  });
});

describe("#4847 B3 O-1 Used on", () => {
  it("opens the brand, the offering or the kept copy; setup words have nothing to open", () => {
    const items = usedOnItems([
      { kind: "setup", words: "From setup: Logo" },
      { kind: "brand", role: "logo", brand_id: "b1", words: "Lantern Room · logo" },
      { kind: "offering", role: "cover", brand_id: "b1", event_id: "e1", words: "Valentine's supper · offering cover" },
      { kind: "assets", file_id: "f2", words: "Brand assets › Photos" },
    ]);
    assert.deepEqual(items.map((u) => u.open), [null, { kind: "brand", id: "b1" }, { kind: "offering", id: "e1" }, { kind: "file", id: "f2" }]);
    assert.equal(items[1].words, "Lantern Room · logo");
    assert.deepEqual(usedOnItems(null), []);
    assert.match(read("components/library/FilePreviewPanel.jsx"), /onOpenSide\?\.\(u\.open\.kind, u\.open\.id\)/);
  });
});

describe("#4847 B3 D-1 Drive import", () => {
  it("has its words and lines", () => {
    assert.equal(IMPORT_WHY.same_folder, "Same Drive folder");
    assert.equal(importFolderLine({ files: 7, bytes: 5 * 1024 * 1024, copy_files: 5, contract_files: 2, chat: { files: 3 } }), "7 files · 5.0 MB · 5 to copy · 2 contracts stay in Drive · 3 chat files on Drive");
    assert.equal(importTotalsLine({ folders: 38, files: 612, bytes: 0 }), "38 folders · 612 files · 0 B · contracts are not copied");
  });
  it("lives in Work › Library and only ever asks the function to read Drive", () => {
    assert.match(read("components/library/LibraryPage.jsx"), /Import from Drive/);
    const view = read("components/library/DriveImportView.jsx");
    assert.match(view, /Drive is never changed: nothing is moved, renamed or deleted, and contracts stay there\./);
    assert.match(view, /Match all sure ones/);
    assert.match(view, /Copy files/);
    const svc = read("services/hostLibraryService.js");
    assert.match(svc, /importCall\(\{ action: "import_scan" \}\)/);
    assert.match(svc, /importCall\(\{ action: "import_copy", folder_id: folderId \}\)/);
  });
});
