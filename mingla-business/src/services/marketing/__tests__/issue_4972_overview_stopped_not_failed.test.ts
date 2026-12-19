/**
 * #4972 — after a host stops a send, the Overview read "Failed 228 · 228%": every waiting
 * recipient the host stopped (failed / stopped_by_host) counted as a failure, and Failed was
 * divided by accepted sends only. A stopped recipient is not a failure, Failed is a share of
 * what Mingla tried to send (never above 100%), and a stopped campaign reads "Stopped" on the
 * Overview exactly as it does on the Campaigns list.
 */
jest.mock("../../supabase", () => ({ supabase: { from: jest.fn(), rpc: jest.fn() } }));

import { failedPercent, rollupFunnel, STOPPED_BY_HOST } from "../marketingOverviewService";
import {
  cancelledCampaignLabel,
  stoppedMeta,
} from "../../../features/marketing/deliverabilityCopy";
import type { MessageStatus } from "../../../types/marketing";

const row = (status: MessageStatus, failure_reason: string | null = null) => ({ status, failure_reason });

describe("#4972 Failed leaves out what the host stopped", () => {
  it("228 stopped recipients are not failures", () => {
    const rows = [
      ...Array.from({ length: 100 }, () => row("sent")),
      ...Array.from({ length: 228 }, () => row("failed", STOPPED_BY_HOST)),
    ];
    const funnel = rollupFunnel(rows, 0);
    expect(funnel.sent).toBe(100);
    expect(funnel.failed).toBe(0);
    expect(failedPercent(funnel)).toBe(0);
  });

  it("real failures and bounces still count", () => {
    const funnel = rollupFunnel([row("sent"), row("failed", "provider_error"), row("bounced"), row("failed")], 0);
    expect(funnel.failed).toBe(3);
  });

  it("Failed % is of sent + failed and never passes 100%", () => {
    expect(failedPercent({ sent: 0, failed: 228 })).toBe(100);
    expect(failedPercent({ sent: 100, failed: 228 })).toBeCloseTo((228 / 328) * 100, 5);
    expect(failedPercent({ sent: 3, failed: 1 })).toBe(25);
    expect(failedPercent({ sent: 0, failed: 0 })).toBeUndefined();
    for (const [sent, failed] of [[1, 9999], [0, 1], [50, 50]]) {
      expect(failedPercent({ sent, failed }) as number).toBeLessThanOrEqual(100);
    }
  });
});

describe("#4972 one label for a stopped campaign", () => {
  it("Stopped when the host stopped it, Cancelled otherwise", () => {
    expect(cancelledCampaignLabel("2026-12-19T13:00:00Z")).toBe("Stopped");
    expect(cancelledCampaignLabel(null)).toBe("Cancelled");
    expect(cancelledCampaignLabel(undefined)).toBe("Cancelled");
    expect(stoppedMeta(null).startsWith(cancelledCampaignLabel("2026-12-19T13:00:00Z"))).toBe(true);
  });
});
