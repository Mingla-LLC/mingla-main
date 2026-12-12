// #4764 Phase 1 — the redesigned Host sign-in, swept on the REAL web export.
//
// Every size below, light and dark, walks every state of the screen (choices,
// email empty, an incomplete email after blur, a valid email, the code step,
// the wrong-code notice, and the cancelled note from a Google/Apple return).
// In each state the page must not scroll sideways, no button may sit outside
// the window horizontally, no button label may wrap or be cut off (Seth's rule:
// every button is one line), and the page must throw nothing.
//
// A second test walks browser Back/Forward through code → email → choices.
//
// Supabase is answered in-test by path on any origin (the send succeeds, every
// code is refused as Supabase refuses a wrong one); every other origin is
// aborted, so nothing leaves the machine.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page, type Route, type TestInfo } from "@playwright/test";

const SIGN_IN = "/auth";
const EMAIL = "test-4764@example.com";
const OTHER_EMAIL = "other-4764@example.com";
const PHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

const SIZES = [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 667, height: 375 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
] as const;
const SCHEMES = ["light", "dark"] as const;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS,HEAD",
  "Access-Control-Expose-Headers": "*",
};
const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, headers: { ...cors, "Content-Type": "application/json" }, body: JSON.stringify(body) });

type Scheme = (typeof SCHEMES)[number];
type Finding = { state: string; problem: string };

async function newContext(browser: Browser, baseURL: string, width: number, height: number, colorScheme: Scheme): Promise<BrowserContext> {
  // Phones (either way up) get a phone's browser: touch, a phone UA, 2x pixels.
  const phone = Math.min(width, height) < 500;
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme,
    baseURL,
    ...(phone ? { userAgent: PHONE_UA, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  const appOrigin = new URL(baseURL).origin;
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === appOrigin) return route.fallback();
    const p = url.pathname;
    if (!/^\/(rest|auth|functions|storage)\/v1\//.test(p)) return route.abort("blockedbyclient");
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (p === "/auth/v1/otp") return json(route, 200, {});
    if (p === "/auth/v1/verify") return json(route, 403, { code: "otp_expired", msg: "Token has expired or is invalid" });
    if (p.startsWith("/auth/v1/")) return json(route, 400, { error: "no_session_in_issue4764" });
    if (p.startsWith("/rest/v1/rpc/")) return json(route, 200, null);
    if (p.startsWith("/rest/v1/")) return json(route, 200, []);
    if (p.startsWith("/functions/v1/")) return json(route, 200, { ok: true });
    return json(route, 404, { error: "not_mocked" });
  });
  return context;
}

function watchErrors(page: Page, sink: string[]): void {
  page.on("pageerror", (error) => sink.push(`${error.name}: ${error.message}`));
}

/** Fonts in, the 300 ms fade done, two frames for the last layout pass. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => setTimeout(resolve, 350));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

/** The layout rules, measured in the page. Returns one line per problem. */
async function auditLayout(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const vw = window.innerWidth;
    const doc = document.documentElement;
    if (doc.scrollWidth > vw) problems.push(`page scrolls sideways: scrollWidth ${doc.scrollWidth} > innerWidth ${vw}`);
    const name = (el: Element): string =>
      el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? (el.textContent ?? "").trim().slice(0, 40);
    for (const button of Array.from(document.querySelectorAll('[role="button"], button'))) {
      const box = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      if (box.width === 0 || box.height === 0 || style.visibility === "hidden" || style.display === "none") continue;
      if (box.left < -0.5 || box.right > vw + 0.5) {
        problems.push(`button "${name(button)}" is outside the window: left ${box.left.toFixed(1)}, right ${box.right.toFixed(1)}, window ${vw}`);
      }
      // The label: every element inside the button that holds only text.
      for (const el of [button, ...Array.from(button.querySelectorAll("*"))]) {
        if (!(el instanceof HTMLElement)) continue;
        const nodes = Array.from(el.childNodes);
        if (nodes.length === 0 || !nodes.every((n) => n.nodeType === Node.TEXT_NODE)) continue;
        const text = (el.textContent ?? "").trim();
        if (text === "") continue;
        const ts = getComputedStyle(el);
        const fontSize = parseFloat(ts.fontSize) || 16;
        const lineHeight = ts.lineHeight === "normal" ? fontSize * 1.2 : parseFloat(ts.lineHeight) || fontSize * 1.2;
        const height = el.getBoundingClientRect().height;
        if (height > lineHeight * 1.5) {
          problems.push(`button "${name(button)}" label "${text}" wraps: height ${height.toFixed(1)} > 1.5 x line-height ${lineHeight.toFixed(1)}`);
        }
        if (el.scrollWidth > el.clientWidth + 1) {
          problems.push(`button "${name(button)}" label "${text}" is cut off: scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}`);
        }
      }
    }
    return problems;
  });
}

