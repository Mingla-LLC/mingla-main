/**
 * #4972 — one owner for a campaign row's words (campaignRowStatus), shared by the Campaigns list and
 * Overview's Recent campaigns, and a paced Blast waiting while the brand is held reads Paused.
 * Run: npx jest src/features/marketing/__tests__/issue_4972_campaign_row_status.implementor.test.ts --maxWorkers=2
 */
import { readFileSync } from "fs";
import path from "path";

import { campaignStatusWords, emailProgressRow } from "../campaignRowStatus";
import { pausedMeta } from "../deliverabilityCopy";

const base = { id: "c1", channel: "email", scheduled_for: "2026-12-19T10:00:00Z" };

describe("#4972 the shared row words", () => {
  it("failed says why (as Campaigns), never a bare Failed when a reason is on record", () => {
    expect(campaignStatusWords({ ...base, status: "failed", failure_reason: "no_recipients" }, false))
      .toBe("Not sent: no one in this audience could receive it.");
    expect(campaignStatusWords({ ...base, status: "failed", failure_reason: "form_closed" }, false)).toBe("Not sent: form closed");
    expect(campaignStatusWords({ ...base, status: "failed", failure_reason: null }, false)).toBeNull();
  });
  it("cancelled reads Stopped, the event cut-off, or Cancelled", () => {
    expect(campaignStatusWords({ ...base, status: "cancelled", stopped_at: "x" }, false)).toBe("Stopped");
    expect(campaignStatusWords({ ...base, status: "cancelled", event_started_skipped: 12 }, false)).toBe("Not sent: the event had started");
    expect(campaignStatusWords({ ...base, status: "cancelled" }, false)).toBe("Cancelled");
  });
  it("a released paced Blast parked scheduled is a progress row (Sending · 0 of 328), never Scheduled", () => {
    const row = { ...base, status: "scheduled", paced_at: "2026-12-20T10:00:00Z" };
    expect(emailProgressRow([row], false)).toEqual({ row, held: false, stopped: false });
  });
  it("while the brand is held, a paced row is held (Paused · 100 of 328 sent · sends when the review is done)", () => {
    const row = { ...base, status: "scheduled", paced_at: "2026-12-20T10:00:00Z" };
    expect(emailProgressRow([row], true)?.held).toBe(true);
    expect(pausedMeta({ sent: 100, total: 328 } as never)).toBe("Paused · 100 of 328 sent · sends when the review is done");
  });
});

describe("#4972 both surfaces read the one owner; a held paced send reads paused", () => {
  const read = (rel: string) => readFileSync(path.join(__dirname, "../../../components/marketing", rel), "utf8");
  it("Campaigns and Overview rows use campaignRowStatus", () => {
    for (const file of ["CampaignCard.tsx", "OverviewRecentCampaignRow.tsx"]) {
      const src = read(file);
      expect(src).toContain('from "../../features/marketing/campaignRowStatus"');
      expect(src).toContain("emailProgressRow(");
      expect(src).toContain("campaignStatusWords(");
    }
  });
  it("CampaignSendingMeta shows paused for a held send that still has paced people waiting", () => {
    expect(read("deliverability/CampaignSendingMeta.tsx")).toContain('if (kind === "paused" || (held && kind !== "finished")) {');
  });
});
