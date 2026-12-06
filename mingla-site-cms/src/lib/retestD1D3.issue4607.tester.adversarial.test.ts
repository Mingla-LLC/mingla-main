/*
 * #4607 tester retest (adversarial) — D1 and D3.
 *
 * D1: the Host app owners have today validates `design_options` with the
 * pre-#4607 contract (only `cover` and `photos`; any other key, even null,
 * rejects the WHOLE group and the app reads every option as unset; its
 * options card then builds the next save from that empty view). Studio's
 * get_brand_site answer (settingsForResponse) must keep that app reading
 * Grid's options correctly on every design, with the type set or not, after
 * the JSON round trip through Core.
 *
 * D3: a contract refusal names only its code (the part before any `:field`
 * detail), and the owner's sentence comes from a fixed table, never from the
 * error text.
 */
import { describe, expect, it } from "vitest";
import { settingsForResponse } from "./siteLook";
import { DESIGN_KEYS } from "../contracts/generated/designs.ts";
import { artifactRefusalCode, artifactRefusalReason } from "../contracts/generated/artifactV2.ts";
import { previewRefusal } from "./previewRefusal";

/** The shipped Host's reader, re-stated from its source (origin/4736-ota-host131-hotfix2 siteLook.safeDesignOptions + base assertDesignOptions). */
const SHIPPED_VALUES: Record<string, readonly string[]> = { cover: ["full"], photos: ["colour", "mono"] };
function shippedHostRead(value: unknown): { cover?: string; photos?: string } {
  if (value === null || value === undefined) return {};
  if (typeof value !== "object" || Array.isArray(value)) return {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!(key in SHIPPED_VALUES)) return {};
    if (entry === null || entry === undefined) continue;
    if (typeof entry !== "string" || !SHIPPED_VALUES[key]!.includes(entry)) return {};
  }
  const stored = value as { cover?: string | null; photos?: string | null };
  const out: { cover?: string; photos?: string } = {};
  if (stored.cover) out.cover = stored.cover;
  if (stored.photos) out.photos = stored.photos;
  return out;
}

const STORED = [
  { cover: "full", photos: "mono", type: null },
  { cover: "full", photos: "colour", type: null },
  { cover: null, photos: "mono", type: null },
  { cover: null, photos: null, type: null },
  { cover: null, photos: null, type: "compact" },
  { cover: "full", photos: "mono" },
  {},
] as ReadonlyArray<{ cover?: string | null; photos?: string | null; type?: string | null }>;

describe("#4607 tester D1: the shipped Host reads Studio's answer on every design", () => {
  it("cover and photos read exactly as stored on every design whose answer carries no set newer key (Core passes JSON through)", () => {
    for (const design of DESIGN_KEYS) {
      for (const stored of STORED) {
        const doc = { id: "settings-1", design, updatedAt: "2026-12-05T00:00:00.000Z", display_name: "Lantern Room", design_options: { ...stored } };
        const wire = JSON.parse(JSON.stringify(settingsForResponse(doc))) as typeof doc;
        // Everything but design_options passes through untouched.
        expect({ ...wire, design_options: null }).toEqual({ ...doc, design_options: null });
        const sent = wire.design_options as Record<string, unknown>;
        // A null newer key is never sent; a set one only where the design offers it (Maison).
        expect([design, JSON.stringify(stored), "type" in sent]).toEqual([design, JSON.stringify(stored), design === "maison" && stored.type === "compact"]);
        if ("type" in sent) continue; // Maison with Compact: the shipped app has no Maison options card (see verdict residual R1).
        const seen = shippedHostRead(sent);
        expect([design, JSON.stringify(stored), seen]).toEqual([design, JSON.stringify(stored), {
          ...(stored.cover ? { cover: stored.cover } : {}),
          ...(stored.photos ? { photos: stored.photos } : {}),
        }]);
      }
    }
  });

  it("the stored document is never mutated, and null or option-less settings pass through", () => {
    const doc = { design: "grid", design_options: { cover: "full", photos: null, type: null } };
    const before = JSON.stringify(doc);
    settingsForResponse(doc);
    expect(JSON.stringify(doc)).toBe(before);
    expect(settingsForResponse(null)).toBeNull();
    const bare = { design: "grid" };
    expect(settingsForResponse(bare)).toEqual(bare);
  });

  it("an unknown design never leaks a newer key", () => {
    const sent = settingsForResponse({ design: "not-a-design", design_options: { cover: "full", photos: null, type: "compact" } }).design_options;
    expect(sent).toEqual({ cover: "full", photos: null });
  });
});

describe("#4607 tester D3: refusal codes and sentences", () => {
  it("keeps the code before a :field detail; anything that is not a contract refusal is null", () => {
    expect(artifactRefusalCode(new Error("ARTIFACT_BLOCK_CONTENT_MISMATCH:availability.source"))).toBe("ARTIFACT_BLOCK_CONTENT_MISMATCH");
    expect(artifactRefusalCode(new Error("ARTIFACT_HOME_EMPTY"))).toBe("ARTIFACT_HOME_EMPTY");
    for (const bad of [new Error("STORAGE_UNAVAILABLE"), new Error("artifact_home_empty"), new Error("<script>ARTIFACT_X"), new Error(""), "ARTIFACT_HOME_EMPTY", null, { message: "ARTIFACT_HOME_EMPTY" }]) {
      expect(artifactRefusalCode(bad)).toBeNull();
    }
  });

  it("the owner's sentence is fixed text per code, never echoing the error, another site or a field path", () => {
    const codes = ["ARTIFACT_VARIANT_MISMATCH", "ARTIFACT_HOME_EMPTY", "ARTIFACT_MEDIA_MISMATCH", "ARTIFACT_TOO_LARGE", "ARTIFACT_BLOCK_CONTENT_MISMATCH", null];
    for (const code of codes) {
      const reason = artifactRefusalReason(code);
      expect(reason.length).toBeGreaterThan(10);
      expect(reason).not.toMatch(/[0-9a-f]{8}-|availability\.source|site_id|ARTIFACT_/);
    }
    expect(artifactRefusalReason("ARTIFACT_HOME_EMPTY")).not.toBe(artifactRefusalReason("ARTIFACT_VARIANT_MISMATCH"));
    const forged = previewRefusal("PREVIEW_INVALID", "ARTIFACT_X:44530000-0000-4000-8000-00000000a001");
    expect(forged.status).toBe(422);
    expect(forged.message).not.toContain("44530000");
    expect(previewRefusal("PREVIEW_INVALID", "ARTIFACT_HOME_EMPTY").message).toContain("(ARTIFACT_HOME_EMPTY)");
  });
});
