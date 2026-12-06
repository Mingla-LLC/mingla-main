/**
 * issue #3281 — the experience editor reads stored times on the experience's
 * own clock. Production 2026-12-06: a Lagos experience (18:00–22:00, stored as
 * 17:00Z–21:00Z) opened at 12:00–16:00 in a browser on UTC-5, so saving any
 * change was refused as a date change ("1 buyer already booked"); with no
 * buyers the save would have moved the schedule six hours.
 *
 * Every expectation here holds on any device zone (CI workers share one clock),
 * so the read is proven to follow the experience's zone, not the device's.
 */
import { describe, expect, test } from "@jest/globals";

import { seedDateTimeInZone } from "../experienceWhenSeedSource";

describe("#3281 editor seeds times on the experience's clock", () => {
  test("the same instant reads on each experience's own clock (New York gave 12:00)", () => {
    expect(seedDateTimeInZone("2026-12-10T17:00:00.000Z", "America/New_York")).toEqual({
      date: "2026-12-10",
      time: "12:00",
    });
    expect(seedDateTimeInZone("2026-12-10T17:00:00.000Z", "UTC").time).toBe("17:00");
  });

  test("a Lagos master 17:00Z–21:00Z seeds 2026-12-10 18:00–22:00", () => {
    expect(seedDateTimeInZone("2026-12-10T17:00:00.000Z", "Africa/Lagos")).toEqual({
      date: "2026-12-10",
      time: "18:00",
    });
    expect(seedDateTimeInZone("2026-12-10T21:00:00.000Z", "Africa/Lagos").time).toBe("22:00");
  });

  test("the date follows the experience's zone across midnight", () => {
    // 23:30Z on the 9th is 00:30 on the 10th in Lagos, 18:30 on the 9th in New York.
    expect(seedDateTimeInZone("2026-12-09T23:30:00.000Z", "Africa/Lagos")).toEqual({
      date: "2026-12-10",
      time: "00:30",
    });
    expect(seedDateTimeInZone("2026-12-09T23:30:00.000Z", "America/New_York")).toEqual({
      date: "2026-12-09",
      time: "18:30",
    });
  });

  test("an unknown zone falls back to the device clock; a bad instant stays blank", () => {
    const device = new Date("2026-12-10T17:00:00.000Z");
    const pad = (n: number): string => String(n).padStart(2, "0");
    expect(seedDateTimeInZone("2026-12-10T17:00:00.000Z", "")).toEqual({
      date: `${device.getFullYear()}-${pad(device.getMonth() + 1)}-${pad(device.getDate())}`,
      time: `${pad(device.getHours())}:${pad(device.getMinutes())}`,
    });
    expect(seedDateTimeInZone("not a date", "Africa/Lagos")).toEqual({ date: "", time: "00:00" });
  });

  test("the editor seeds every stored date through the zone read", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("node:fs") as typeof import("node:fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("node:path") as typeof import("node:path");
    const src = fs.readFileSync(
      path.join(__dirname, "../../../app/experience/[id]/edit.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/getHours\(\)|getFullYear\(\)|isoToLocal/);
    expect(src.match(/seedDateTimeInZone\([^)]*, exp\.timezone\)/g)?.length).toBe(6);
  });
});
