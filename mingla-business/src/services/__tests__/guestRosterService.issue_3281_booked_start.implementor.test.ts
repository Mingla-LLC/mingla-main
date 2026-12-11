/**
 * issue #3281 item 7 — booked starts come from biz_guest_roster_list itself, so
 * the server can search, sort and page by them. The service makes one call,
 * passes the booked_start sort through, and never reads orders on the side.
 */
const mockRpc = jest.fn();
const mockFrom = jest.fn(() => {
  throw new Error("the roster must not read orders on the side");
});

jest.mock("../supabase", () => ({
  supabase: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    from: (...args: unknown[]) => mockFrom(...(args as [])),
  },
}));

// eslint-disable-next-line import/first
import { fetchGuestRoster } from "../guestRosterService";

const page = (rows: Array<Record<string, unknown>>) => ({
  rows,
  summary: { all: rows.length },
  nextCursor: null,
  staleAfter: "2026-12-10T05:00:30Z",
  canBulkActions: false,
  canExport: false,
});

beforeEach(() => {
  mockRpc.mockReset();
  mockFrom.mockClear();
});

describe("issue #3281 item 7 — server booked starts on the guest roster", () => {
  it("returns the server's bookedStarts unchanged and reads nothing else", async () => {
    const rows = [
      { rosterKey: "order:a", orderIds: ["a"], bookedStarts: ["2026-12-11T03:30:00+00:00"] },
      { rosterKey: "person:b", orderIds: ["b1", "b2"], bookedStarts: ["2026-12-12T01:00:00+00:00", "2026-12-12T20:00:00+00:00"] },
      { rosterKey: "order:c", orderIds: ["c"], bookedStarts: [] },
    ];
    mockRpc.mockResolvedValue({ data: page(rows), error: null });
    const result = await fetchGuestRoster({ eventId: "event-1", filter: "all", search: "", sort: "booked_start" });
    expect(result.rows).toEqual(rows);
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  it("sends the booked_start sort and a booked-time search to the roster", async () => {
    mockRpc.mockResolvedValue({ data: page([]), error: null });
    await fetchGuestRoster({ eventId: "event-1", filter: "confirmed", search: "  7:30 pm ", sort: "booked_start" });
    expect(mockRpc).toHaveBeenCalledWith("biz_guest_roster_list", {
      p_event_id: "event-1",
      p_filter: "confirmed",
      p_search: "7:30 pm",
      p_sort: "booked_start",
      p_cursor: null,
      p_limit: 100,
    });
  });

  it("keeps a row without bookedStarts as it came (a server before item 7)", async () => {
    const rows = [{ rosterKey: "order:a", orderIds: ["a"] }];
    mockRpc.mockResolvedValue({ data: page(rows), error: null });
    const result = await fetchGuestRoster({ eventId: "event-1", filter: "all", search: "", sort: "name_asc" });
    expect(result.rows[0]).not.toHaveProperty("bookedStarts");
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("surfaces a refused sort as the roster's own error", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "guest_roster_filter_invalid" } });
    await expect(
      fetchGuestRoster({ eventId: "event-1", filter: "all", search: "", sort: "booked_start" }),
    ).rejects.toMatchObject({ message: "guest_roster_filter_invalid" });
  });
});
