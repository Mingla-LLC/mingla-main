/*
 * #4607 S3 — the owner's preview is checked against the public contract
 * before it is stored. A refused build answers the frame with PREVIEW_INVALID
 * (422) naming the contract code, never a stored artifact the runtime turns
 * into a bare 404. The builder half (nothing stored, the record) is in
 * lib/designSwitchNotDrawn.issue4607.test.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/observability", () => ({ emitCmsObservation: () => {}, observeCmsEndpoint: (_r: string, _d: string, handler: unknown) => handler }));

import { PREVIEW_FAILED, previewRefusalResponse } from "../lib/previewRefusal";
import { PreviewInvalidError } from "../lib/artifactBuilder";
import { SAFE_FAILURE_COPY, safeFailureCode } from "./sitesEndpoints";
import { artifactRefusalCode } from "../contracts/generated/artifactV2.ts";

const ORIGINS = ["https://host.usemingla.com", null];

describe("#4607 PREVIEW_INVALID", () => {
  it("tester D3: a `:field` contract code keeps its code (never collapsed), and never its field detail", () => {
    expect(artifactRefusalCode(new Error("ARTIFACT_BLOCK_CONTENT_MISMATCH:availability.source"))).toBe("ARTIFACT_BLOCK_CONTENT_MISMATCH");
    expect(artifactRefusalCode(new Error("ARTIFACT_HOME_EMPTY"))).toBe("ARTIFACT_HOME_EMPTY");
    expect(artifactRefusalCode(new Error("boom"))).toBeNull();
    expect(artifactRefusalCode("ARTIFACT_X")).toBeNull();
  });

  it("is a known refusal code (never masked as the service failure)", () => {
    expect(SAFE_FAILURE_COPY.PREVIEW_INVALID).toBeDefined();
    expect(safeFailureCode(new PreviewInvalidError("ARTIFACT_VARIANT_MISMATCH"))).toBe("PREVIEW_INVALID");
  });

  it("the frame says why, with the contract code, and tells the Host the preview failed (422)", async () => {
    const response = previewRefusalResponse("PREVIEW_INVALID", ORIGINS, "ARTIFACT_VARIANT_MISMATCH");
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain("Your preview couldn't be drawn (ARTIFACT_VARIANT_MISMATCH)");
    expect(html).toContain(PREVIEW_FAILED);
    expect(html).not.toMatch(/"ok":|"error":/);
  });

  it("a detail that is not a contract code is never echoed", async () => {
    const html = await previewRefusalResponse("PREVIEW_INVALID", ORIGINS, "<script>x</script>").text();
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("Your preview couldn't be drawn. Something in the draft can't be shown in this design.");
  });

  it("tester D3: the sentence matches the code", async () => {
    const home = await previewRefusalResponse("PREVIEW_INVALID", ORIGINS, "ARTIFACT_HOME_EMPTY").text();
    expect(home).toContain("(ARTIFACT_HOME_EMPTY). The home page has no section this design can show.");
    expect(home).not.toContain("layout this design");
    const variant = await previewRefusalResponse("PREVIEW_INVALID", ORIGINS, "ARTIFACT_VARIANT_MISMATCH").text();
    expect(variant).toContain("One section uses a layout this design doesn't have.");
  });

  it("previewDraft builds with the contract check and names the code in its refusal", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/endpoints/sitesEndpoints.ts"), "utf8");
    const body = source.slice(source.indexOf("async function previewDraft("), source.indexOf("async function", source.indexOf("async function previewDraft(") + 30));
    expect(body).toMatch(/buildPublicationArtifact\(req, \{[\s\S]*checkContract: true,[\s\S]*\}\);[\s\S]*await storePreviewSections\(built\);/);
    const refusal = source.slice(source.indexOf("function previewDraftRefusal("), source.indexOf("function safeFailure("));
    expect(refusal).toContain("error instanceof PreviewInvalidError ? error.code : null");
  });
});
