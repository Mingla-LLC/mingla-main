/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 test 9 (R-9) — a test build can read shares from a local responder, a
 * release build never can (SC-9: no test reaches production usemingla.com).
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON THE PRE-#4832 CODE: the read URL was hard-coded to production.
 */
jest.mock("@mingla/sharing", () => ({
  isShortShareCode: (v: unknown) => typeof v === "string" && /^[0-9A-Za-z]{16}$/.test(v),
  buildShortShareUrl: (code: string) => `https://usemingla.com/s/${code}`,
}), { virtual: true });

const { resolveContentShareOrigin } = require("../contentShareService");

describe("#4832 content-share read origin", () => {
  beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it("uses the dev override only in a dev build with a valid http(s) origin", () => {
    expect(resolveContentShareOrigin(true, "http://127.0.0.1:8832")).toEqual({ origin: "http://127.0.0.1:8832", source: "local" });
    expect(resolveContentShareOrigin(true, "https://share-stub.local")).toEqual({ origin: "https://share-stub.local", source: "local" });
  });

  it("release builds always read production, whatever the env says", () => {
    expect(resolveContentShareOrigin(false, "http://127.0.0.1:8832")).toEqual({ origin: "https://usemingla.com", source: "production" });
    expect(resolveContentShareOrigin(true, undefined)).toEqual({ origin: "https://usemingla.com", source: "production" });
  });

  it("anything but a bare http(s) origin falls back to production, with a warning", () => {
    for (const bad of ["ftp://127.0.0.1", "http://127.0.0.1:8832/api", "not a url", "http://user:pw@127.0.0.1", "http://127.0.0.1/?x=1"]) {
      expect(resolveContentShareOrigin(true, bad)).toEqual({ origin: "https://usemingla.com", source: "production" });
    }
    expect(console.warn).toHaveBeenCalled();
  });

  it("the read path goes through the resolved origin (static EXPO_PUBLIC_ access, inlined by Babel)", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "..", "contentShareService.ts"), "utf8");
    expect(src).toContain("process.env.EXPO_PUBLIC_CONTENT_SHARE_ORIGIN");
    expect(src).toMatch(/fetch\(`\$\{readOrigin\(\)\}\/api\/content-share\//);
    expect(src).not.toMatch(/fetch\(`https:\/\/usemingla\.com\/api\/content-share/);
  });
});
