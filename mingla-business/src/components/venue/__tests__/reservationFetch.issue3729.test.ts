/**
 * #3729 — the Host reservations fetch asks for joined_table_ids and maps it.
 */
import { describe, expect, jest, test } from "@jest/globals";

const mockSelect = jest.fn<(columns: string) => void>();
const mockRows: unknown[] = [
  {
    id: "grp",
    brand_id: "brand",
    venue_id: "venue",
    table_id: "m1",
    joined_table_ids: ["m2", "t1"],
    reserved_for: "2026-08-27T13:00:00.000Z",
    party_size: 9,
    status: "confirmed",
    source: "mingla",
    created_via: "consumer",
    payment_status: "none",
    created_at: "2026-08-01T00:00:00.000Z",
  },
];

jest.mock("../../../services/supabase", () => {
  const chain: Record<string, unknown> = {};
  chain.select = (columns: string) => {
    mockSelect(columns);
    return chain;
  };
  chain.eq = () => chain;
  chain.order = () => chain;
  chain.returns = () => Promise.resolve({ data: mockRows, error: null });
  return { __esModule: true, supabase: { from: () => chain } };
});
jest.mock("../../../services/sourceRefundService", () => ({
  __esModule: true,
  listSourceRefundSummaries: () => Promise.resolve([]),
}));
jest.mock("../../../context/AuthContext", () => ({
  __esModule: true,
  useAuth: () => ({ isAuthReady: true }),
}));

import { fetchVenueReservations } from "../../../hooks/useVenueReservations";

describe("#3729 reservations fetch", () => {
  test("selects joined_table_ids and maps it to joinedTableIds", async () => {
    const out = await fetchVenueReservations("brand", "venue");
    expect(mockSelect.mock.calls[0]?.[0]).toContain("joined_table_ids");
    expect(out[0]?.tableId).toBe("m1");
    expect(out[0]?.joinedTableIds).toEqual(["m2", "t1"]);
  });
});
