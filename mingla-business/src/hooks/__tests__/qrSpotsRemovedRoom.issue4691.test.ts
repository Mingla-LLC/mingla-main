/**
 * #4691 — a removed room's QR code left the QR spots sheet listing it as
 * "Not printing · Choose which kitchen serves this room · Set up" (found in the
 * live check of PR #4714, 3 Dec 2026). The room is archived, its spot row is
 * kept switched off, and the sheet must not offer it any more.
 */
import { fetchQrSpots, isListedQrSpotRow } from "../useQrSpots";

const mockCalls: { select?: string } = {};
let mockRows: unknown[] = [];

jest.mock("../../services/supabase", () => {
  const builder: Record<string, unknown> = {};
  const chain = (): Record<string, unknown> => builder;
  builder.select = (columns: string) => {
    mockCalls.select = columns;
    return builder;
  };
  builder.eq = chain;
  builder.order = chain;
  builder.returns = () => Promise.resolve({ data: mockRows, error: null });
  return { supabase: { from: () => builder } };
});
jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));

const row = (label: string, kind: string, unit: { status: string } | null) => ({
  id: `spot-${label}`,
  brand_id: "brand-1",
  venue_id: "venue-1",
  kind,
  venue_table_id: kind === "table" ? `table-${label}` : null,
  stay_unit_id: kind === "room_unit" ? `unit-${label}` : null,
  zone: null,
  label,
  serving_venue_id: "venue-1",
  serving_menu_id: null,
  code: `code-${label}`,
  is_active: unit?.status !== "archived",
  auto_provisioned: true,
  sort_order: 0,
  last_printed_at: null,
  stay_unit: unit,
});

describe("#4691 QR spots sheet leaves out removed rooms", () => {
  it("reads each room's status with the spots", async () => {
    mockRows = [];
    await fetchQrSpots("brand-1");
    expect(mockCalls.select).toContain("stay_unit:stay_units(status)");
  });

  it("lists live and out-of-service rooms and tables, never a removed room", async () => {
    mockRows = [
      row("Room 101", "room_unit", { status: "active" }),
      row("Room 120", "room_unit", { status: "archived" }),
      row("Room 105", "room_unit", { status: "out_of_service" }),
      row("Table 4", "table", null),
    ];
    const spots = await fetchQrSpots("brand-1");
    expect(spots.map((spot) => spot.label)).toEqual(["Room 101", "Room 105", "Table 4"]);
  });

  it("keeps a room whose status the team cannot read", () => {
    expect(isListedQrSpotRow({ stay_unit: null })).toBe(true);
    expect(isListedQrSpotRow({ stay_unit: { status: "archived" } })).toBe(false);
  });
});
