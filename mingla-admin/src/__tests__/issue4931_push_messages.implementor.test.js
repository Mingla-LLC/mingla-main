// MINGLA-INVARIANT: I-4931-ADMIN-NO-STALE-ERROR | issue #4931 | On Admin's Push page an error never outlives its cause: the next message, an edit, or leaving takes it down.
// Issue #4931 — two faults the independent test found on the Push page: errors
// that stayed up after their cause was gone, and alerts that are off too faint
// to read in light mode.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pushMessages } from "../lib/pushMessages.js";
import { CommunicationsError, communicationsErrorMessage } from "../lib/communicationsErrors.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

/** A stand-in for Admin's message box. */
function box() {
  let id = 0;
  const up = [];
  const m = pushMessages((t) => { up.push({ id: ++id, ...t }); return id; }, (gone) => { up.splice(up.findIndex((t) => t.id === gone), 1); });
  return { m, up, titles: () => up.map((t) => t.title) };
}

describe("an error never outlives its cause", () => {
  it("goes when the action works, when something is typed, and when another error replaces it", () => {
    const { m, titles } = box();
    m.fail("Add a title and a message first");
    m.fail("The server didn't answer.");
    assert.deepEqual(titles(), ["The server didn't answer."]);
    m.say({ title: "Draft saved" });
    assert.deepEqual(titles(), ["Draft saved"]);
    m.fail("Pick a date and time");
    m.clear();
    assert.deepEqual(titles(), ["Draft saved"], "a success stays for its own time");
  });
  it("goes on leaving; an answer after that is said, then goes by itself", () => {
    const { m, up, titles } = box();
    m.fail("First");
    m.leave();
    assert.deepEqual(titles(), []);
    m.fail("Too late");
    assert.equal(up[0].duration, 8000);
    m.arrive();
    m.fail("Back");
    assert.equal(up.at(-1).duration, undefined, "on the page it stays until its cause is gone");
  });
  it("nothing on the page raises an error any other way, and every drawer clears on typing and closing", () => {
    const page = read("pages/communications/PushPage.jsx");
    assert.equal(/variant: "error"/.test(page), false);
    assert.match(page, /useEffect\(\(\) => messages\.clear, \[messages, tab\]\)/);
    assert.match(page, /const run = async \(key, work\) => \{ messages\.clear\(\);/);
    for (const f of ["PushDrawer", "AlertDrawer", "AlertBuilder"]) {
      const src = read(`components/push/${f}.jsx`);
      assert.equal(/addToast/.test(src), false, f);
      assert.match(src, /useClearOnClose\(messages\);/, f);
      assert.match(src, /const set = \(patch\) => \{[^\n]*messages\.clear\(\);/, f);
      assert.match(page, new RegExp(`<${f}\\s+messages=\\{messages\\}`), f);
    }
    assert.match(read("components/push/usePushMessages.js"), /messages\.arrive\(\); return messages\.leave;/);
  });
});

describe("an alert that is off can still be read", () => {
  const css = read("globals.css");
  const light = css.slice(css.indexOf(":root"), css.indexOf("@media (prefers-color-scheme: dark)"));
  const dark = css.slice(css.indexOf("@media (prefers-color-scheme: dark)"));
  const token = (block, name) => new RegExp(`--a-${name}:\\s*(#[0-9a-f]{6})`).exec(block)[1];
  const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  it("nothing with words in it is faded, and off is said in words", () => {
    const tab = read("components/push/AutomaticTab.jsx");
    assert.equal(/opacity-/.test(tab), false);
    assert.match(tab, /quiet \? `Off · \$\{sub\}` : sub/);
    assert.equal(/opacity-/.test(read("components/push/PushPreview.jsx")), false);
  });
  it("the search box's hint uses the quiet ink, not the browser's half-strength one", () => {
    assert.match(read("pages/communications/PushPage.jsx"), /inputClassName="[^"]*placeholder:text-\[var\(--a-muted\)\]/);
  });
  it("the quiet ink passes AA on every background a row can have, and the off switch passes 3 to 1", () => {
    for (const block of [light, dark]) for (const under of ["bg", "panel", "soft"]) {
      assert.ok(contrast(token(block, "muted"), token(block, under)) >= 4.5, `muted on ${under}`);
      assert.ok(contrast(token(block, "dim"), token(block, under)) >= 3, `switch on ${under}`);
    }
    assert.match(read("components/push/parts.jsx"), /checked \? "bg-\[var\(--a-text\)\]" : "bg-\[var\(--a-dim\)\]"/);
  });
});

describe("a push that is over says why it can't be changed", () => {
  it("cancelled and stopped each have their own plain words", () => {
    for (const [code, words] of [["push_cancelled", "This push was cancelled, so it can't be changed."], ["push_stopped", "This push was stopped, so it can't be changed."]]) {
      const error = new CommunicationsError({ code: "PT409", message: code });
      assert.equal(error.code, code);
      assert.equal(communicationsErrorMessage(error), `${words} (${code})`);
    }
  });
  it("editing, sending, cancelling, stopping and trying again all say the server's reason", () => {
    const service = read("services/communicationsService.js");
    for (const rpc of ["admin_push_save_v1", "issue_4383_push_send_now", "issue_4383_push_cancel", "admin_push_stop_v1", "issue_3720_admin_retry_announcement"]) assert.match(service, new RegExp(`unwrap\\(await supabase\\.rpc\\("${rpc}"`), rpc);
    assert.match(service, /if \(error\) throw new CommunicationsError\(error\)/);
    const page = read("pages/communications/PushPage.jsx");
    assert.match(page, /const failed = \(error\) => messages\.fail\(communicationsErrorMessage\(error\)\)/);
    for (const action of ["const cancel = (push) => run(", "run: () => run(push.id, async () => { const done = await stopPush(", "const retryMissed = (push) => run("]) assert.ok(page.includes(action), action);
    assert.match(read("components/push/PushDrawer.jsx"), /messages\.fail\(communicationsErrorMessage\(error\)\)/);
  });
});
