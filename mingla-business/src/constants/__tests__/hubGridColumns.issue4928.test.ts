// MINGLA-INVARIANT: I-4928-HUB-GRID-FITS-WIDTH | issue #4928 | Hub desktop grids never draw a card narrower than DESKTOP_HUB_CARD_MIN_WIDTH; columns = clamp(floor(width / min), 1, 4).
import {
  DESKTOP_HUB_CARD_MIN_WIDTH,
  DESKTOP_HUB_GRID_COLUMNS,
  hubGridColumns,
} from "../desktopLayout";

describe("hubGridColumns (#4928)", () => {
  it.each([
    [1040, 3],
    [1400, 4],
    [700, 2],
    [300, 1],
    [0, 1],
    [-50, 1],
    [5000, 4],
  ])("width %i -> %i columns", (w, cols) => {
    expect(hubGridColumns(w)).toBe(cols);
  });

  it("never yields a card narrower than the minimum (when 1+ fit)", () => {
    for (let w = DESKTOP_HUB_CARD_MIN_WIDTH; w < 3000; w += 17) {
      expect(w / hubGridColumns(w)).toBeGreaterThanOrEqual(
        DESKTOP_HUB_CARD_MIN_WIDTH,
      );
    }
  });

  it("keeps 4 as the maximum", () => {
    expect(DESKTOP_HUB_GRID_COLUMNS).toBe(4);
  });
});

// #4969: Home "Recently opened" uses the same column rule as the Hub (it used a fixed 25% cell).
describe("Recent grid (#4969)", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("fs") as typeof import("fs");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require("path") as typeof import("path");
  it("calls useHubGridColumns, so the min card width and the 4-column cap hold", () => {
    const home = fs.readFileSync(path.resolve(__dirname, "../../../app/(tabs)/home.tsx"), "utf8");
    expect(home).toMatch(/useHubGridColumns\(\)/);
    expect(home).toMatch(/width: recentGrid\.cellWidth/);
  });
});
