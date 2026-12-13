/**
 * #4599 one card ("text first, one card") — the client half.
 *
 * (a) names the server linked (`structured.links`) render underlined,
 *     labelled "Open {name}", push the right Host route on tap, first
 *     occurrence only, and unsafe paths are ignored;
 * (b) a server route action to `/event/` is now allowed;
 * (c) a receipt renders the canonical card: tick in the icon well, title, one
 *     row, and a single one-line Open that routes;
 * (d) a 0-step trail with a fix reads "Answered in Ns · fixed 1";
 * (e) tile money is one line (numberOfLines 1, shrink to 80 %), a long figure
 *     takes the full width, money rows never wrap;
 * (f) footer buttons are one line, at most one primary and one secondary;
 * (g) the proposal rendition is hidden while the live ToolProposalCard shows.
 *
 * fails-on-base: ariTextLinks / ariCardTokens / isHiddenBehindLiveProposal /
 * ariCanonicalFooterActions are new; on base `/event/` routes are stripped,
 * a receipt hides its actions while "submitted", and the 0-step fix line
 * reads "fixed 1 · 4s".
 */
import React from "react";
import { Text, View } from "react-native";

import {
  isSafeAriLinkPath,
  parseAriTextLinks,
  planAriTextLinks,
} from "../ariTextLinks";
import {
  ariTrailAccessibilityLabel,
  ariTrailLine,
} from "../ariTurnModel";
import {
  AriRenditionCard,
  ariCanonicalFooterActions,
  ariTileSpansFullWidth,
  isAriMoneyText,
  isCanonicalAriCardKind,
  type AriRenditionInteraction,
} from "../renditions/AriRenditionPreview";
import { parseAriRendition } from "../renditions/ariRenditionProtocol";
import { isHiddenBehindLiveProposal } from "../MessageList";
import type { AgentMessage } from "../../../services/agentChatService";

(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
(
  globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number }
).requestAnimationFrame = (cb) => {
  cb();
  return 0;
};

