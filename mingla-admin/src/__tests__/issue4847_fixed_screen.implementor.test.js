// Issue #4847 S0.9 — Admin is one fixed screen.
//
// MINGLA-INVARIANT: I-ADMIN-ONE-SCREEN | issue #4847 | While the Admin shell is on the page the window
// is exactly one screen tall and never scrolls: html, body and #root are locked to 100% with
// overflow hidden, and the two scroll boxes (the page area <main> and the menu <nav>) are
// positioned, so a screen-reader-only label (position: absolute) cannot escape them and stretch
// the window (proven on Messages, 9 Dec 2026: 2,544px window on an 865px screen).
//
//   F-1  <main> and the page's scroll box inside it ([data-workspace-view], #4847 P4) are positioned (relative)
//   F-2  the menu <nav> is its scroll box and is positioned (relative)
//   F-3  the shell root is one screen tall, clips, and carries data-admin-shell
//   F-4  globals.css locks html, body and #root while the shell is on the page,
//        and only then (sign-in screens outside the shell still scroll)
//   F-5  adversarial: removing `relative` from either scroll box, or the lock,
//        is caught by the same checks (run against mutated copies)
//
// Run: node --test src/__tests__/issue4847_fixed_screen.implementor.test.js (from mingla-admin).
// Hermetic: reads source text only.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const SHELL = stripComments(read("components/layout/AppShell.jsx"));
const SIDEBAR = stripComments(read("components/layout/Sidebar.jsx"));
const CSS = stripComments(read("globals.css"));

function classesOf(src, tag) {
  const m = src.match(new RegExp(`<${tag}\\b[^>]*\\bclassName="([^"]+)"`));
  return m ? m[1].split(/\s+/) : null;
}

// #4847 P4 (S14.1): <main> holds the workspace row; the page's own scroll box
// is the view inside it ([data-workspace-view]). Both are positioned.
function mainIsPositionedScroller(shellSrc) {
  const c = classesOf(shellSrc, "main");
  const v = shellSrc.match(/<div data-workspace-view="" className="([^"]+)"/);
  const vc = v ? v[1].split(/\s+/) : [];
  return Boolean(c && c.includes("relative") && c.includes("flex-1") && c.includes("overflow-hidden")
    && vc.includes("relative") && vc.includes("overflow-y-auto"));
}

function navIsPositionedScroller(sidebarSrc) {
  const m = sidebarSrc.match(/<nav\b[^>]*\bclassName="([^"]+)"[^>]*aria-label="Main"/);
  if (!m) return false;
  const c = m[1].split(/\s+/);
  return c.includes("relative") && c.includes("overflow-y-auto");
}

function rootIsOneScreen(shellSrc) {
  const m = shellSrc.match(/return \(\s*<div className="([^"]+)"([^>]*)>/);
  if (!m) return false;
  const c = m[1].split(/\s+/);
  return c.includes("h-screen") && c.includes("overflow-hidden") && /\bdata-admin-shell=/.test(m[2]);
}

function cssLocksWindow(css) {
  const rule = css.match(/([^{}]*html:has\(\[data-admin-shell\]\)[^{}]*)\{([^}]*)\}/);
  if (!rule) return false;
  const selectors = rule[1].split(",").map((s) => s.trim());
  const body = rule[2];
  const has = (sel) => selectors.includes(sel);
  return (
    has("html:has([data-admin-shell])") &&
    has("html:has([data-admin-shell]) body") &&
    has("html:has([data-admin-shell]) #root") &&
    /height:\s*100%/.test(body) &&
    /overflow:\s*hidden/.test(body)
  );
}

describe("#4847 S0.9 one fixed screen", () => {
  it("F-1 the page area is a positioned scroll box", () => {
    assert.equal(mainIsPositionedScroller(SHELL), true, `main classes: ${classesOf(SHELL, "main")}`);
  });

  it("F-2 the menu is a positioned scroll box", () => {
    assert.equal(navIsPositionedScroller(SIDEBAR), true);
  });

  it("F-3 the shell root is one screen tall, clips, and marks itself", () => {
    assert.equal(rootIsOneScreen(SHELL), true);
  });

  it("F-4 the window lock applies only while the shell is on the page", () => {
    assert.equal(cssLocksWindow(CSS), true);
    // Not a bare html/body lock: sign-in and connect screens live outside the shell.
    assert.doesNotMatch(CSS, /(^|[\s,}])html\s*,\s*body\s*\{[^}]*overflow:\s*hidden/m);
  });

  it("F-5 adversarial: each mutation is caught", () => {
    assert.equal(mainIsPositionedScroller(SHELL.replace('<main className="relative ', '<main className="')), false,
      "deleting relative from main must fail");
    assert.equal(mainIsPositionedScroller(SHELL.replace('<div data-workspace-view="" className="relative ', '<div data-workspace-view="" className="')), false,
      "deleting relative from the view's scroll box must fail");
    assert.equal(navIsPositionedScroller(SIDEBAR.replace('<nav className="relative ', '<nav className="')), false,
      "deleting relative from the menu must fail");
    assert.equal(rootIsOneScreen(SHELL.replace(' data-admin-shell=""', "")), false, "dropping the shell marker must fail");
    assert.equal(cssLocksWindow(CSS.replace(/(html:has\(\[data-admin-shell\]\) #root\s*\{[^}]*?)overflow:\s*hidden;/, "$1")), false, "dropping the overflow lock must fail");
  });
});
