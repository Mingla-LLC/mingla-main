/* eslint-disable @typescript-eslint/no-require-imports, import/first */
// #4847 B2 — the host's setup page v2 (spec Part 2 § M) at host.usemingla.com/s/{code}, and
// /setup/{token} when the link answers version 2:
//   - /s/ is an anon route (no sign-in), not an ad-pixel route; no useAuth; the native sibling is not-found;
//   - the page renders the pack's sections and maps every item kind to its input;
//   - Finish is only offered once no needed item is left ("Finish later" before, and it sends nothing);
//   - revoked / expired / invalid links show their words and nothing else;
//   - no bank fields anywhere (Getting paid points at the Host app).
import React from "react";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

type Node = { type: unknown; props: Record<string, unknown> };
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { root: { findAll: (p: (n: Node) => boolean) => Node[] }; toJSON: () => unknown; unmount: () => void };
  act: (callback: () => void | Promise<void>) => Promise<void>;
};

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let mockParams: Record<string, string> = { code: "AbCd2345EfGh" };
jest.mock("expo-router", () => ({ useLocalSearchParams: () => mockParams }));
jest.mock("react-native", () => require("react-native-web"));

import { isAdPixelRoute, isPublicBuyerRoute } from "../../src/utils/coldLoadAuthGates";
import type { SetupItem, SetupView } from "../../src/components/setup/SetupPackPage";

const mod = (): typeof import("../../src/components/setup/SetupPackPage") => require("../../src/components/setup/SetupPackPage");
const texts = (tree: unknown): string => JSON.stringify(tree);

const item = (key: string, kind: SetupItem["kind"], extra: Partial<SetupItem> = {}): SetupItem => ({
  key, label: key.replace(/_/g, " "), hint: null, example: null, kind, options: {}, required: true, done: false, skipped: false, value: null, files: [], ...extra,
});

/** Every kind, in a version-2 view (demo brand Lantern Room; demo first names only). */
function fullView(over: Partial<SetupView> = {}): SetupView {
  return {
    version: 2, business: "Lantern Room", first_name: "Ada", owner_first_name: "Demo", pack: "Restaurant", expires_at: "2027-01-11T20:59:10Z",
    finished: false, currency: "NGN", counts: { done: 1, total: 15, needed_left: 9, skipped: 0 }, thumbs: { f1: "https://example.test/thumb.jpg" },
    sections: [
      { key: "page", label: "Your page", items: [
        item("logo", "file", { label: "Logo", options: { accept: "image" }, done: true, files: [{ id: "f1", name: "logo.png", kind: "image", size_bytes: 2000, has_thumb: true }] }),
        item("photos", "files", { label: "Photos", options: { accept: "image", min: 5, max: 12 }, files: [
          { id: "f2", name: "room.heic", kind: "image", size_bytes: 3000, has_thumb: false },
          { id: "f3", name: "food.jpg", kind: "image", size_bytes: 3000, has_thumb: false },
          { id: "f4", name: "people.jpg", kind: "image", size_bytes: 3000, has_thumb: false }] }),
        item("menu", "file", { label: "Menu", options: { accept: "any" } }),
        item("tagline", "text", { label: "Tagline", options: { max_len: 120 }, example: "Small plates and candlelight" }),
        item("bio", "long_text", { label: "About you", options: { max_len: 1000 } }),
        item("hours", "hours", { label: "Opening hours" }),
        item("address", "address", { label: "Address" }),
        item("links", "rows", { label: "Links", required: false, options: { max: 8, columns: [{ key: "url", kind: "text", label: "Link" }] } }),
      ] },
      { key: "offering", label: "Your first offering", items: [
        item("tables", "rows", { label: "Tables", options: { columns: [{ key: "seats", kind: "number", label: "Seats" }, { key: "count", kind: "number", label: "How many" }], add_label: "Add a size", none_label: "We don't take table bookings" } }),
        item("capacity", "number", { label: "Capacity", options: { min: 1, max: 1000 } }),
        item("age_limit", "choice", { label: "Age limit", options: { choices: ["All ages", "18+", "21+"] } }),
        item("cuisines", "multi", { label: "Cuisines", required: false, options: { choices: ["Nigerian", "Grill", "Seafood"] } }),
        item("first_night", "date", { label: "First night" }),
        item("event_when", "datetime", { label: "Date and time" }),
        item("deposit", "money", { label: "Deposit", options: { note: true } }),
        item("dress", "text", { label: "Dress code", required: false, skipped: true }),
      ] },
      { key: "team", label: "Your team", items: [] },
      { key: "payouts", label: "Getting paid", items: [item("payouts", "pointer", { label: "Payouts", hint: "In the Host app" })] },
    ],
    ...over,
  };
}

