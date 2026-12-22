/**
 * #4972 — every not-sent row is counted in exactly one report cell. A row the event cut-off held
 * back (failed / paced_past_event) shows in "Not sent, event started" and a row the host stopped
 * (failed / stopped_by_host) is never attempted, so neither is also "Failed to send".
 */
const CAMPAIGN = "49720000-0000-4000-8000-0000000000c1";
const rows = [
  { id: "m1", recipient_email: null, status: "delivered", sent_at: "2026-12-19T10:00:00Z", click_count: 0, failure_reason: null,
    delivered_at: "2026-12-19T10:01:00Z", opened_at: null, delivery_tracking_eligible_at: null, open_tracking_eligible_at: null },
  { id: "m2", recipient_email: null, status: "failed", sent_at: null, click_count: 0, failure_reason: "provider_error",
    delivered_at: null, opened_at: null, delivery_tracking_eligible_at: null, open_tracking_eligible_at: null },
  { id: "m3", recipient_email: null, status: "failed", sent_at: null, click_count: 0, failure_reason: "paced_past_event",
    delivered_at: null, opened_at: null, delivery_tracking_eligible_at: null, open_tracking_eligible_at: null },
  { id: "m4", recipient_email: null, status: "failed", sent_at: null, click_count: 0, failure_reason: "paced_past_event",
    delivered_at: null, opened_at: null, delivery_tracking_eligible_at: null, open_tracking_eligible_at: null },
  { id: "m5", recipient_email: null, status: "failed", sent_at: null, click_count: 0, failure_reason: "stopped_by_host",
    delivered_at: null, opened_at: null, delivery_tracking_eligible_at: null, open_tracking_eligible_at: null },
];

const chain = (result: unknown) => {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq", "order", "range"]) q[k] = () => q;
  q.maybeSingle = () => Promise.resolve(result);
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result).then(res, rej);
  return q;
};

jest.mock("../../supabase", () => ({
  supabase: {
    from: (table: string) =>
      table === "marketing_campaigns"
        ? chain({ data: { id: CAMPAIGN, status: "sent", channel: "email" }, error: null })
        : chain({ data: [], error: null }),
    rpc: (name: string) =>
      Promise.resolve(
        name === "mkt_campaign_email_event_health"
          ? { data: [{ delivery_healthy: true, open_healthy: true }], error: null }
          : { data: rows, error: null },
      ),
  },
}));

import { getCampaignReport, NOT_ATTEMPTED_REASONS } from "../marketingReportService";

describe("#4972 the report counts each not-sent row once", () => {
  it("Failed to send leaves out the event cut-off and host-stopped rows", async () => {
    const report = await getCampaignReport(CAMPAIGN);
    expect(report.recipientStats.failed).toBe(1);
  });
  it("the cut-off and stopped reasons are the not-attempted ones", () => {
    expect([...NOT_ATTEMPTED_REASONS].sort()).toEqual(["paced_past_event", "stopped_by_host"]);
  });
});
