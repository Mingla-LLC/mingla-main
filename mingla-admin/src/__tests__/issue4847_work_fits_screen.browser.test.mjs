// Issue #4847 P9 (S0.9, Seth's walkthrough 11 Dec 2026): a browser test that
// fails when Work or Messages scrolls as a page. Each is one fixed screen:
// the document and the page's own scroll box ([data-workspace-view]) are
// exactly as tall as the screen, and nothing runs sideways; the board, the
// columns, the lists and the panels scroll inside their own boxes.
//
// INVARIANT admin-work-one-screen: at 1440x900 and 390x844 (light and dark),
// on Work (Next up, Pipeline with and without a host panel, Calls, Tasks) and
// Messages, document.scrollingElement.scrollHeight equals the window height,
// [data-workspace-view] does not scroll, and the page is not wider than the
// window.
//
// It needs a browser and a running Admin, so it is not in `npm test` (like
// issue4847_button_overflow.browser.test.mjs). Run it locally:
//   ADMIN_URL=http://127.0.0.1:54790/ SUPABASE_URL=http://127.0.0.1:54780 \
//   SUPABASE_ANON_KEY=... ADMIN_TEST_EMAIL=... ADMIN_TEST_PASSWORD=... \
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core/index.mjs \
//   [WORK_HOST_ID=<a host card id>] node --test src/__tests__/issue4847_work_fits_screen.browser.test.mjs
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
  "#/messages",
  "#/messages?tab=whatsapp",
];

/** Runs in the page: how the window and the page's scroll box measure. */
function measure() {
  const view = document.querySelector("[data-workspace-view]");
  return {
    shell: !!document.querySelector("[data-admin-shell]"),
    fit: !!document.querySelector("[data-fit-view]"),
    doc: document.scrollingElement.scrollHeight,
    win: window.innerHeight,
    viewScrolls: view ? view.scrollHeight > view.clientHeight + 1 : null,
    sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
}

test("Work and Messages never scroll as a page (1440x900 and 390x844, light and dark)", { skip: ready ? false : "needs ADMIN_URL, SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_TEST_EMAIL, ADMIN_TEST_PASSWORD and PLAYWRIGHT_CORE (a local browser run)" }, async () => {
  const { chromium } = await import(env.PLAYWRIGHT_CORE);
  const r = await fetch(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: env.SUPABASE_ANON_KEY, "content-type": "application/json" },
    body: JSON.stringify({ email: env.ADMIN_TEST_EMAIL, password: env.ADMIN_TEST_PASSWORD }),
  });
  const session = await r.json();
  assert.ok(session.access_token, "the test user signs in");
  session.expires_at = Math.floor(Date.now() / 1000) + session.expires_in;
  const storageKey = `sb-${new URL(env.SUPABASE_URL).hostname.split(".")[0]}-auth-token`;
  const pages = env.WORK_HOST_ID ? [...PAGES, `#/work-board?view=pipeline&tab=hosts&panels=host:${env.WORK_HOST_ID}`, `#/work-board?view=next_up&panels=host:${env.WORK_HOST_ID}`] : PAGES;
  const failures = [];
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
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
          const m = await page.evaluate(measure);
          const at = `${width}x${height} ${theme} ${hash}`;
          // A page that did not draw (a build error, a sign-in screen) is a failure, never a pass.
          if (!m.shell || !m.fit) { failures.push(`${at}: the page did not draw as a fit view`); continue; }
          if (m.doc !== m.win) failures.push(`${at}: the window is ${m.doc}px tall on a ${m.win}px screen`);
          if (m.viewScrolls) failures.push(`${at}: the page scrolls down`);
          if (m.sideways) failures.push(`${at}: the page runs sideways`);
        }
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(failures, [], `pages that scroll:\n${failures.join("\n")}`);
});
