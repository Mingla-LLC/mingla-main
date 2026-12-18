/**
 * #4928 S3 — "Unfinished checkouts" and the person sheet (SC-E2, SC-E3, SC-E6), light and dark, on
 * phone and host web, against mocked host RPCs.
 *
 *   P1  the list: names, carts, totals, "left {when}, at {step}", the status chips, and the
 *       recovered card (Back from reminders · Sales · Waiting); light and dark paint from the theme
 *   P2  empty: "Nobody is waiting right now."
 *   P3  reminders off: "Reminders are off for this event" with Turn on (event managers), which opens
 *       the settings; lower ranks read who can turn them on, with no dead button
 *   P4  no contact anywhere: an answer polluted with email and phone keys renders neither
 *   P5  pages: reaching the end asks for the next page with the cursor; the Name search asks the
 *       server with the typed name
 *   P6  host web: the four stat cards and the Person · Cart · Left · Status table, "Contact hidden"
 *   P7  no access (a scanner reaching the URL): a notice, and no read at all
 *   S1  the sheet: name, Left line, Cart, "Contact: Hidden · Mingla sends", Reachable by, the
 *       timeline; no Message button yet (S4); Stop reminders calls the RPC and the chip updates
 *   S2  Stop reminders is not offered below event manager, nor once stopped
 *
 * FAILS-ON-REVERT: copy an `email` key in parseUnfinishedPerson and P4 shows it; drop the Stop
 * call and S1 sees no RPC; drop the off notice and P3 goes red; paint `host` from a fixed colour
 * and P1 goes red in one theme.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = { props: Record<string, unknown>; children: Array<Node | string>; type: unknown };
type Renderer = {
  root: { findAllByProps: (p: Record<string, unknown>) => Node[]; findAll: (f: (n: Node) => boolean) => Node[] };
  unmount: () => void;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const EVENT_ID = "49280000-0000-4000-8000-0000000003e1";
const KEN = "49280000-0000-4000-8000-00000000a001";
const SAM = "49280000-0000-4000-8000-00000000a002";
const PAT = "49280000-0000-4000-8000-00000000a003";

const rpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();
// ORCH-1004: the #4928 reads wait for the restored session (isAuthReady); the session is ready here.
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (name: string, args: Record<string, unknown>) => rpc(name, args) },
}));
let scheme: "light" | "dark" = "dark";
jest.mock("../../../hooks/useHostTheme", () => {
  const actual = jest.requireActual("../../../hooks/useHostTheme") as typeof import("../../../hooks/useHostTheme");
  return { ...actual, useHostTheme: () => (scheme === "light" ? actual.LIGHT_THEME : actual.DARK_THEME) };
});
let wide = false;
jest.mock("../../../hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ isWideDesktop: wide, isWeb: wide, width: wide ? 1280 : 390, isShort: false }),
}));
jest.mock("../../../wrappers/SmartScrollView", () => {
  const { View } = require("react-native");
  return { ScrollView: ({ children }: { children: React.ReactNode }) => <View>{children}</View> };
});
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/Spinner", () => ({ Spinner: () => null }));
jest.mock("../../ui/Sheet", () => {
  const { View } = require("react-native");
  return {
    Sheet: (props: { visible: boolean; children: React.ReactNode; panelBackground?: string }) =>
      props.visible ? (
        <View testID="sheet-open" style={{ backgroundColor: props.panelBackground }}>
          {props.children}
        </View>
      ) : null,
  };
});
jest.mock("../../ui/Toast", () => {
  const { Text } = require("react-native");
  return {
    Toast: (props: { visible: boolean; message: string }) =>
      props.visible ? <Text testID="toast">{props.message}</Text> : null,
  };
});
// FlatList renders its header, every row (or the empty line) and footer, with onEndReached
// exposed (the shared react-native stand-in renders only children).
jest.mock("react-native", () => {
  const actual = jest.requireActual("react-native") as Record<string, unknown>;
  const ReactActual = jest.requireActual("react") as typeof React;
  const View = actual.View as React.ComponentType<{ testID?: string; children?: React.ReactNode }>;
  // The list host keeps onEndReached on its own props, so the test can reach the end.
  const ListHost = (p: { testID?: string; onEndReached?: () => void; children?: React.ReactNode }) =>
    ReactActual.createElement(View, { testID: p.testID }, p.children);
  const Flat = (props: {
    data: unknown[];
    renderItem: (i: { item: unknown; index: number }) => React.ReactElement;
    keyExtractor: (i: unknown) => string;
    ListHeaderComponent?: React.ReactElement;
    ListEmptyComponent?: React.ReactElement;
    ListFooterComponent?: React.ReactElement | null;
    onEndReached?: () => void;
    testID?: string;
  }) =>
    ReactActual.createElement(
      ListHost,
      { testID: props.testID, onEndReached: props.onEndReached },
      props.ListHeaderComponent,
      props.data.length === 0
        ? props.ListEmptyComponent
        : props.data.map((item, index) =>
            ReactActual.createElement(ReactActual.Fragment, { key: props.keyExtractor(item) }, props.renderItem({ item, index })),
          ),
      props.ListFooterComponent,
    );
  return { ...actual, FlatList: Flat };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StyleSheet } from "react-native";
import { DARK_THEME } from "../../../hooks/useHostTheme";
import { UnfinishedCheckoutsScreen } from "../UnfinishedCheckoutsScreen";

const minsAgo = (m: number): string => new Date(Date.now() - m * 60_000).toISOString();
const minsAhead = (m: number): string => new Date(Date.now() + m * 60_000).toISOString();

const row = (over: Record<string, unknown>) => ({
  id: KEN,
  name: "Ken Example",
  cartLines: [{ label: "VIP seat", qty: 1 }],
  totalMinor: 4725000,
  currency: "NGN",
  step: "details",
  leftAt: minsAgo(40),
  status: "waiting",
  reachableBy: ["push", "email", "sms"],
  nextReminder: { kind: "reminder_1", dueAt: minsAhead(20) },
  lastReminder: null,
  timeline: [
    { at: minsAgo(43), kind: "started" },
    { at: minsAgo(40), kind: "left", step: "details" },
    { at: minsAhead(20), kind: "reminder_1", state: "due" },
  ],
  ...over,
});
const ROWS = [
  row({}),
  row({
    id: SAM,
    name: "Sam Placeholder",
    cartLines: [{ label: "General", qty: 4 }],
    totalMinor: 10550000,
    step: "payment",
    leftAt: minsAgo(60 * 26),
    status: "reminded",
    reachableBy: ["email"],
    nextReminder: null,
    lastReminder: { kind: "reminder_2", sentAt: minsAgo(30) },
  }),
  row({ id: PAT, name: null, reachableBy: ["sms"], nextReminder: null, leftAt: minsAgo(60 * 72) }),
];
let summaryAnswer: Record<string, unknown>;
let pages: Record<string, { rows: unknown[]; nextCursor: string | null; flagOn: boolean }>;

const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const allText = (t: Renderer): string => textOf(t.root as unknown as Node);
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const onOpenSettings = jest.fn();
let tree: Renderer | null = null;
const mount = async (props: Partial<{ canRead: boolean; canEdit: boolean }> = {}): Promise<Renderer> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <UnfinishedCheckoutsScreen
          eventId={EVENT_ID}
          eventName="Rooftop Supper"
          roleReady
          canRead={props.canRead ?? true}
          canEdit={props.canEdit ?? true}
          onBack={() => undefined}
          onOpenSettings={onOpenSettings}
        />
      </QueryClientProvider>,
    );
  });
  await settle();
  return tree as Renderer;
};
const press = async (t: Renderer, id: string): Promise<void> => {
  const node = t.root.findAllByProps({ testID: id }).find((n) => typeof n.props.onPress === "function");
  if (node === undefined) throw new Error(`no pressable ${id}`);
  await act(async () => {
    (node.props.onPress as () => void)();
  });
  await settle();
};
const bg = (n: Node): unknown => (StyleSheet.flatten(n.props.style as never) as { backgroundColor?: string } | undefined)?.backgroundColor;

beforeEach(() => {
  rpc.mockReset();
  onOpenSettings.mockReset();
  scheme = "dark";
  wide = false;
  summaryAnswer = { flagOn: true, waiting: 3, reminded: 1, paidAfterReminder: 2, recoveredMinor: 10550000, currency: "NGN", remindersOn: true };
  pages = { first: { rows: ROWS, nextCursor: null, flagOn: true } };
  rpc.mockImplementation(async (name, args) => {
    if (name === "biz_unfinished_checkout_summary") return { data: summaryAnswer, error: null };
    if (name === "biz_unfinished_checkouts_list") {
      const page = args.p_after === null ? pages.first : pages[String(args.p_after)];
      return { data: page ?? { rows: [], nextCursor: null, flagOn: true }, error: null };
    }
    if (name === "biz_unfinished_checkout_stop") {
      return { data: { ...ROWS[0], status: "stopped", nextReminder: null }, error: null };
    }
    return { data: null, error: { message: `unexpected ${name}` } };
  });
});
afterEach(async () => {
  if (tree !== null) {
    const t = tree;
    await act(async () => t.unmount());
    tree = null;
  }
});

describe("#4928 S3 — Unfinished checkouts page", () => {
  test.each(["dark", "light"] as const)("P1 the list and the recovered card (%s)", async (which) => {
    scheme = which;
    const t = await mount();
    // #4928 polish: the page sits among dark event pages, so a light-mode device still paints
    // dark. FAILS-ON-REVERT: back to useHostTheme() and the light case reads paper.
    const theme = DARK_THEME;
    expect(bg(t.root.findAllByProps({ testID: "unfinished-screen" })[0])).toBe(theme.canvas);
    const text = allText(t);
    expect(text).toContain("Unfinished checkouts");
    expect(text).toContain("Ken Example");
    expect(text).toContain("1 × VIP seat · left 40 min ago, at Your details");
    expect(text).toContain("Reminder 1 in 20 min");
    expect(text).toContain("Sam Placeholder");
    expect(text).toContain("4 × General · left yesterday, at Payment");
    expect(text).toContain("Reminder 2 sent");
    expect(text).toContain("Name not given");
    expect(text).toContain("Reachable by SMS only");
    expect(text).toContain("Back from reminders");
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-recovered-amount" })[0])).toMatch(/105,500/);
    expect(text).toMatch(/Sales\s*2/);
    expect(text).toMatch(/Waiting\s*3/);
    expect(rpc).toHaveBeenCalledWith("biz_unfinished_checkouts_list", { p_event_id: EVENT_ID, p_after: null, p_query: null });
  });

  test("P2 nobody waiting: the empty line, and no recovered card when nothing came back", async () => {
    summaryAnswer = { ...summaryAnswer, waiting: 0, paidAfterReminder: 0, recoveredMinor: 0 };
    pages = { first: { rows: [], nextCursor: null, flagOn: true } };
    const t = await mount();
    expect(allText(t)).toContain("Nobody is waiting right now.");
    expect(t.root.findAllByProps({ testID: "unfinished-recovered" })).toHaveLength(0);
  });

  test("P2b nobody waiting but sales came back: the recovered card stays", async () => {
    summaryAnswer = { ...summaryAnswer, waiting: 0 };
    pages = { first: { rows: [], nextCursor: null, flagOn: true } };
    const t = await mount();
    expect(t.root.findAllByProps({ testID: "unfinished-recovered" }).length).toBeGreaterThan(0);
  });

  test("P3 reminders off: the banner and Turn on, which opens the settings", async () => {
    summaryAnswer = { ...summaryAnswer, remindersOn: false };
    const t = await mount();
    expect(allText(t)).toContain("Reminders are off for this event");
    await press(t, "unfinished-turn-on");
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    // The list still shows people.
    expect(allText(t)).toContain("Ken Example");
  });

  test("P3b reminders off, below event manager: who can turn them on, and no button", async () => {
    summaryAnswer = { ...summaryAnswer, remindersOn: false };
    const t = await mount({ canEdit: false });
    expect(t.root.findAllByProps({ testID: "unfinished-turn-on" })).toHaveLength(0);
    expect(allText(t)).toContain("An event manager can turn them on");
  });

  test("P4 no contact reaches the screen, even from an answer that carries it", async () => {
    pages = {
      first: {
        rows: ROWS.map((r) => ({ ...r, email: "ken@example.test", phone: "+2348031234567", phone_e164: "+2348031234567" })),
        nextCursor: null,
        flagOn: true,
      },
    };
    const t = await mount();
    await press(t, `unfinished-row-${KEN}`);
    const text = allText(t);
    expect(text).not.toMatch(/@/);
    expect(text).not.toContain("8031234567");
    expect(text).toContain("Hidden · Mingla sends");
  });

  test("P5 the end of the list asks for the next page with the cursor; the search asks the server", async () => {
    pages = {
      first: { rows: [ROWS[0]], nextCursor: KEN, flagOn: true },
      [KEN]: { rows: [ROWS[1]], nextCursor: null, flagOn: true },
    };
    const t = await mount();
    const list = t.root.findAllByProps({ testID: "unfinished-list" })[0];
    await act(async () => (list.props.onEndReached as () => void)());
    await settle();
    expect(rpc).toHaveBeenCalledWith("biz_unfinished_checkouts_list", { p_event_id: EVENT_ID, p_after: KEN, p_query: null });
    expect(allText(t)).toContain("Sam Placeholder");

    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
    const input = t.root.findAllByProps({ testID: "unfinished-search" }).find((n) => typeof n.props.onChangeText === "function");
    await act(async () => (input?.props.onChangeText as (v: string) => void)("  sam "));
    await act(async () => {
      jest.advanceTimersByTime(400);
    });
    jest.useRealTimers();
    await settle();
    expect(rpc).toHaveBeenCalledWith("biz_unfinished_checkouts_list", { p_event_id: EVENT_ID, p_after: null, p_query: "sam" });
  });

  test.each(["dark", "light"] as const)("P6 host web: four stat cards and the table (%s)", async (which) => {
    scheme = which;
    wide = true;
    const t = await mount();
    const text = allText(t);
    for (const k of ["Still waiting", "Reminded", "Paid after a reminder", "Recovered", "Person", "Cart", "Left", "Status"]) {
      expect(text).toContain(k);
    }
    expect(text).toContain("Rooftop Supper");
    expect(text).toContain("Contact hidden");
    expect(text).toContain("40 min ago, at Your details");
    expect(t.root.findAllByProps({ testID: "unfinished-recovered" })).toHaveLength(0);
  });

  test("P7 no access: a notice and no read", async () => {
    const t = await mount({ canRead: false });
    expect(t.root.findAllByProps({ testID: "unfinished-no-access" }).length).toBeGreaterThan(0);
    expect(rpc).not.toHaveBeenCalled();
  });

  test("P8 a failed read: a clear message and Try again", async () => {
    rpc.mockImplementation(async () => ({ data: null, error: { message: "boom" } }));
    const t = await mount();
    expect(allText(t)).toContain("We couldn't load unfinished checkouts.");
    expect(t.root.findAllByProps({ testID: "unfinished-retry" }).length).toBeGreaterThan(0);
  });
});

describe("#4928 S3 — the person sheet", () => {
  test.each(["dark", "light"] as const)("S1 contact hidden, the timeline, and Stop reminders (%s)", async (which) => {
    scheme = which;
    const t = await mount();
    await press(t, `unfinished-row-${KEN}`);
    const sheet = t.root.findAllByProps({ testID: "sheet-open" })[0];
    expect(bg(sheet)).toBe(DARK_THEME.field);
    const text = textOf(sheet);
    expect(text).toContain("Ken Example");
    expect(text).toContain("Left 40 min ago, at Your details");
    expect(text).toContain("1 × VIP seat · ₦47,250");
    expect(text).toContain("ContactHidden · Mingla sends");
    expect(text).toContain("Reachable byPush, email, SMS");
    expect(text).toContain("Started checkout");
    expect(text).toContain("Stopped on Your details");
    expect(text).toContain("Reminder 1 (due)");
    // Message arrives with S4: no button, so no dead tap.
    expect(text).not.toContain("Message");

    await press(t, "unfinished-sheet-stop");
    expect(rpc).toHaveBeenCalledWith("biz_unfinished_checkout_stop", { p_event_id: EVENT_ID, p_id: KEN });
    expect(allText(t)).toContain("Reminders stopped for Ken Example.");
    expect(t.root.findAllByProps({ testID: "unfinished-sheet-stop" })).toHaveLength(0);
    expect(allText(t)).toContain("Reminders are stopped for this person.");
  });

  test("S1b a refused Stop says so and keeps the button", async () => {
    rpc.mockImplementation(async (name) =>
      name === "biz_unfinished_checkout_stop"
        ? { data: null, error: { message: "insufficient_permission" } }
        : name === "biz_unfinished_checkout_summary"
          ? { data: summaryAnswer, error: null }
          : { data: pages.first, error: null },
    );
    const t = await mount();
    await press(t, `unfinished-row-${KEN}`);
    await press(t, "unfinished-sheet-stop");
    expect(allText(t)).toContain("Couldn't stop reminders. Try again.");
    expect(t.root.findAllByProps({ testID: "unfinished-sheet-stop" }).length).toBeGreaterThan(0);
  });

  test("S2 below event manager, or already stopped: no Stop reminders", async () => {
    const t = await mount({ canEdit: false });
    await press(t, `unfinished-row-${KEN}`);
    expect(t.root.findAllByProps({ testID: "unfinished-sheet-stop" })).toHaveLength(0);
    await act(async () => t.unmount());
    tree = null;
    pages = { first: { rows: [row({ status: "stopped", nextReminder: null })], nextCursor: null, flagOn: true } };
    const t2 = await mount();
    await press(t2, `unfinished-row-${KEN}`);
    expect(t2.root.findAllByProps({ testID: "unfinished-sheet-stop" })).toHaveLength(0);
    expect(allText(t2)).toContain("Reminders stopped");
  });
});