const noop = (): void => {};
function bodyHtml(view: SetupView): string {
  const { renderToStaticMarkup } = require("react-dom/server") as { renderToStaticMarkup: (n: React.ReactElement) => string };
  const { SetupPackBody } = mod();
  return renderToStaticMarkup(
    <SetupPackBody view={view} status={{}} offline={false} barNote={null} finishing={false}
      onAnswer={noop} onSkip={noop} onPick={noop} onRemoveFile={noop} onFiles={noop} onFinish={noop} />,
  );
}

type FetchCall = [string, { method?: string; body?: string } | undefined];
function mockFetch(handler: (url: string, init?: { method?: string; body?: string }) => { status: number; json: unknown }): jest.Mock {
  const fn = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const r = handler(url, init);
    return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.json };
  });
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
}
async function mount(el: React.ReactElement): Promise<ReturnType<typeof TestRenderer.create>> {
  let r: ReturnType<typeof TestRenderer.create> | null = null;
  await TestRenderer.act(async () => { r = TestRenderer.create(el); });
  await TestRenderer.act(async () => { await Promise.resolve(); await Promise.resolve(); });
  return r!;
}
const posts = (fn: jest.Mock): Record<string, unknown>[] =>
  (fn.mock.calls as FetchCall[]).filter((c) => c[1]?.method === "POST").map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);

