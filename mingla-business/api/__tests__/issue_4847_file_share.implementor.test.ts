/**
 * #4847 B3 — files.usemingla.com/f/<code>: the share page and the streamed download (server/fileShareDocument.js).
 *
 * FAILS ON REVERT: stream with a redirect (302 to the storage link) and F-3 fails (the Supabase address would reach the
 * person); drop the 410 page and F-4 fails; drop the code check and F-5 fails (the function would be asked anything).
 */
import { PassThrough } from "node:stream";

jest.mock("../../server/supabaseRpc", () => ({ SUPABASE_URL: "https://db.test", SUPABASE_ANON_KEY: "anon" }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { handleFileShare, disposition } = require("../../server/fileShareDocument.js") as {
  handleFileShare: (req: { query: Record<string, string> }, res: unknown, fetcher: typeof fetch) => Promise<void>;
  disposition: (kind: string, name: string) => string;
};

const CODE = "Ab3dEf7hJk9m";
const FILE = "66666666-7777-4888-9999-aaaaaaaaaaaa";

/** A ServerResponse-like sink that collects headers and the streamed bytes. */
function sink() {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (c: Buffer) => chunks.push(c));
  const headers: Record<string, string> = {};
  const res = Object.assign(out, {
    statusCode: 0, headersSent: false,
    setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; },
  });
  return { res, headers, body: () => Buffer.concat(chunks).toString("utf8") };
}
function fetcher(routes: Record<string, () => Response>): jest.Mock {
  return jest.fn(async (url: string) => {
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new Error(`unexpected ${url}`);
    return routes[key]();
  });
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("#4847 B3 files.usemingla.com share links", () => {
  test("F-1 the page lists the shared files with Download buttons, noindex, our addresses only", async () => {
    const f = fetcher({ [`share=${CODE}`]: () => json(200, { ok: true, version: "share", title: "Lantern Room <logo>", expires_at: "2027-01-20T00:00:00Z",
      files: [{ id: FILE, name: "logo.png", kind: "image", mime: "image/png", size_bytes: 2048, has_thumb: true },
              { id: "77777777-7777-4888-9999-aaaaaaaaaaaa", name: "menu.pdf", kind: "document", mime: "application/pdf", size_bytes: 3 * 1024 * 1024, has_thumb: false }] }) });
    const s = sink();
    await handleFileShare({ query: { code: CODE } }, s.res, f as unknown as typeof fetch);
    const html = s.body();
    expect(s.res.statusCode).toBe(200);
    expect(html).toContain("Lantern Room &lt;logo&gt;");
    expect(html).toContain("Shared by Mingla · 2 files · this link works until 20 January 2027");
    expect(html).toContain(`href="/f/${CODE}/${FILE}" download`);
    expect(html).toContain(`src="/f/${CODE}/${FILE}?t=thumb"`);
    expect(html).toContain("PDF · 3.0 MB");
    expect(html).toContain('name="robots" content="noindex,nofollow,noarchive"');
    expect(html).not.toMatch(/supabase|db\.test/);
    expect(s.headers["x-robots-tag"]).toBe("noindex, nofollow");
  });

  test("F-2 a download asks for the source and names the file", async () => {
    const f = fetcher({
      [`file=${FILE}&variant=source`]: () => json(200, { ok: true, url: "https://db.test/storage/v1/object/sign/host-library/r/x?token=t", name: "Lantern logo é.png", mime: "image/png" }),
      "storage/v1/object/sign": () => new Response("PNGDATA", { status: 200, headers: { "content-length": "7" } }),
    });
    const s = sink();
    await handleFileShare({ query: { code: CODE, file: FILE } }, s.res, f as unknown as typeof fetch);
    expect(s.res.statusCode).toBe(200);
    expect(s.body()).toBe("PNGDATA");
    expect(s.headers["content-type"]).toBe("image/png");
    expect(s.headers["content-length"]).toBe("7");
    expect(s.headers["content-disposition"]).toBe(disposition("attachment", "Lantern logo é.png"));
    expect(s.headers["content-disposition"]).toContain("filename*=UTF-8''Lantern%20logo%20%C3%A9.png");
  });

  test("F-3 bytes are streamed through us, never redirected to the storage address", async () => {
    const f = fetcher({
      "variant=thumb": () => json(200, { ok: true, url: "https://db.test/storage/v1/object/sign/host-library/r/x/thumb.jpg?token=t", name: "logo.png", mime: "image/jpeg" }),
      "storage/v1/object/sign": () => new Response("JPG", { status: 200 }),
    });
    const s = sink();
    await handleFileShare({ query: { code: CODE, file: FILE, t: "thumb" } }, s.res, f as unknown as typeof fetch);
    expect(s.res.statusCode).toBe(200);
    expect(s.headers.location).toBeUndefined();
    expect(Object.values(s.headers).join(" ")).not.toMatch(/db\.test|supabase/);
    expect(s.headers["content-disposition"]).toMatch(/^inline;/);
    expect(s.body()).toBe("JPG");
  });

  test("F-4 a stopped or expired link is a clean closed page (410); an unknown one is not valid (404)", async () => {
    for (const [status, words] of [[410, "This link is closed"], [404, "This link is not valid"]] as const) {
      const s = sink();
      await handleFileShare({ query: { code: CODE } }, s.res, fetcher({ [`share=${CODE}`]: () => json(status, { ok: false }) }) as unknown as typeof fetch);
      expect(s.res.statusCode).toBe(status);
      expect(s.body()).toContain(words);
    }
  });

  test("F-5 a malformed code or file id never reaches the function", async () => {
    const f = fetcher({});
    for (const q of [{ code: "short" }, { code: "../../etc/pas" }, { code: CODE, file: "../x" }] as Record<string, string>[]) {
      const s = sink();
      await handleFileShare({ query: q }, s.res, f as unknown as typeof fetch);
      expect(s.res.statusCode).toBe(404);
    }
    expect(f).not.toHaveBeenCalled();
  });

  test("F-6 vercel.json sends /f/ and /f/<file> to the handler, before the SPA catch-all", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const v = require("../../vercel.json") as { rewrites: { source: string; destination: string }[]; headers: { source: string }[]; redirects: { source: string; has?: { value: string }[]; destination: string }[] };
    expect(v.rewrites.find((r) => r.source === "/f/:code")?.destination).toBe("/api/file-share?code=:code");
    expect(v.rewrites.find((r) => r.source === "/f/:code/:file")?.destination).toBe("/api/file-share?code=:code&file=:file");
    const fi = v.rewrites.findIndex((r) => r.source === "/f/:code");
    const all = v.rewrites.findIndex((r) => r.source.startsWith("/((?!_expo"));
    expect(fi).toBeGreaterThan(-1);
    expect(fi).toBeLessThan(all);
  });

  test("F-7 only a 16-character share code goes to content-share; a 12-character setup code reaches the setup page", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const v = require("../../vercel.json") as { rewrites: { source: string; destination: string }[] };
    expect(v.rewrites.some((r) => r.source === "/s/:code")).toBe(false);
    const share = v.rewrites.find((r) => r.source === "/s/:code([0-9A-Za-z]{16})");
    expect(share?.destination).toBe("/api/content-share?code=:code");
    const compiled = new RegExp("^/s(?:/([0-9A-Za-z]{16}))$");
    expect(compiled.test("/s/Aa0Bb1Cc2Dd3Ee4F")).toBe(true);
    expect(compiled.test("/s/Ab3dEf7hJk9m")).toBe(false);
  });
});
