/**
 * #4737 — "Your links" in Edit brand (BrandCustomLinksSection + the lazy
 * BrandCustomLinkSheet), rendered.
 *
 *   E-1 empty state: the title, the help line and a primary "Add a link";
 *   E-2 add a valid link: it joins the list in order;
 *   E-3 "http://x.com": the insecure error on blur, the primary stays disabled;
 *   E-4 a bare domain shows https:// added on blur and saves normalised;
 *   E-5 a duplicate is refused with "You already have this link.";
 *   E-6 "javascript:alert(1)" is refused; a 41st label character cannot be typed;
 *   E-7 at 8 links Add is disabled with its reason; Ari's 10 show "10 of 8"
 *       and Add stays disabled, nothing trimmed;
 *   E-8 keyboard / screen-reader reorder: ArrowUp / ArrowDown on the focused
 *       grip (web) and its increment / decrement actions (VoiceOver /
 *       TalkBack) move the link one place;
 *   E-14 (retest 1, P2-A) a keyboard move keeps the same row elements: the
 *        moved grip is not remounted, so it keeps focus;
 *   E-15 (retest 1, P3-B) a drag the OS cancels (terminate) commits nothing
 *        and puts the row back;
 *   E-16 (retest 1, P3-C) the "See more" divider's space counts when a row is
 *        dragged across it, and the row that crosses it slides past it;
 *   E-13 drag reorder: dragging a grip past half of a neighbour lifts the row,
 *        stops the page scrolling while held, and the drop commits the new
 *        order; a short drag puts it back; a single link cannot be dragged;
 *   E-9 Remove closes the sheet and leaves "{label} removed · Undo"; Undo puts
 *       it back at the same index;
 *   E-10 a social address offers "Add it to your Instagram icon instead",
 *       which moves it into the social field;
 *   E-11 the server check's refusal (23514 on brands_custom_links_valid) gets
 *       the plain-words copy; anything else is left to the usual wording;
 *   E-12 Edit brand wires the section into `draft.links.custom` (Save writes
 *       it through mapUiToBrandUpdatePatch, pinned by
 *       src/services/__tests__/issue_4737_custom_links_patch.test.ts).
 *
 * fails-on-revert: letting http through fails E-3; dropping the cap fails E-7;
 * a move that does not reorder fails E-8; a drop that ignores the drag
 * distance fails E-13.
 */
import { readFileSync } from "fs";
import path from "path";
import React from "react";

import { describe, expect, jest, test } from "@jest/globals";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = { type: unknown; props: Record<string, unknown>; children?: Array<Node | string> };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (callback: () => void | Promise<void>) => Promise<void>;
  create: (node: React.ReactElement) => {
    root: { findAll: (predicate: (node: Node) => boolean) => Node[] };
    update: (node: React.ReactElement) => void;
    unmount: () => void;
  };
};

