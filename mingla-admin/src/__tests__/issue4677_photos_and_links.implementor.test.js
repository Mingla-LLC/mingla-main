// MINGLA-INVARIANT: I-4677-LINKS-HTTP-HTTPS-ONLY | issue #4677 | typed text becomes a clickable link only for http and https addresses with no spaces, never javascript: or data:; the link opens in a new tab with rel noopener noreferrer
//
// Issue #4677 — photos and links on New request.
//   P-1  safe links: javascript:, data: and friends never become links
//   P-2  Message a host: staged photos are uploaded to the new conversation and
//        sent as one non-internal reply carrying their attachment ids
//   P-3  Internal only: staged photos become picture files on the new card
//   P-4  the form wiring (both kinds, paste, links, Support thread, notes)
//
// Run: node --test src/__tests__/issue4677_photos_and_links.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { linkEntryProblems, linkSegments, linksAppendix, safeHref } from "../lib/safeLinks.js";
import { attachCardPhotos, sendHostPhotos } from "../lib/requestAttachments.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, "..", rel), "utf8");

describe("P-1 safe links", () => {
  it("accepts only http and https", () => {
    assert.equal(safeHref("https://example.com/a?b=1"), "https://example.com/a?b=1");
    assert.equal(safeHref("http://example.com"), "http://example.com/");
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>1</script>", "file:///etc/passwd", "ftp://x.com", "//evil.com", "https://a b.com", "https://", "", null, undefined]) {
      assert.equal(safeHref(bad), "", String(bad));
    }
  });
  it("turns only real addresses in mixed text into links", () => {
    const parts = linkSegments("See https://example.com/x, then javascript:alert(1) and data:text/html,hi or http://a.org.");
    const links = parts.filter((p) => p.type === "link");
    assert.deepEqual(links.map((l) => l.href), ["https://example.com/x", "http://a.org/"]);
    assert.equal(parts.map((p) => p.text).join(""), "See https://example.com/x, then javascript:alert(1) and data:text/html,hi or http://a.org.");
    assert.ok(parts.every((p) => p.type === "text" || /^https?:/.test(p.href)));
  });
  it("does not link a scheme hidden inside another address", () => {
    const links = linkSegments("javascript://x/%0Aalert(1) and https://ok.com").filter((p) => p.type === "link");
    assert.deepEqual(links.map((l) => l.href), ["https://ok.com/"]);
  });
  it("validates an added link and writes it under a message", () => {
    assert.deepEqual(linkEntryProblems({ label: "Doc", url: "https://x.com/d" }, []), {});
    assert.ok(linkEntryProblems({ label: "", url: "javascript:alert(1)" }, []).url);
    assert.ok(linkEntryProblems({ label: "", url: "https://x.com/d" }, [{ url: "https://x.com/d" }]).url);
    assert.equal(linksAppendix([{ label: "Doc", url: "https://x.com/d" }, { label: "bad", url: "javascript:1" }], "plain"), "\n\nLinks\nDoc: https://x.com/d");
    assert.equal(linksAppendix([{ label: "Doc [1]", url: "https://x.com/d" }], "markdown"), "\n\nLinks\n[Doc  1](https://x.com/d)");
    assert.equal(linksAppendix([], "plain"), "");
  });
  it("renders with a new tab and rel noopener noreferrer, http(s) only", () => {
    const linked = read("components/ui/LinkedText.jsx");
    assert.match(linked, /target="_blank" rel="noopener noreferrer"/);
    assert.match(linked, /linkSegments/);
    const md = read("components/ops/MarkdownText.jsx");
    assert.match(md, /https\?:/);
    assert.doesNotMatch(md, /javascript:|data:/);
  });
});

const staged = [
  { blob: { size: 5 }, mime: "image/png", width: 10, height: 20, name: "a.png" },
  { blob: { size: 6 }, mime: "image/jpeg", width: 30, height: 40, name: "b.jpg" },
];

