/* eslint-disable import/first */
/**
 * #4931 wave 1 — the shared parts keep one line and never crush a neighbour.
 * T-S1 (one line, shrinkable at 360 and 375 wide; react-test-renderer has no layout engine, so this
 * pins the style and prop rules that produce it) and the adversarial 60-character label.
 * FAILS ON REVERT: textTransform back on Pill, flexShrink or numberOfLines gone from Button, a third
 * ScreenHeader action, or two-line Segmented labels.
 */
import React from "react";
import { StyleSheet } from "react-native";

jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: "AnimatedView" },
  Easing: { inOut: () => 0, ease: 0, sin: 0 },
  cancelAnimation: () => undefined,
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => true,
  useSharedValue: (value: number) => ({ value }),
  withRepeat: (value: number) => value,
  withTiming: (value: number) => value,
}));
jest.mock("../Icon", () => ({ Icon: "Icon" }));
jest.mock("../Spinner", () => ({ Spinner: "Spinner" }));
jest.mock("../../../hooks/useTouchFloor", () => ({ useTouchFloor: () => 0 }));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { buttonPress: jest.fn() } }));
jest.mock("../TopBar", () => ({
  TopBar: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("TopBarProbe", props, props.titleSlot as React.ReactNode, props.rightSlot as React.ReactNode),
}));
jest.mock("../SheetMobile", () => ({ UNMOUNT_DELAY_MS: 280 }));
jest.mock("../Modal", () => ({ UNMOUNT_DELAY_MS: 200 }));
jest.mock("../IconChrome", () => ({ IconChrome: "IconChrome" }));
jest.mock("../Sheet", () => ({
  Sheet: (props: { visible: boolean; children: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    props.visible ? require("react").createElement("SheetProbe", null, props.children) : null,
}));

interface Node { type: unknown; props: Record<string, unknown>; children: Array<Node | string>; findAll: (p: (n: Node) => boolean) => Node[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (e: React.ReactElement) => { root: Node; unmount: () => void };
  act: (fn: () => void) => void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { Button } from "../Button";
import { KpiTile } from "../KpiTile";
import { Pill, Segmented } from "../Pill";
import { ScreenHeader } from "../ScreenHeader";

const render = (element: React.ReactElement): { root: Node } => {
  let r!: { root: Node; unmount: () => void };
  TestRenderer.act(() => { r = TestRenderer.create(element); });
  return r;
};
const flat = (n: Node): Record<string, unknown> => StyleSheet.flatten(n.props.style as never) as Record<string, unknown>;
const LONG = "A very long status label that would crush a neighbour at 360";

describe.each([360, 375])("shared parts at %i wide", () => {
  test("Pill: sentence case, 13/medium, one line, shrinkable", () => {
    const r = render(<Pill variant="warn">Not checked in</Pill>);
    const [label] = r.root.findAll((n) => n.type === "Text");
    const style = flat(label);
    expect(style.textTransform).toBeUndefined();
    expect(style.letterSpacing).toBeUndefined();
    expect(style.fontSize).toBe(13);
    expect(style.flexShrink).toBe(1);
    expect(label.props.numberOfLines).toBe(1);
    const container = r.root.findAll((n) => n.type === "View" && flat(n).height === 24)[0];
    expect(flat(container).flexShrink).toBe(1);
    expect(flat(container).minWidth).toBe(0);
  });

  test("ADVERSARIAL: a 60-character Pill label ellipsizes on one line", () => {
    const r = render(<Pill variant="info">{LONG}</Pill>);
    const [label] = r.root.findAll((n) => n.type === "Text");
    expect(label.props.numberOfLines).toBe(1);
    expect(label.props.ellipsizeMode).toBe("tail");
  });

  test("ADVERSARIAL: a 60-character Button label shrinks and ellipsizes instead of crushing its neighbour", () => {
    // The manual RN mock's Pressable does not call a function child: render its render prop.
    const outer = render(<Button label={LONG} variant="primary" onPress={() => undefined} />);
    const [pressable] = outer.root.findAll((n) => typeof n.props.children === "function");
    expect(flat(pressable).flexShrink).toBe(1);
    const content = render((pressable.props.children as (state: Record<string, boolean>) => React.ReactElement)({ pressed: false, hovered: false, focused: false }));
    const [label] = content.root.findAll((n) => n.type === "Text");
    expect(label.props.numberOfLines).toBe(1);
    expect(flat(label).flexShrink).toBe(1);
    const shrinkers = content.root.findAll((n) => flat(n).flexShrink === 1 && flat(n).minWidth === 0);
    expect(shrinkers.length).toBeGreaterThanOrEqual(2);
  });

  test("KpiTile label is sentence case on one line", () => {
    const r = render(<KpiTile label="Tickets sold" value="12" />);
    const [label] = r.root.findAll((n) => n.type === "Text" && n.children[0] === "Tickets sold");
    expect(label).toBeDefined();
    expect(label.props.numberOfLines).toBe(1);
  });

  test("Segmented labels are one line with a tail ellipsis", () => {
    const r = render(<Segmented value="a" onChange={() => undefined} options={[{ key: "a", label: "Not charged yet today" }, { key: "b", label: "Charged" }]} />);
    const labels = r.root.findAll((n) => n.type === "Text" && n.props.numberOfLines !== undefined);
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label.props.numberOfLines).toBe(1);
      expect(label.props.ellipsizeMode).toBe("tail");
    }
  });
});

describe("ScreenHeader", () => {
  test("one-line title and subtitle; the menu opens a sheet of rows", () => {
    const onPick = jest.fn();
    const r = render(
      <ScreenHeader leading="close" onLeadingPress={() => undefined} title="Guests" subtitle="12 guests" live
        actions={[{ icon: "search", label: "Search", onPress: () => undefined }]}
        menu={[{ key: "export", label: "Export guest list", onPress: onPick }]} />,
    );
    const texts = r.root.findAll((n) => n.type === "Text");
    expect(texts.every((t) => t.props.numberOfLines === 1)).toBe(true);
    const more = r.root.findAll((n) => n.props.accessibilityLabel === "More" && typeof n.props.onPress === "function")[0];
    TestRenderer.act(() => { (more.props.onPress as () => void)(); });
    const row = r.root.findAll((n) => n.props.testID === "screen-header-menu-export" && typeof n.props.onPress === "function")[0];
    jest.useFakeTimers();
    TestRenderer.act(() => { (row.props.onPress as () => void)(); });
    TestRenderer.act(() => { jest.runAllTimers(); });
    jest.useRealTimers();
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  test("P1-1: a menu item opens its next sheet only after the menu sheet has closed (iOS)", () => {
    jest.useFakeTimers();
    const onPick = jest.fn();
    const r = render(
      <ScreenHeader leading="back" onLeadingPress={() => undefined} title="Guests"
        menu={[{ key: "add", label: "Add a guest", onPress: onPick }]} />,
    );
    const more = r.root.findAll((n) => n.props.accessibilityLabel === "More" && typeof n.props.onPress === "function")[0];
    TestRenderer.act(() => { (more.props.onPress as () => void)(); });
    const row = r.root.findAll((n) => n.props.testID === "screen-header-menu-add" && typeof n.props.onPress === "function")[0];
    TestRenderer.act(() => { (row.props.onPress as () => void)(); });
    // menu is closed, but the handler (which opens the second sheet) has NOT run yet
    expect(r.root.findAll((n) => n.props.testID === "screen-header-menu-add")).toHaveLength(0);
    expect(onPick).not.toHaveBeenCalled();
    TestRenderer.act(() => { jest.runAllTimers(); });
    expect(onPick).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  test("ADVERSARIAL: a 70-character title stays on one line, and no menu means no ... button", () => {
    const r = render(<ScreenHeader leading="back" onLeadingPress={() => undefined} title={"T".repeat(70)} />);
    const [title] = r.root.findAll((n) => n.type === "Text");
    expect(title.props.numberOfLines).toBe(1);
    expect(r.root.findAll((n) => n.props.accessibilityLabel === "More")).toHaveLength(0);
  });

  test("a third icon action is a compile error", () => {
    const action = { icon: "search" as const, label: "A", onPress: () => undefined };
    // @ts-expect-error ScreenHeader allows at most two icon actions
    const props: React.ComponentProps<typeof ScreenHeader> = { leading: "back", onLeadingPress: () => undefined, title: "x", actions: [action, action, action] };
    expect(props.actions).toHaveLength(3);
  });
});
