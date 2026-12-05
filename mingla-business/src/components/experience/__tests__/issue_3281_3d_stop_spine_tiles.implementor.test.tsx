/**
 * issue #3281 3d rework (Seth's design items) — the shared stop card on the
 * public experience page (buyer web, Host preview and Explorer all render this
 * StopSpine).
 *
 *   TILES   every "Show address" stop with a pin gets its own small map tile,
 *           not only stop 1; "Share after booking" and "I'll send it" stops
 *           never do (the URL builder is never even asked for them), even when
 *           a payload still carries their coordinates.
 *   ICONS   the withheld line carries its drawn icon: a clock for "Address
 *           shared after you book", a speech bubble for "Your host will send
 *           the meeting point"; a shown street has none.
 *   NONE    without a map builder (older callers) no tile is drawn.
 *
 * FAILS-ON-REVERT: drop `guest.exactPin &&` from the tile condition (TILES
 * red: a withheld stop asks for a map); delete the <StaticMapImage> in the
 * stop card (TILES red); delete the notice icon (ICONS red).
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
    root: { findAll: (p: (n: { type: unknown; props: Record<string, unknown> }) => boolean) => Array<{ type: unknown; props: Record<string, unknown> }> };
    unmount: () => void;
  };
};

const stop = (
  n: number,
  name: string,
  visibility: "public" | "after_booking" | "host_sends",
  address: string | null,
): ExperienceOfferingStop =>
  ({
    id: `s${n}`,
    stopOrder: n,
    placeName: name,
    address,
    areaLine: "Lagos Island, NG",
    addressVisibility: visibility,
    // A payload may still carry a pin for a withheld stop (older reader): the
    // spine must not draw it.
    lat: 6.45 + n / 100,
    lng: 3.39 + n / 100,
    description: null,
    startTime: null,
    startOffsetMinutes: null,
    media: [],
  }) as unknown as ExperienceOfferingStop;

const STOPS = [
  stop(0, "Harbour steps", "public", "1 Marina Road"),
  stop(1, "Back bar", "after_booking", null),
  stop(2, "Rooftop", "public", "9 Broad Street"),
  stop(3, "Secret garden", "host_sends", null),
];

const render = (withMaps: boolean) => {
  const palette = createThemePalette({ preset: "midnight" } as never);
  const asked: string[] = [];
  let tree!: ReturnType<typeof TR.create>;
  TR.act(() => {
    tree = TR.create(
      <StopSpine
        stops={STOPS}
        palette={palette}
        surface={offeringSurfaceStyles(palette)}
        fontFamily="System"
        variant="phone"
        formatStopTime={() => null}
        {...(withMaps
          ? {
              stopMapUrl: (s: ExperienceOfferingStop) => {
                asked.push(s.id);
                return `https://maps.test/${s.id}`;
              },
            }
          : {})}
      />,
    );
  });
  return { tree, asked };
};

describe("#3281 3d the shared stop card", () => {
  test("TILES: a map tile for each Show address stop, never for a withheld one", () => {
    const { tree, asked } = render(true);
    expect(asked).toEqual(["s0", "s2"]);
    const tiles = tree.root.findAll((n) => n.type === "StaticMapProbe");
    expect(tiles.map((t) => t.props.testID)).toEqual(["stop-spine-map-1", "stop-spine-map-3"]);
    expect(tiles.map((t) => t.props.uri)).toEqual(["https://maps.test/s0", "https://maps.test/s2"]);
    tree.unmount();
  });

  test("ICONS: a clock on 'shared after you book', a bubble on 'your host will send'", () => {
    const { tree } = render(true);
    const iconFor = (position: number): string[] =>
      tree.root
        .findAll((n) => n.props.testID === `stop-spine-notice-icon-${position}`)
        .slice(0, 1)
        .flatMap((box) =>
          (box as unknown as { findAll: typeof tree.root.findAll })
            .findAll((n) => n.type === "ClockIconProbe" || n.type === "MessageIconProbe")
            .map((n) => String(n.type)),
        );
    expect(iconFor(2)).toEqual(["ClockIconProbe"]);
    expect(iconFor(4)).toEqual(["MessageIconProbe"]);
    expect(iconFor(1)).toEqual([]);
    tree.unmount();
  });

  test("NONE: no map builder, no tiles", () => {
    const { tree, asked } = render(false);
    expect(asked).toEqual([]);
    expect(tree.root.findAll((n) => n.type === "StaticMapProbe")).toHaveLength(0);
    tree.unmount();
  });
});
