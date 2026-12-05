/*
 * #4607 D1 — a page save that waits out the page-tree lock throws
 * OPERATION_IN_PROGRESS. Every endpoint answers 409 with that code, never 503.
 * FAILS-ON-REVERT: without the allowlist entries both read as 503.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/config", () => ({ cmsConfig: () => ({ businessOrigin: "https://host.usemingla.com", cmsOrigin: "https://studio.sites.usemingla.com" }) }));
vi.mock("../lib/origins", () => ({ businessPreviewFrameAncestor: () => null }));

const { contentFailure } = await import("./contentEndpoint");
const { safeFailureCode, safeFailureCopy } = await import("./sitesEndpoints");

describe("#4607 issue4607 lock timeout is 409 OPERATION_IN_PROGRESS", () => {
  it("content endpoint answers 409 with the code", async () => {
    const res = contentFailure(new Error("OPERATION_IN_PROGRESS"));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("OPERATION_IN_PROGRESS");
  });

  it("sites endpoints keep the code, with its own sentence (not the outage copy)", () => {
    expect(safeFailureCode(new Error("OPERATION_IN_PROGRESS"))).toBe("OPERATION_IN_PROGRESS");
    expect(safeFailureCopy("OPERATION_IN_PROGRESS")).toEqual({ message: "Another website change is still running.", retryable: true });
  });

  it("safeFailure lists the code so it answers 409", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/endpoints/sitesEndpoints.ts"), "utf8");
    expect(source).toMatch(/"OPERATION_IN_PROGRESS",\n\s*\]\.includes\(error\.message\)/);
  });
});