// The FlatList emulator the #4599 turn suites use: cells in visual order.
jest.mock("react-native", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react");
  const base = jest.requireActual("react-native");
  const FlatList = (props: Record<string, unknown>): React.ReactElement => {
    const data = ((props.data as unknown[]) ?? []).slice();
    const renderItem = props.renderItem as (info: {
      item: unknown;
      index: number;
    }) => React.ReactNode;
    const keyExtractor = props.keyExtractor as (
      item: unknown,
      i: number,
    ) => string;
    const ref = props.ref as { current: unknown } | undefined;
    if (ref && typeof ref === "object") {
      ref.current = { scrollToOffset: () => undefined };
    }
    const visual = props.inverted ? data.reverse() : data;
    return ReactModule.createElement(
      "FlatList",
      null,
      visual.map((item: unknown, index: number) =>
        ReactModule.createElement(
          "Cell",
          { key: keyExtractor(item, index) },
          renderItem({ item, index }),
        ),
      ),
    );
  };
  return { ...base, FlatList };
});

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  router: { push: (...args: unknown[]) => mockPush(...args) },
}));
jest.mock("../AriOrb", () => ({ AriOrb: () => null }));
jest.mock("../SemanticRevealText", () => ({ SemanticRevealText: () => null }));
const mockAlert = jest.fn();
jest.mock("../../ui/showAlert", () => ({
  showAlert: (...args: unknown[]) => mockAlert(...args),
}));
jest.mock("react-native-reanimated", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactNative = require("react-native") as typeof import("react-native");
  const identity = <T,>(value: T): T => value;
  return {
    __esModule: true,
    default: { View: ReactNative.View },
    Easing: { ease: identity, cubic: identity, inOut: identity, out: identity },
    cancelAnimation: jest.fn(),
    useAnimatedStyle: (factory: () => object): object => factory(),
    useReducedMotion: (): boolean => true,
    useSharedValue: <T,>(value: T): { value: T } => ({ value }),
    withRepeat: identity,
    withSpring: identity,
    withTiming: identity,
    withDelay: (_delay: number, value: unknown) => value,
  };
});
jest.mock("expo-linear-gradient", () => ({
  LinearGradient: ({ children }: { children?: React.ReactNode }) => children,
}));
jest.mock("../../ui/GlassChrome", () => ({
  GlassChrome: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("../../../services/lazyHostAdPlanService", () => ({
  loadHostAdPlanService: async () => ({ loadHostAdSetup: async () => null }),
}));
jest.mock("../../ui/CoverPickerSheet", () => ({
  CoverPickerSheet: "CoverPickerSheet",
}));
jest.mock("../ToolEditForm", () => ({
  ToolEditForm: "ToolEditForm",
  isToolProposalEditable: () => true,
}));
jest.mock("../../../hooks/useBrands", () => ({
  useBrandCascadePreview: () => ({ data: null, isLoading: false }),
}));
jest.mock("../../../diagnostics/reportNonFatal", () => ({
  reportNonFatal: jest.fn(),
}));
jest.mock("../ToolProposalCard", () => ({
  ToolProposalCard: () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ToolProposalCardStub"),
}));
// The kit Button's Pressable takes a render function, which this renderer
// cannot draw; the stand-in keeps the props the card passes (size, hitSlop)
// and the label. The label's one-line rule is read from Button's source below.
jest.mock("../../ui/Button", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react") as typeof React;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const RN = require("react-native") as typeof import("react-native");
  return {
    Button: (props: {
      label: string;
      onPress: () => void;
      accessibilityLabel?: string;
      size?: string;
      hitSlop?: unknown;
    }): React.ReactElement =>
      ReactModule.createElement(
        RN.Pressable,
        {
          onPress: props.onPress,
          accessibilityRole: "button",
          accessibilityLabel: props.accessibilityLabel,
          testID: "kit-button",
          size: props.size,
          hitSlop: props.hitSlop,
        } as object,
        ReactModule.createElement(RN.Text, null, props.label),
      ),
  };
});

type RenderNode = {
  props: Record<string, unknown>;
  type: unknown;
  children: (RenderNode | string)[];
};
type Renderer = {
  toJSON: () => unknown;
  root: { findAll: (predicate: (node: RenderNode) => boolean) => RenderNode[] };
  unmount: () => void;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (callback: () => void | Promise<void>) => Promise<void> | void;
  create: (element: React.ReactElement) => Renderer;
};

const uuid = (n: number): string =>
  `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, "0")}`;

const textOf = (node: RenderNode | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(() => {
  const original = console.error;
  jest
    .spyOn(console, "error")
    .mockImplementation((message: unknown, ...rest: unknown[]) => {
      if (
        typeof message === "string" &&
        message.includes("react-test-renderer is deprecated")
      )
        return;
      original(message, ...rest);
    });
});
afterAll(() => jest.restoreAllMocks());
beforeEach(() => {
  mockPush.mockClear();
  mockAlert.mockClear();
});

// ─────────────────────────────── (a) links ────────────────────────────────

describe("(a) linked names in Ari's prose", () => {
  const event = `/event/${uuid(1)}`;
  const brand = `/brand/${uuid(2)}/discounts`;

  it("keeps only safe Host paths, at most 8, first entry per text", () => {
    expect(isSafeAriLinkPath(event)).toBe(true);
    expect(isSafeAriLinkPath(`/trip/${uuid(3)}`)).toBe(true);
    expect(isSafeAriLinkPath(brand)).toBe(true);
    // #4599 follow-up: links mirror routeForEventRow — draft `/edit` paths,
    // RSVPs and experiences open their own screens.
    expect(isSafeAriLinkPath(`/event/${uuid(4)}/edit`)).toBe(true);
    expect(isSafeAriLinkPath(`/trip/${uuid(4)}/edit`)).toBe(true);
    expect(isSafeAriLinkPath(`/rsvp/${uuid(5)}`)).toBe(true);
    expect(isSafeAriLinkPath(`/rsvp/${uuid(5)}/edit`)).toBe(true);
    expect(isSafeAriLinkPath(`/experience/${uuid(6)}`)).toBe(true);
    for (const bad of [
      "/rsvp/",
      "/experience/",
      "/rsvp/../admin",
      "/experience//x",
      "/rsvp/x y",
      "/experience/x#top",
      "/rsvp/x\\y",
      "/experiences/x",
      "/event/",
      "/settings",
      "https://evil.example/event/1",
      "//evil.example/event/1",
      "/event/../admin",
      "/event//x",
      "/event/x?next=/admin",
      "javascript:alert(1)",
    ]) {
      expect(isSafeAriLinkPath(bad)).toBe(false);
    }
    const parsed = parseAriTextLinks([
      { text: "Afrobeats Live", path: event },
      { text: "Afrobeats Live", path: brand },
      { text: "Bad", path: "/event/../x" },
      { text: "", path: event },
      "junk",
      ...Array.from({ length: 10 }, (_, i) => ({
        text: `Name ${i}`,
        path: `/event/${uuid(10 + i)}`,
      })),
    ]);
    expect(parsed[0]).toEqual({ text: "Afrobeats Live", path: event });
    expect(parsed.some((link) => link.text === "Bad")).toBe(false);
    expect(parsed).toHaveLength(8);
    expect(parseAriTextLinks(undefined)).toEqual([]);
  });

  it("plans the first occurrence only, across runs, never inside code", () => {
    const plan = planAriTextLinks(
      [
        { text: "See Night 1", linkable: false },
        { text: "Night 1 and Night 1 again", linkable: true },
        { text: "Night 1", linkable: true },
      ],
      [{ text: "Night 1", path: event }],
    );
    expect(plan[0]).toEqual([{ text: "See Night 1", link: null }]);
    expect(plan[1]).toEqual([
      { text: "Night 1", link: { text: "Night 1", path: event } },
      { text: " and Night 1 again", link: null },
    ]);
    expect(plan[2]).toEqual([{ text: "Night 1", link: null }]);
  });

  async function renderBubble(props: Record<string, unknown>): Promise<Renderer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ChatBubble } = require("../ChatBubble") as {
      ChatBubble: React.FC<Record<string, unknown>>;
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const kit = require("../ariChatKit") as typeof import("../ariChatKit");
    let tree: Renderer | null = null;
    await act(async () => {
      tree = create(<ChatBubble role="assistant" {...props} />);
    });
    await act(async () => {
      await kit.loadAriChatKit();
    });
    return tree as unknown as Renderer;
  }

  const nameLinks = (tree: Renderer): RenderNode[] =>
    tree.root.findAll(
      (node) =>
        node.type === Text &&
        node.props.testID === "ari-name-link" &&
        typeof node.props.onPress === "function",
    );

  it("underlines the name (same colour and weight), labels it, and pushes its route", async () => {
    const tree = await renderBubble({
      text: "**Afrobeats Live** sold 11 tickets. Afrobeats Live is on Friday; see your discounts for Harmattan Club.",
      links: [
        { text: "Afrobeats Live", path: event },
        { text: "Harmattan Club", path: brand },
      ],
    });
    const found = nameLinks(tree);
    expect(found.map((node) => textOf(node))).toEqual([
      "Afrobeats Live",
      "Harmattan Club",
    ]);
    const first = found[0];
    expect(first.props.accessibilityRole).toBe("link");
    expect(first.props.accessibilityLabel).toBe("Open Afrobeats Live");
    const style = Object.assign(
      {},
      ...([first.props.style] as unknown[]).flat(3).filter(Boolean),
    ) as Record<string, unknown>;
    expect(style.textDecorationLine).toBe("underline");
    expect(style.textDecorationColor).toBeTruthy();
    // Same colour and weight as the prose: the link sets neither.
    expect(style.color).toBeUndefined();
    expect(style.fontWeight).toBeUndefined();
    await act(async () => {
      (first.props.onPress as () => void)();
      await flush();
    });
    expect(mockPush).toHaveBeenCalledWith(event);
    await act(async () => {
      (found[1].props.onPress as () => void)();
      await flush();
    });
    expect(mockPush).toHaveBeenLastCalledWith(brand);
    tree.unmount();
  });

  it("ignores unsafe paths and names that are not in the text", async () => {
    const tree = await renderBubble({
      text: "Afrobeats Live sold 11 tickets.",
      links: parseAriTextLinks([
        { text: "Afrobeats Live", path: "https://evil.example/x" },
        { text: "Nowhere Party", path: event },
      ]),
    });
    expect(nameLinks(tree)).toHaveLength(0);
    expect(
      tree.root
        .findAll((node) => node.type === Text)
        .map((node) => textOf(node))
        .join(""),
    ).toContain("Afrobeats Live sold 11 tickets.");
    tree.unmount();
  });
});

// ─────────────────────────── (b) route actions ─────────────────────────────

describe("(b) route actions", () => {
  it("allows a server route to /event/ and /trip/, still refuses unsafe ones", () => {
    const parse = (route: string) =>
      parseAriRendition({
        schema_version: 2,
        rendition_id: "receipt:pa-1",
        kind: "receipt",
        title: "Event created",
        body: "Saved and checked in Mingla.",
        state: "submitted",
        blocks: [],
        actions: [
          {
            id: "open",
            label: "Open",
            style: "secondary",
            behavior: { type: "route", route },
          },
        ],
      });
    const routeOf = (route: string): string | undefined =>
      (
        parse(route) as {
          actions?: { behavior: { route?: string } }[];
        } | null
      )?.actions?.[0]?.behavior.route;
    expect(routeOf(`/event/${uuid(1)}`)).toBe(`/event/${uuid(1)}`);
    expect(routeOf(`/trip/${uuid(1)}`)).toBe(`/trip/${uuid(1)}`);
    // #4599 follow-up: the server's routeForEventRow paths all open.
    for (const route of [
      `/event/${uuid(1)}/edit`,
      `/trip/${uuid(1)}/edit`,
      `/rsvp/${uuid(1)}`,
      `/rsvp/${uuid(1)}/edit`,
      `/experience/${uuid(1)}`,
      `/brand/${uuid(1)}`,
      `/brand/${uuid(1)}/discounts`,
    ]) {
      expect(routeOf(route)).toBe(route);
    }
    expect(routeOf("/rsvp/../admin")).toBeUndefined();
    expect(routeOf("/event/../admin")).toBeUndefined();
    expect(routeOf("//evil.example/event/1")).toBeUndefined();
  });
});

// ───────────────────────────── (c) receipt ─────────────────────────────────

function renderCard(
  value: unknown,
  onAction?: (interaction: AriRenditionInteraction) => void,
): Renderer {
  const parsed = parseAriRendition(value);
  if (!parsed) throw new Error("rendition did not parse");
  let renderer: Renderer | null = null;
  void act(() => {
    renderer = create(
      <AriRenditionCard rendition={parsed} showOrb={false} onAction={onAction} />,
    );
  });
  return renderer as unknown as Renderer;
}

/**
 * Footer buttons are the kit Button at size "sm" (36 high) with a 4 px
 * vertical hitSlop (44 target), and the kit Button draws its label with
 * numberOfLines={1} (read from its source: its Pressable render function
 * cannot be drawn by this renderer).
 */
function expectKitButtonsOneLine(tree: Renderer, labels: string[]): void {
  const buttons = tree.root.findAll(
    (node) => node.props.testID === "kit-button" && node.type !== "View",
  );
  const shown = buttons.map((node) => node.props.accessibilityLabel);
  for (const label of labels) expect(shown).toContain(label);
  for (const node of buttons) {
    expect(node.props.size).toBe("sm");
    expect(node.props.hitSlop).toEqual({ top: 4, bottom: 4, left: 0, right: 0 });
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("fs") as typeof import("fs");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require("path") as typeof import("path");
  const source = fs.readFileSync(
    path.join(__dirname, "../../ui/Button.tsx"),
    "utf8",
  );
  expect(source).toMatch(/numberOfLines=\{1\}[\s\S]{0,800}\{label\}/);
}

describe("(c) the canonical receipt", () => {
  it("draws the tick, title, one row and a single one-line Open that routes", () => {
    const onAction = jest.fn();
    const tree = renderCard(
      {
        schema_version: 2,
        rendition_id: "receipt:pa-1",
        kind: "receipt",
        eyebrow: "Event draft",
        title: "Detty December Weekend created",
        body: "Saved and checked in Mingla.",
        tone: "success",
        state: "submitted",
        graphic: "event",
        blocks: [
          {
            type: "key_value",
            version: 1,
            id: "receipt",
            rows: [{ label: "Price", value: "₦110,200" }],
          },
        ],
        actions: [
          {
            id: "open",
            label: "Open",
            style: "secondary",
            behavior: { type: "route", route: `/event/${uuid(1)}` },
          },
        ],
      },
      onAction,
    );
    expect(isCanonicalAriCardKind("receipt")).toBe(true);
    expect(
      tree.root.findAll((node) => node.props.testID === "ari-canonical-card"),
    ).not.toHaveLength(0);
    const well = tree.root.findAll(
      (node) => node.props.testID === "ari-card-header-icon",
    )[0];
    expect(well).toBeDefined();
    const all = tree.root
      .findAll((node) => node.type === Text)
      .map((node) => textOf(node))
      .join(" | ");
    expect(all).toContain("Detty December Weekend created");
    // No eyebrow, no banner, no "Verified" ribbon.
    expect(all).not.toContain("EVENT DRAFT");
    expect(all).not.toContain("EVENT PLAN");
    expect(all).not.toContain("Verified");
    // Money in a row never wraps.
    const money = tree.root.findAll(
      (node) => node.props.testID === "ari-card-money" && node.type === Text,
    );
    expect(money.map((node) => node.props.numberOfLines)).toEqual([1]);
    // One footer button, one line, routes.
    const footer = tree.root.findAll(
      (node) => node.props.testID === "ari-card-footer",
    );
    expect(footer).not.toHaveLength(0);
    const open = tree.root.findAll(
      (node) =>
        node.props.accessibilityLabel === "Open" &&
        typeof node.props.onPress === "function",
    );
    expect(open.length).toBeGreaterThan(0);
    expectKitButtonsOneLine(tree, ["Open"]);
    void act(() => {
      (open[0].props.onPress as () => void)();
    });
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0][0].action.behavior).toEqual({
      type: "route",
      route: `/event/${uuid(1)}`,
    });
    void act(() => tree.unmount());
  });
});

// ─────────────────────────── (d) 0-step trail ──────────────────────────────

describe("(d) the 0-step done line", () => {
  it('reads "Answered in Ns · fixed 1" and keeps the fix rows openable', () => {
    expect(ariTrailLine(0, 4, { fixed: 1, leftOut: 0 })).toBe(
      "Answered in 4s · fixed 1",
    );
    expect(ariTrailLine(0, 6, { fixed: 0, leftOut: 2 })).toBe(
      "Answered in 6s · 2 left out",
    );
    expect(ariTrailLine(0, 6, { fixed: 1, leftOut: 1 })).toBe(
      "Answered in 6s · fixed 1 · 1 left out",
    );
    expect(ariTrailLine(0, 4)).toBe("Answered in 4s");
    expect(ariTrailAccessibilityLabel(0, 4, false, { fixed: 1, leftOut: 0 })).toBe(
      "Answered in 4 seconds, fixed 1 detail. Show steps",
    );
  });
});

// ───────────────────────── (e) money and tiles ─────────────────────────────

describe("(e) money never wraps", () => {
  it("draws tile figures on one line, shrinking to 80 % at most; a long one spans the card", () => {
    expect(isAriMoneyText("₦110,200")).toBe(true);
    expect(isAriMoneyText("NGN 110,200")).toBe(true);
    expect(isAriMoneyText("$35")).toBe(true);
    expect(isAriMoneyText("Friday 6 November")).toBe(false);
    expect(ariTileSpansFullWidth("₦110,200")).toBe(false);
    expect(ariTileSpansFullWidth("₦12,345,678.00")).toBe(true);
    const tree = renderCard({
      schema_version: 2,
      rendition_id: "read:get_brand_sales",
      kind: "result",
      title: "This month",
      body: "Sales across your events",
      state: "ready",
      blocks: [
        {
          type: "metrics",
          version: 1,
          id: "sales",
          items: [
            { id: "gross", label: "Gross", value: "₦12,345,678.00" },
            { id: "tickets", label: "Tickets", value: "182" },
            { id: "orders", label: "Orders", value: "96" },
          ],
        },
      ],
    });
    const values = tree.root.findAll(
      (node) =>
        node.props.testID === "ari-card-tile-value" && node.type === Text,
    );
    expect(values).toHaveLength(3);
    for (const value of values) {
      expect(value.props.numberOfLines).toBe(1);
      expect(value.props.adjustsFontSizeToFit).toBe(true);
      expect(value.props.minimumFontScale).toBe(0.8);
    }
    const tiles = tree.root.findAll(
      (node) => node.props.testID === "ari-card-tile" && node.type === View,
    );
    const flat = (style: unknown): Record<string, unknown> =>
      Object.assign({}, ...([style] as unknown[]).flat(3).filter(Boolean));
    expect(flat(tiles[0].props.style).flexBasis).toBe("100%");
    expect(flat(tiles[1].props.style).flexBasis).toBe("40%");
    void act(() => tree.unmount());
  });
});

// ─────────────────────────── (f) footer buttons ────────────────────────────

describe("(f) footer buttons", () => {
  it("keeps at most one primary and one secondary, each on one line", () => {
    const action = (id: string, style: "primary" | "secondary" | "danger") => ({
      id,
      label: id,
      style,
      behavior: { type: "reply" as const, message: id },
    });
    expect(
      ariCanonicalFooterActions([
        action("Confirm", "primary"),
        action("Edit", "secondary"),
        action("Again", "primary"),
        action("Cancel", "danger"),
      ]).map((a) => a.id),
    ).toEqual(["Confirm", "Edit"]);
    const tree = renderCard({
      schema_version: 2,
      rendition_id: "proposal:create_event",
      kind: "proposal",
      title: "Create Detty December Weekend",
      body: "Check the details, then confirm.",
      state: "ready",
      graphic: "event",
      blocks: [{ type: "paragraph", version: 1, id: "p", text: "Lagos" }],
      actions: [
        {
          id: "edit",
          label: "Edit",
          style: "secondary",
          behavior: { type: "reply", message: "Edit" },
        },
        {
          id: "confirm",
          label: "Confirm",
          style: "primary",
          behavior: { type: "reply", message: "Confirm" },
        },
      ],
    });
    expectKitButtonsOneLine(tree, ["Edit", "Confirm"]);
    const footer = tree.root.findAll(
      (node) => node.props.testID === "ari-card-footer",
    );
    const footerStyle = Object.assign(
      {},
      ...([footer[0]?.props.style] as unknown[]).flat(3).filter(Boolean),
    ) as Record<string, unknown>;
    // Two that do not fit side by side stack (wrap the row, not the label).
    expect(footerStyle.flexWrap).toBe("wrap");
    void act(() => tree.unmount());
  });
});

// ─────────────────────── (g) one proposal on screen ────────────────────────

describe("(g) one proposal on screen", () => {
  // #4599 follow-up: the rule now also takes "is this the last row" — a
  // proposal with anything after it is resolved (seen live 12-13).
  it("draws a proposal rendition only with no live card and nothing after it", () => {
    expect(isHiddenBehindLiveProposal({ kind: "proposal" }, true, true)).toBe(true);
    expect(isHiddenBehindLiveProposal({ kind: "proposal" }, false, true)).toBe(false);
    expect(isHiddenBehindLiveProposal({ kind: "proposal" }, false, false)).toBe(true);
    expect(isHiddenBehindLiveProposal({ kind: "proposal" }, true, false)).toBe(true);
    expect(isHiddenBehindLiveProposal({ kind: "result" }, true, false)).toBe(false);
    expect(isHiddenBehindLiveProposal({ kind: "receipt" }, false, false)).toBe(false);
    expect(isHiddenBehindLiveProposal(null, true, false)).toBe(false);
  });

  it("the real thread draws the live ToolProposalCard and not the turn's proposal card", () => {
    const proposalRendition = {
      schema_version: 2,
      rendition_id: "proposal:pa-1",
      kind: "proposal",
      title: "Create Detty December Weekend",
      body: "Check the details, then confirm.",
      state: "ready",
      blocks: [],
      actions: [
        {
          id: "confirm",
          label: "Confirm",
          style: "primary",
          behavior: { type: "confirm", pending_action_id: "pa-1" },
        },
      ],
    };
    const messages = [
      {
        id: "u1",
        conversation_id: "c1",
        role: "user",
        content: { text: "Create Detty December Weekend" },
        client_turn_id: "turn-1",
        tool_calls: null,
        tool_results: null,
        created_at: "2026-12-12T10:00:00.000Z",
      },
      {
        id: "a1",
        conversation_id: "c1",
        role: "assistant",
        content: {
          text: "Here is the event. Check it, then confirm.",
          structured: { rendition: proposalRendition },
        },
        client_turn_id: "turn-1",
        tool_calls: { pending_action_id: "pa-1" },
        tool_results: null,
        created_at: "2026-12-12T10:00:03.000Z",
      },
    ] as unknown as AgentMessage[];

    const renderThread = (pending: boolean): Renderer => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { MessageList } = require("../MessageList") as typeof import("../MessageList");
      let tree: Renderer | null = null;
      void act(() => {
        tree = create(
          <MessageList
            messages={messages}
            pendingAction={
              pending
                ? {
                    pending_action_id: "pa-1",
                    tool_name: "create_event",
                    tool_args: { title: "Detty December Weekend" },
                  }
                : null
            }
            isExecuting={false}
            onConfirm={async () => ({ ok: true })}
            onCancel={() => undefined}
          />,
        );
      });
      return tree as unknown as Renderer;
    };
    const proposalCards = (tree: Renderer): RenderNode[] =>
      tree.root.findAll(
        (node) =>
          node.type === View &&
          node.props.testID === "ari-canonical-card" &&
          node.props.accessibilityLabel === "Create Detty December Weekend",
      );

    const live = renderThread(true);
    expect(
      live.root.findAll((node) => node.type === "ToolProposalCardStub"),
    ).toHaveLength(1);
    expect(proposalCards(live)).toHaveLength(0);
    void act(() => live.unmount());

    const settled = renderThread(false);
    expect(
      settled.root.findAll((node) => node.type === "ToolProposalCardStub"),
    ).toHaveLength(0);
    expect(proposalCards(settled)).toHaveLength(1);
    void act(() => settled.unmount());

    // #4599 follow-up: once the action resolved and a later row exists (the
    // receipt's follow-up text), the old proposal card never comes back.
    messages.push({
      id: "a2",
      conversation_id: "c1",
      role: "assistant",
      content: { text: "Done. Detty December Weekend is saved as a draft." },
      client_turn_id: "turn-1",
      tool_calls: null,
      tool_results: null,
      created_at: "2026-12-12T10:00:09.000Z",
    } as unknown as AgentMessage);
    const resolved = renderThread(false);
    expect(
      resolved.root.findAll((node) => node.type === "ToolProposalCardStub"),
    ).toHaveLength(0);
    expect(proposalCards(resolved)).toHaveLength(0);
    const confirmButtons = resolved.root.findAll(
      (node) =>
        node.props.accessibilityLabel === "Confirm" &&
        typeof node.props.onPress === "function",
    );
    expect(confirmButtons).toHaveLength(0);
    void act(() => resolved.unmount());
  });
});
