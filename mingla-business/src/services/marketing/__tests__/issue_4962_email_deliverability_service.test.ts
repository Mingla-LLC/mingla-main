// #4962 — the Host's six deliverability reads and the one write (stop sending): argument names match the migration and every parser is
// defensive (an unknown shape reads as "nothing to say", never a throw).
import { readFileSync, readdirSync } from "fs";
import path from "path";

const mockRpc = jest.fn();
jest.mock("../../supabase", () => ({ supabase: { rpc: (...args: unknown[]) => mockRpc(...args) } }));

import {
  HEALTHY_BRAND,
  NOT_PACED,
  PEOPLE_EMAIL_STATUS_MAX,
  getBrandEmailHealth,
  getBrandEmailListHealth,
  getBrandPeopleEmailStatus,
  getBrandSendingAddress,
  getCampaignSendProgress,
  getEmailPacingEstimate,
  pacingColumnsOf,
  parseBrandSendingAddress,
  parseStopSendingResult,
  stopCampaignSending,
  parseBrandEmailHealth,
  parseBrandEmailListHealth,
  parseCampaignSendProgress,
  parseEmailPacingEstimate,
  parsePeopleEmailStatus,
} from "../emailDeliverabilityService";

const BRAND = "00000000-0000-4000-8000-0000000000b1";
const CAMPAIGN = "00000000-0000-4000-8000-0000000000c1";
const PERSON = "00000000-0000-4000-8000-0000000000a1";

const MIGRATION = (() => {
  const dir = path.resolve(__dirname, "../../../../../supabase/migrations");
  return readdirSync(dir)
    .filter((f) => /^20290308014962_.*\.sql$/.test(f))
    .map((f) => readFileSync(path.join(dir, f), "utf8"))
    .join("\n");
})();

beforeEach(() => mockRpc.mockReset());

