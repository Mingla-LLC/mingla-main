// MINGLA-INVARIANT: I-ARI-READ-CARD-NO-BANNER | issue #4599 | A read card (kind "result") renders the §5.6 shared header (icon well, title, one-line meta) with no eyebrow and no decorative graphic, including read cards stored in older messages; an events-list row opens its event through routeForEventRow.
import React from "react";
import { StyleSheet, View } from "react-native";

import {
  AriRenditionCard,
  type AriRenditionInteraction,
} from "../AriRenditionPreview";
import { buildAriUiCapabilities } from "../ariRenditionCapabilities";
import {
  isSupersededRenditionTapAllowed,
  parseAriRendition,
} from "../ariRenditionProtocol";

(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type JsonNode = { children?: (string | JsonNode)[] };
type RenderNode = {
  props: Record<string, unknown>;
  type: unknown;
  findAll: (predicate: (node: RenderNode) => boolean) => RenderNode[];
};
type Renderer = {
  toJSON: () => JsonNode | JsonNode[] | null;
  root: {
    findAll: (predicate: (node: RenderNode) => boolean) => RenderNode[];
  };
  unmount: () => void;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (callback: () => void) => void;
  create: (element: React.ReactElement) => Renderer;
};

jest.mock("react-native-reanimated", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactNative = require("react-native") as { View: typeof View };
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
  };
});

jest.mock("../../AriOrb", () => ({
  AriOrb: (): React.ReactElement => <View testID="ari-orb" />,
}));

jest.mock("../../../ui/Button", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react") as typeof React;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactNative = require("react-native") as typeof import("react-native");
  return {
    Button: ({
      label,
      onPress,
      accessibilityLabel,
    }: {
      label: string;
      onPress: () => void;
      accessibilityLabel?: string;
    }): React.ReactElement =>
      ReactModule.createElement(
        ReactNative.Pressable,
        { onPress, accessibilityRole: "button", accessibilityLabel },
        label,
      ),
  };
});

jest.mock("expo-linear-gradient", () => ({
  LinearGradient: ({ children }: { children?: React.ReactNode }) => (
    <View>{children}</View>
  ),
}));

const allText = (node: JsonNode | JsonNode[] | null): string => {
  if (node === null) return "";
  if (Array.isArray(node)) return node.map(allText).join(" ");
  return (node.children ?? [])
    .map((child) => (typeof child === "string" ? child : allText(child)))
    .join(" ");
};

const id = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;
const row = (
  n: number,
  title: string,
  extra: Record<string, unknown> = {},
  ref: { kind?: string; status?: string } = {},
): Record<string, unknown> => ({
  id: id(n),
  ref: {
    kind: ref.kind ?? "event",
    id: id(n),
    status: ref.status ?? "scheduled",
  },
  title,
  status_label: "Scheduled",
  ...extra,
});

/** The server's T1 card (Harmattan Club, 30 Nov 2026), synthetic ids. */
const EVENT_LIST_BLOCK = {
  type: "event_list",
  version: 1,
  id: "events",
  total: 9,
  groups: [
    {
      id: "upcoming",
      label: "Upcoming",
      rows: [
        row(1, "Sunday Rooftop Sessions", {
          when: "Sun 6 Dec, 7:00 PM WAT",
          sold: "2 of 60 sold",
          place: "Lagos",
        }),
        row(2, "Live payment test (team only)", {
          when: "Tue 15 Dec, 7:00 PM EST",
          status_label: "Scheduled · Hidden",
          sold: "4 of 11 sold",
          place: "Online",
        }),
        row(3, "Detty December Weekend", {
          when: "Sat 19 Dec, 9:00 PM WAT",
          when_extra: "1 more date",
          status_label: "Scheduled · Hidden",
          sold: "2 of 255 sold",
          place: "Lagos",
        }),
      ],
    },
    {
      id: "drafts",
      label: "Drafts",
      rows: [
        row(
          4,
          "Untitled draft",
          { when: "No date yet", status_label: "Draft", place: "Lagos" },
          { status: "draft" },
        ),
        row(
          5,
          "4420 capture trip",
          { when: "No date yet", status_label: "Draft" },
          { kind: "trip", status: "draft" },
        ),
        row(
          6,
          "4420 capture event",
          {
            when: "Mon 14 Dec, doors 9:00 PM WAT",
            status_label: "Draft",
            place: "Lagos",
          },
          { status: "draft" },
        ),
      ],
    },
    {
      id: "past",
      label: "Past",
      rows: [
        row(
          7,
          "Highlife Live: Room + Stream",
          {
            when: "Sat 31 Oct, 8:00 PM WAT",
            status_label: "Ended · Hidden",
            sold: "15 of 80 sold",
            place: "Lagos + online",
          },
          { status: "ended" },
        ),
        row(
          8,
          "Amapiano Live",
          {
            when: "Sat 24 Oct, 9:00 PM WAT",
            status_label: "Ended · Hidden",
            sold: "0 of 500 sold",
            place: "Online",
          },
          { status: "ended" },
        ),
        row(
          9,
          "Harmattan Nights vol. 1",
          {
            when: "Sat 24 Oct, 8:00 PM WAT",
            status_label: "Ended · Hidden",
            place: "Lagos",
          },
          { status: "ended" },
        ),
      ],
    },
  ],
};