describe("P-2 Message a host photos", () => {
  it("uploads each photo to the new conversation and sends one reply with the ids", async () => {
    const uploads = [];
    const sends = [];
    const result = await sendHostPhotos({
      supportTicketId: "11111111-1111-4111-8111-111111111111", staged,
      deps: {
        uploadImage: async (a) => { uploads.push(a); return `att-${uploads.length}`; },
        sendMessage: async (b) => { sends.push(b); return { ok: true, data: {} }; },
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.attachmentIds, ["att-1", "att-2"]);
    assert.ok(uploads.every((u) => u.ticketId === "11111111-1111-4111-8111-111111111111" && u.isInternal === false));
    assert.equal(sends.length, 1);
    assert.deepEqual(sends[0].attachmentIds, ["att-1", "att-2"]);
    assert.equal(sends[0].isInternal, false);
    assert.equal(sends[0].actorMode, "staff");
  });
  it("sends nothing without photos, and says so when a step fails", async () => {
    let called = false;
    const deps = { uploadImage: async () => { called = true; return "x"; }, sendMessage: async () => { called = true; return { ok: true }; } };
    assert.deepEqual(await sendHostPhotos({ supportTicketId: "t", staged: [], deps }), { ok: true, attachmentIds: [] });
    assert.equal(called, false);
    const bad = await sendHostPhotos({ supportTicketId: "t", staged, deps: { uploadImage: async () => { throw new Error("boom"); }, sendMessage: async () => ({ ok: true }) } });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, "boom");
    const refused = await sendHostPhotos({ supportTicketId: "t", staged, deps: { uploadImage: async () => "a", sendMessage: async () => ({ ok: false, error: "closed" }) } });
    assert.deepEqual([refused.ok, refused.error], [false, "closed"]);
    assert.equal((await sendHostPhotos({ supportTicketId: null, staged, deps })).ok, false);
  });
});

describe("P-3 Internal only photos", () => {
  it("adds each photo to the card as a picture", async () => {
    const calls = [];
    const result = await attachCardPhotos({
      cardId: "card-1", staged, makeFile: (i) => ({ name: i.name }), keyFor: (i) => `k${i}`,
      deps: { uploadCardFile: async (card, file, meta) => { calls.push({ card, file, meta }); return { id: `f${calls.length}` }; } },
    });
    assert.deepEqual(result, { ok: true, fileIds: ["f1", "f2"] });
    assert.deepEqual(calls.map((c) => [c.card, c.meta.kind, c.meta.mime, c.meta.key]), [["card-1", "image", "image/png", "k0"], ["card-1", "image", "image/jpeg", "k1"]]);
  });
  it("keeps going to the card when a photo fails", async () => {
    const r = await attachCardPhotos({ cardId: "c", staged, makeFile: (i) => i, keyFor: () => "k", deps: { uploadCardFile: async () => { throw new Error("no"); } } });
    assert.equal(r.ok, false);
  });
});

describe("P-4 wiring", () => {
  const form = read("components/ops/RequestForm.jsx");
  it("both kinds take photos, paste and links", () => {
    assert.equal((form.match(/<RequestAttachments/g) || []).length, 2);
    assert.match(form, /deferred: true/);
    assert.match(form, /onPaste=\{uploads\.onPaste\}/);
    assert.match(form, /onPasteFiles=\{uploads\.onPaste\}/);
    assert.match(form, /sendHostPhotos\(\{ supportTicketId: answer\?\.support_ticket_id/);
    assert.match(form, /isInternal: false, deferred: true/);
    assert.match(form, /attachCardPhotos/);
    assert.match(form, /linksAppendix\(links, "plain"\)/);
    assert.match(form, /linksAppendix\(links, "markdown"\)/);
    assert.match(form, /uploads\.busy \|\| !uploads\.ready/);
  });
  it("the request is made once; a photo failure never remakes it", () => {
    assert.ok(form.indexOf("ops.createRequest") < form.indexOf("sendHostPhotos("));
    assert.match(form, /The request was made, but the photos weren’t sent/);
  });
  it("host replies and team notes show links; team notes already take photos", () => {
    assert.match(read("components/support/SupportThread.jsx"), /<LinkedText text=\{message\.content\}/);
    const composer = read("components/support/SupportComposer.jsx");
    assert.match(composer, /Internal note/);
    assert.match(composer, /uploads\.onPaste/);
    assert.match(composer, /attachmentIds: uploads\.attachmentIds/);
  });
  it("the uploader's deferred mode never uploads", () => {
    const hook = read("components/support/useSupportUploads.js");
    assert.ok(hook.indexOf("if (deferred)") < hook.indexOf("await uploadSupportImage"));
  });
});
