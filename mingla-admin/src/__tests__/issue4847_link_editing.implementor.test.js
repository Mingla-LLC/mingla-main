// Issue #4847 (Seth 13 Dec): edit or remove an existing hyperlink in every Admin rich text editor.
//   L-1  reading a link: text, address, new tab, and the blog's page / place / event targets
//   L-2  the email editors rewrite a link in place, https:// or mailto: only, text required
//   L-3  the blog rewrites a link in place for each target kind, keeping or dropping the new-tab flag
//   L-4  Remove link keeps the words; Cmd/Ctrl+K; links outside the editor are ignored
//   L-5  source pins: the popover in EmailBodyEditor and BlogEditor, "Edit hyperlink" / "Save link", input dispatched
//
// Run: node --test src/__tests__/issue4847_link_editing.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isLinkShortcut, linkDestinationWords, linkFrom, linkOpenHref, readLink, unwrapLink, writeBlogLink, writeEmailLink,
} from "../lib/linkEditing.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

/** A tiny element: attributes, text, children and a parent, enough for the helpers. */
function el(tag, attrs = {}, kids = []) {
  const node = {
    nodeType: 1, tagName: tag.toUpperCase(), attrs: { ...attrs }, childNodes: [], parentNode: null,
    getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; },
    setAttribute(n, v) { this.attrs[n] = String(v); },
    removeAttribute(n) { delete this.attrs[n]; },
    get firstChild() { return this.childNodes[0] || null; },
    get textContent() { return this.childNodes.map((c) => c.textContent).join(""); },
    set textContent(v) { this.childNodes = [text(v, this)]; },
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.childNodes = child.parentNode.childNodes.filter((c) => c !== child);
      child.parentNode = this;
      this.childNodes.splice(this.childNodes.indexOf(ref), 0, child);
    },
    removeChild(child) { this.childNodes = this.childNodes.filter((c) => c !== child); child.parentNode = null; },
    contains(other) { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false; },
  };
  for (const k of kids) { k.parentNode = node; node.childNodes.push(k); }
  return node;
}
function text(v, parent = null) { return { nodeType: 3, textContent: String(v), parentNode: parent }; }

