/**
 * #4962 — Host web may ship before the deliverability migration. The campaign list then asks for
 * paced_at / held_at / stopped_at, which do not exist yet; PostgREST answers 42703 (or PGRST204).
 * The list must fall back to today's columns instead of breaking for every host.
 *
 * FAILS ON REVERT: drop the fallback in listCampaigns and "reads the base columns" goes red.
 */
const selects: string[] = [];
let answers: Array<{ data: unknown; error: unknown }> = [];

const mockFrom = jest.fn(() => {
  const query: Record<string, unknown> = {};
  let columns = "";
  query.select = (c: string) => {
    columns = c;
    selects.push(c);
    return query;
  };
  query.eq = () => query;
  query.order = () => query;
  query.limit = () => query;
  query.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(answers.shift() ?? { data: [], error: null, columns }).then(resolve, reject);
  return query;
});

jest.mock("../../supabase", () => ({ supabase: { from: (...args: unknown[]) => mockFrom(...(args as [])) } }));

import { isMissingColumnError, listCampaigns } from "../marketingCampaignService";

const BRAND = "00000000-0000-4000-8000-0000000000b1";

beforeEach(() => {
  selects.length = 0;
  answers = [];
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

describe("#4962 listCampaigns before the migration", () => {
  it("asks for the deliverability columns first", async () => {
    answers = [{ data: [{ id: "c1" }], error: null }];
    const rows = await listCampaigns({ brand_id: BRAND });
    expect(rows).toEqual([{ id: "c1" }]);
    expect(selects).toHaveLength(1);
    expect(selects[0]).toContain("paced_at, held_at, stopped_at");
  });

  it("reads the base columns when a new column is missing (42703)", async () => {
    answers = [
      { data: null, error: { code: "42703", message: "column marketing_campaigns.paced_at does not exist" } },
      { data: [{ id: "c1", status: "sent" }], error: null },
    ];
    const rows = await listCampaigns({ brand_id: BRAND });
    expect(rows).toEqual([{ id: "c1", status: "sent" }]);
    expect(selects).toHaveLength(2);
    expect(selects[1]).not.toContain("paced_at");
    expect(selects[1]).toContain("failure_reason");
  });

  it("also falls back on the schema-cache code PGRST204", async () => {
    answers = [
      { data: null, error: { code: "PGRST204", message: "Could not find the 'held_at' column" } },
      { data: [], error: null },
    ];
    await expect(listCampaigns({ brand_id: BRAND })).resolves.toEqual([]);
    expect(selects).toHaveLength(2);
  });

  it("any other error still throws (no silent empty list)", async () => {
    answers = [{ data: null, error: { code: "42501", message: "permission denied" } }];
    await expect(listCampaigns({ brand_id: BRAND })).rejects.toMatchObject({ code: "42501" });
    expect(selects).toHaveLength(1);
  });

  it("classifies only missing-column errors", () => {
    expect(isMissingColumnError({ code: "42703" })).toBe(true);
    expect(isMissingColumnError({ code: "PGRST204" })).toBe(true);
    expect(isMissingColumnError({ message: "column marketing_campaigns.stopped_at does not exist" })).toBe(true);
    expect(isMissingColumnError({ code: "42501" })).toBe(false);
    expect(isMissingColumnError(null)).toBe(false);
  });
});
