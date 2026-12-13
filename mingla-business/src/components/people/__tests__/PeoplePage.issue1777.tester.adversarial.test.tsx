import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";

const page = readFileSync(path.resolve(__dirname, "../PeoplePage.tsx"), "utf8");

describe("#1777 tester adversarial People ownership", () => {
  test("Circle is never sourced from Book contacts or fabricated counts", () => {
    expect(page.match(/useBrandCircleReach\(/g)).toHaveLength(2);
    // #4764: the end anchor used to hard-code an indent the file never had, so
    // indexOf returned -1 and the slice ran to the end of the file (every later
    // sheet counted as "Circle"). Anchor on the Groups block whatever its indent,
    // and fail loudly if either anchor goes missing.
    const circleStart = page.indexOf("<CircleReachBlock");
    const circleEnd = page.search(/<PeopleBlock\s+title="Groups"/);
    expect(circleStart).toBeGreaterThan(-1);
    expect(circleEnd).toBeGreaterThan(circleStart);
    const circleSource = page.slice(circleStart, circleEnd);
    expect(circleSource).not.toMatch(/contacts|email|phone|estimatedReach|followersCount|extendedCircleCount/);
    expect(page).toContain('query={circleOpen==="extended"?circleExtended:circleFollowers}');
  });

  test("closing the authority gate closes an open sheet and removes previous-brand reach", () => {
    expect(page).toContain('kind==="featureLoading"||kind==="featureOff"');
    expect(page).toContain('useBrandCircleReach(brand?.id??null,"follower"');
    expect(page).toContain("onClose={closeCircle}");
  });
});
