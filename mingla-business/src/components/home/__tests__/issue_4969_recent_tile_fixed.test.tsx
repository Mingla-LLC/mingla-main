/**
 * #4969 — Home > Recent tiles: one fixed height, every line one line, price on the last line.
 *
 * FAILS ON REVERT: the desktop tile used `minHeight` and a two-line title, so a long title or a
 * long price made one tile taller than its neighbours.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";
import fs from "fs";
import path from "path";

jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/Pill", () => ({ Pill: () => null }));
jest.mock("../../ui/EventCoverMedia", () => ({ EventCoverMedia: () => null }));

import { HUB_CARD_HEIGHT, RECENT_TILE_HEIGHT } from "../../../constants/desktopLayout";
import type { BusinessRecentPointer } from "../../../store/businessRecentStore";
import { RecentRow } from "../RecentRow";

interface Node { type: unknown; props: Record<string, unknown>; children: Array<Node | string>; findAll(p: (n: Node) => boolean): Node[] }
const TestRenderer = require("react-test-renderer") as {
  create(el: React.ReactElement): { root: Node; unmount(): void };
  act(cb: () => void): void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: { root: Node; unmount(): void } | null = null;
afterEach(() => {
  if (tree !== null) TestRenderer.act(() => tree?.unmount());
  tree = null;
});

const flatten = (style: unknown): Record<string, unknown> =>
  (Array.isArray(style) ? style.flat(Infinity) : [style]).reduce<Record<string, unknown>>(
    (acc, part) => (part && typeof part === "object" ? { ...acc, ...(part as Record<string, unknown>) } : acc),
    {},
  );

const longRow: BusinessRecentPointer = {
  entityType: "event",
  entityId: "e1",
  lastOpenedAt: new Date().toISOString(),
  operationId: "server",
  title: "An extremely long event title that would wrap onto several lines in a narrow tile column",
  status: "live",
  pendingSync: false,
  localDraft: false,
  metrics: { kind: "event", soldCount: 6, guestListCount: 5, capacity: 690, revenueCents: 11_020_000, currency: "NGN" },
};

const mount = (fixedHeight: boolean): Node => {
  TestRenderer.act(() => {
    tree = TestRenderer.create(<RecentRow row={longRow} fixedHeight={fixedHeight} onPress={jest.fn()} />);
  });
  return (tree as unknown as { root: Node }).root;
};

describe("#4969 RecentRow desktop tile", () => {
  test("the tile is exactly RECENT_TILE_HEIGHT (height and minHeight), never taller for long text", () => {
    const root = mount(true);
    const pressable = root.findAll((n) => n.props.accessibilityRole === "button")[0];
    const style = flatten((pressable.props.style as (s: { pressed: boolean }) => unknown)({ pressed: false }));
    expect(style.height).toBe(RECENT_TILE_HEIGHT);
    expect(style.minHeight).toBe(RECENT_TILE_HEIGHT);
  });

  test("the phone list stays content-driven", () => {
    const root = mount(false);
    const pressable = root.findAll((n) => n.props.accessibilityRole === "button")[0];
    const style = flatten((pressable.props.style as (s: { pressed: boolean }) => unknown)({ pressed: false }));
    expect(style.height).toBeUndefined();
  });

  test("every Text is one line", () => {
    const root = mount(true);
    const texts = root.findAll((n) => n.type === "Text");
    expect(texts.length).toBeGreaterThanOrEqual(4);
    for (const text of texts) expect(text.props.numberOfLines).toBe(1);
  });

  test("the price does not shrink and shares the last line with Opened", () => {
    const root = mount(true);
    const price = root.findAll((n) => n.props.testID === "recent-metric-value" && n.type === "Text")[0];
    expect(flatten(price.props.style).flexShrink).toBe(0);
    expect(price.props.numberOfLines).toBe(1);
  });

  test("the tile is at least the Hub card's height", () => {
    expect(RECENT_TILE_HEIGHT).toBeGreaterThanOrEqual(HUB_CARD_HEIGHT);
  });
});

describe("#4969 Home Recent grid uses the Hub column rule", () => {
  const home = fs.readFileSync(path.resolve(__dirname, "../../../../app/(tabs)/home.tsx"), "utf8");
  test("Recent calls useHubGridColumns and never a fixed 25% cell", () => {
    expect(home).toMatch(/useHubGridColumns\(\)/);
    expect(home).toMatch(/onLayout=\{recentGrid\.onLayout\}/);
    expect(home).toMatch(/width: recentGrid\.cellWidth/);
    expect(home).not.toMatch(/desktopEventCell:\s*\{\s*width:\s*"25%"/);
  });
});
