/*
 * #4607 S4 — no silent failure in the preview runtime. The bar pilot's draft
 * preview showed a bare "This website isn't available": the artifact failed
 * the contract and the preview route turned every error into notFound() with
 * no log. Now:
 *   - loadPreviewArtifact throws a typed PreviewArtifactError: key, host and
 *     digest failures stay NOT_FOUND; a contract failure of the artifact the
 *     key names (digest already matched) carries its ARTIFACT_* code;
 *   - the page records preview.request.4xx with the real code, renders a
 *     private explanation for a contract failure, and keeps a plain 404 (no
 *     code shown) for a bad key or another site's key.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const { headers, readPrivateObject, emitPublicObservation } = vi.hoisted(() => ({
  headers: vi.fn(),
  readPrivateObject: vi.fn(),
  emitPublicObservation: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers }));
vi.mock("next/navigation", () => ({ usePathname: () => "/preview", notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("../../lib/config", () => ({ runtimeConfig: () => ({ mode: "production", artifactBucket: "artifacts", runtimeHmac: Buffer.alloc(32, 9).toString("base64"), videoCdnHosts: [] }) }));
vi.mock("../../lib/publication", () => ({ requestHost: () => "lantern.sites.usemingla.com", resolveHostSite: async () => ({ site_id: SITE, brand_id: "b", hostname: "lantern.sites.usemingla.com" }) }));
vi.mock("../../lib/storageReader", async (original) => ({ ...(await original<typeof import("../../lib/storageReader")>()), readPrivateObject }));
vi.mock("../../lib/observability", () => ({ emitPublicObservation }));
vi.mock("../../lib/pageExtras", () => ({ loadPageExtras: async () => ({}) }));

import { sha256 } from "../../lib/crypto";
import { loadPreviewArtifact, parsePreviewArtifactKey, PreviewArtifactError } from "../../lib/previewArtifact";
import { galleryArtifact } from "../../designs/shared/galleryDesigns.fixture";
import PreviewPage from "./page";
import { artifactRefusalReason } from "../../contracts/generated/artifactV2.ts";

const SITE = galleryArtifact("maison").site_id;
const OTHER_SITE = "bbbbbbbb-2222-4222-8222-222222222222";
const PREVIEW_ID = `preview-${"c".repeat(32)}`;

/** The stored bytes of a Maison preview whose Home still holds Speakeasy's Rooms block with no layout (the pre-fix builder's output). */
async function storedPreview(): Promise<{ key: string }> {
  const artifact = galleryArtifact("maison") as unknown as Record<string, unknown>;
  artifact.publication_id = PREVIEW_ID;
  const pages = artifact.pages as Array<{ blocks: unknown[] }>;
  pages[0]!.blocks = [...pages[0]!.blocks, { type: "venue_spaces", heading: "Our rooms", venue_id: SITE, spaces: [] }];
  const bytes = new TextEncoder().encode(JSON.stringify(artifact));
  const digest = await sha256(bytes);
  readPrivateObject.mockResolvedValue(new Response(bytes, { status: 200 }));
  return { key: `publications/${SITE}/${PREVIEW_ID}/${digest}.json` };
}

const open = async (k: string) => renderToStaticMarkup(await PreviewPage({ searchParams: Promise.resolve({ k }) }) as ReactElement);
const recorded = () => emitPublicObservation.mock.calls.map(([row]) => row as { metric: string; route: string; safe_error_code: string; site_id: string });

beforeEach(() => {
  vi.clearAllMocks();
  headers.mockResolvedValue(new Headers({ "x-nonce": "bm9uY2U=" }));
});

describe("#4607 loadPreviewArtifact names why", () => {
  it("a digest-matching artifact that fails the contract throws its ARTIFACT_* code", async () => {
    const { key } = await storedPreview();
    const error = await loadPreviewArtifact(parsePreviewArtifactKey(key)!, { site_id: SITE } as never).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PreviewArtifactError);
    expect((error as PreviewArtifactError).contract).toBe(true);
    expect((error as PreviewArtifactError).code).toMatch(/^ARTIFACT_[A-Z_]+$/);
  });

  it("another site's key and a digest mismatch stay NOT_FOUND to the caller", async () => {
    const { key } = await storedPreview();
    const parsed = parsePreviewArtifactKey(key)!;
    const host = await loadPreviewArtifact(parsed, { site_id: OTHER_SITE } as never).catch((caught: unknown) => caught);
    expect(host).toMatchObject({ message: "NOT_FOUND", code: "HOST_MISMATCH", contract: false });
    const tampered = parsePreviewArtifactKey(key.replace(/[0-9a-f]{64}\.json$/, `${"e".repeat(64)}.json`))!;
    const digest = await loadPreviewArtifact(tampered, { site_id: SITE } as never).catch((caught: unknown) => caught);
    expect(digest).toMatchObject({ message: "NOT_FOUND", contract: false });
  });
});

describe("#4607 the preview page", () => {
  it("a contract failure renders the private banner and the explanation for its code, and records it with the status served (200)", async () => {
    const { key } = await storedPreview();
    const html = await open(key);
    expect(html).toContain("Private preview");
    expect(html).toContain("This draft can&#x27;t be shown yet");
    const rows = recorded();
    expect(rows).toHaveLength(1);
    const code = rows[0]!.safe_error_code;
    expect(html.replace(/&#x27;/g, "'")).toContain(`${artifactRefusalReason(code)} (${code})`);
    expect(rows[0]).toMatchObject({ metric: "preview.request.refused", route: "/preview", site_id: SITE, status_code: 200 });
    expect(rows[0]!.safe_error_code).toMatch(/^ARTIFACT_[A-Z_]+$/);
    // Codes only: the section's own words never reach the log.
    expect(JSON.stringify(rows)).not.toContain("Our rooms");
  });

  it("a key for another site's host is a plain 404 (no code shown) and the record names HOST_MISMATCH", async () => {
    const { key } = await storedPreview();
    const other = key.replace(SITE, OTHER_SITE);
    await expect(open(other)).rejects.toThrow("NOT_FOUND");
    expect(recorded()[0]).toMatchObject({ metric: "preview.request.4xx", safe_error_code: "HOST_MISMATCH", status_code: 404 });
  });

  it("a malformed key is a plain 404 before anything is read", async () => {
    await expect(open("publications/nope")).rejects.toThrow("NOT_FOUND");
    expect(readPrivateObject).not.toHaveBeenCalled();
  });
});
