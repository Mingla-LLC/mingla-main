// #4599 tester (adversarial): a server-sent route can never pose as an event
// row, the server row cap meets the "more in Events" row, a one-tile and a
// two-currency sales card survive the parser, and only READ cards lose the
// banner (proposals keep it until their own follow-up).
import React from "react";
import { View } from "react-native";

import {
  AriRenditionCard,
  type AriRenditionInteraction,
} from "../AriRenditionPreview";
import {
  isSupersededRenditionTapAllowed,
  parseAriRendition,
} from "../ariRenditionProtocol";
import { eventRowAction } from "../AriEventListBlock";

(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type JsonNode = { children?: (string | JsonNode)[] };
type RenderNode = {
  props: Record<string, unknown>;
  type: unknown;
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

const uuid = (n: number): string =>
  `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, "0")}`;

function render(
  value: unknown,
  onAction?: (interaction: AriRenditionInteraction) => void,
): Renderer {
  const parsed = parseAriRendition(value);
  if (!parsed) throw new Error("rendition did not parse");
  let renderer: Renderer | null = null;
  act(() => {
    renderer = create(
      <AriRenditionCard rendition={parsed} onAction={onAction} />,
    );
  });
  return renderer as unknown as Renderer;
}

const pressables = (renderer: Renderer, label: string): RenderNode[] =>
  renderer.root.findAll(
    (node) =>
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === "function",
  );

describe("#4599 tester: event cards, adversarial", () => {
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

  // #4599 one card: receipts now carry a server "Open" route to `/event/<id>`,
  // so `/event/` joined SAFE_ROUTE_PREFIXES; the server CAN send it now. The
  // answered-card rule below is unchanged.
  it("A1 the server may send an event route (receipt Open); only exact event routes pass on an answered card", () => {
    const parsed = parseAriRendition({
      schema_version: 2,
      rendition_id: "read:list_events",
      kind: "result",
      title: "Your events",
      body: "1 event",
      state: "ready",
      blocks: [],
      actions: [
        {
          id: `open-${uuid(1)}`,
          label: "Open",
          style: "secondary",
          behavior: { type: "route", route: `/event/${uuid(1)}` },
        },
      ],
    });
    const actions = (parsed as { actions?: unknown[] } | null)?.actions ?? [];
    expect(
      actions.some(
        (action) =>
          (action as { behavior?: { route?: string } }).behavior?.route ===
          `/event/${uuid(1)}`,
      ),
    ).toBe(true);
    const route = (r: string, actionId = `open-${uuid(1)}`) => ({
      id: actionId,
      label: "Open",
      style: "secondary" as const,
      behavior: { type: "route" as const, route: r },
    });
    expect(isSupersededRenditionTapAllowed(route(`/event/${uuid(1)}`))).toBe(
      true,
    );
    expect(
      isSupersededRenditionTapAllowed(route(`/trip/${uuid(1)}/edit`)),
    ).toBe(true);
    expect(
      isSupersededRenditionTapAllowed(route(`/event/${uuid(1)}/delete`)),
    ).toBe(false);
    expect(
      isSupersededRenditionTapAllowed(route(`/event/${uuid(1)}?x=1`)),
    ).toBe(false);
    expect(isSupersededRenditionTapAllowed(route("/event/not-a-uuid"))).toBe(
      false,
    );
    expect(
      isSupersededRenditionTapAllowed(route(`/event/${uuid(1)}`, "confirm")),
    ).toBe(false);
    for (const status of [
      "scheduled",
      "live",
      "ended",
      "cancelled",
      "draft",
    ] as const) {
      for (const kind of ["event", "trip"] as const) {
        const action = eventRowAction({
          id: uuid(2),
          ref: { kind, id: uuid(2), status },
          title: "Row",
          status_label: "Scheduled",
        });
        expect(isSupersededRenditionTapAllowed(action)).toBe(true);
      }
    }
  });

  it("A2 the server's 20-row cap: Show all 20, then the rest open the Events tab", () => {
    const onAction = jest.fn();
    const rowsSent = Array.from({ length: 20 }, (_, index) => ({
      id: uuid(index + 1),
      ref: { kind: "event", id: uuid(index + 1), status: "scheduled" },
      title: `Night ${index + 1}`,
      status_label: "Scheduled",
    }));
    const renderer = render(
      {
        schema_version: 2,
        rendition_id: "read:list_events",
        kind: "result",
        title: "Your events",
        body: "25 events · 25 upcoming",
        state: "ready",
        blocks: [
          {
            type: "event_list",
            version: 1,
            id: "events",
            total: 25,
            groups: [{ id: "upcoming", label: "Upcoming", rows: rowsSent }],
          },
        ],
      },
      onAction,
    );
    const text = allText(renderer.toJSON());
    expect(text).toContain("5 more in Events");
    expect(text).not.toContain("Night 9");
    const more = pressables(renderer, "5 more in Events. Opens Events.");
    expect(more.length).toBeGreaterThan(0);
    act(() => {
      (more[0].props.onPress as () => void)();
    });
    const interaction = onAction.mock.calls[0][0] as AriRenditionInteraction;
    expect(interaction.action.behavior).toEqual({
      type: "route",
      route: "/(tabs)/hub/events",
    });
    const showAll = pressables(renderer, "Show all 20 events");
    expect(showAll.length).toBeGreaterThan(0);
    act(() => {
      (showAll[0].props.onPress as () => void)();
    });
    expect(allText(renderer.toJSON())).toContain("Night 20");
    act(() => renderer.unmount());
  });

  it("A3 a one-tile sales card and a two-currency card parse and render every tile", () => {
    const sales = (items: Record<string, string>[]) => ({
      schema_version: 2,
      rendition_id: "read:get_event_order_reconciliation",
      kind: "result",
      title: "Detty December Weekend",
      body: "Ticket sales · from orders",
      state: "ready",
      blocks: [{ type: "metrics", version: 1, id: "event-sales", items }],
    });
    const one = render(
      sales([{ id: "sold", label: "Tickets sold", value: "0" }]),
    );
    expect(allText(one.toJSON())).toContain("Tickets sold");
    act(() => one.unmount());
    const two = render(
      sales([
        { id: "sold", label: "Tickets sold", value: "3" },
        { id: "gross-ngn", label: "Gross (NGN)", value: "₦30,000" },
        { id: "refunded-ngn", label: "Refunded (NGN)", value: "₦10,000" },
        { id: "net-ngn", label: "Net revenue (NGN)", value: "₦20,000" },
        { id: "gross-usd", label: "Gross (USD)", value: "$25" },
        { id: "net-usd", label: "Net revenue (USD)", value: "$25" },
      ]),
    );
    const text = allText(two.toJSON());
    for (const label of [
      "Gross (NGN)",
      "Refunded (NGN)",
      "Net revenue (NGN)",
      "Gross (USD)",
      "Net revenue (USD)",
    ]) {
      expect(text).toContain(label);
    }
    expect(text).not.toContain("EVENT PLAN");
    act(() => two.unmount());
  });

  // #4599 one card ("text first, one card") is that follow-up: a proposal is
  // now a canonical card too, so it also loses the banner and gets the header.
  it("A4 read cards and (since one card) proposals lose the banner and share the header", () => {
    const proposal = render({
      schema_version: 2,
      rendition_id: "proposal:create_event",
      kind: "proposal",
      title: "Create Detty December Weekend",
      body: "Check the details, then confirm.",
      state: "ready",
      graphic: "event",
      blocks: [{ type: "paragraph", version: 1, id: "p", text: "Lagos" }],
    });
    expect(allText(proposal.toJSON())).not.toContain("EVENT PLAN");
    expect(
      proposal.root.findAll(
        (node) => node.props.testID === "ari-card-header-icon",
      ).length,
    ).toBeGreaterThan(0);
    act(() => proposal.unmount());
    const read = render({
      schema_version: 2,
      rendition_id: "read:list_events",
      kind: "result",
      title: "Your events",
      body: "2 events",
      state: "ready",
      graphic: "event",
      eyebrow: "Mingla workspace",
      blocks: [
        {
          type: "list",
          version: 1,
          id: "events-upcoming",
          title: "Upcoming",
          style: "bullet",
          items: [
            "Night 1 — Wed 2 Dec, 6:00 PM EST · Scheduled · Hidden · Online",
          ],
        },
      ],
    });
    const text = allText(read.toJSON());
    expect(text).not.toContain("EVENT PLAN");
    expect(text).not.toContain("MINGLA WORKSPACE");
    expect(text).toContain("Night 1 — Wed 2 Dec, 6:00 PM EST");
    act(() => read.unmount());
  });

  it("A5 the parser drops duplicate groups, a total below the rows, an empty optional and a bad status", () => {
    const base = {
      type: "event_list",
      version: 1,
      id: "events",
      total: 1,
      groups: [
        {
          id: "upcoming",
          label: "Upcoming",
          rows: [
            {
              id: uuid(1),
              ref: { kind: "event", id: uuid(1), status: "scheduled" },
              title: "A",
              status_label: "Scheduled",
            },
          ],
        },
      ],
    };
    const parse = (block: unknown) =>
      parseAriRendition({
        schema_version: 2,
        rendition_id: "read:list_events",
        kind: "result",
        title: "Your events",
        body: "1 event",
        state: "ready",
        blocks: [block],
      });
    expect(parse(base)).not.toBeNull();
    const clone = () => JSON.parse(JSON.stringify(base));
    const dup = clone();
    dup.groups.push(clone().groups[0]);
    dup.total = 2;
    expect(parse(dup)).toBeNull();
    const low = clone();
    low.total = 0;
    expect(parse(low)).toBeNull();
    const empty = clone();
    empty.groups[0].rows[0].when = "";
    expect(parse(empty)).toBeNull();
    const status = clone();
    status.groups[0].rows[0].ref.status = "archived";
    expect(parse(status)).toBeNull();
  });
});
