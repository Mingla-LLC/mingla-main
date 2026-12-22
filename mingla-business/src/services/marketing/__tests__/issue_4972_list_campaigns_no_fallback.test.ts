/**
 * #4972 — the campaign list reads paced_at / held_at / stopped_at in ONE select. The
 * deliverability migration ships before this code, so there is no second, older select: a
 * missing column is an error the caller sees, never a list that silently drops the paced,
 * paused and stopped states (airtight; replaces the #4962 read-time fallback).
 */
const selects: string[] = [];
let answers: Array<{ data: unknown; error: unknown }> = [];

const mockFrom = jest.fn(() => {
  const query: Record<string, unknown> = {};
  query.select = (c: string) => {
    selects.push(c);
    return query;
  };
  query.eq = () => query;
  query.order = () => query;
  query.limit = () => query;
  query.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(answers.shift() ?? { data: [], error: null }).then(resolve, reject);
  return query;
});

jest.mock("../../supabase", () => ({ supabase: { from: (...args: unknown[]) => mockFrom(...(args as [])) } }));

import * as service from "../marketingCampaignService";

const BRAND = "00000000-0000-4000-8000-0000000000b1";

beforeEach(() => {
  selects.length = 0;
  answers = [];
});

describe("#4972 listCampaigns has one select and no fallback", () => {
  it("asks for the deliverability columns", async () => {
    answers = [{ data: [{ id: "c1" }], error: null }];
    await expect(service.listCampaigns({ brand_id: BRAND })).resolves.toEqual([{ id: "c1" }]);
    expect(selects).toHaveLength(1);
    expect(selects[0]).toContain("paced_at, held_at, stopped_at");
    expect(selects[0]).toContain("failure_reason");
  });

  it("a missing column throws instead of re-reading older columns", async () => {
    const missing = { code: "42703", message: "column marketing_campaigns.paced_at does not exist" };
    answers = [{ data: null, error: missing }, { data: [{ id: "c1" }], error: null }];
    await expect(service.listCampaigns({ brand_id: BRAND })).rejects.toBe(missing);
    expect(selects).toHaveLength(1);
  });

  it("the fallback helper is gone", () => {
    expect((service as Record<string, unknown>).isMissingColumnError).toBeUndefined();
  });
});
