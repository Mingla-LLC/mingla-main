/**
 * #4972 (H) — a Blast sent while the brand's email is paused. The server answers resultState
 * "held" (saved; it waits like a scheduled send). The service reads it as mode "held" instead of
 * a failed dispatch, a held sibling method is a success, and the Sent sheet copy says
 * "Saved. It sends once the pause is lifted." (the sheet itself is mounted in
 * src/components/marketing/__tests__/issue_4656_composer_fit.render.test.tsx).
 * Run: npx jest src/services/marketing/__tests__/issue_4972_held_send.implementor.test.ts --maxWorkers=2
 * FAILS-ON-REVERT: without the "held" branch the confirm throws BOOK_BLAST_DISPATCH_FAILED.
 */
import { readFileSync } from "fs";
import path from "path";

jest.mock("../../supabase", () => ({
  supabase: { functions: { invoke: jest.fn() } },
}));

import { supabase } from "../../supabase";
import { confirmMarketingBook } from "../marketingBookSendService";
import { confirmSiblingChannels } from "../campaignChannelGroupService";
import { sentChannelRow, sentGroupTitle } from "../campaignSendCopy";
import { HOLD_SAVED_BODY, HOLD_SAVED_TITLE } from "../../../features/marketing/deliverabilityCopy";

const invoke = supabase.functions.invoke as jest.Mock;
const quote = { reachableCount: 6, quoteHash: "h", quotedAt: "now", estimatedCostMinor: null, currency: null } as never;

describe("#4972 H — the service reads a held confirm as saved, not failed", () => {
  beforeEach(() => invoke.mockReset());

  it("resultState held is mode held with no counts (no dispatch block needed)", async () => {
    invoke.mockResolvedValueOnce({ data: { executionId: "e1", campaignId: "c1", resultState: "held" }, error: null });
    await expect(
      confirmMarketingBook({ campaign_id: "c1", client_request_id: "r1", quote, scheduled_for: null }),
    ).resolves.toEqual({ mode: "held", delivered: 0, deferred: 0, failed: 0, skippedAfterConfirm: 0 });
    expect(invoke.mock.calls[0][1].body.action).toBe("confirm_book_v1");
  });

  it("the old shape (complete with processed 0) still fails closed: no count is invented", async () => {
    invoke.mockResolvedValueOnce({
      data: {
        resultState: "complete",
        dispatch: {
          processed: 0, succeeded: 0, failed: 0, delivered: 0, deferred: 0,
          recipient_failed: 0, skipped_after_confirm: 6, preview_skipped: 0, errors: [],
        },
      },
      error: null,
    });
    await expect(
      confirmMarketingBook({ campaign_id: "c1", client_request_id: "r1", quote, scheduled_for: null }),
    ).rejects.toMatchObject({ code: "BOOK_BLAST_DISPATCH_FAILED" });
  });

  it("a held sibling method is a success that says it is paused", async () => {
    invoke.mockResolvedValueOnce({ data: { resultState: "held" }, error: null });
    const sent = await confirmSiblingChannels({
      siblings: [{ campaignId: "c2", channel: "email", quote, requestId: "r2", error: null }],
      audienceKind: "combined_sources",
      scheduledFor: null,
    });
    expect(sent).toEqual([
      expect.objectContaining({ channel: "email", ok: true, held: true, scheduled: false, message: null }),
    ]);
  });
});

describe("#4972 H — the words", () => {
  it("Saved. It sends once the pause is lifted.", () => {
    expect(`${HOLD_SAVED_TITLE} ${HOLD_SAVED_BODY}`).toBe("Saved. It sends once the pause is lifted.");
  });
  it("a paused method row says so; the others keep their own words", () => {
    const email = { channel: "email" as const, delivered: 0, deferred: 0, failed: 0, scheduled: false, held: true };
    const push = { channel: "push" as const, delivered: 2, deferred: 0, failed: 0, scheduled: false };
    expect(sentChannelRow(email)).toEqual({ status: "Paused", tone: "held", detail: "Saved. It sends once the pause is lifted." });
    expect(sentGroupTitle([email])).toBe("Saved.");
    expect(sentGroupTitle([email, push])).toBe("On the way.");
    expect(sentGroupTitle([email, { ...push, scheduled: true }])).toBe("Scheduled.");
  });
});

describe("#4972 H — the composer treats held like a finished send", () => {
  const compose = readFileSync(
    path.join(__dirname, "../../../../app/(tabs)/marketing/campaigns/compose.tsx"),
    "utf8",
  );
  it("closes the review and shows the Saved sheet (no Confirmation failed, Send not live again)", () => {
    const onSuccess = compose.slice(compose.indexOf("onSuccess: async (result) =>"), compose.indexOf("onError: (error) =>"));
    expect(onSuccess).toContain("setShowReview(false);");
    expect(onSuccess).toContain('setSentHeld(result.mode === "held");');
    expect(onSuccess).toContain('setIsSendNowConfirmation(result.mode !== "scheduled" && result.mode !== "held");');
    expect(onSuccess).toContain('held: result.mode === "held",');
    // main now opens the Sent sheet once the review sheet has gone (useOpenAfterSheetGone).
    expect(onSuccess).toContain("sentAfterReview.request();");
    expect(compose).toContain("useOpenAfterSheetGone(() => setShowSentConfirmation(true))");
    expect(compose).toContain("held={sentHeld}");
  });
});
