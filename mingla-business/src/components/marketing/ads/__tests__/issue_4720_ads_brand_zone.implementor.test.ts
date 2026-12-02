/**
 * #4720 item 5 — the ad builder read a venue or brand page (no zone of its
 * own from `ad_advertisable_pages`) in the viewer's device zone, so a Lagos
 * brand saw New York days on a US laptop. The builder now reads such a page
 * in the brand's saved zone (`brands.default_timezone`).
 *
 * 2026-12-05T23:30Z is Sat 5 Dec in New York and Sun 6 Dec in Lagos, so every
 * assertion below is the Lagos day whatever zone this process runs in.
 */
import { describe, expect, it } from "@jest/globals";

import { hostAdPageDate } from "../hostAdPageLabels";
import {
  hostAdDayBoundaryIso,
  hostAdDayOf,
  hostAdPageZone,
  hostAdScheduleIsos,
  hostAdScheduleLimit,
} from "../hostAdBuilderRules";

const LATE_UTC = "2026-12-05T23:30:00.000Z";

describe("#4720 hostAdPageZone", () => {
  it("a venue page with no zone on a Lagos brand reads in Lagos", () => {
    const zone = hostAdPageZone(null, "Africa/Lagos");
    expect(zone).toBe("Africa/Lagos");
    expect(hostAdDayOf(LATE_UTC, zone)).toBe("2026-12-06");
    expect(hostAdPageDate(LATE_UTC, zone)).toBe("Sun 6 Dec");
  });

  it("a dated page keeps its own zone over the brand's", () => {
    expect(hostAdPageZone("America/New_York", "Africa/Lagos")).toBe("America/New_York");
    expect(hostAdDayOf(LATE_UTC, hostAdPageZone("America/New_York", "Africa/Lagos"))).toBe(
      "2026-12-05",
    );
  });

  it("an unknown page zone falls to the brand; neither known falls to the viewer (null)", () => {
    expect(hostAdPageZone("Not/AZone", "Africa/Lagos")).toBe("Africa/Lagos");
    expect(hostAdPageZone(undefined, "")).toBeNull();
    expect(hostAdPageZone(null, null)).toBeNull();
    expect(hostAdPageZone(null, "Not/AZone")).toBeNull();
  });

  it("the schedule a Lagos venue sends starts and ends on Lagos days", () => {
    const zone = hostAdPageZone(null, "Africa/Lagos");
    const venue = { last_bookable_at: null, timezone: zone };
    const limit = hostAdScheduleLimit(venue, (iso) => hostAdPageDate(iso, zone));
    expect(limit).toBeNull();
    const sent = hostAdScheduleIsos("2026-12-06", "2026-12-07", limit, zone);
    expect(sent.startsAt).toBe(hostAdDayBoundaryIso("2026-12-06", "start", "Africa/Lagos"));
    // Lagos midnight is 23:00 UTC the day before.
    expect(sent.startsAt).toBe("2026-12-05T23:00:00.000Z");
    expect(sent.endsAt).toBe("2026-12-07T22:59:59.999Z");
  });
});
