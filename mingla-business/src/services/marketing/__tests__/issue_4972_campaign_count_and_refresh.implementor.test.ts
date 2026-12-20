/**
 * #4972 (C, E) — Blast Overview counts a campaign that sent at least one email (a paced send
 * still going, or one the host stopped after 100 went), so "Campaigns sent" never reads 0 beside
 * "Sent 100"; and the Campaigns list re-reads itself while anything is scheduled or sending, so a
 * claimed send flips to Sending without a reload.
 * Run: npx jest src/services/marketing/__tests__/issue_4972_campaign_count_and_refresh.implementor.test.ts --maxWorkers=2
 */
import { readFileSync } from "fs";
import path from "path";

jest.mock("../../supabase", () => ({ supabase: {} }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));

import { campaignHasSent } from "../marketingOverviewService";
import { CAMPAIGNS_LIVE_REFETCH_MS, campaignsLiveRefetchInterval } from "../../../hooks/marketing/useCampaigns";
import type { MarketingCampaignRow } from "../../../types/marketing";

describe("#4972 C — a campaign that sent at least one email counts", () => {
  it("finished, paced-and-going, and stopped-after-100 count; nothing-sent does not", () => {
    expect(campaignHasSent({ status: "sent", sent_at: "2026-12-19T10:00:00Z", recipient_count: 3 })).toBe(true);
    expect(campaignHasSent({ status: "cancelled", sent_at: null, recipient_count: 100 })).toBe(true);
    expect(campaignHasSent({ status: "scheduled", sent_at: null, recipient_count: 100 })).toBe(true);
    expect(campaignHasSent({ status: "sending", sent_at: null, recipient_count: 1 })).toBe(true);
    expect(campaignHasSent({ status: "cancelled", sent_at: null, recipient_count: 0 })).toBe(false);
    expect(campaignHasSent({ status: "scheduled", sent_at: null, recipient_count: null })).toBe(false);
    expect(campaignHasSent({ status: "failed", sent_at: null, recipient_count: 0 })).toBe(false);
    expect(campaignHasSent({ status: "draft", sent_at: null, recipient_count: null })).toBe(false);
  });
  it("the Overview row (brand_promotion_overview) uses the same rule", () => {
    const migration = readFileSync(
      path.join(__dirname, "../../../../../supabase/migrations/20290308014962_issue_4962_email_deliverability_functions.sql"),
      "utf8",
    );
    const body = migration.slice(migration.indexOf("CREATE OR REPLACE FUNCTION public.brand_promotion_overview"));
    expect(body).toContain("OR (mc.status IN ('sending','scheduled','cancelled') AND COALESCE(mc.recipient_count,0)>0)");
  });
});

describe("#4972 E — the Campaigns list re-reads while something is pending", () => {
  const row = (status: string) => ({ status } as unknown as MarketingCampaignRow);
  it("polls every 20 s while a row is scheduled or sending, and not at all otherwise", () => {
    expect(campaignsLiveRefetchInterval([row("sent"), row("scheduled")])).toBe(CAMPAIGNS_LIVE_REFETCH_MS);
    expect(campaignsLiveRefetchInterval([row("sending")])).toBe(20_000);
    expect(campaignsLiveRefetchInterval([row("sent"), row("draft"), row("failed"), row("cancelled")])).toBe(false);
    expect(campaignsLiveRefetchInterval(undefined)).toBe(false);
  });
  it("the hook and the screen are wired (interval, window focus, screen focus)", () => {
    const hook = readFileSync(path.join(__dirname, "../../../hooks/marketing/useCampaigns.ts"), "utf8");
    expect(hook).toContain("refetchInterval: (q) => campaignsLiveRefetchInterval(q.state.data),");
    expect(hook).toContain("refetchOnWindowFocus: true,");
    const screen = readFileSync(path.join(__dirname, "../../../../app/(tabs)/marketing/campaigns/index.tsx"), "utf8");
    expect(screen).toMatch(/useFocusEffect\(\s*useCallback\(\(\) => \{\s*void refetchCampaigns\(\);/);
  });
});
