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
 *   E-8 Move up / Move down (buttons and accessibilityActions) reorder;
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
 * a move that does not reorder fails E-8.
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
  return {
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Pressable: host("pressable"),
    Text: host("text"),
    View: host("view"),
  };
});
jest.mock("../../../constants/designSystem", () => ({
  space: { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 7: 32 },
  radius: { xs: 8, sm: 12, md: 16 },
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
jest.mock("@mingla/brand-rendering/CustomLinksBlock", () => ({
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
  const state = { links: initial, social: {} as Record<string, string> };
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

  test("E-8 Move up / Move down reorder (buttons and accessibility actions)", async () => {
    const m = mount(links(3));
    const r = await m.render();
    expect(first(r, "issue-4737-links-up-1").props.disabled).toBe(true);
    expect(first(r, "issue-4737-links-down-3").props.disabled).toBe(true);
    await act(() => (first(r, "issue-4737-links-down-1").props.onPress as () => void)());
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 2", "Link 1", "Link 3"]);
    const row3 = first(r, "issue-4737-links-row-3");
    const names = (row3.props.accessibilityActions as Array<{ name: string }>).map((a) => a.name);
    expect(names).toContain("moveUp");
    expect(names).not.toContain("moveDown");
    expect(row3.props.accessibilityLabel).toBe("Link 3, lantern.example");
    await act(() =>
      (row3.props.onAccessibilityAction as (e: unknown) => void)({
        nativeEvent: { actionName: "moveUp" },
      }),
    );
    expect(m.state.links.map((l) => l.label)).toEqual(["Link 2", "Link 3", "Link 1"]);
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
    // The section sits after Social links and before Display.
    const social = view.indexOf("SECTION D — Social links");
    const section = view.indexOf("<BrandCustomLinksSection");
    const display = view.indexOf("SECTION E — Display");
    expect(social).toBeGreaterThan(-1);
    expect(section).toBeGreaterThan(social);
    expect(display).toBeGreaterThan(section);
  });
});
