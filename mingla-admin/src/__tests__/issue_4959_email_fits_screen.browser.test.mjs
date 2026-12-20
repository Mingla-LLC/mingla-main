// Issue #4959 Admin texts (spec §5.1, SC-14, SC-15): a browser test of the Email screen.
//
//   SC-14  at 1440×900 and 1512×800 every tab (Write as Email, Text and Both; Emails; Templates; Unsubscribes)
//          shows with no page scrollbar: the workspace view does not scroll and the document is no taller than the
//          window; at 1280×720 the same holds and the Write editor pane is at least 260 px tall.
//   SC-15  at 1024, 1280 and 1440 wide no visible button cuts its label or wraps it to a second line.
//
// It needs a browser and a running Admin, so it is not in `npm test` (the admin CI runner has no browser, like
// issue4847_work_fits_screen.browser.test.mjs). Run it locally against the dev server and a local stack:
//   ADMIN_URL=http://127.0.0.1:54790/ SUPABASE_URL=http://127.0.0.1:54780 \
//   SUPABASE_ANON_KEY=... ADMIN_TEST_EMAIL=... ADMIN_TEST_PASSWORD=... \
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core/index.mjs \
//   node --test src/__tests__/issue_4959_email_fits_screen.browser.test.mjs
// Without those it skips and says why.
import { test } from "node:test";
import assert from "node:assert/strict";

const env = process.env;
const ready = env.ADMIN_URL && env.SUPABASE_URL && env.SUPABASE_ANON_KEY && env.ADMIN_TEST_EMAIL && env.ADMIN_TEST_PASSWORD && env.PLAYWRIGHT_CORE;

const TABS = ["#/email?view=write", "#/email?view=emails", "#/email?view=templates", "#/email?view=unsubscribes"];

/** Runs in the page: does anything scroll that should not, and how tall is the Write editor pane? */
function measure() {
  const view = document.querySelector("[data-workspace-view]");
  const pane = document.querySelector("[data-email-body-pane]");
  return {
    docScroll: document.scrollingElement.scrollHeight - window.innerHeight,
    viewScroll: view ? view.scrollHeight - view.clientHeight : 0,
    editor: pane ? Math.round(pane.getBoundingClientRect().height) : null,
  };
}

/** Runs in the page: visible buttons whose label is cut or wraps (taller inside than their box). */
function cutButtons() {
  const out = [];
  for (const el of document.querySelectorAll("button, [role='tab'], [role='radio']")) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || el.closest("[aria-hidden='true']")) continue;
    const label = (el.innerText || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (!label) continue;
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) out.push(`${label} (${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight})`);
  }
  return out;
}

test("the Email screen fits one viewport and keeps every button label on one line", { skip: ready ? false : "needs ADMIN_URL, SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_TEST_EMAIL, ADMIN_TEST_PASSWORD and PLAYWRIGHT_CORE (a local browser run)" }, async () => {
  const { chromium } = await import(env.PLAYWRIGHT_CORE);
  const r = await fetch(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: env.SUPABASE_ANON_KEY, "content-type": "application/json" },
    body: JSON.stringify({ email: env.ADMIN_TEST_EMAIL, password: env.ADMIN_TEST_PASSWORD }),
  });
  const session = await r.json();
  assert.ok(session.access_token, "the test user signs in");
  session.expires_at = Math.floor(Date.now() / 1000) + session.expires_in;
  const storageKey = `sb-${new URL(env.SUPABASE_URL).hostname.split(".")[0]}-auth-token`;
  const failures = [];
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [[1440, 900], [1512, 800], [1280, 720], [1024, 768]]) {
      const ctx = await browser.newContext({ viewport: { width, height } });
      await ctx.addInitScript(([key, s]) => {
        localStorage.setItem(key, JSON.stringify(s));
        localStorage.setItem("mingla_2fa_complete", "true");
      }, [storageKey, session]);
      const page = await ctx.newPage();
      for (const hash of TABS) {
        const channels = hash.endsWith("write") ? ["email", "text", "both"] : [null];
        await page.goto(env.ADMIN_URL + hash);
        await page.waitForTimeout(2500);
        if (!(await page.locator("[data-admin-shell] main h1").count())) { failures.push(`${width}x${height} ${hash}: the page did not draw`); continue; }
        for (const channel of channels) {
          if (channel) {
            await page.locator(`[data-channel="${channel}"]`).click();
            await page.waitForTimeout(400);
          }
          const where = `${width}x${height} ${hash}${channel ? ` (${channel})` : ""}`;
          if (width >= 1280) {
            const m = await page.evaluate(measure);
            if (m.docScroll > 0 || m.viewScroll > 0) failures.push(`${where}: the page scrolls (${m.docScroll}/${m.viewScroll}px)`);
            if (m.editor !== null && m.editor < (height <= 720 ? 260 : 420) && height > 720) failures.push(`${where}: the editor is ${m.editor}px`);
            if (m.editor !== null && height <= 720 && m.editor < 260) failures.push(`${where}: the editor is ${m.editor}px`);
          }
          if ([1024, 1280, 1440].includes(width)) for (const cut of await page.evaluate(cutButtons)) failures.push(`${where}: ${cut}`);
        }
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(failures, [], `the Email screen:\n${failures.join("\n")}`);
});