describe("#4847 B2 setup page v2", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; mockParams = { code: "AbCd2345EfGh" }; try { localStorage.clear(); } catch { /* node */ } });

  test("/s/ is public (no sign-in) and never a buyer pixel page; route files exist; no useAuth", () => {
    expect(isPublicBuyerRoute("/s/AbCd2345EfGh")).toBe(true);
    expect(isAdPixelRoute("/s/AbCd2345EfGh")).toBe(false);
    expect(isPublicBuyerRoute("/sx/abc")).toBe(false);
    expect(isPublicBuyerRoute("/setup/AbCd2345EfGh")).toBe(true);
    const web = resolve(__dirname, "../s/[code].web.tsx");
    const native = resolve(__dirname, "../s/[code].tsx");
    const shared = resolve(__dirname, "../../src/components/setup/SetupPackPage.tsx");
    for (const f of [web, native, shared]) expect(existsSync(f)).toBe(true);
    for (const f of [web, shared]) expect(readFileSync(f, "utf8")).not.toMatch(/useAuth\(|from "[^"]*AuthContext"/);
    expect(readFileSync(native, "utf8")).toMatch(/return <NotFoundScreen \/>/);
    expect(readFileSync(resolve(__dirname, "../setup/[token].web.tsx"), "utf8")).toMatch(/json\.version === 2/);
  });

  test("renders the header, the progress and the sections in order with their counts", () => {
    const html = bodyHtml(fullView());
    expect(html).toContain("Lantern Room · setup");
    expect(html).toContain("Restaurant · 1 of 15 · about 14 min left");
    expect(html).toMatch(/role="progressbar"[^>]*/);
    expect(html).toContain('aria-valuenow="1"');
    expect(html).toContain('aria-live="polite"');
    const order = ["Your page", "Your first offering", "Your team", "Getting paid"].map((w) => html.indexOf(w));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toMatch(/Your page <span[^>]*>· 1 of 8</);
    expect(html).toContain("Set this up in the Mingla Host app › Payouts. We never ask for bank details here.");
    expect(html).toContain("Saved · you can come back to this link any time");
  });

  test("each kind maps to its input", () => {
    const html = bodyHtml(fullView());
    // uploads: a thumbnail from `thumbs`, a type tile otherwise, a labelled remove, the limit in words, "3 of 5"
    expect(html).toContain('src="https://example.test/thumb.jpg"');
    expect(html).toContain("room.heic");
    expect(html).toContain('aria-label="Remove logo.png"');
    expect(html).toContain("Pictures, up to 15 MB each");
    expect(html).toContain("Pictures up to 15 MB, PDFs or Office files up to 25 MB");
    expect(html).toContain("Needed · 3 of 5");
    expect(html).toMatch(/aria-label="Add more: Photos"/);
    expect(html).toMatch(/aria-label="Add: Menu"/);
    // text with a counter, long text, number, address
    expect(html).toMatch(/<input[^>]*aria-label="Tagline"/);
    expect(html).toContain("0 / 120");
    expect(html).toContain("e.g. Small plates and candlelight");
    expect(html).toMatch(/<textarea[^>]*aria-label="About you"/);
    expect(html).toMatch(/<input[^>]*inputMode="decimal"[^>]*aria-label="Capacity"/);
    expect(html).toMatch(/<input[^>]*aria-label="Address"/);
    // chips
    expect(html).toMatch(/role="radiogroup"[^>]*aria-label="Age limit"|aria-label="Age limit"[^>]*role="radiogroup"/);
    expect((html.match(/role="radio"/g) ?? []).length).toBe(3);
    expect((html.match(/role="checkbox"/g) ?? []).length).toBeGreaterThanOrEqual(3 + 1); // cuisines + the none option
    // dates are picked (I-4523-DATES-ARE-PICKED), never typed; the time is chosen from a list
    expect(html).toMatch(/<button[^>]*aria-label="Pick the date"[^>]*data-testid="setup-date-first_night/);
    expect(html).toMatch(/<select[^>]*aria-label="Date and time: time"/);
    expect(html).not.toMatch(/type="date"|type="datetime-local"|YYYY-MM-DD/);
    // hours: seven day switches
    expect((html.match(/role="switch"/g) ?? []).length).toBe(7);
    expect(html).toContain('aria-label="Sunday open"');
    // rows: one line per row, inputs per column, Add row with its label, the none option
    expect(html).toMatch(/aria-label="Seats, row 1"/);
    expect(html).toMatch(/aria-label="How many, row 1"/);
    expect(html).toContain("+ Add a size");
    expect(html).toContain("We don&#x27;t take table bookings");
    expect(html).toContain('aria-label="Remove row 1"');
    // money: the currency from the view, an amount and a note
    expect(html).toMatch(/aria-label="Deposit, amount in NGN"/);
    expect(html).toMatch(/aria-label="Deposit, note"/);
    // optional items: Skip; skipped items: Undo (and no input)
    expect(html).toContain('aria-label="Skip: Links"');
    expect(html).toContain('aria-label="Undo skip: Dress code"');
    expect(html).not.toMatch(/aria-label="Dress code"/);
  });

  test("no bank fields anywhere", () => {
    const html = bodyHtml(fullView()).toLowerCase();
    for (const w of ["account number", "iban", "sort code", "routing", "bank name", "bvn"]) expect(html).not.toContain(w);
  });

  test("Finish is offered only once no needed item is left; before that, Finish later sends nothing", async () => {
    expect(bodyHtml(fullView())).toMatch(/>Finish later</);
    expect(bodyHtml(fullView({ counts: { done: 15, total: 15, needed_left: 0, skipped: 0 } }))).toMatch(/>Finish</);
    const view = fullView({ sections: [{ key: "offering", label: "Your first event", items: [item("age_limit", "choice", { label: "Age limit", options: { choices: ["All ages", "18+", "21+"] } })] }] });
    const fn = mockFetch(() => ({ status: 200, json: { ok: true, ...view } }));
    const { SetupPackPage } = mod();
    const r = await mount(<SetupPackPage code="AbCd2345EfGh" />);
    const finish = r.root.findAll((n) => n.props.testID === "setup-finish" && typeof n.props.onPress === "function")[0];
    await TestRenderer.act(async () => { (finish.props.onPress as () => void)(); });
    expect(posts(fn).some((b) => b.action === "finish")).toBe(false);
    expect(texts(r.toJSON())).toContain("This link works for 30 days");
    r.unmount();
  });

  test("a chip saves at once with the v2 answer action; Finish then finishes and says thanks", async () => {
    const before = fullView({ sections: [{ key: "offering", label: "Your first event", items: [item("age_limit", "choice", { label: "Age limit", options: { choices: ["All ages", "18+", "21+"] } })] }], counts: { done: 0, total: 1, needed_left: 1, skipped: 0 } });
    const after = { ...before, counts: { done: 1, total: 1, needed_left: 0, skipped: 0 } };
    const fn = mockFetch((_url, init) => {
      const body = init?.body ? JSON.parse(init.body) as Record<string, unknown> : null;
      if (body?.action === "finish") return { status: 200, json: { ok: true, ...after, finished: true } };
      return { status: 200, json: { ok: true, ...(body ? after : before) } };
    });
    const { SetupPackPage } = mod();
    const r = await mount(<SetupPackPage code="AbCd2345EfGh" />);
    const chip = r.root.findAll((n) => n.props.accessibilityLabel === "21+" && typeof n.props.onPress === "function")[0];
    await TestRenderer.act(async () => { (chip.props.onPress as () => void)(); });
    await TestRenderer.act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(posts(fn)[0]).toEqual({ token: "AbCd2345EfGh", v: 2, action: "answer", item: "age_limit", value: "21+" });
    expect(texts(r.toJSON())).toContain("Saved");
    const finish = r.root.findAll((n) => n.props.testID === "setup-finish" && typeof n.props.onPress === "function")[0];
    await TestRenderer.act(async () => { (finish.props.onPress as () => void)(); });
    await TestRenderer.act(async () => { await Promise.resolve(); });
    expect(posts(fn).some((b) => b.action === "finish")).toBe(true);
    const out = texts(r.toJSON());
    expect(out).toContain("Thanks, Ada.");
    expect(out).toContain("within 2 working days");
    expect(out).toContain("We never ask for bank details here.");
    r.unmount();
  });

  test("a server refusal shows its words under the item", async () => {
    const view = fullView({ sections: [{ key: "offering", label: "Your first event", items: [item("age_limit", "choice", { label: "Age limit", options: { choices: ["All ages", "18+"] } })] }] });
    mockFetch((_url, init) => (init?.method === "POST" ? { status: 400, json: { ok: false, code: "invalid_answer", message: "Pick one of the options." } } : { status: 200, json: { ok: true, ...view } }));
    const { SetupPackPage } = mod();
    const r = await mount(<SetupPackPage code="AbCd2345EfGh" />);
    const chip = r.root.findAll((n) => n.props.accessibilityLabel === "18+" && typeof n.props.onPress === "function")[0];
    await TestRenderer.act(async () => { (chip.props.onPress as () => void)(); });
    await TestRenderer.act(async () => { await Promise.resolve(); });
    expect(texts(r.toJSON())).toContain("Pick one of the options.");
    r.unmount();
  });

  test.each([
    [410, { ok: false, code: "revoked", message: "This link was replaced by a newer one" }, "This link was replaced by a newer one. Use the newest link we sent you."],
    [410, { ok: false, code: "expired", message: "This link has expired" }, "This link has expired. Ask us for a new one."],
    [404, { ok: false, code: "not_found", message: "This link is not valid." }, "This link is not valid"],
  ])("a %s link shows only its words", async (status, json, words) => {
    mockFetch(() => ({ status, json }));
    const Page = require("../s/[code].web").default as React.ComponentType;
    const r = await mount(<Page />);
    const out = texts(r.toJSON());
    expect(out).toContain(words);
    expect(out).not.toContain("Lantern Room");
    expect(out).not.toContain("Getting paid");
    r.unmount();
  });

  test("a malformed code never asks the server", async () => {
    mockParams = { code: "not-a-code" };
    const fn = mockFetch(() => ({ status: 200, json: {} }));
    const Page = require("../s/[code].web").default as React.ComponentType;
    const r = await mount(<Page />);
    expect(fn).not.toHaveBeenCalled();
    expect(texts(r.toJSON())).toContain("This link is not valid");
    r.unmount();
  });

  test("/setup/{token} renders the new page when the link answers version 2", async () => {
    mockParams = { token: "AbCd2345EfGh" };
    const view = fullView({ sections: [{ key: "offering", label: "Your first event", items: [item("age_limit", "choice", { label: "Age limit", options: { choices: ["18+"] } })] }] });
    const fn = mockFetch(() => ({ status: 200, json: { ok: true, ...view } }));
    const Page = require("../setup/[token].web").default as React.ComponentType;
    const r = await mount(<Page />);
    expect((fn.mock.calls[0] as FetchCall)[0]).toContain("/functions/v1/host-setup-upload?token=AbCd2345EfGh");
    const out = texts(r.toJSON());
    expect(out).toContain("Lantern Room · setup");
    expect(out).not.toContain("five things");
    r.unmount();
  });

  test("client checks: file limits, minutes left, the file type from its name", () => {
    const { fileProblem, minutesLeft, mimeOf } = mod();
    expect(fileProblem("image", "image/png", 16 * 1024 * 1024)).toContain("15 MB");
    expect(fileProblem("image_video", "video/mp4", 101 * 1024 * 1024)).toContain("100 MB");
    expect(fileProblem("any", "application/pdf", 26 * 1024 * 1024)).toContain("25 MB");
    expect(fileProblem("image", "application/pdf", 10)).toContain("Send a picture");
    expect(fileProblem("image", "image/png", 1000)).toBeNull();
    expect(minutesLeft({ done: 5, total: 17, needed_left: 10, skipped: 0 })).toBe(12);
    expect(minutesLeft({ done: 17, total: 17, needed_left: 0, skipped: 0 })).toBe(1);
    expect(mimeOf({ name: "IMG_1.HEIC", type: "" })).toBe("image/heic");
  });
});
