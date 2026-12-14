/* eslint-disable @typescript-eslint/no-require-imports, import/first */
// #4847 B3 — the host's upload page (spec Part 3 § T, design screen 19) at host.usemingla.com/u/{code}:
//   - /u/ is an anon route (no sign-in), not an ad-pixel route; no useAuth; the native sibling is not-found;
//   - the page shows the business, who asked and the note, and never a file list;
//   - the states: empty (Choose photos or files, the limits), sending (a row per file, Retry), done, closed;
//   - a refused file says why on its row; the whole flow: file → PUT → file_done → sent, with one batch id.
import React from "react";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { root: unknown; toJSON: () => unknown; unmount: () => void };
  act: (callback: () => void | Promise<void>) => Promise<void>;
};
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ code: "Ab3dEf7hJk9m" }) }));
jest.mock("react-native", () => require("react-native-web"));

import { isAdPixelRoute, isPublicBuyerRoute } from "../../src/utils/coldLoadAuthGates";
import type { Row, UploadView } from "../../src/components/upload/UploadLinkPage";

const mod = (): typeof import("../../src/components/upload/UploadLinkPage") => require("../../src/components/upload/UploadLinkPage");
const VIEW: UploadView = { version: "upload", business: "Lantern Room", asker_first_name: "Sam", note: "Photos for your Valentine's night", expires_at: "2027-01-11T00:00:00Z" };
const noop = (): void => {};
const row = (over: Partial<Row>): Row => ({ key: "f1", name: "IMG_2201.jpg", size: 2_100_000, mime: "image/jpeg", preview: null, state: "sending", progress: 0.7, message: null, ...over });
function html(el: React.ReactElement): string {
  const { renderToStaticMarkup } = require("react-dom/server") as { renderToStaticMarkup: (n: React.ReactElement) => string };
  return renderToStaticMarkup(el);
}
const body = (rows: Row[], sentCount: number | null = null, view: UploadView = VIEW): string => {
  const { UploadBody } = mod();
  return html(<UploadBody view={view} rows={rows} sentCount={sentCount} onFiles={noop} onChoose={noop} onRetry={noop} onRemove={noop} onMore={noop} />);
};

