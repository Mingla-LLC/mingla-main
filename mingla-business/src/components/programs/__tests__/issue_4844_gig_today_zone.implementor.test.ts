/**
 * #4844 follow-up (live check, 11 Dec 2026) — three gig-form bugs:
 *  1. The brief's "today" was the device's day while gig_save used the UTC
 *     day, so a New York host at 8 PM could not post with the shoot blank.
 *     Both now use the listing's zone (todayInZone / issue_4844_listing_zone).
 *  2. The date pickers greyed out days by the device's zone; they now get the
 *     listing's zone.
 *  3. A closed gig's empty Interested tab said "Your gig is live".
 */
import * as fs from "fs";
import * as path from "path";

import { gigNoInterestCopy, todayInZone } from "../../../utils/creatorProgramFormat";

describe("#4844 todayInZone — the listing's day, not the device's", () => {
  // 01:10 UTC on 11 Dec = 8:10 PM on 10 Dec in New York, 2:10 AM on 11 Dec in Lagos.
  const now = new Date("2026-12-11T01:10:00.000Z");

  it("reads the day in the given zone", () => {
    expect(todayInZone("America/New_York", now)).toBe("2026-12-10");
    expect(todayInZone("Africa/Lagos", now)).toBe("2026-12-11");
    expect(todayInZone("UTC", now)).toBe("2026-12-11");
    expect(todayInZone("Pacific/Kiritimati", new Date("2026-12-10T12:00:00.000Z"))).toBe("2026-12-11");
  });

  it("falls back to the device's day for a missing or unknown zone", () => {
    const local = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    expect(todayInZone(null, now)).toBe(local(now));
    expect(todayInZone("", now)).toBe(local(now));
    expect(todayInZone("Not/AZone", now)).toBe(local(now));
  });
});

describe("#4844 gig brief editor uses the listing's zone for dates", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../../creators/screens/GigBriefEditorScreen.tsx"),
    "utf8",
  );

  it("takes today from the listing zone, not the device", () => {
    expect(source).toMatch(/const today = todayInZone\(timesZone\)/);
    expect(source).not.toMatch(/toIsoDay\(new Date\(\)\)/);
  });

  it("passes the listing zone to both date pickers", () => {
    const dateFields = source.match(/<DateField[\s\S]*?\/>/g) ?? [];
    expect(dateFields.length).toBe(2);
    for (const field of dateFields) expect(field).toMatch(/timeZone=\{timesZone\}/);
  });
});

describe("#4844 gigNoInterestCopy — only an open gig says it is live", () => {
  it("open gig keeps the reach copy", () => {
    const copy = gigNoInterestCopy({ status: "open", verified_creator_count: 3, city_name: "Lagos" });
    expect(copy.title).toBe("Your gig is live");
    expect(copy.body).toBe("Your gig is live. 3 verified creators in Lagos can see it.");
  });

  it.each(["closed", "filled", "cancelled", "draft"])("a %s gig never says live", (status) => {
    const copy = gigNoInterestCopy({ status, verified_creator_count: 3, city_name: "Lagos" });
    expect(`${copy.title} ${copy.body}`).not.toMatch(/live/i);
  });

  it("a closed gig says it is closed", () => {
    expect(gigNoInterestCopy({ status: "closed" }).title).toBe("This gig is closed");
  });

  it("the applicants screen uses it for the empty Interested tab", () => {
    const screen = fs.readFileSync(
      path.join(__dirname, "../../creators/screens/GigApplicantsScreen.tsx"),
      "utf8",
    );
    expect(screen).toMatch(/title=\{gigNoInterestCopy\(gig\)\.title\}/);
    expect(screen).not.toMatch(/title="Your gig is live"/);
  });
});