const card = (blocks: unknown[], extra: Record<string, unknown> = {}) => ({
  schema_version: 2,
  rendition_id: "read:list_events",
  kind: "result",
  title: "Your events",
  body: "9 events · 3 upcoming · 3 drafts · 3 past",
  state: "ready",
  blocks,
  ...extra,
});

function render(
  value: unknown,
  onAction?: (interaction: AriRenditionInteraction) => void,
  superseded = false,
): Renderer {
  const parsed = parseAriRendition(value);
  if (!parsed) throw new Error("rendition did not parse");
  let renderer: Renderer | null = null;
  act(() => {
    renderer = create(
      <AriRenditionCard
        rendition={parsed}
        superseded={superseded}
        onAction={onAction}
      />,
    );
  });
  return renderer as unknown as Renderer;
}

/** One node per row (the Pressable and its host view share the testID). */
const rows = (renderer: Renderer): RenderNode[] => [
  ...new Map(
    renderer.root
      .findAll(
        (node) =>
          typeof node.props.testID === "string" &&
          (node.props.testID as string).startsWith("ari-event-row-") &&
          typeof node.props.onPress === "function",
      )
      .map((node) => [node.props.testID as string, node] as const),
  ).values(),
];

describe("#4599 Ari event cards", () => {
  const consoleError = console.error;
  beforeAll(() => {
    jest
      .spyOn(console, "error")
      .mockImplementation((message: unknown, ...details: unknown[]) => {
        if (
          typeof message === "string" &&
          message.includes("react-test-renderer is deprecated")
        )
          return;
        consoleError(message, ...details);
      });
  });
  afterAll(() => jest.restoreAllMocks());

  it("J1 an older stored read card shows the shared header, no banner and no eyebrow", () => {
    const renderer = render({
      schema_version: 2,
      rendition_id: "read:get_event_settings",
      kind: "result",
      eyebrow: "Mingla workspace",
      title: "Detty December Weekend settings",
      body: "Confirmed settings and explicit gaps from the same event read.",
      state: "ready",
      graphic: "event",
      blocks: [
        {
          type: "key_value",
          version: 1,
          id: "facts",
          rows: [{ label: "Status", value: "Scheduled" }],
        },
      ],
    });
    const text = allText(renderer.toJSON());
    expect(text).not.toContain("EVENT PLAN");
    expect(text).not.toContain("Confirmed fields appear below");
    expect(text).not.toContain("MINGLA WORKSPACE");
    expect(text).toContain("Detty December Weekend settings");
    expect(
      renderer.root.findAll(
        (node) => node.props.testID === "ari-card-header-icon",
      ).length,
    ).toBeGreaterThan(0);
    act(() => renderer.unmount());
  });

  // #4599 compact card (design section 6): a link-only row reads "Link only"
  // with a link icon (never "Hidden"), sold reads "4/11 sold" with a bar,
  // drafts say "No tickets yet", and no row has a chevron.
  it("J2 the events card shows grouped rows, 8 then Show all, sold only when present, Link only for a hidden event", () => {
    const renderer = render(card([EVENT_LIST_BLOCK]));
    const text = allText(renderer.toJSON());
    expect(text).toContain("UPCOMING");
    expect(text).toContain("DRAFTS");
    expect(text).toContain("PAST");
    expect(text.indexOf("UPCOMING")).toBeLessThan(text.indexOf("DRAFTS"));
    expect(text.indexOf("DRAFTS")).toBeLessThan(text.indexOf("PAST"));
    expect(text).toContain("9 events · 3 upcoming · 3 drafts · 3 past");
    expect(rows(renderer)).toHaveLength(8);
    expect(text).not.toContain("Harmattan Nights vol. 1");
    expect(text).not.toContain("Hidden");
    expect(text).toContain("Link only");
    expect(text).toContain("/11 sold");
    expect(text).toContain("No tickets yet");
    for (const row of rows(renderer)) {
      expect(row.findAll((node) => node.props.name === "chevR")).toHaveLength(0);
      expect(row.findAll((node) => node.props.testID === "ari-event-row-dot").length).toBeGreaterThan(0);
    }
    expect(text).toContain("1 more date");
    // Drafts carry no sold count; the draft trip has no place either.
    const draftTrip = rows(renderer).find(
      (node) => node.props.testID === `ari-event-row-${id(5)}`,
    );
    expect(draftTrip?.props.accessibilityLabel).toBe(
      "4420 capture trip, No date yet, Draft. Opens the draft.",
    );
    const showAll = renderer.root.findAll(
      (node) =>
        node.props.accessibilityLabel === "Show all 9 events" &&
        typeof node.props.onPress === "function",
    );
    expect(showAll.length).toBeGreaterThan(0);
    act(() => {
      (showAll[0].props.onPress as () => void)();
    });
    expect(rows(renderer)).toHaveLength(9);
    expect(allText(renderer.toJSON())).toContain("Harmattan Nights vol. 1");
    // Harmattan Nights has no sold string: none is invented.
    const nights = rows(renderer).find(
      (node) => node.props.testID === `ari-event-row-${id(9)}`,
    );
    expect(nights?.props.accessibilityLabel).toBe(
      "Harmattan Nights vol. 1, Sat 24 Oct, 8:00 PM WAT, Ended · Hidden, Lagos. Opens the event.",
    );
    expect(allText(renderer.toJSON())).not.toContain("Show all 9 events");
    act(() => renderer.unmount());
  });

  it("J3 a row tap opens the event, the draft event editor or the draft trip editor", () => {
    const onAction = jest.fn();
    const renderer = render(card([EVENT_LIST_BLOCK]), onAction);
    const tap = (n: number): string => {
      const node = rows(renderer).find(
        (item) => item.props.testID === `ari-event-row-${id(n)}`,
      );
      act(() => {
        (node?.props.onPress as () => void)();
      });
      const interaction = onAction.mock.calls[
        onAction.mock.calls.length - 1
      ][0] as AriRenditionInteraction;
      expect(interaction.action.behavior.type).toBe("route");
      return interaction.action.behavior.type === "route"
        ? interaction.action.behavior.route
        : "";
    };
    expect(tap(1)).toBe(`/event/${id(1)}`);
    expect(tap(4)).toBe(`/event/${id(4)}/edit`);
    expect(tap(5)).toBe(`/trip/${id(5)}/edit`);
    act(() => renderer.unmount());

    // An answered card still opens its events (read-only navigation).
    const answered = jest.fn();
    const old = render(card([EVENT_LIST_BLOCK]), answered, true);
    const first = rows(old)[0];
    act(() => {
      (first.props.onPress as () => void)();
    });
    const action = (answered.mock.calls[0][0] as AriRenditionInteraction)
      .action;
    expect(isSupersededRenditionTapAllowed(action)).toBe(true);
    expect(
      isSupersededRenditionTapAllowed({
        id: "add-it",
        label: "Add it myself",
        style: "secondary",
        behavior: { type: "route", route: "/brand/x/edit" },
      }),
    ).toBe(false);
    act(() => old.unmount());
  });

  it("J4 the parser fails closed on a bad ref id, an unknown group or more than 20 rows", () => {
    const withBlock = (block: Record<string, unknown>) =>
      parseAriRendition(card([block]));
    expect(withBlock(EVENT_LIST_BLOCK)?.schema_version).toBe(2);
    const badRef = JSON.parse(JSON.stringify(EVENT_LIST_BLOCK));
    badRef.groups[0].rows[0].ref.id = "not-a-uuid";
    expect(withBlock(badRef)).toBeNull();
    const unknownGroup = JSON.parse(JSON.stringify(EVENT_LIST_BLOCK));
    unknownGroup.groups[0].id = "someday";
    expect(withBlock(unknownGroup)).toBeNull();
    const tooMany = {
      ...EVENT_LIST_BLOCK,
      total: 21,
      groups: [
        {
          id: "upcoming",
          label: "Upcoming",
          rows: Array.from({ length: 21 }, (_, index) => ({
            ...row(1, `Event ${index}`),
            id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
          })),
        },
      ],
    };
    expect(withBlock(tooMany)).toBeNull();
    const route = JSON.parse(JSON.stringify(EVENT_LIST_BLOCK));
    route.groups[0].rows[0].ref.kind = "venue";
    expect(withBlock(route)).toBeNull();
  });

  it("J5 the Host app advertises event_list", () => {
    expect(
      buildAriUiCapabilities({
        platform: "web",
        appVersion: "1.3.0",
        runtimeVersion: null,
      }).features?.extra_blocks,
    ).toContain("event_list");
  });

  it("J6 the sales card shows label-first tiles and a chart header icon", () => {
    const renderer = render({
      schema_version: 2,
      rendition_id: "read:get_event_order_reconciliation",
      kind: "result",
      title: "Live payment test (team only)",
      body: "Ticket sales · from orders",
      state: "ready",
      blocks: [
        {
          type: "metrics",
          version: 1,
          id: "event-sales",
          items: [
            { id: "sold", label: "Tickets sold", value: "4" },
            { id: "gross-ngn", label: "Gross", value: "₦300" },
            { id: "net-ngn", label: "Net revenue", value: "₦300" },
          ],
        },
      ],
    });
    const text = allText(renderer.toJSON());
    expect(text).toContain("Live payment test (team only)");
    expect(text).toContain("Ticket sales · from orders");
    expect(text.indexOf("Tickets sold")).toBeLessThan(text.indexOf("4"));
    expect(text).toContain("Net revenue");
    expect(text).toContain("₦300");
    const tiles = renderer.root.findAll(
      (node) =>
        node.props.accessible === true &&
        node.props.accessibilityLabel === "Tickets sold, 4",
    );
    expect(tiles.length).toBeGreaterThan(0);
    const header = renderer.root.findAll(
      (node) => node.props.testID === "ari-card-header-icon",
    );
    expect(header.length).toBeGreaterThan(0);
    act(() => renderer.unmount());
  });

  it("J7 a website-setup card keeps main's tile look (only the sales card is restyled)", () => {
    const tileStyle = (value: unknown, label: string) => {
      const renderer = render(value);
      const tile = renderer.root.findAll(
        (node) =>
          node.props.accessible === true &&
          typeof node.props.accessibilityLabel === "string" &&
          (node.props.accessibilityLabel as string).startsWith(label),
      )[0];
      const style = StyleSheet.flatten(tile.props.style as never) as Record<
        string,
        unknown
      >;
      const text = allText(renderer.toJSON());
      act(() => renderer.unmount());
      return { style, text };
    };
    const setup = tileStyle(
      {
        schema_version: 2,
        rendition_id: "website-setup:summary",
        kind: "website-setup",
        eyebrow: "Website setup",
        title: "5 ready · 2 need attention",
        body: "Ari checked every required and recommended Website field.",
        tone: "warning",
        state: "ready",
        blocks: [
          {
            type: "metrics",
            version: 1,
            id: "setup-summary",
            items: [
              { id: "verified", label: "Verified", value: "5" },
              { id: "remaining", label: "Remaining", value: "2" },
            ],
          },
        ],
      },
      "Verified",
    );
    // Main's metricCard: bordered, 132 basis, 88 tall, value above label.
    expect(setup.style).toMatchObject({
      flexBasis: 132,
      minHeight: 88,
      borderWidth: 1,
      padding: 16,
    });
    expect(setup.text.indexOf("5")).toBeLessThan(
      setup.text.indexOf("Verified"),
    );
    const sales = tileStyle(
      card(
        [
          {
            type: "metrics",
            version: 1,
            id: "event-sales",
            items: [
              { id: "sold", label: "Tickets sold", value: "4" },
              { id: "net-ngn", label: "Net revenue", value: "₦300" },
            ],
          },
        ],
        {
          rendition_id: "read:get_event_order_reconciliation",
          title: "Live payment test (team only)",
          body: "Ticket sales · from orders",
        },
      ),
      "Tickets sold",
    );
    expect(sales.style).toMatchObject({ flexBasis: "40%", padding: 12 });
    expect(sales.style.borderWidth).toBeUndefined();
  });
});
