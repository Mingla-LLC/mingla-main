/**
 * #4814 (RC-3) — readContentShare keeps the sender's name. /api/content-share
 * returns `sharedBy` at the top level; the read used to keep only
 * `body.contentShare`, so the app never knew who sent the card.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 * FAILS-ON-REVERT: drop `sharedBy: parseContentShareSharedBy(body.sharedBy)`
 * from readContentShare and the first case fails (sharedBy is undefined).
 */
jest.mock("@mingla/sharing", () => ({
  isShortShareCode: (v: unknown) => typeof v === "string" && /^[0-9A-Za-z]{16}$/.test(v),
  buildShortShareUrl: (code: string) => `https://usemingla.com/s/${code}`,
}), { virtual: true });

const { readContentShare, parseContentShareSharedBy } = require("../contentShareService");

const CODE = "Aa0Bb1Cc2Dd3Ee4F";
const share = { state: "active", gone: false, shortCode: CODE, version: 2, facts: { schemaVersion: "1", kind: "place", title: "Lantern Room" }, media: null, destination: { kind: "place" } };

const respond = (body: unknown, status = 200) => {
  (globalThis as { fetch: unknown }).fetch = jest.fn(async () => ({ ok: status < 400, status, json: async () => body }));
};

describe("#4814 readContentShare sharedBy", () => {
  it("keeps the trimmed first name and an https avatar", async () => {
    respond({ contentShare: share, sharedBy: { firstName: "  Ada ", avatarUrl: "https://cdn.example.test/ada.jpg" } });
    const read = await readContentShare(CODE);
    expect(read.sharedBy).toEqual({ firstName: "Ada", avatarUrl: "https://cdn.example.test/ada.jpg" });
    expect(read.publicDetails).toBeNull();
  });

  it("drops an avatar that is not an absolute https URL", async () => {
    respond({ contentShare: share, sharedBy: { firstName: "Ada", avatarUrl: "http://cdn.example.test/ada.jpg" } });
    expect((await readContentShare(CODE)).sharedBy).toEqual({ firstName: "Ada", avatarUrl: null });
    expect(parseContentShareSharedBy({ firstName: "Ada", avatarUrl: "javascript:alert(1)" })).toEqual({ firstName: "Ada", avatarUrl: null });
    expect(parseContentShareSharedBy({ firstName: "Ada", avatarUrl: "/a.jpg" })).toEqual({ firstName: "Ada", avatarUrl: null });
  });

  it("gives null for a missing, empty or malformed sharer", async () => {
    respond({ contentShare: share, sharedBy: null });
    expect((await readContentShare(CODE)).sharedBy).toBeNull();
    expect(parseContentShareSharedBy(undefined)).toBeNull();
    expect(parseContentShareSharedBy({ firstName: "   " })).toBeNull();
    expect(parseContentShareSharedBy({ firstName: 42 })).toBeNull();
    expect(parseContentShareSharedBy(["Ada"])).toBeNull();
  });

  it("caps the first name at 80 characters", () => {
    expect(parseContentShareSharedBy({ firstName: "A".repeat(120) })?.firstName).toHaveLength(80);
  });
});
