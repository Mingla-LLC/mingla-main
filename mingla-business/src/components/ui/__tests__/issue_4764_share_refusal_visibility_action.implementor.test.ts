/**
 * #4764 F1 — the share refusal offers "Who can see it" only when that tap can
 * open the visibility sheet: guest-list-only refusal, row shown, not past, and
 * the person can edit. Never for "Publish this first", past or view-only.
 */
import { readFileSync } from "fs";
import { join } from "path";

// Only the pure helpers are under test; the sheet chrome is not.
jest.mock("../Sheet", () => ({ Sheet: () => null }));

import {
  offeringShareability,
  shareRefusalOffersVisibility,
} from "../ShareModal";

const live = { canEdit: true, past: false, rowShown: true };
const published = "2026-12-01T10:00:00Z";

describe("#4764 F1 share refusal action", () => {
  const guestListOnly = offeringShareability({
    visibility: "private",
    publishedAt: published,
    status: "live",
  });
  const draft = offeringShareability({
    visibility: "private",
    publishedAt: null,
    status: "draft",
  });

  it("offers the action for a guest-list-only offering the host can edit", () => {
    expect(guestListOnly).toMatchObject({ shareable: false, code: "guest_list_only" });
    expect(shareRefusalOffersVisibility(guestListOnly, live)).toBe(true);
  });

  it("never offers it for Publish this first", () => {
    expect(draft).toMatchObject({ shareable: false, code: "not_published" });
    expect(shareRefusalOffersVisibility(draft, live)).toBe(false);
    const unpublished = offeringShareability({
      visibility: "public",
      publishedAt: null,
      status: "scheduled",
    });
    expect(shareRefusalOffersVisibility(unpublished, live)).toBe(false);
  });

  it("never offers it for a past offering", () => {
    expect(shareRefusalOffersVisibility(guestListOnly, { ...live, past: true })).toBe(false);
  });

  it("never offers it for a view-only person", () => {
    expect(shareRefusalOffersVisibility(guestListOnly, { ...live, canEdit: false })).toBe(false);
  });

  it("never offers it where no visibility row is mounted (trips, experiences)", () => {
    expect(shareRefusalOffersVisibility(guestListOnly, { ...live, rowShown: false })).toBe(false);
  });

  it("never offers it for a shareable offering", () => {
    const ok = offeringShareability({ visibility: "unlisted", publishedAt: published, status: "live" });
    expect(shareRefusalOffersVisibility(ok, live)).toBe(false);
  });

  it.each([
    ["app/event/[id]/index.tsx", "canEdit: canEditEvent"],
    ["app/rsvp/[id]/index.tsx", "canEdit: canManageLifecycle"],
  ])("%s gates the toast action on the helper", (file, canEdit) => {
    const src = readFileSync(join(__dirname, "../../../..", file), "utf8");
    const start = src.indexOf("const handleShareOpen");
    const body = src.slice(start, src.indexOf("setShareModalVisible(true)", start));
    expect(body).toContain("shareRefusalOffersVisibility(shareability");
    expect(body).toContain(canEdit);
    expect(body).toContain('deriveScreenStatus(resolvedLiveEvent) === "past"');
    // The action is only spread in when offered; no unconditional action.
    expect(body).toMatch(/offersVisibility\s*\?\s*\{\s*action:/);
  });
});
