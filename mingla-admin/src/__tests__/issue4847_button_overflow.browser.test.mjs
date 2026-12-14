// Issue #4847 (Part A, Seth's one-line button rule): a browser test that fails
// when any button on the Work pages cuts its own label: the button, or a text
// element inside it, is wider inside than its box (scrollWidth > clientWidth).
//
// INVARIANT admin-buttons-show-whole-label: on Work (Next up, Pipeline with and
// without a host panel, Calls, Tasks board and Standup), Work settings, Grading
// and Automations, at 1440px and 390px, light and dark, every visible button,
// tab and link styled as a button shows its whole label on one line.
//
// It needs a browser and a running Admin, so it is not in `npm test` (the
// admin CI runner has no browser, like the S0.9 headless check). Run it locally
// against the dev server and a local stack:
//   ADMIN_URL=http://127.0.0.1:54790/ SUPABASE_URL=http://127.0.0.1:54780 \
//   SUPABASE_ANON_KEY=... ADMIN_TEST_EMAIL=... ADMIN_TEST_PASSWORD=... \
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core/index.mjs \
//   [WORK_HOST_ID=<a host card id>] node --test src/__tests__/issue4847_button_overflow.browser.test.mjs
// Without those it skips and says why.
import { test } from "node:test";
import assert from "node:assert/strict";

const env = process.env;
const ready = env.ADMIN_URL && env.SUPABASE_URL && env.SUPABASE_ANON_KEY && env.ADMIN_TEST_EMAIL && env.ADMIN_TEST_PASSWORD && env.PLAYWRIGHT_CORE;

const PAGES = [
  "#/work-board?view=next_up",
  "#/work-board?view=pipeline&tab=hosts",
  "#/work-board?view=pipeline&tab=creators",
  "#/work-board?view=calls",
  "#/work-board?view=tasks",
  "#/work-board?view=tasks&sub=standup",
  "#/work-settings",
  "#/work-settings?tab=rotation",
  "#/grading",
  "#/automations",
];

/** Runs in the page: every visible control whose label is cut. */
function cutLabels() {
  const out = [];
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
  const controls = document.querySelectorAll('button, [role="tab"], a[class*="rounded"], summary');
  for (const el of controls) {
    if (!visible(el) || el.closest("[aria-hidden='true']")) continue;
    const label = (el.innerText || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (!label) continue;
    // The control itself, then any text box inside it (a truncated <span>).
    const boxes = [el, ...el.querySelectorAll("span, b, strong")];
    for (const box of boxes) {
      if (!visible(box)) continue;
      const cs = getComputedStyle(box);
      if (cs.overflowX === "visible" && cs.textOverflow !== "ellipsis" && box !== el) continue;
      if (box.scrollWidth > box.clientWidth + 1 && box.clientWidth > 0) {
        out.push(`${label} (${box.scrollWidth}>${box.clientWidth})`);
        break;
      }
    }
  }
  return out;
}

test("Work buttons never cut their label (1440 and 390, light and dark)", { skip: ready ? false : "needs ADMIN_URL, SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_TEST_EMAIL, ADMIN_TEST_PASSWORD and PLAYWRIGHT_CORE (a local browser run)" }, async () => {
  const { chromium } = await import(env.PLAYWRIGHT_CORE);
  const r = await fetch(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: env.SUPABASE_ANON_KEY, "content-type": "application/json" },
    body: JSON.stringify({ email: env.ADMIN_TEST_EMAIL, password: env.ADMIN_TEST_PASSWORD }),
  });
  const session = await r.json();
  assert.ok(session.access_token, "the test user signs in");
  session.expires_at = Math.floor(Date.now() / 1000) + session.expires_in;
  const storageKey = `sb-${new URL(env.SUPABASE_URL).hostname.split(".")[0]}-auth-token`;
  const pages = env.WORK_HOST_ID ? [...PAGES, `#/work-board?view=pipeline&tab=hosts&panels=host:${env.WORK_HOST_ID}`] : PAGES;
  const failures = [];
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [[1440, 865], [390, 844]]) {
      for (const theme of ["light", "dark"]) {
        const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme, isMobile: width < 600, hasTouch: width < 600 });
        await ctx.addInitScript(([key, s, th]) => {
          localStorage.setItem(key, JSON.stringify(s));
          localStorage.setItem("mingla_2fa_complete", "true");
          localStorage.setItem("mingla-admin-theme", th);
          localStorage.setItem("mingla-admin-theme-explicit", "true");
        }, [storageKey, session, theme]);
        const page = await ctx.newPage();
        for (const hash of pages) {
          await page.goto(env.ADMIN_URL + hash);
          await page.waitForTimeout(2500);
          // A page that did not draw (a build error, a sign-in screen) is a failure, never a pass.
          if (!(await page.locator("[data-admin-shell] main h1").count())) { failures.push(`${width} ${theme} ${hash}: the page did not draw`); continue; }
          for (const cut of await page.evaluate(cutLabels)) failures.push(`${width} ${theme} ${hash}: ${cut}`);
        }
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(failures, [], `buttons with a cut label:\n${failures.join("\n")}`);
});
