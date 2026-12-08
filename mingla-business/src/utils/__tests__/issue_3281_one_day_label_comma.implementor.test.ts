/**
 * issue #3281 — "Make this a one-day event?" read "Sat,, 12 Dec" on Android
 * (live check, 8 Dec 2026): Android's Intl formats en-GB short dates as
 * "Sat, 12 Dec", web as "Sat 12 Dec". The sheet's day label must read
 * "Sat, 12 Dec" for both and never carry a double comma.
 */
import { commaAfterWeekday } from "../eventDateDisplay";

describe("issue #3281 commaAfterWeekday", () => {
  it.each([
    ["Sat 12 Dec", "Sat, 12 Dec"],
    ["Sat, 12 Dec", "Sat, 12 Dec"],
    ["Sun,  13 Dec", "Sun, 13 Dec"],
  ])("formats %p as %p", (raw, expected) => {
    expect(commaAfterWeekday(raw)).toBe(expected);
  });

  it("never doubles the comma", () => {
    expect(commaAfterWeekday("Sat, 12 Dec")).not.toContain(",,");
  });
});