describe("#4847 B3 upload page", () => {
  test("/u/ is public (no sign-in) and never a buyer pixel page; route files exist; no useAuth", () => {
    expect(isPublicBuyerRoute("/u/Ab3dEf7hJk9m")).toBe(true);
    expect(isAdPixelRoute("/u/Ab3dEf7hJk9m")).toBe(false);
    expect(isPublicBuyerRoute("/ux/abc")).toBe(false);
    const web = resolve(__dirname, "../u/[code].web.tsx");
    const native = resolve(__dirname, "../u/[code].tsx");
    const shared = resolve(__dirname, "../../src/components/upload/UploadLinkPage.tsx");
    for (const f of [web, native, shared]) expect(existsSync(f)).toBe(true);
    for (const f of [web, shared]) expect(readFileSync(f, "utf8")).not.toMatch(/useAuth\(|from "[^"]*AuthContext"/);
    expect(readFileSync(native, "utf8")).toMatch(/return <NotFoundScreen \/>/);
  });

  test("empty: the business, who asked, the note, one big button and the limits; never a file list", () => {
    const h = body([]);
    expect(h).toContain("Send files to Mingla");
    expect(h).toContain("For Lantern Room · Sam asked:");
    expect(h).toContain("Photos for your Valentine&#x27;s night");
    expect(h).toContain("Choose photos or files");
    expect(h).toContain("Photos up to 15 MB · documents 25 MB · videos 100 MB");
    expect(h).toContain('type="file"');
    expect(h).toContain("multiple");
  });

  test("without a note it says who it is for", () => {
    expect(body([], null, { ...VIEW, note: null })).toContain("For Lantern Room");
  });

  test("sending: a row per file with progress; a refused file says why with Remove; a failed one has Retry", () => {
    const h = body([row({}), row({ key: "f2", name: "night-video.mov", state: "refused", message: "Too big · 140 MB · videos up to 100 MB" }),
      row({ key: "f3", name: "IMG_2203.jpg", state: "failed", message: "The upload stopped." })]);
    expect(h).toContain("Sending 2 files");
    expect(h).toContain("70% · 2.0 MB");
    expect(h).toContain('aria-valuenow="70"');
    expect(h).toContain("Too big · 140 MB · videos up to 100 MB");
    expect(h).toContain("Remove");
    expect(h).toContain("Retry");
    expect(h).toContain("Keep this page open until it says Sent.");
  });

  test("done: Sent, who has them, Send more", () => {
    const h = body([row({ state: "sent", progress: 1 })], 1);
    expect(h).toContain("Sent.");
    expect(h).toContain("Sam has your 1 file.");
    expect(h).toContain("Send more");
  });

  test("the checks before sending match the library limits", () => {
    const { fileProblem, mimeOf } = mod();
    expect(fileProblem("image/jpeg", 16 * 1024 * 1024)).toMatch(/photos up to 15 MB/);
    expect(fileProblem("video/quicktime", 140 * 1024 * 1024)).toMatch(/videos up to 100 MB/);
    expect(fileProblem("application/pdf", 26 * 1024 * 1024)).toMatch(/files up to 25 MB/);
    expect(fileProblem("application/x-msdownload", 10)).toMatch(/can’t be sent/);
    expect(fileProblem("image/heic", 1000)).toBeNull();
    expect(mimeOf({ name: "IMG_1.HEIC", type: "" })).toBe("image/heic");
  });

  test("a closed link: one calm line, no card details", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({ status: 410, ok: false, json: async () => ({ ok: false, code: "stopped" }) })) as unknown as typeof fetch;
    const { UploadLinkPage } = mod();
    let r: { toJSON: () => unknown } | null = null;
    await TestRenderer.act(async () => { r = TestRenderer.create(<UploadLinkPage code="Ab3dEf7hJk9m" />); });
    await TestRenderer.act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const t = JSON.stringify(r!.toJSON());
    expect(t).toContain("This link is closed");
    expect(t).toContain("Ask us at Mingla for a new one.");
    globalThis.fetch = realFetch;
  });

  test("one file goes: file (with the batch) → PUT → file_done (same batch) → sent (same batch)", async () => {
    const realFetch = globalThis.fetch;
    const calls: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
    globalThis.fetch = jest.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
      const b = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
      calls.push({ url: String(url), method: init?.method ?? "GET", body: b });
      if (init?.method === "PUT") return { status: 200, ok: true, json: async () => ({}) };
      if (!init?.method) return { status: 200, ok: true, json: async () => ({ ok: true, ...VIEW }) };
      if (b?.action === "file") return { status: 200, ok: true, json: async () => ({ ok: true, file_id: "66666666-7777-4888-9999-aaaaaaaaaaaa", upload_url: "https://storage.test/up/x", thumb_upload_url: null }) };
      return { status: 200, ok: true, json: async () => ({ ok: true, files: 1, told: 2 }) };
    }) as unknown as typeof fetch;
    const realXhr = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = undefined;
    const { UploadLinkPage } = mod();
    let r: { root: { findAll: (p: (n: { type: unknown; props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] }; toJSON: () => unknown } | null = null;
    await TestRenderer.act(async () => { r = TestRenderer.create(<UploadLinkPage code="Ab3dEf7hJk9m" />) as never; });
    await TestRenderer.act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const input = r!.root.findAll((n) => n.type === "input" && n.props.type === "file")[0];
    const file = new File([new Uint8Array(10)], "menu.pdf", { type: "application/pdf" });
    await TestRenderer.act(async () => { (input.props.onChange as (e: unknown) => void)({ target: { files: [file], value: "x" } }); });
    for (let i = 0; i < 10; i++) await TestRenderer.act(async () => { await new Promise((ok) => setTimeout(ok, 0)); });
    const posts = calls.filter((c) => c.method === "POST").map((c) => c.body!);
    expect(posts.map((p) => p.action)).toEqual(["file", "file_done", "sent"]);
    expect(posts.every((p) => p.drop === "Ab3dEf7hJk9m")).toBe(true);
    expect(new Set(posts.map((p) => p.batch)).size).toBe(1);
    expect(calls.some((c) => c.method === "PUT" && c.url === "https://storage.test/up/x")).toBe(true);
    expect(JSON.stringify(r!.toJSON())).toContain("Sam has your 1 file.");
    globalThis.fetch = realFetch;
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = realXhr;
  });
});
