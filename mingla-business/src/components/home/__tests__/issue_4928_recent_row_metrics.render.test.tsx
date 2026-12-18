/**
 * #4928 — Home > Recent tiles show how each item is selling, like its Hub card.
 *
 *   R1  event: "6 sold · 5 guest list / 690", bar at 2%, revenue on the right
 *   R2  event with no finite capacity: label only, no bar; zero revenue still shows
 *   R3  RSVP: "4 / 40 going", no bar, no value
 *   R4  experience / trip: Hub offering metric, revenue only when above zero
 *   R5  venue, draft and missing/bad metrics: no metric; "Opened ..." stays last
 *
 * FAILS ON REVERT: without the metric line the sold label never renders.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/Pill", () => ({ Pill: () => null }));
jest.mock("../../ui/EventCoverMedia", () => ({ EventCoverMedia: () => null }));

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
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(""));

const row = (patch: Partial<BusinessRecentPointer>): BusinessRecentPointer => ({
  entityType: "event",
  entityId: "e1",
  lastOpenedAt: new Date().toISOString(),
  operationId: "server",
  title: "Rooftop Sessions",
  status: "live",
  pendingSync: false,
  localDraft: false,
  ...patch,
});

const show = (r: BusinessRecentPointer): { texts: string[]; bar: Node[]; fill: Node[]; label: string } => {
  TestRenderer.act(() => {
    tree = TestRenderer.create(<RecentRow row={r} onPress={jest.fn()} />);
  });
  const root = (tree as unknown as { root: Node }).root;
  const host = (n: Node): boolean => typeof n.type === "string";
  return {
    texts: root.findAll((n) => host(n) && n.type === "Text").map(textOf),
    bar: root.findAll((n) => host(n) && n.props.testID === "recent-metric-bar-row"),
    fill: root.findAll((n) => host(n) && n.props.testID === "recent-metric-bar-fill"),
    label: String(root.findAll((n) => host(n) && n.props.accessibilityRole === "button")[0]?.props.accessibilityLabel ?? ""),
  };
};

describe("#4928 RecentRow metrics", () => {
  test("R1 event with capacity and guest list", () => {
    const out = show(row({ metrics: { kind: "event", soldCount: 6, guestListCount: 5, capacity: 690, revenueCents: 24_180_000, currency: "NGN" } }));
    expect(out.texts).toContain("6 sold · 5 guest list / 690");
    expect(out.texts.some((t) => /241,800/.test(t))).toBe(true);
    expect(out.bar).toHaveLength(1);
    expect((out.fill[0].props.style as unknown[]).some((s) => (s as { width?: string })?.width === "2%")).toBe(true);
    // "Opened ..." stays the last line of the text column (the value sits to its right).
    const opened = out.texts.findIndex((t) => /^Opened /.test(t));
    expect(opened).toBeGreaterThan(out.texts.indexOf("6 sold · 5 guest list / 690"));
    expect(out.label).toMatch(/6 sold · 5 guest list \/ 690/);
  });

  test("R2 event with no finite capacity: no bar, zero revenue shown", () => {
    const out = show(row({ metrics: { kind: "event", soldCount: 0, guestListCount: 0, capacity: null, revenueCents: 0, currency: "NGN" } }));
    expect(out.texts).toContain("0 sold");
    expect(out.bar).toHaveLength(0);
    expect(out.texts.some((t) => /₦0/.test(t))).toBe(true);
  });

  test("R3 RSVP going", () => {
    const out = show(row({ entityType: "rsvp", metrics: { kind: "rsvp", goingCount: 4, rsvpCapacity: 40 } }));
    expect(out.texts).toContain("4 / 40 going");
    expect(out.bar).toHaveLength(0);
    expect(out.texts.filter((t) => /₦|\$/.test(t))).toHaveLength(0);
  });

  test("R4 experience and trip", () => {
    const exp = show(row({ entityType: "experience", metrics: { kind: "experience", spotsSold: 3, revenueCents: 1_500_000, currency: "NGN" } }));
    expect(exp.texts).toContain("3 spots sold");
    expect(exp.texts.some((t) => /15,000/.test(t))).toBe(true);
    TestRenderer.act(() => tree?.unmount());
    tree = null;
    const trip = show(row({ entityType: "trip", metrics: { kind: "trip", ticketsSoldCount: 2, revenueCents: 0, currency: "NGN" } }));
    expect(trip.texts.some((t) => /^2 /.test(t))).toBe(true);
    expect(trip.texts.filter((t) => /₦/.test(t))).toHaveLength(0);
  });

  test("R5 venue, draft and missing metrics show only Opened", () => {
    for (const r of [
      row({ entityType: "venue", status: "claimed", metrics: null }),
      row({ status: "draft", metrics: { kind: "event", soldCount: 1, guestListCount: 0, capacity: null, revenueCents: 100, currency: "NGN" } }),
      row({ metrics: undefined }),
    ]) {
      const out = show(r);
      expect(out.bar).toHaveLength(0);
      expect(out.texts.filter((t) => /sold|going|₦/.test(t))).toHaveLength(0);
      expect(out.texts[out.texts.length - 1]).toMatch(/^Opened /);
      TestRenderer.act(() => tree?.unmount());
      tree = null;
    }
  });
});
