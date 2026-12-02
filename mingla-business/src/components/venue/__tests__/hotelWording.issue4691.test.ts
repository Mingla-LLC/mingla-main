/**
 * #4691 — hotel wording from the live check: the type step names what a hotel
 * starts with, a new hotel starts open all day, the Menu's ordering choices
 * say "room", and the guest order bar names the scanned spot.
 */
import { venueTypePresetLine } from "../../brand/VenueCategoryPicker";
import { ORDER_MODE_OPTIONS, orderModeOptions } from "../OrderingModeCard";
import { allDayBrandHoursWeek, hoursAfterTypeChange } from "../../../utils/stayDefaultHours";
import { defaultBrandHoursWeek } from "../../../utils/venueBrandHours";
import {
  VENUE_ORDER_COUNTER_TITLE,
  venueOrderingBarCopy,
} from "../../../../../packages/brand-rendering/venueOrdering/VenueOrderingStickyBar";
import { venueOrderingFulfilmentLine } from "../../../../../packages/brand-rendering/venueOrdering/venueOrderingRules";
import type { VenueOrderingConfig } from "../../../../../packages/brand-rendering/venueOrdering/venueOrderingTypes";

jest.mock("../../ui/Toast", () => ({ Toast: () => null }));
jest.mock("expo-haptics", () => ({}));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: {} }));

describe("#4691 hotel wording", () => {
  test("the Stay type names Rooms and what it starts with, and names Room service apart", () => {
    const line = venueTypePresetLine("stay");
    expect(line.startsWith("Starts with Rooms, ")).toBe(true);
    expect(line).toContain("Menu");
    expect(line).not.toContain("Starts with Stays");
    expect(line).toMatch(/Room service once Mingla approves it\.$/);
    // Room service is approval-gated, so it is not in the "starts with" list.
    expect(line.split(".")[0]).not.toContain("Room service");
  });

  test("a restaurant's line is unchanged in shape", () => {
    const line = venueTypePresetLine("restaurant");
    expect(line.startsWith("Starts with ")).toBe(true);
    expect(line).not.toContain("Room service");
    expect(line).not.toContain("Table ordering");
  });

  test("picking Stay turns the untouched 9-to-5 week into all day, every day", () => {
    const hours = hoursAfterTypeChange(defaultBrandHoursWeek(), "stay");
    expect(hours).toEqual(allDayBrandHoursWeek());
    expect(hours?.every((d) => !d.isClosed && d.openTime === "00:00" && d.closeTime === "23:59")).toBe(true);
  });

  test("hours the host typed are never replaced", () => {
    const typed = defaultBrandHoursWeek().map((d) =>
      d.weekday === 0 ? { ...d, openTime: "07:00" } : d,
    );
    expect(hoursAfterTypeChange(typed, "stay")).toBeNull();
    expect(hoursAfterTypeChange(typed, "restaurant")).toBeNull();
  });

  test("switching from Stay to another type restores 9 to 5 only from the untouched all-day week", () => {
    expect(hoursAfterTypeChange(allDayBrandHoursWeek(), "restaurant")).toEqual(defaultBrandHoursWeek());
    expect(hoursAfterTypeChange(defaultBrandHoursWeek(), "restaurant")).toBeNull();
  });

  test("ordering choices say room for a hotel and stay as they were for tables", () => {
    expect(orderModeOptions("table")).toBe(ORDER_MODE_OPTIONS);
    const room = orderModeOptions("room");
    expect(room[0]).toEqual(expect.objectContaining({ mode: "table", label: "Brought to them", helper: "We bring it to the room they scanned." }));
    expect(room[2].helper).toBe("They choose when they order from a room.");
    expect(orderModeOptions("room or table")[0].helper).toBe("We bring it to the room or table they scanned.");
    for (const option of room) expect(option.helper).not.toMatch(/\btable\b/);
  });

  test("the guest order bar names the scanned spot, never 'your table'", () => {
    expect(venueOrderingBarCopy({ count: 0, totalCents: null, currency: null, spotLabel: "Room 104" }).title).toBe("Order for Room 104");
    expect(venueOrderingBarCopy({ count: 0, totalCents: null, currency: null, spotLabel: null }).title).toBe(VENUE_ORDER_COUNTER_TITLE);
  });

  test("an unlabelled room spot is 'your room'", () => {
    const config = {
      spot: { label: null, kind: "room_unit", servingMenuId: null },
      spotState: "ok",
      tableServiceEnabled: true,
      counterPickupEnabled: false,
    } as unknown as VenueOrderingConfig;
    expect(venueOrderingFulfilmentLine(config)).toBe("We'll bring it to your room.");
    const table = { ...config, spot: { label: null, kind: "table", servingMenuId: null } } as unknown as VenueOrderingConfig;
    expect(venueOrderingFulfilmentLine(table)).toBe("We'll bring it to your table.");
  });
});
