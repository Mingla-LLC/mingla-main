/* eslint-disable @typescript-eslint/no-require-imports, import/first */
// #4847 S10 / SC-51 — the host's "What we need" page at host.usemingla.com/setup/{token}.
//   - /setup/ is an anon route (no sign-in) and not an ad-pixel route;
//   - no useAuth on the page; the native sibling renders not-found;
//   - 410 from host-setup-upload shows exactly "This link has expired" and nothing else;
//   - a live link shows the brand, five items and the progress, and the bank-details line.
import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement, opts?: { createNodeMock?: () => unknown }) => { root: { findAll: (p: (n: { type: unknown; props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] }; toJSON: () => unknown; unmount: () => void };
  act: (callback: () => void | Promise<void>) => Promise<void>;
};

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ token: "AbCdEfGhIjKlMnOpQrStUvWxYz012345" }) }));
// The page is web only: render it through react-native-web, as the web bundle does.
jest.mock("react-native", () => require("react-native-web"));


import { isAdPixelRoute, isPublicBuyerRoute } from "../../src/utils/coldLoadAuthGates";

const page = (): React.ComponentType => require("../setup/[token].web").default;
const texts = (tree: unknown): string => JSON.stringify(tree);

describe("#4847 S10 host setup page", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  test("the route is public (no sign-in) and never a buyer pixel page", () => {
    expect(isPublicBuyerRoute("/setup/AbCdEfGhIjKlMnOpQrStUvWxYz012345")).toBe(true);
    expect(isAdPixelRoute("/setup/AbCdEfGhIjKlMnOpQrStUvWxYz012345")).toBe(false);
    expect(isPublicBuyerRoute("/setupx/abc")).toBe(false);
  });

  test("no useAuth on the page; the native route renders not-found", () => {
    const web = readFileSync(resolve(__dirname, "../setup/[token].web.tsx"), "utf8");
    expect(web).not.toMatch(/useAuth\(|from "[^"]*AuthContext"/);
    expect(web).toMatch(/We never ask for them here\./);
    const native = readFileSync(resolve(__dirname, "../setup/[token].tsx"), "utf8");
    expect(native).toMatch(/return <NotFoundScreen \/>/);
  });

  test("an expired link shows \"This link has expired\" and nothing else", async () => {
    globalThis.fetch = jest.fn(async () => ({ status: 410, ok: false, json: async () => ({ ok: false, code: "expired", message: "This link has expired" }) })) as unknown as typeof fetch;
    const Page = page();
    let r: ReturnType<typeof TestRenderer.create> | null = null;
    await TestRenderer.act(async () => { r = TestRenderer.create(<Page />); });
    await TestRenderer.act(async () => { await Promise.resolve(); });
    const out = texts(r!.toJSON());
    expect(out).toContain("This link has expired");
    expect(out).not.toContain("five things");
    expect(out).not.toContain("Logo");
    r!.unmount();
  });

  test("a live link shows the brand, the five items and the progress", async () => {
    const view = { brand: "Lantern Room", done: 2, total: 5, items: [
      { key: "logo", label: "Logo", hint: "PNG or JPG, square works best", kind: "file", accept: "image", done: true, files: 1 },
      { key: "photos", label: "Photos", hint: "At least 5: the space, the food, people", kind: "file", accept: "image", done: true, files: 5 },
      { key: "menu", label: "Menu or prices", hint: "A photo or PDF is fine", kind: "file", accept: "any", done: false, files: 0 },
      { key: "team_emails", label: "Team emails", hint: "Who should manage bookings", kind: "text", accept: null, done: false, files: 0 },
      { key: "first_paid_date", label: "First paid date", hint: "When your first paid event or booking night is", kind: "date", accept: null, done: false, files: 0 },
    ] };
    const { renderToStaticMarkup } = require("react-dom/server") as { renderToStaticMarkup: (n: React.ReactElement) => string };
    const { SetupView } = require("../setup/[token].web") as { SetupView: React.ComponentType<Record<string, unknown>> };
    const html = renderToStaticMarkup(<SetupView view={view} busy={null} note={null} answers={{}} onAnswerChange={() => {}} onAnswer={() => {}} onPick={() => {}} onFile={() => {}} />);
    expect(html).toContain("Lantern Room: five things, about ten minutes");
    for (const label of ["Logo", "Photos", "Menu or prices", "Team emails", "First paid date"]) expect(html).toContain(label);
    expect(html).toMatch(/2 of 5/);
    expect(html).toContain("Bank details: add them yourself in the Mingla Host app under Payouts.");
    expect(html).toContain('aria-valuenow="2"');
    // #4847 P7: the first paid date is picked from the Mingla calendar (I-4523-DATES-ARE-PICKED), never typed as YYYY-MM-DD.
    expect(html).toMatch(/<button[^>]*aria-label="Pick the date"[^>]*data-testid="setup-date-first_paid_date/);
    expect(html).toContain("Choose a date");
    expect(html).not.toContain("YYYY-MM-DD");
    expect(html).not.toMatch(/type="date"/);
  });

  test("the page asks the upload server by the token in the path", async () => {
    globalThis.fetch = jest.fn(async () => ({ status: 200, ok: true, json: async () => ({ brand: "Lantern Room", done: 0, total: 5, items: [] }) })) as unknown as typeof fetch;
    const Page = page();
    let r: ReturnType<typeof TestRenderer.create> | null = null;
    await TestRenderer.act(async () => { r = TestRenderer.create(<Page />); });
    await TestRenderer.act(async () => { await Promise.resolve(); });
    expect((globalThis.fetch as jest.Mock).mock.calls[0][0]).toContain("/functions/v1/host-setup-upload?token=AbCdEfGhIjKlMnOpQrStUvWxYz012345");
    expect(texts(r!.toJSON())).toContain("five things, about ten minutes");
    r!.unmount();
  });
});
