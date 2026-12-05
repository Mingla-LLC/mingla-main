/**
 * issue #3281 3d rework — tester adversarial cases for the shared stop card's map
 * tiles (StopSpine, used by buyer web, the Host preview and Explorer).
 *
 *   WITHHELD  a withheld stop whose payload still carries its street AND its exact
 *             coordinates (the Host's own preview data, or an older reader) gets
 *             no tile, the map builder is never asked for it, and its street is
 *             never printed
 *   UNKNOWN   a setting the app does not know ("PUBLIC", "hidden") is treated as
 *             withheld: no tile, no street
 *   NO PIN    a "Show address" stop with no street (exactPin false) gets no tile,
 *             even with coordinates; a stop without coordinates gets no tile
 *   LEGACY    a stop without a setting but with a street (a payload from before
 *             3d) keeps today's behaviour: its street and its tile
 *
 * FAILS-ON-REVERT: drop `guest.exactPin &&` from the tile condition (WITHHELD,
 * UNKNOWN and NO PIN red); drop the `stop.lat !== null && stop.lng !== null`
 * check (NO PIN red).
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("@mingla/offering-rendering/LucideIcons", () => ({
  Clock: () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ClockIconProbe"),
  MessageCircle: () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("MessageIconProbe"),
}));
jest.mock("@mingla/offering-rendering/StaticMapFrame", () => ({
  StaticMapImage: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("StaticMapProbe", props),
}));
jest.mock("@mingla/offering-rendering/CountAwareGallery", () => ({
  CountAwareGallery: () => null,
}));

import { StopSpine } from "@mingla/offering-rendering/StopSpine";
import type { ExperienceOfferingStop } from "@mingla/offering-rendering/experienceOfferingTypes";
import { createThemePalette, offeringSurfaceStyles } from "@mingla/offering-rendering/themePalette";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TR = require("react-test-renderer") as {
  act: (fn: () => void) => void;
  create: (node: React.ReactElement) => {
    root: {
      findAll: (
        p: (n: { type: unknown; props: Record<string, unknown> }) => boolean,
      ) => Array<{ type: unknown; props: Record<string, unknown>; children: unknown[] }>;
    };
    unmount: () => void;
  };
};

const stop = (
  n: number,
  visibility: string | undefined,
  address: string | null,
  withPin = true,
): ExperienceOfferingStop =>
  ({
    id: `s${n}`,
    stopOrder: n,
    placeName: `Place ${n}`,
    address,
    areaLine: "Lagos Island, NG",
    ...(visibility === undefined ? {} : { addressVisibility: visibility }),
    lat: withPin ? 6.45 + n / 100 : null,
    lng: withPin ? 3.39 + n / 100 : null,
    description: null,
    startTime: null,
    startOffsetMinutes: null,
    media: [],
  }) as unknown as ExperienceOfferingStop;

const render = (stops: ExperienceOfferingStop[]) => {
  const palette = createThemePalette({ preset: "midnight" } as never);
  const asked: string[] = [];
  let tree!: ReturnType<typeof TR.create>;
  TR.act(() => {
    tree = TR.create(
      <StopSpine
        stops={stops}
        palette={palette}
        surface={offeringSurfaceStyles(palette)}
        fontFamily="System"
        variant="phone"
        formatStopTime={() => null}
        stopMapUrl={(s: ExperienceOfferingStop) => {
          asked.push(s.id);
          return `https://maps.test/${s.id}`;
        }}
      />,
    );
  });
  const text = tree.root
    .findAll((n) => n.type === "Text")
    .flatMap((n) => n.children)
    .filter((c): c is string => typeof c === "string")
    .join(" | ");
  const tiles = tree.root.findAll((n) => n.type === "StaticMapProbe").map((n) => n.props.uri);
  return { tree, asked, text, tiles };
};

describe("#3281 3d tester: map tiles only for Show address stops", () => {
  test("WITHHELD: street and exact pin present, no tile and no street", () => {
    const { tree, asked, text, tiles } = render([
      stop(0, "after_booking", "1 Hidden Lane"),
      stop(1, "host_sends", "2 Secret Gate"),
    ]);
    expect(asked).toEqual([]);
    expect(tiles).toEqual([]);
    expect(text).not.toContain("1 Hidden Lane");
    expect(text).not.toContain("2 Secret Gate");
    tree.unmount();
  });

  test("UNKNOWN: a setting the app does not know is withheld", () => {
    const { tree, asked, text, tiles } = render([
      stop(0, "PUBLIC", "3 Shouty Road"),
      stop(1, "hidden", "4 Future Road"),
    ]);
    expect(asked).toEqual([]);
    expect(tiles).toEqual([]);
    expect(text).not.toContain("3 Shouty Road");
    expect(text).not.toContain("4 Future Road");
    tree.unmount();
  });

  test("NO PIN: no street or no coordinates, no tile", () => {
    const { tree, asked, tiles } = render([
      stop(0, "public", null),
      stop(1, "public", "5 Open Road", false),
      stop(2, "public", "6 Open Road"),
    ]);
    expect(asked).toEqual(["s2"]);
    expect(tiles).toEqual(["https://maps.test/s2"]);
    tree.unmount();
  });

  test("LEGACY: no setting with a street keeps its street and its tile", () => {
    const { tree, asked, text, tiles } = render([stop(0, undefined, "7 Old Road")]);
    expect(asked).toEqual(["s0"]);
    expect(tiles).toEqual(["https://maps.test/s0"]);
    expect(text).toContain("7 Old Road");
    tree.unmount();
  });
});
