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

import { campaignHasSent, pickRecentCampaigns } from "../marketingOverviewService";
import { CAMPAIGNS_LIVE_REFETCH_MS, campaignsLiveRefetchInterval } from "../../../hooks/marketing/useCampaigns";
import type { MarketingCampaignRow } from "../../../types/marketing";

describe("#4972 C — a campaign that sent at least one message counts, whatever its status", () => {
  const activity = new Map([["paced", "2026-12-20T10:00:00Z"], ["stopped", "2026-12-19T12:00:00Z"]]);
  it("a paced send parked scheduled after 100 went counts; one that sent nothing does not", () => {
    expect(campaignHasSent({ id: "done", status: "sent", sent_at: "2026-12-19T10:00:00Z" }, activity)).toBe(true);
    expect(campaignHasSent({ id: "paced", status: "scheduled", sent_at: null }, activity)).toBe(true);
    expect(campaignHasSent({ id: "stopped", status: "cancelled", sent_at: null }, activity)).toBe(true);
    expect(campaignHasSent({ id: "none", status: "scheduled", sent_at: null }, activity)).toBe(false);
    expect(campaignHasSent({ id: "failed", status: "failed", sent_at: null }, activity)).toBe(false);
  });
  it("Recent lists the paced one by its last send, ahead of older sends and drafts", () => {
    const rows = [
      { id: "old", sent_at: "2026-12-10T10:00:00Z", created_at: "2026-12-10T09:00:00Z" },
      { id: "draft", sent_at: null, created_at: "2026-12-18T09:00:00Z" },
      { id: "paced", sent_at: null, created_at: "2026-12-15T09:00:00Z" },
      { id: "paced", sent_at: null, created_at: "2026-12-15T09:00:00Z" },
    ];
    expect(pickRecentCampaigns(rows, activity, 3).map((r) => r.id)).toEqual(["paced", "draft", "old"]);
  });
  it("the Overview row (brand_promotion_overview) and the headline read the same rule", () => {
    const migration = readFileSync(
      path.join(__dirname, "../../../../../supabase/migrations/20290315124962_issue_4962_email_deliverability_functions.sql"),
      "utf8",
    );
    const body = migration.slice(migration.indexOf("CREATE OR REPLACE FUNCTION public.brand_promotion_overview"));
    expect(body).toContain("'sent',count(*) FILTER (WHERE mc.status='sent' OR a.last_sent_at IS NOT NULL)");
    expect(migration).toContain("CREATE OR REPLACE FUNCTION public.biz_marketing_campaign_send_activity_v1");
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