describe("the calls match the migration", () => {
  it("each RPC and argument name exists in 20290308014962_*", async () => {
    mockRpc.mockResolvedValue({ data: null, error: null });
    await getBrandEmailHealth(BRAND);
    await getCampaignSendProgress(CAMPAIGN);
    await getBrandEmailListHealth(BRAND);
    await getBrandPeopleEmailStatus(BRAND, [PERSON]);
    await getEmailPacingEstimate(BRAND, 3800);
    await getBrandSendingAddress(BRAND);
    mockRpc.mockResolvedValue({ data: { stopped: true, already: false, sent: 2, not_sent: 3 }, error: null });
    await stopCampaignSending(CAMPAIGN);
    expect(mockRpc.mock.calls.map((c) => c[0])).toEqual([
      "biz_brand_email_health_v1",
      "biz_campaign_send_progress_v1",
      "biz_brand_email_list_health_v1",
      "biz_brand_people_email_status_v1",
      "biz_email_send_pacing_estimate_v1",
      "biz_brand_sending_address_v1",
      "biz_campaign_stop_sending_v1",
    ]);
    for (const [name, args] of mockRpc.mock.calls as [string, Record<string, unknown>][]) {
      expect(MIGRATION).toMatch(new RegExp(`FUNCTION public\\.${name}\\(`));
      for (const arg of Object.keys(args)) expect(MIGRATION).toContain(arg);
    }
  });
  it("refuses a malformed id before the network", async () => {
    await expect(getBrandEmailHealth("nope")).rejects.toThrow(/expected UUID/);
    await expect(getCampaignSendProgress("nope")).rejects.toThrow(/expected UUID/);
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it("throws the server's error", async () => {
    mockRpc.mockResolvedValue({ data: null, error: new Error("not_authorized") });
    await expect(getBrandEmailHealth(BRAND)).rejects.toThrow("not_authorized");
  });
  it("asks about at most 1,000 people and nobody when there are none", async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });
    expect(await getBrandPeopleEmailStatus(BRAND, [])).toEqual({});
    expect(mockRpc).not.toHaveBeenCalled();
    const many = Array.from({ length: 1500 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    await getBrandPeopleEmailStatus(BRAND, many);
    expect((mockRpc.mock.calls[0][1] as { p_brand_person_ids: string[] }).p_brand_person_ids).toHaveLength(PEOPLE_EMAIL_STATUS_MAX);
  });
  it("rounds the recipient count the server gets", async () => {
    mockRpc.mockResolvedValue({ data: { will_pace: false }, error: null });
    await getEmailPacingEstimate(BRAND, 3800.9);
    expect((mockRpc.mock.calls[0][1] as { p_recipients: number }).p_recipients).toBe(3800);
  });
});

describe("parsers", () => {
  it("brand health", () => {
    expect(parseBrandEmailHealth(null)).toEqual(HEALTHY_BRAND);
    expect(parseBrandEmailHealth("x")).toEqual(HEALTHY_BRAND);
    expect(parseBrandEmailHealth({ state: "warning", metric: "unsubscribe" })).toMatchObject({ state: "warning", metric: "unsubscribe" });
    expect(parseBrandEmailHealth({ state: "held", metric: "manual", held_since: "2026-12-18T14:05:00Z", waiting_campaigns: 2 })).toEqual({
      state: "held",
      metric: "manual",
      heldSince: "2026-12-18T14:05:00Z",
      waitingCampaigns: 2,
    });
    expect(parseBrandEmailHealth({ state: "ok", metric: "bounce" }).metric).toBeNull();
    expect(parseBrandEmailHealth({ state: "weird" }).state).toBe("ok");
  });
  it("send progress", () => {
    expect(parseCampaignSendProgress(undefined)).toBeNull();
    expect(
      parseCampaignSendProgress({ sent: 1240, total: 3800, waiting_paced: 2560, waiting_held: 0, skipped_undeliverable: 12, not_sent_event_started: 0, paced_at: "2026-12-19T15:00:00Z", held_at: null, eta: "2026-12-19T21:10:00Z" }),
    ).toEqual({ sent: 1240, total: 3800, waitingPaced: 2560, waitingHeld: 0, skippedUndeliverable: 12, notSentEventStarted: 0, notSentStopped: 0, pacedAt: "2026-12-19T15:00:00Z", heldAt: null, stoppedAt: null, eta: "2026-12-19T21:10:00Z" });
    expect(parseCampaignSendProgress({ sent: 900, total: 2400, not_sent_stopped: 1500, stopped_at: "2026-12-19T16:00:00Z" }))
      .toMatchObject({ notSentStopped: 1500, stoppedAt: "2026-12-19T16:00:00Z" });
    expect(parseCampaignSendProgress({ sent: "x" })?.sent).toBe(0);
  });
  it("list health, counts only", () => {
    expect(parseBrandEmailListHealth({ undeliverable: 12, opted_out: 31 })).toEqual({ undeliverable: 12, optedOut: 31 });
    expect(parseBrandEmailListHealth(null)).toEqual({ undeliverable: 0, optedOut: 0 });
  });
  it("people status: bounced or opted_out only; anything else is dropped", () => {
    expect(
      parsePeopleEmailStatus([
        { brand_person_id: "a", status: "bounced" },
        { brand_person_id: "b", status: "opted_out" },
        { brand_person_id: "c", status: "complained" },
        { status: "bounced" },
      ]),
    ).toEqual({ a: "bounced", b: "opted_out" });
    expect(parsePeopleEmailStatus(null)).toEqual({});
  });
  it("pacing estimate", () => {
    expect(parseEmailPacingEstimate({ will_pace: true, sendable_now: 500, eta: "2026-12-19T21:00:00Z" })).toEqual({ willPace: true, sendableNow: 500, eta: "2026-12-19T21:00:00Z" });
    expect(parseEmailPacingEstimate({ will_pace: false })).toEqual({ ...NOT_PACED });
    expect(parseEmailPacingEstimate(null)).toEqual(NOT_PACED);
  });
  it("the list columns", () => {
    expect(pacingColumnsOf({ paced_at: "x", held_at: null })).toEqual({ pacedAt: "x", heldAt: null, stoppedAt: null, resumeAt: null });
    expect(pacingColumnsOf({ stopped_at: "y" })).toEqual({ pacedAt: null, heldAt: null, stoppedAt: "y", resumeAt: null });
    expect(pacingColumnsOf({})).toEqual({ pacedAt: null, heldAt: null, stoppedAt: null, resumeAt: null });
  });
  it("stop sending: the counts, idempotent, and a strange answer is an error (never a silent success)", () => {
    expect(parseStopSendingResult({ stopped: true, already: true, sent: 900, not_sent: 1500 })).toEqual({ already: true, sent: 900, notSent: 1500 });
    expect(() => parseStopSendingResult(null)).toThrow(/unexpected answer/);
    expect(() => parseStopSendingResult({ stopped: false })).toThrow(/unexpected answer/);
  });
  it("stop sending refuses a malformed id and throws the server's refusal", async () => {
    await expect(stopCampaignSending("nope")).rejects.toThrow(/expected UUID/);
    mockRpc.mockResolvedValue({ data: null, error: new Error("campaign_not_sending") });
    await expect(stopCampaignSending(CAMPAIGN)).rejects.toThrow("campaign_not_sending");
  });
  it("the sending address: only a Mingla promo address is shown", () => {
    expect(parseBrandSendingAddress({ from_display: "Harmattan Club", from_address: "harmattanclub@updates.usemingla.com" }))
      .toEqual({ fromDisplay: "Harmattan Club", fromAddress: "harmattanclub@updates.usemingla.com" });
    expect(parseBrandSendingAddress({ from_display: "X", from_address: "x@evil.example.com" }).fromAddress).toBeNull();
    expect(parseBrandSendingAddress({ from_address: "x@news.usemingla.com" }).fromAddress).toBeNull();
    expect(parseBrandSendingAddress(null)).toEqual({ fromDisplay: null, fromAddress: null });
  });
});

describe("no host surface carries a complaint flag or a tier", () => {
  it("the host RPC bodies never select a tier or a complaint column", () => {
    for (const name of ["biz_brand_email_health_v1", "biz_campaign_send_progress_v1", "biz_brand_email_list_health_v1", "biz_brand_people_email_status_v1", "biz_campaign_stop_sending_v1"]) {
      const start = MIGRATION.indexOf(`FUNCTION public.${name}(`);
      const body = MIGRATION.slice(start, MIGRATION.indexOf("$fn$;", MIGRATION.indexOf("$fn$", start) + 4));
      expect(body).not.toMatch(/sending_tier|'tier'|updates\.usemingla/);
    }
  });
});