/** Light pages sit on a light surface, dark on a dark one (the theme really applied). */
async function surfaceIsLight(page: Page): Promise<boolean> {
  return page.getByTestId("welcome-choice-email").evaluate((button) => {
    let el: Element | null = button.parentElement;
    while (el) {
      const match = getComputedStyle(el).backgroundColor.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
      if (match && (match[4] === undefined || Number(match[4]) > 0.5)) {
        const [r, g, b] = [match[1], match[2], match[3]].map(Number);
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.5;
      }
      el = el.parentElement;
    }
    return false;
  });
}

const shotDir = (info: TestInfo): string => {
  const dir = process.env.ISSUE_4764_SHOT_DIR ? path.resolve(process.env.ISSUE_4764_SHOT_DIR) : info.outputPath("shots");
  mkdirSync(dir, { recursive: true });
  return dir;
};

async function check(page: Page, info: TestInfo, findings: Finding[], label: string, state: string): Promise<void> {
  await settle(page);
  const problems = await auditLayout(page);
  const file = path.join(shotDir(info), `${label}-${state}.png`);
  if (problems.length > 0 || process.env.ISSUE_4764_SHOT_ALL === "1") {
    await page.screenshot({ path: file });
    if (problems.length > 0) await info.attach(`${label}-${state}`, { path: file, contentType: "image/png" });
  }
  for (const problem of problems) findings.push({ state, problem: `${problem} [screenshot ${file}]` });
}