// Mounts of each Pressable, by accessibility label (E-14: a move must not
// remount the moved grip).
const mockPressableMounts: string[] = [];
jest.mock("react-native", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react");
  const host =
    (name: string) =>
    ({ children, ...props }: { children?: React.ReactNode }) =>
      ReactModule.createElement(name, props, children);
  class MockAnimatedValue {
    value: number;
    constructor(v: number) {
      this.value = v;
    }
    setValue(v: number) {
      this.value = v;
    }
  }
  const Pressable = ({ children, ...props }: { children?: React.ReactNode; accessibilityLabel?: string }) => {
    ReactModule.useEffect(() => {
      mockPressableMounts.push(String(props.accessibilityLabel));
    }, []);
    return ReactModule.createElement("pressable", props, children);
  };
  return {
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Pressable,
    Text: host("text"),
    View: host("view"),
    Animated: {
      View: host("animated-view"),
      Value: MockAnimatedValue,
      spring: (value: MockAnimatedValue, config: { toValue: number }) => ({
        start: () => value.setValue(config.toValue),
      }),
    },
    // The grip's responder config is exposed so a test can drive the drag.
    PanResponder: {
      create: (config: Record<string, unknown>) => ({ panHandlers: { mockResponder: config } }),
    },
  };
});
jest.mock("../../../constants/designSystem", () => ({
  space: { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 7: 32 },
  radius: { xs: 8, sm: 12, md: 16, full: 999 },
  shadow: { menu: { shadowOpacity: 0.8 } },
  color: {
    text1: "t1",
    text2: "t2",
    text3: "t3",
    lineStrong: "ls",
    warningText: "warn",
    errorText: "err",
    infoTint: "it",
    infoText: "itx",
    fill: { tile: "tile", inset: "inset" },
  },
  type: {
    body: { fontSize: 15, lineHeight: 22 },
    caption: { fontSize: 13, lineHeight: 18 },
    h2: { fontSize: 17, lineHeight: 24 },
  },
}));
jest.mock("../../ui/Button", () => ({
  Button: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("button", props),
}));
jest.mock("../../ui/Input", () => ({
  Input: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("input", props),
}));
jest.mock("../../ui/Icon", () => ({
  Icon: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("icon", props),
}));
jest.mock("../../ui/GlassCard", () => ({
  GlassCard: ({ children }: { children?: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("glass", null, children),
}));
jest.mock("../../ui/Sheet", () => ({
  Sheet: ({ visible, children }: { visible: boolean; children?: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    visible ? require("react").createElement("sheet", null, children) : null,
}));
jest.mock("../../ui/SheetScrollLayout", () => ({
  SheetScrollLayout: ({ children, footer }: { children?: React.ReactNode; footer?: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("sheet-body", null, children, footer),
}));
jest.mock("@mingla/offering-rendering", () => ({
  createThemePalette: () => ({ page: "#000000" }),
  resolveTheme: () => ({}),
}));
// The links feature's lazy chunk (what customLinksLoader returns): the real
// rules, with the public row stubbed.
jest.mock("@mingla/brand-rendering/CustomLinksBlock", () => ({
  ...jest.requireActual<Record<string, unknown>>("@mingla/brand-rendering/customLinks"),
  CustomLinkRow: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("public-row", props),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { BrandCustomLinksSection, customLinksSaveErrorCopy, CUSTOM_LINKS_SAVE_ERROR_COPY } =
  require("../BrandCustomLinksSection") as typeof import("../BrandCustomLinksSection");

type Link = { label: string; url: string };

const links = (n: number): Link[] =>
  Array.from({ length: n }, (_, i) => ({ label: `Link ${i + 1}`, url: `https://lantern.example/${i + 1}` }));

/** A controlled host around the section, like Edit brand's draft. */
function mount(initial: Link[]) {
  const state = {
    links: initial,
    social: {} as Record<string, string>,
    dragActive: [] as boolean[],
  };
  let r!: ReturnType<typeof TestRenderer.create>;
  const Harness: React.FC = () => {
    const [value, setValue] = React.useState<Link[]>(initial);
    state.links = value;
    return (
      <BrandCustomLinksSection
        links={value}
        onChange={(next) => setValue(next)}
        onMoveToSocial={(platform, url) => {
          state.social[platform] = url;
        }}
        onDragActiveChange={(active) => {
          state.dragActive.push(active);
        }}
      />
    );
  };
  return {
    state,
    render: async () => {
      await TestRenderer.act(async () => {
        r = TestRenderer.create(<Harness />);
      });
      return r;
    },
    get r() {
      return r;
    },
  };
}

const byId = (r: { root: { findAll: (p: (n: Node) => boolean) => Node[] } }, id: string): Node[] =>
  r.root.findAll((n) => n.props.testID === id && typeof n.type === "string");
const first = (r: Parameters<typeof byId>[0], id: string): Node => {
  const node = byId(r, id)[0];
  if (node === undefined) throw new Error(`no ${id}`);
  return node;
};
const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : (node.children ?? []).map(textOf).join("");
const allText = (r: Parameters<typeof byId>[0]): string =>
  r.root
    .findAll((n) => n.type === "text")
    .map((n) => textOf(n))
    .join(" | ");

const act = (fn: () => void) => TestRenderer.act(async () => fn());

async function openAdd(r: Parameters<typeof byId>[0]): Promise<void> {
  await act(() => (first(r, "issue-4737-links-add").props.onPress as () => void)());
  // The lazy sheet resolves on the next tick.
  await TestRenderer.act(async () => {
    await Promise.resolve();
  });
}
async function type(r: Parameters<typeof byId>[0], id: string, value: string): Promise<void> {
  await act(() => (first(r, id).props.onChangeText as (v: string) => void)(value));
}
async function blur(r: Parameters<typeof byId>[0], id: string): Promise<void> {
  await act(() => (first(r, id).props.onBlur as () => void)());
}
const submit = (r: Parameters<typeof byId>[0]) => first(r, "issue-4737-link-sheet-submit");

describe("#4737 Your links editor", () => {
  test("E-1 empty state", async () => {
    const m = mount([]);
    const r = await m.render();
    expect(byId(r, "issue-4737-links-empty")).toHaveLength(1);
    const text = allText(r);
    expect(text).toContain("Add your own links");
    expect(text).toContain("They show in your About tab");
    const add = first(r, "issue-4737-links-add");
    expect(add.props.label).toBe("Add a link");
    expect(add.props.variant).toBe("primary");
    expect(add.props.disabled).toBe(false);
    r.unmount();
  });

  test("E-2 add a valid link", async () => {
    const m = mount(links(1));
    const r = await m.render();
    await openAdd(r);
    expect(submit(r).props.label).toBe("Add link");
    expect(submit(r).props.disabled).toBe(true);
    await type(r, "issue-4737-link-label", "Dinner menu");
    await type(r, "issue-4737-link-url", "https://lantern.example/menu");
    await blur(r, "issue-4737-link-url");
    expect(submit(r).props.disabled).toBe(false);
    await act(() => (submit(r).props.onPress as () => void)());
    expect(m.state.links).toEqual([
      { label: "Link 1", url: "https://lantern.example/1" },
      { label: "Dinner menu", url: "https://lantern.example/menu" },
    ]);
    expect(byId(r, "issue-4737-link-label")).toHaveLength(0);
    expect(textOf(first(r, "issue-4737-links-counter"))).toBe("2 of 8");
    r.unmount();
  });

  test("E-3 http shows the insecure error and Add stays disabled", async () => {
    const r = await mount([]).render();
    await openAdd(r);
    await type(r, "issue-4737-link-label", "Old site");
    await type(r, "issue-4737-link-url", "http://x.com");
    expect(first(r, "issue-4737-link-url").props.error).toBeNull();
    await blur(r, "issue-4737-link-url");
    expect(first(r, "issue-4737-link-url").props.error).toBe(
      "This link isn't secure. Use one that starts with https://",
    );
    expect(submit(r).props.disabled).toBe(true);
    r.unmount();
  });

  test("E-4 a bare domain gets https:// on blur and saves normalised", async () => {
    const m = mount([]);
    const r = await m.render();
    await openAdd(r);
    await type(r, "issue-4737-link-label", "Playlist");
    await type(r, "issue-4737-link-url", "spotify.com/abc");
    await blur(r, "issue-4737-link-url");
    expect(first(r, "issue-4737-link-url").props.value).toBe("https://spotify.com/abc");
    await act(() => (submit(r).props.onPress as () => void)());
    expect(m.state.links).toEqual([{ label: "Playlist", url: "https://spotify.com/abc" }]);
    r.unmount();
  });

  test("E-5 a duplicate is refused", async () => {
    const m = mount(links(2));
    const r = await m.render();
    await openAdd(r);
    await type(r, "issue-4737-link-label", "Again");
    await type(r, "issue-4737-link-url", "https://Lantern.example/2/");
    await blur(r, "issue-4737-link-url");
    expect(first(r, "issue-4737-link-url").props.error).toBe("You already have this link.");
    expect(submit(r).props.disabled).toBe(true);
    await act(() => (submit(r).props.onPress as () => void)());
    expect(m.state.links).toHaveLength(2);
    r.unmount();
  });

  test("E-6 javascript: is refused; the name stops at 40", async () => {
    const r = await mount([]).render();
    await openAdd(r);
    await type(r, "issue-4737-link-url", "javascript:alert(1)");
    await blur(r, "issue-4737-link-url");
    expect(first(r, "issue-4737-link-url").props.error).toBe(
      "This doesn't look like a web link. Paste the full address.",
    );
    expect(first(r, "issue-4737-link-label").props.maxLength).toBe(40);
    await type(r, "issue-4737-link-label", "x".repeat(41));
    expect(first(r, "issue-4737-link-label").props.value).toBe("x".repeat(40));
    expect(textOf(first(r, "issue-4737-link-label-counter"))).toBe("40 / 40");
    r.unmount();
  });

  test("E-7 the limit: 8 disables Add with a reason; Ari's 10 are kept", async () => {
    const eight = await mount(links(8)).render();
    const add = first(eight, "issue-4737-links-add");
    expect(add.props.disabled).toBe(true);
    expect(add.props.accessibilityState).toEqual({ disabled: true });
    expect(textOf(first(eight, "issue-4737-links-limit"))).toBe(
      "You've added 8 links. Remove one to add another.",
    );
    eight.unmount();
    const ten = await mount(links(10)).render();
    const counter = first(ten, "issue-4737-links-counter");
    expect(textOf(counter)).toBe("10 of 8");
    expect(JSON.stringify(counter.props.style)).toContain("warn");
    expect(first(ten, "issue-4737-links-add").props.disabled).toBe(true);
    expect(byId(ten, "issue-4737-links-row-10")).toHaveLength(1);
    expect(byId(ten, "issue-4737-links-see-more-divider")).toHaveLength(1);
    ten.unmount();
  });

  test("E-8 keyboard and screen-reader reorder on the grip", async () => {
    const m = mount(links(3));
    const r = await m.render();
    const grip1 = first(r, "issue-4737-links-grip-1");
    expect(grip1.props.accessibilityRole).toBe("adjustable");
    expect(grip1.props.accessibilityLabel).toBe("Reorder Link 1");
    expect(grip1.props.accessibilityValue).toEqual({ text: "1 of 3" });
    const names1 = (grip1.props.accessibilityActions as Array<{ name: string }>).map((a) => a.name);
    expect(names1).toEqual(["increment"]);
    // Web: ArrowDown on the focused grip.
    const prevented = jest.fn();
    await act(() =>
      (grip1.props.onKeyDown as (e: unknown) => void)({ key: "ArrowDown", preventDefault: prevented }),
    );
    expect(prevented).toHaveBeenCalled();
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 2", "Link 1", "Link 3"]);
    // Native: decrement (VoiceOver / TalkBack swipe up) on the last grip.
    const grip3 = first(r, "issue-4737-links-grip-3");
    const names3 = (grip3.props.accessibilityActions as Array<{ name: string }>).map((a) => a.name);
    expect(names3).toEqual(["decrement"]);
    await act(() =>
      (grip3.props.onAccessibilityAction as (e: unknown) => void)({
        nativeEvent: { actionName: "decrement" },
      }),
    );
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 2", "Link 3", "Link 1"]);
    // ArrowUp on the first grip does nothing (no place above).
    await act(() =>
      (first(r, "issue-4737-links-grip-1").props.onKeyDown as (e: unknown) => void)({
        key: "ArrowUp",
        preventDefault: () => undefined,
      }),
    );
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 2", "Link 3", "Link 1"]);
    expect(first(r, "issue-4737-links-row-1").props.accessible).toBeUndefined();
    r.unmount();
  });

  test("E-13 drag reorder: lift, slide, no page scroll, drop commits", async () => {
    const m = mount(links(4));
    const r = await m.render();
    // Every slot measures 52 high (onLayout); the list gap is 8.
    for (let i = 1; i <= 4; i += 1) {
      await act(() =>
        (first(r, `issue-4737-links-slot-${i}`).props.onLayout as (e: unknown) => void)({
          nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 52 } },
        }),
      );
    }
    type Responder = {
      onPanResponderGrant: () => void;
      onPanResponderMove: (e: unknown, g: { dy: number }) => void;
      onPanResponderRelease: (e: unknown, g: { dy: number }) => void;
      onPanResponderTerminationRequest: () => boolean;
      onStartShouldSetPanResponder: () => boolean;
    };
    const responder = (i: number): Responder =>
      first(r, `issue-4737-links-grip-${i}`).props.mockResponder as Responder;
    // Once a drag starts it keeps the touch from the page's scroll view.
    expect(responder(1).onPanResponderTerminationRequest()).toBe(false);
    await act(() => responder(1).onPanResponderGrant());
    expect(m.state.dragActive).toEqual([true]);
    // 100 down: past half of row 2 (26) and of row 3 (60 + 26 = 86), not row 4 (146).
    await act(() => responder(1).onPanResponderMove(null, { dy: 100 }));
    const lifted = first(r, "issue-4737-links-slot-1");
    expect(JSON.stringify(lifted.props.style)).toContain('"translateY":100');
    // Rows 2 and 3 slid up by one slot (52 + 8); row 4 stayed.
    const shift = (i: number): number =>
      ((first(r, `issue-4737-links-slot-${i}`).props.style as { transform: Array<{ translateY: { value: number } }> })
        .transform[0]?.translateY.value ?? NaN);
    expect(shift(2)).toBe(-60);
    expect(shift(3)).toBe(-60);
    expect(shift(4)).toBe(0);
    // Nothing is committed until the drop.
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 1", "Link 2", "Link 3", "Link 4"]);
    await act(() => responder(1).onPanResponderRelease(null, { dy: 100 }));
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 2", "Link 3", "Link 1", "Link 4"]);
    expect(m.state.dragActive).toEqual([true, false]);
    // A short drag (less than half a neighbour) puts the row back.
    await act(() => responder(2).onPanResponderGrant());
    await act(() => responder(2).onPanResponderRelease(null, { dy: -20 }));
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 2", "Link 3", "Link 1", "Link 4"]);
    // Dragging up two places from the bottom.
    await act(() => responder(4).onPanResponderGrant());
    await act(() => responder(4).onPanResponderRelease(null, { dy: -100 }));
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 2", "Link 4", "Link 3", "Link 1"]);
    r.unmount();
    // One link: nothing to drag.
    const single = await mount(links(1)).render();
    const grip = first(single, "issue-4737-links-grip-1");
    expect(grip.props.disabled).toBe(true);
    expect((grip.props.mockResponder as Responder).onStartShouldSetPanResponder()).toBe(false);
    single.unmount();
  });

  test("E-14 a keyboard move keeps the moved grip mounted (focus stays)", async () => {
    const m = mount(links(3));
    const r = await m.render();
    mockPressableMounts.length = 0;
    await act(() =>
      (first(r, "issue-4737-links-grip-1").props.onKeyDown as (e: unknown) => void)({
        key: "ArrowDown",
        preventDefault: () => undefined,
      }),
    );
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 2", "Link 1", "Link 3"]);
    // The grip that moved is now second, and was not mounted again.
    expect(first(r, "issue-4737-links-grip-2").props.accessibilityLabel).toBe("Reorder Link 1");
    expect(mockPressableMounts).not.toContain("Reorder Link 1");
    expect(mockPressableMounts).not.toContain("Reorder Link 2");
    // Same for a screen-reader step and for a drag drop.
    await act(() =>
      (first(r, "issue-4737-links-grip-2").props.onAccessibilityAction as (e: unknown) => void)({
        nativeEvent: { actionName: "increment" },
      }),
    );
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 2", "Link 3", "Link 1"]);
    expect(mockPressableMounts).toEqual([]);
    r.unmount();
  });

  test("E-15 a drag the OS cancels commits nothing and puts the row back", async () => {
    const m = mount(links(3));
    const r = await m.render();
    for (let i = 1; i <= 3; i += 1) {
      await act(() =>
        (first(r, `issue-4737-links-slot-${i}`).props.onLayout as (e: unknown) => void)({
          nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 52 } },
        }),
      );
    }
    type R = {
      onPanResponderGrant: () => void;
      onPanResponderMove: (e: unknown, g: { dy: number }) => void;
      onPanResponderTerminate: (e: unknown, g: { dy: number }) => void;
    };
    const responder = first(r, "issue-4737-links-grip-1").props.mockResponder as R;
    await act(() => responder.onPanResponderGrant());
    await act(() => responder.onPanResponderMove(null, { dy: 130 }));
    const shiftOf = (i: number): number =>
      ((first(r, `issue-4737-links-slot-${i}`).props.style as { transform: Array<{ translateY: { value: number } }> })
        .transform[0]?.translateY.value ?? NaN);
    expect(shiftOf(2)).toBe(-60);
    await act(() => responder.onPanResponderTerminate(null, { dy: 130 }));
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 1", "Link 2", "Link 3"]);
    expect(m.state.dragActive).toEqual([true, false]);
    expect(shiftOf(2)).toBe(0);
    expect(shiftOf(3)).toBe(0);
    r.unmount();
  });

  test("E-16 the See more divider counts in the drag maths", async () => {
    const m = mount(links(5));
    const r = await m.render();
    for (let i = 1; i <= 5; i += 1) {
      await act(() =>
        (first(r, `issue-4737-links-slot-${i}`).props.onLayout as (e: unknown) => void)({
          nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 52 } },
        }),
      );
    }
    // The divider (between rows 3 and 4) is 30 high; with the list gap it
    // takes 38 of extra distance.
    await act(() =>
      (first(r, "issue-4737-links-see-more-divider").props.onLayout as (e: unknown) => void)({
        nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 30 } },
      }),
    );
    type R = {
      onPanResponderGrant: () => void;
      onPanResponderMove: (e: unknown, g: { dy: number }) => void;
      onPanResponderRelease: (e: unknown, g: { dy: number }) => void;
    };
    const responder = (i: number): R => first(r, `issue-4737-links-grip-${i}`).props.mockResponder as R;
    const shiftOf = (i: number): number =>
      ((first(r, `issue-4737-links-slot-${i}`).props.style as { transform: Array<{ translateY: { value: number } }> })
        .transform[0]?.translateY.value ?? NaN);
    // Row 3 down 50: past half of row 4 (26) but not past the divider + half (38 + 26 = 64).
    await act(() => responder(3).onPanResponderGrant());
    await act(() => responder(3).onPanResponderMove(null, { dy: 50 }));
    expect(shiftOf(4)).toBe(0);
    await act(() => responder(3).onPanResponderRelease(null, { dy: 50 }));
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 1", "Link 2", "Link 3", "Link 4", "Link 5"]);
    // Row 3 down 70: crosses; row 4 slides up one slot plus the divider (60 + 38).
    await act(() => responder(3).onPanResponderGrant());
    await act(() => responder(3).onPanResponderMove(null, { dy: 70 }));
    expect(shiftOf(4)).toBe(-98);
    expect(shiftOf(5)).toBe(0);
    await act(() => responder(3).onPanResponderRelease(null, { dy: 70 }));
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 1", "Link 2", "Link 4", "Link 3", "Link 5"]);
    // Row 4 (now "Link 3") up 70 crosses back; row 3 slides down by 98.
    await act(() => responder(4).onPanResponderGrant());
    await act(() => responder(4).onPanResponderMove(null, { dy: -70 }));
    expect(shiftOf(3)).toBe(98);
    await act(() => responder(4).onPanResponderRelease(null, { dy: -70 }));
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 1", "Link 2", "Link 3", "Link 4", "Link 5"]);
    r.unmount();
  });

  test("E-9 remove closes the sheet and Undo restores the link in place", async () => {
    const m = mount(links(3));
    const r = await m.render();
    await act(() => (first(r, "issue-4737-links-edit-2").props.onPress as () => void)());
    await TestRenderer.act(async () => {
      await Promise.resolve();
    });
    expect(submit(r).props.label).toBe("Done");
    await act(() => (first(r, "issue-4737-link-sheet-remove").props.onPress as () => void)());
    expect(byId(r, "issue-4737-link-label")).toHaveLength(0);
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 1", "Link 3"]);
    expect(allText(r)).toContain("Link 2 removed");
    await act(() => (first(r, "issue-4737-links-undo").props.onPress as () => void)());
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 1", "Link 2", "Link 3"]);
    expect(byId(r, "issue-4737-links-removed")).toHaveLength(0);
    r.unmount();
  });

  test("E-10 a social address offers the social icon instead", async () => {
    const m = mount([]);
    const r = await m.render();
    await openAdd(r);
    await type(r, "issue-4737-link-label", "Insta");
    await type(r, "issue-4737-link-url", "instagram.com/lanternroom");
    await blur(r, "issue-4737-link-url");
    const move = first(r, "issue-4737-link-move-to-social");
    expect(move.props.label).toBe("Add it to your Instagram icon instead");
    // Advice, not a block: the link can still be added.
    expect(submit(r).props.disabled).toBe(false);
    await act(() => (move.props.onPress as () => void)());
    expect(m.state.social).toEqual({ instagram: "https://instagram.com/lanternroom" });
    expect(m.state.links).toEqual([]);
    expect(byId(r, "issue-4737-link-label")).toHaveLength(0);
    r.unmount();
  });

  test("E-11 the server check's refusal gets plain words", () => {
    expect(
      customLinksSaveErrorCopy({
        code: "23514",
        message: 'new row for relation "brands" violates check constraint "brands_custom_links_valid"',
      }),
    ).toBe(CUSTOM_LINKS_SAVE_ERROR_COPY);
    expect(CUSTOM_LINKS_SAVE_ERROR_COPY).toBe(
      "One of your links isn't valid. Check it starts with https:// and try again.",
    );
    expect(customLinksSaveErrorCopy({ code: "23514", message: "other_check" })).toBeNull();
    expect(customLinksSaveErrorCopy(new Error("network"))).toBeNull();
    expect(customLinksSaveErrorCopy(null)).toBeNull();
  });

  test("E-12 Edit brand wires the section into draft.links.custom and the save error", () => {
    const view = readFileSync(
      path.join(process.cwd(), "src/components/brand/BrandEditView.tsx"),
      "utf8",
    );
    expect(view).toContain("<BrandCustomLinksSection");
    expect(view).toContain("links={draft.links?.custom ?? []}");
    expect(view).toContain("customLinksSaveErrorCopy(error) ??");
    expect(view).not.toContain("Custom links UI deferred");
    // While a link is dragged the page does not scroll.
    expect(view).toContain("onDragActiveChange={setLinkDragActive}");
    expect(view).toContain("scrollEnabled={!linkDragActive}");
    // The section sits after Social links and before Display.
    const social = view.indexOf("SECTION D — Social links");
    const section = view.indexOf("<BrandCustomLinksSection");
    const display = view.indexOf("SECTION E — Display");
    expect(social).toBeGreaterThan(-1);
    expect(section).toBeGreaterThan(social);
    expect(display).toBeGreaterThan(section);
  });
});