describe("#4847 edit or remove a hyperlink", () => {
  it("L-1 reads a link and its blog target", () => {
    assert.deepEqual(readLink(el("a", { href: "https://usemingla.com/hosts", target: "_blank" }, [text("Hosts")])),
      { text: "Hosts", href: "https://usemingla.com/hosts", newTab: true, target: { kind: "url", href: "https://usemingla.com/hosts", newTab: true } });
    assert.deepEqual(readLink(el("a", { href: "/host/events" }, [text("Events")])).target, { kind: "page", path: "/host/events" });
    assert.deepEqual(readLink(el("a", { "data-mingla-target": "place:ChIJabc" }, [text("Lantern Room")])).target, { kind: "place", placeId: "ChIJabc" });
    assert.deepEqual(readLink(el("a", { "data-mingla-target": "offering:4847-e" }, [text("Night")])).target, { kind: "offering", eventId: "4847-e" });
    assert.equal(linkDestinationWords(readLink(el("a", { "data-mingla-target": "place:ChIJabc" }))), "A place · opens in Mingla", "no raw ids");
    assert.equal(linkDestinationWords(readLink(el("a", { href: "/host/events" }))), "usemingla.com/host/events");
    assert.equal(linkOpenHref(readLink(el("a", { href: "/host/events" }))), "https://usemingla.com/host/events");
    assert.equal(linkOpenHref(readLink(el("a", { href: "javascript:alert(1)" }))), null, "never opens an unsafe address");
  });

  it("L-2 the email editors rewrite in place: https:// or mailto: only, text required", () => {
    const a = el("a", { href: "https://old.example.test" }, [text("Old")]);
    assert.equal(writeEmailLink(a, { text: "Book a call", href: "https://usemingla.com/schedule" }), null);
    assert.equal(a.textContent, "Book a call");
    assert.equal(a.getAttribute("href"), "https://usemingla.com/schedule");
    assert.equal(a.getAttribute("target"), "_blank");
    assert.equal(writeEmailLink(a, { text: "Mail us", href: "mailto:info@usemingla.com" }), null);
    assert.equal(a.getAttribute("href"), "mailto:info@usemingla.com");
    assert.equal(writeEmailLink(a, { text: "Bad", href: "http://usemingla.com" }), "Use a valid https:// or mailto: link");
    assert.equal(writeEmailLink(a, { text: "Bad", href: "javascript:alert(1)" }), "Use a valid https:// or mailto: link");
    assert.equal(writeEmailLink(a, { text: "  ", href: "https://usemingla.com" }), "Add link text");
    assert.equal(a.textContent, "Mail us", "a refused edit changes nothing");
  });

  it("L-3 the blog rewrites each target kind, with the new-tab flag", () => {
    const a = el("a", { href: "https://old.example.test", target: "_blank", rel: "noopener noreferrer" }, [text("Old")]);
    assert.equal(writeBlogLink(a, { text: "Events", target: { kind: "page", path: "/host/events" } }), null);
    assert.deepEqual(a.attrs, { href: "/host/events" });
    assert.equal(writeBlogLink(a, { text: "Site", target: { kind: "url", href: "https://usemingla.com", newTab: false } }), null);
    assert.deepEqual(a.attrs, { href: "https://usemingla.com" });
    assert.equal(writeBlogLink(a, { text: "Site", target: { kind: "url", href: "https://usemingla.com", newTab: true } }), null);
    assert.deepEqual(a.attrs, { href: "https://usemingla.com", target: "_blank", rel: "noopener noreferrer" });
    assert.equal(writeBlogLink(a, { text: "Lantern Room", target: { kind: "place", placeId: "ChIJabc" } }), null);
    assert.deepEqual(a.attrs, { "data-mingla-target": "place:ChIJabc" });
    assert.equal(writeBlogLink(a, { text: "Night", target: { kind: "offering", eventId: "e1" } }), null);
    assert.deepEqual(a.attrs, { "data-mingla-target": "offering:e1" });
    assert.equal(a.textContent, "Night");
    assert.equal(writeBlogLink(a, { text: "x", target: { kind: "url", href: "http://x.test" } }), "Use a web address that starts with https://");
    assert.equal(writeBlogLink(a, { text: "", target: { kind: "page", path: "/" } }), "Add link text");
  });

  it("L-4 Remove link keeps the words; the shortcut; only links inside the editor", () => {
    const words = text("Lantern Room");
    const a = el("a", { href: "https://usemingla.com" }, [words]);
    const p = el("p", {}, [text("Visit "), a, text(" today")]);
    const root = el("div", {}, [p]);
    assert.equal(linkFrom(words, root), a);
    assert.equal(linkFrom(text("elsewhere"), root), null);
    assert.equal(linkFrom(words, el("div")), null, "not in this editor");
    unwrapLink(a);
    assert.equal(p.textContent, "Visit Lantern Room today");
    assert.ok(!p.childNodes.some((c) => c.tagName === "A"));
    assert.equal(isLinkShortcut({ metaKey: true, key: "k" }), true);
    assert.equal(isLinkShortcut({ ctrlKey: true, key: "K" }), true);
    assert.equal(isLinkShortcut({ metaKey: true, shiftKey: true, key: "k" }), false);
    assert.equal(isLinkShortcut({ key: "k" }), false);
  });

  it("L-5 every Admin rich text editor has the popover and the edit modal", () => {
    const pop = read("components/email/LinkPopover.jsx");
    assert.match(pop, /Remove link/);
    assert.match(pop, />Edit</);
    assert.match(pop, /target="_blank" rel="noopener noreferrer"/);
    assert.match(pop, /isLinkShortcut\(event\)/);
    assert.match(pop, /dispatchEvent\(new InputEvent\("input", \{ bubbles: true \}\)\)/);
    const email = read("components/email/EmailBodyEditor.jsx");
    assert.match(email, /<LinkPopover rootRef=\{blocksRef\} onEdit=\{editLink\} disabled=\{linkOpen\} \/>/);
    assert.match(email, /editingLink \? "Edit hyperlink" : "Add hyperlink"/);
    assert.match(email, /editingLink \? "Save link" : "Insert link"/);
    assert.match(email, /writeEmailLink\(editing, \{ text: linkText, href: linkUrl \}\)/);
    assert.match(email, /announceEdit\(editing\)/);
    const blog = read("components/blog/BlogEditor.jsx");
    assert.match(blog, /<LinkPopover rootRef=\{blocksRef\} onEdit=\{editBlogLink\}/);
    assert.match(blog, /title="Edit hyperlink"/);
    assert.match(blog, />Save link</);
    assert.match(blog, /writeBlogLink\(linkEdit\.anchor/);
    assert.match(blog, /announceEdit\(linkEdit\.anchor\)/);
    assert.match(read("components/blog/BlogLinkPicker.jsx"), /initial\?\.kind === "url" \? !!initial\.newTab : true/);
    // The campaign composer, automations and setup packs all use EmailBodyEditor, so they get it too.
    for (const f of ["components/email/EmailComposer.jsx", "components/forms/AutomationsTab.jsx", "components/setup/SetupPacksSection.jsx", "components/work/CardEmailSheet.jsx"]) {
      assert.match(read(f), /<EmailBodyEditor/, f);
    }
  });
});
