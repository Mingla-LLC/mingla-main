/**
 * #4737 tester adversarial (retest) — drag reorder from the angles the
 * implementor's E-8 / E-13 do not take: drags far past the top and bottom
 * edges of a full list of 8, the exact half-neighbour threshold, a gesture the
 * OS cancels mid-way, a drop before any row was measured, keyboard keys at
 * both bounds and keys that are not arrows, and every grip of 8 keeping a
 * non-drag reorder path (Move up / Move down buttons were removed).
 *
 * fails-on-revert: dropping the clamp in linkDragTargetIndex fails D-1;
 * using >= instead of > for the half rule fails D-2; letting the grip's
 * accessibilityActions offer a move past a bound fails D-4.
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
  return {
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Pressable: host("pressable"),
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


type Responder = {
  onPanResponderGrant: () => void;
  onPanResponderMove: (e: unknown, g: { dy: number }) => void;
  onPanResponderRelease: (e: unknown, g: { dy: number }) => void;
  onPanResponderTerminate: (e: unknown, g: { dy: number }) => void;
  onStartShouldSetPanResponder: () => boolean;
};
type R = Parameters<typeof byId>[0];
const responder = (r: R, i: number): Responder =>
  first(r, `issue-4737-links-grip-${i}`).props.mockResponder as Responder;
async function measure(r: R, n: number, height = 52): Promise<void> {
  for (let i = 1; i <= n; i += 1) {
    await act(() =>
      (first(r, `issue-4737-links-slot-${i}`).props.onLayout as (e: unknown) => void)({
        nativeEvent: { layout: { x: 0, y: 0, width: 320, height } },
      }),
    );
  }
}
const labels = (m: ReturnType<typeof mount>): string[] => m.state.links.map((l) => l.label);
const key = async (r: R, i: number, k: string) => {
  const prevented = jest.fn();
  await act(() =>
    (first(r, `issue-4737-links-grip-${i}`).props.onKeyDown as (e: unknown) => void)({
      key: k,
      preventDefault: prevented,
    }),
  );
  return prevented;
};

describe("#4737 tester adversarial: drag reorder", () => {
  test("D-1 a drag far past the bottom or top edge of 8 lands on the last or first slot, never outside", async () => {
    const m = mount(links(8));
    const r = await m.render();
    await measure(r, 8);
    await act(() => responder(r, 1).onPanResponderGrant());
    await act(() => responder(r, 1).onPanResponderRelease(null, { dy: 100000 }));
    expect(labels(m)).toEqual(["Link 2", "Link 3", "Link 4", "Link 5", "Link 6", "Link 7", "Link 8", "Link 1"]);
    await measure(r, 8);
    await act(() => responder(r, 8).onPanResponderGrant());
    await act(() => responder(r, 8).onPanResponderRelease(null, { dy: -100000 }));
    expect(labels(m)).toEqual(["Link 1", "Link 2", "Link 3", "Link 4", "Link 5", "Link 6", "Link 7", "Link 8"]);
    // The top row dragged up and the bottom row dragged down stay put.
    await measure(r, 8);
    await act(() => responder(r, 1).onPanResponderGrant());
    await act(() => responder(r, 1).onPanResponderRelease(null, { dy: -500 }));
    await act(() => responder(r, 8).onPanResponderGrant());
    await act(() => responder(r, 8).onPanResponderRelease(null, { dy: 500 }));
    expect(labels(m)).toEqual(["Link 1", "Link 2", "Link 3", "Link 4", "Link 5", "Link 6", "Link 7", "Link 8"]);
    expect(m.state.links).toHaveLength(8);
    r.unmount();
  });

  test("D-2 exactly half a neighbour does not pass it; one point more does", async () => {
    const m = mount(links(3));
    const r = await m.render();
    await measure(r, 3);
    await act(() => responder(r, 2).onPanResponderGrant());
    await act(() => responder(r, 2).onPanResponderRelease(null, { dy: 26 }));
    expect(labels(m)).toEqual(["Link 1", "Link 2", "Link 3"]);
    await act(() => responder(r, 2).onPanResponderGrant());
    await act(() => responder(r, 2).onPanResponderRelease(null, { dy: -27 }));
    expect(labels(m)).toEqual(["Link 2", "Link 1", "Link 3"]);
    r.unmount();
  });

  test("D-3 a gesture the OS cancels back at the start leaves the order, the page scroll and the slide offsets as they were", async () => {
    const m = mount(links(4));
    const r = await m.render();
    await measure(r, 4);
    await act(() => responder(r, 1).onPanResponderGrant());
    await act(() => responder(r, 1).onPanResponderMove(null, { dy: 130 }));
    await act(() => responder(r, 1).onPanResponderTerminate(null, { dy: 0 }));
    expect(labels(m)).toEqual(["Link 1", "Link 2", "Link 3", "Link 4"]);
    expect(m.state.dragActive).toEqual([true, false]);
    for (let i = 2; i <= 4; i += 1) {
      const style = first(r, `issue-4737-links-slot-${i}`).props.style as {
        transform: Array<{ translateY: { value: number } }>;
      };
      expect(style.transform[0]?.translateY.value).toBe(0);
    }
    r.unmount();
  });

  test("D-4 grips of 8: actions never offer a move past a bound; arrow keys at the bounds and other keys change nothing", async () => {
    const m = mount(links(8));
    const r = await m.render();
    for (let i = 1; i <= 8; i += 1) {
      const grip = first(r, `issue-4737-links-grip-${i}`);
      const names = (grip.props.accessibilityActions as Array<{ name: string }>).map((a) => a.name);
      const expected = [...(i > 1 ? ["decrement"] : []), ...(i < 8 ? ["increment"] : [])];
      expect(names).toEqual(expected);
      expect(grip.props.accessibilityValue).toEqual({ text: `${i} of 8` });
      // A non-drag path exists on every row: keyboard and screen reader.
      expect(typeof grip.props.onKeyDown).toBe("function");
      expect(typeof grip.props.onAccessibilityAction).toBe("function");
      expect(grip.props.disabled).toBe(false);
    }
    await key(r, 1, "ArrowUp");
    await key(r, 8, "ArrowDown");
    await act(() =>
      (first(r, "issue-4737-links-grip-1").props.onAccessibilityAction as (e: unknown) => void)({
        nativeEvent: { actionName: "decrement" },
      }),
    );
    await act(() =>
      (first(r, "issue-4737-links-grip-8").props.onAccessibilityAction as (e: unknown) => void)({
        nativeEvent: { actionName: "increment" },
      }),
    );
    for (const k of ["Enter", " ", "ArrowLeft", "ArrowRight", "Tab"]) {
      const prevented = await key(r, 4, k);
      expect(prevented).not.toHaveBeenCalled();
    }
    expect(labels(m)).toEqual(links(8).map((l) => l.label));
    r.unmount();
  });

  test("D-5 a list of 1 has no drag, no actions and no keyboard move", async () => {
    const m = mount(links(1));
    const r = await m.render();
    const grip = first(r, "issue-4737-links-grip-1");
    expect(grip.props.disabled).toBe(true);
    expect(grip.props.accessibilityActions).toEqual([]);
    await key(r, 1, "ArrowDown");
    await key(r, 1, "ArrowUp");
    expect(labels(m)).toEqual(["Link 1"]);
    r.unmount();
  });

  test("D-6 a drop before any row was measured never moves a row or throws", async () => {
    const m = mount(links(3));
    const r = await m.render();
    await act(() => responder(r, 1).onPanResponderGrant());
    await act(() => responder(r, 1).onPanResponderRelease(null, { dy: 400 }));
    expect(labels(m)).toEqual(["Link 1", "Link 2", "Link 3"]);
    expect(m.state.dragActive).toEqual([true, false]);
    r.unmount();
  });

  test("D-7 no Move up / Move down buttons are left behind", async () => {
    const r = await mount(links(3)).render();
    expect(allText(r)).not.toMatch(/Move up|Move down/);
    const buttons = r.root.findAll(
      (n) => typeof n.props.accessibilityLabel === "string" && /^Move (up|down)/.test(n.props.accessibilityLabel as string),
    );
    expect(buttons).toHaveLength(0);
    r.unmount();
  });
});
