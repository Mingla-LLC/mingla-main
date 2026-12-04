/**
 * #4607 C.2.2 — a Mingla website's "Reserve this room" opens the venue's
 * Private hire tab with that space (`?tab=hire&space=<id>&src=site`). The
 * page re-validates the id and ignores anything else; a space the hire offer
 * does not list (another venue's, or a stale one) is never picked.
 */
import { venuePrefill } from "../bookingPrefill";
import { autoPickPlace } from "../../components/venue/offers/useHireSelection";

const SPACE = "aaaaaaaa-bbbb-4ccc-8ddd-000000004607";
const OTHER = "aaaaaaaa-bbbb-4ccc-8ddd-000000009999";

describe("#4607 the website's room link", () => {
  it("reads a valid space id (lower-cased) and leaves the tab to the route", () => {
    expect(venuePrefill({ tab: "hire", space: SPACE.toUpperCase(), src: "site" })).toMatchObject({ space: SPACE, tab: null });
  });

  it("adversarial: an invalid space is ignored", () => {
    expect(venuePrefill({ space: "../../admin" }).space).toBeNull();
    expect(venuePrefill({ space: "1; drop table" }).space).toBeNull();
    expect(venuePrefill({ space: "" }).space).toBeNull();
    expect(venuePrefill({ space: [SPACE, OTHER] }).space).toBe(SPACE);
  });

  it("preselects the named space when it is free for the group", () => {
    const free = [
      { priceOptionId: "opt-a", spaceId: OTHER },
      { priceOptionId: "opt-b", spaceId: SPACE },
    ];
    expect(autoPickPlace(free, SPACE)).toBe("opt-b");
  });

  it("adversarial: a space this venue's offer does not list (foreign or taken) is ignored", () => {
    const free = [
      { priceOptionId: "opt-a", spaceId: OTHER },
      { priceOptionId: "opt-c", spaceId: null },
    ];
    expect(autoPickPlace(free, SPACE)).toBeNull();
    expect(autoPickPlace([{ priceOptionId: "opt-only", spaceId: OTHER }], SPACE)).toBe("opt-only");
    expect(autoPickPlace([], SPACE)).toBeNull();
    expect(autoPickPlace([{ priceOptionId: "opt-only", spaceId: OTHER }], null)).toBe("opt-only");
  });
});