test.describe("#4764 Host sign-in at every size, light and dark", () => {
  for (const size of SIZES) {
    for (const scheme of SCHEMES) {
      const label = `${size.width}x${size.height}-${scheme}`;
      test(`${label}: every state stays inside the window, buttons one line`, async ({ browser, baseURL }, info) => {
        const context = await newContext(browser, baseURL!, size.width, size.height, scheme);
        const errors: string[] = [];
        const findings: Finding[] = [];
        try {
          const page = await context.newPage();
          watchErrors(page, errors);
          // A clock the test can move: the expired-code state needs a code over 10 minutes old.
          await page.clock.install();
          await page.goto(SIGN_IN);

          // Choices.
          await expect(page.getByTestId("welcome-choice-email")).toBeVisible({ timeout: 30_000 });
          await expect(page.getByTestId("welcome-choice-apple")).toBeVisible();
          await expect(page.getByTestId("welcome-choice-google")).toBeVisible();
          await expect(page.getByTestId("welcome-logo").first()).toBeVisible();
          expect(await surfaceIsLight(page), `the ${scheme} theme applied`).toBe(scheme === "light");
          await check(page, info, findings, label, "1-choices");

          // Email, empty.
          await page.getByTestId("welcome-choice-email").click();
          const field = page.getByTestId("welcome-email-field");
          const send = page.getByTestId("welcome-send-code");
          await expect(field).toBeVisible();
          await expect(send).toBeVisible();
          await check(page, info, findings, label, "2-email-empty");

          // "seth@" after blur: the hint shows and Send code stays off.
          await field.fill("seth@");
          await field.blur();
          await expect(page.getByText("Check the email address.")).toBeVisible();
          await expect(send).toBeDisabled();
          await check(page, info, findings, label, "3-email-incomplete");

          // A valid address.
          await field.fill(EMAIL);
          await expect(send).toBeEnabled();
          await check(page, info, findings, label, "4-email-valid");

          // The code step.
          await send.click();
          const codeField = page.getByTestId("welcome-code-field");
          await expect(codeField).toBeVisible();
          await expect(page.getByText(EMAIL)).toBeVisible();
          await expect(page.getByTestId("welcome-resend")).toBeVisible();
          await expect(page.getByTestId("welcome-change-email")).toBeVisible();
          await check(page, info, findings, label, "5-code");

          // A wrong code: Supabase refuses it, the notice says so.
          await codeField.fill("123456");
          await expect(page.getByTestId("welcome-auth-error")).toContainText("That code didn't work");
          await expect(codeField).toBeVisible();
          await check(page, info, findings, label, "6-code-wrong");

          // #4764 follow-up: the same refusal for a code over 10 minutes old is
          // "Code expired" with a real Send a new code button, inside the window.
          await page.clock.fastForward("10:00");
          await codeField.fill("123456");
          const expired = page.getByTestId("welcome-auth-error");
          await expect(expired).toContainText("Code expired");
          await expect(expired).toContainText("This code is more than 10 minutes old.");
          const sendNew = page.getByTestId("welcome-notice-action");
          await expect(sendNew).toBeVisible();
          await expect(sendNew).toHaveAttribute("role", "button");
          await check(page, info, findings, label, "6b-code-expired");
          const sends = context.waitForEvent("request", (request) => new URL(request.url()).pathname === "/auth/v1/otp");
          await sendNew.click();
          await sends;
          await expect(page.getByTestId("welcome-auth-error")).toHaveCount(0);
          await expect(codeField).toBeVisible();

          // A Google/Apple return that was cancelled: the neutral note on the choices.
          const returned = await context.newPage();
          watchErrors(returned, errors);
          await returned.addInitScript(() => window.sessionStorage.setItem("mingla.biz.auth.return", "cancelled"));
          await returned.goto(SIGN_IN);
          await expect(returned.getByTestId("welcome-auth-error")).toContainText("Sign-in cancelled");
          await expect(returned.getByTestId("welcome-choice-email")).toBeVisible();
          await check(returned, info, findings, label, "7-cancelled");
        } finally {
          await context.close();
        }
        expect(errors, "page errors").toEqual([]);
        expect(findings, "layout problems").toEqual([]);
      });
    }
  }
});

test("#4764 browser Back/Forward walks code -> email -> choices and keeps the email", async ({ browser, baseURL }) => {
  const context = await newContext(browser, baseURL!, 390, 844, "light");
  const errors: string[] = [];
  try {
    const page = await context.newPage();
    watchErrors(page, errors);
    await page.goto(SIGN_IN);
    const choice = page.getByTestId("welcome-choice-email");
    const field = page.getByTestId("welcome-email-field");
    const codeField = page.getByTestId("welcome-code-field");
    const onChoices = async () => {
      await expect(choice).toBeVisible();
      await expect(field).toHaveCount(0);
      await expect(codeField).toHaveCount(0);
    };
    const onEmail = async (value: string) => {
      await expect(field).toBeVisible();
      await expect(field).toHaveValue(value);
      await expect(codeField).toHaveCount(0);
    };
    const onCode = async (value: string) => {
      await expect(codeField).toBeVisible();
      await expect(page.getByText(value)).toBeVisible();
      await expect(field).toHaveCount(0);
    };

    await expect(choice).toBeVisible({ timeout: 30_000 });
    await choice.click();
    await field.fill(EMAIL);
    await page.getByTestId("welcome-send-code").click();
    await onCode(EMAIL);

    await page.goBack();
    await onEmail(EMAIL);
    await page.goBack();
    await onChoices();
    await page.goForward();
    await onEmail(EMAIL);
    await page.goForward();
    await onCode(EMAIL);

    // The code went to EMAIL: after the address changes, Forward stays on the email step.
    await page.goBack();
    await onEmail(EMAIL);
    await field.fill(OTHER_EMAIL);
    await page.goForward();
    await onEmail(OTHER_EMAIL);
    // And the page is still on sign-in (Forward did not leave it).
    expect(new URL(page.url()).pathname).toBe(SIGN_IN);
  } finally {
    await context.close();
  }
  expect(errors, "page errors").toEqual([]);
});

