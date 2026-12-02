/**
 * #4720 item 7 — opening Promote and leaving it untouched wrote an empty ad
 * draft (the autosave and the brand-switch flusher saved the opening state).
 * The builder now saves only once the Host changes something, until a saved
 * row exists; after that every change saves, as before.
 */
import { describe, expect, it } from "@jest/globals";

import {
  HOST_AD_DRAFT_AUTOFILLED_KEYS,
  hostAdDraftShouldPersist,
} from "../hostAdBuilderRules";

const opening: Record<string, unknown> = {
  page_id: null,
  connection_ids: ["c-meta", "c-tiktok"],
  countries: ["NG"],
  name: "",
  daily_pay_cents: 0,
  start_date: "",
  end_date: "",
};

describe("#4720 hostAdDraftShouldPersist", () => {
  it("open + idle: no save while the snapshot is the opening state", () => {
    expect(
      hostAdDraftShouldPersist({ snapshot: { ...opening }, baseline: opening, hasSavedDraft: false }),
    ).toBe(false);
  });

  it("no save before the builder is ready (no baseline yet)", () => {
    expect(
      hostAdDraftShouldPersist({ snapshot: opening, baseline: null, hasSavedDraft: false }),
    ).toBe(false);
  });

  it("the screen's own defaults after opening (apps kept, first budget) do not save", () => {
    expect(HOST_AD_DRAFT_AUTOFILLED_KEYS).toEqual(["connection_ids", "daily_pay_cents"]);
    expect(
      hostAdDraftShouldPersist({
        snapshot: { ...opening, connection_ids: ["c-meta"], daily_pay_cents: 1500 },
        baseline: opening,
        hasSavedDraft: false,
      }),
    ).toBe(false);
  });

  it("an edit saves", () => {
    expect(
      hostAdDraftShouldPersist({
        snapshot: { ...opening, page_id: "venue-1" },
        baseline: opening,
        hasSavedDraft: false,
      }),
    ).toBe(true);
    expect(
      hostAdDraftShouldPersist({
        snapshot: { ...opening, countries: ["NG", "GH"] },
        baseline: opening,
        hasSavedDraft: false,
      }),
    ).toBe(true);
  });

  it("once a row exists (restored draft, resumed plan, or a save landed) every save goes", () => {
    expect(
      hostAdDraftShouldPersist({ snapshot: opening, baseline: opening, hasSavedDraft: true }),
    ).toBe(true);
    expect(
      hostAdDraftShouldPersist({ snapshot: opening, baseline: null, hasSavedDraft: true }),
    ).toBe(true);
  });
});