/** An unsigned, test-only access token: supabase-js only reads its claims. */
function testAccessToken(userId: string, email: string): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: userId, email, aud: "authenticated", role: "authenticated", exp })}.issue4764`;
}

test("#4764 a correct code signs in, lands on next, and Back leaves sign-in (no step entries left behind)", async ({ browser, baseURL }) => {
  const context = await newContext(browser, baseURL!, 390, 844, "light");
  const errors: string[] = [];
  const userId = "00000000-0000-4000-8000-000000004764";
  const user = {
    id: userId,
    aud: "authenticated",
    role: "authenticated",
    email: EMAIL,
    email_confirmed_at: "2026-01-01T00:00:00Z",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    identities: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  // Registered after newContext's catch-all, so these answer first.
  await context.route("**/auth/v1/verify**", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: cors })
      : json(route, 200, {
          access_token: testAccessToken(userId, EMAIL),
          token_type: "bearer",
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_token: "issue4764-refresh",
          user,
        }),
  );
  await context.route("**/auth/v1/user**", (route) =>
    route.request().method() === "OPTIONS" ? route.fulfill({ status: 204, headers: cors }) : json(route, 200, user),
  );
  try {
    const page = await context.newPage();
    watchErrors(page, errors);
    // For every history write that moves the address to /ari, note which
    // sign-in step the entry being written was ("none" = not a step entry).
    // The signed-in redirect must never land on a step entry.
    await page.addInitScript(() => {
      const w = window as unknown as { __ariWrites: string[] };
      w.__ariWrites = [];
      for (const name of ["pushState", "replaceState"] as const) {
        const original = history[name].bind(history);
        history[name] = (state: unknown, unused: string, url?: string | URL | null) => {
          if (url != null && new URL(String(url), location.href).pathname === "/ari") {
            const current = history.state as { minglaWelcomeStep?: string } | null;
            w.__ariWrites.push(`${name}:${current?.minglaWelcomeStep ?? "none"}`);
          }
          return original(state, unused, url);
        };
      }
    });
    // A page before sign-in, so Back has somewhere to go.
    await page.goto("data:text/html,<title>before-sign-in</title>");
    await page.goto(`${SIGN_IN}?next=${encodeURIComponent("/ari")}`);
    const choice = page.getByTestId("welcome-choice-email");
    await expect(choice).toBeVisible({ timeout: 30_000 });
    await choice.click();
    await page.getByTestId("welcome-email-field").fill(EMAIL);
    await page.getByTestId("welcome-send-code").click();
    await expect(page.getByTestId("welcome-code-field")).toBeVisible();
    await page.getByTestId("welcome-code-field").fill("123456");

    // Lands on next, not on home and not back on sign-in.
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).toBe("/ari");
    await page.waitForTimeout(1_500);
    const writes = await page.evaluate(() => (window as unknown as { __ariWrites: string[] }).__ariWrites);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.filter((write) => !write.endsWith(":none")), "redirect written onto a sign-in step entry").toEqual([]);
    // The signed-in page replaced the first sign-in entry: one Back leaves.
    await page.goBack();
    await expect.poll(() => page.url(), { timeout: 10_000 }).toMatch(/^data:/);
  } finally {
    await context.close();
  }
  expect(errors, "page errors").toEqual([]);
});
