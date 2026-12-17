/**
 * #4928 S2 — Checkout reminders settings (SC-E5, SC-E6), light and dark, with a mocked RPC.
 *
 *   E5-a  both themes paint from the Host theme (canvas, card, text) and show the design's rows
 *   E5-b  save round-trip: picking 48 hours sends exactly the allowed shape and shows the stored answer
 *   E5-c  the second reminder's code is one of the brand's own codes the server listed
 *   E5-d  brand mode writes the brand default (no event, no code) that new events follow
 *   E6    reminders off: "Reminders are off for this event" with "Turn on", which saves enabled
 *   ERR   a refused save shows a toast and the stored value stays
 *
 * FAILS-ON-REVERT: drop `setQueryData` from useSaveCheckoutReminderSettings and E5-b stays on
 * "24 hours after"; drop the off notice and E6 goes red; paint `group` from a fixed colour and E5-a
 * goes red in one theme.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = {
  props: Record<string, unknown>;
  children: Array<Node | string>;
  type: unknown;
};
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

const BRAND_ID = "49280000-0000-4000-8000-0000000000b1";
const EVENT_ID = "49280000-0000-4000-8000-0000000000e1";
const CODE_ID = "49280000-0000-4000-8000-0000000000c1";

const rpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();
// ORCH-1004: the #4928 reads wait for the restored session (isAuthReady); the session is ready here.
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (name: string, args: Record<string, unknown>) => rpc(name, args) },
}));

let scheme: "light" | "dark" = "dark";
jest.mock("../../../hooks/useHostTheme", () => {
  const actual = jest.requireActual("../../../hooks/useHostTheme") as typeof import("../../../hooks/useHostTheme");
  return {
    ...actual,
    useHostTheme: () => (scheme === "light" ? actual.LIGHT_THEME : actual.DARK_THEME),
  };
});
jest.mock("../../../wrappers/SmartScrollView", () => {
  const { View } = require("react-native");
  return { ScrollView: ({ children }: { children: React.ReactNode }) => <View>{children}</View> };
});
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/Spinner", () => ({ Spinner: () => null }));
jest.mock("../../ui/PickerSheetHead", () => ({ PickerSheetHead: () => null }));
jest.mock("../../ui/Sheet", () => {
  const { View } = require("react-native");
  return {
    Sheet: (props: { visible: boolean; children: React.ReactNode }) =>
      props.visible ? <View testID="sheet-open">{props.children}</View> : null,
  };
});
jest.mock("../../ui/Toast", () => {
  const { Text } = require("react-native");
  return {
    Toast: (props: { visible: boolean; message: string }) =>
      props.visible ? <Text testID="toast">{props.message}</Text> : null,
  };
});
// The real kit Switch renders (S2 rework P3-b): its track colour is asserted per scheme below.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StyleSheet } from "react-native";
import { DARK_THEME } from "../../../hooks/useHostTheme";
import { CheckoutRemindersSettings } from "../CheckoutRemindersSettings";

const answer = (event: Record<string, unknown> | null, brand: Record<string, unknown> = {}) => ({
  brand: { enabled: true, firstAfterMin: 60, secondAfterMin: 1440, ...brand },
  event:
    event === null
      ? null
      : { enabled: true, firstAfterMin: 60, secondAfterMin: 1440, reminder2DiscountId: null, followsBrand: true, ...event },
  codes: [{ id: CODE_ID, code: "SUPPER10", name: "Supper", valueType: "percent", valueBps: 1000, valueMinor: null, currency: null }],
});

const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const byId = (tree: Renderer, id: string): Node | undefined =>
  tree.root.findAllByProps({ testID: id }).find((n) => typeof n.type !== "string" || true);
const press = async (tree: Renderer, id: string): Promise<void> => {
  const node = tree.root.findAllByProps({ testID: id }).find((n) => typeof n.props.onPress === "function");
  if (node === undefined) throw new Error(`no pressable ${id}`);
  await act(async () => {
    (node.props.onPress as () => void)();
  });
  await settle();
};

// React Query hands results over on a macrotask; let a few pass.
const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

let tree: Renderer | null = null;
const mount = async (props: { mode: "event" | "brand" }): Promise<Renderer> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <CheckoutRemindersSettings
          mode={props.mode}
          brandId={BRAND_ID}
          eventId={props.mode === "event" ? EVENT_ID : null}
          brandName="Harmattan Club"
          onBack={() => undefined}
        />
      </QueryClientProvider>,
    );
  });
  await settle();
  return tree as unknown as Renderer;
};

const setCalls = (): Record<string, unknown>[] =>
  rpc.mock.calls.filter(([name]) => name === "biz_checkout_reminder_settings_set").map(([, args]) => args.p as Record<string, unknown>);

beforeEach(() => {
  rpc.mockReset();
  scheme = "dark";
});
afterEach(async () => {
  if (tree !== null) {
    const t = tree;
    await act(async () => t.unmount());
    tree = null;
  }
});

describe("#4928 S2 — Checkout reminders settings", () => {
  const THEMES: Array<["light" | "dark", typeof DARK_THEME]> = [
    ["dark", DARK_THEME],
    // #4928 polish: the settings sit among the dark Edit brand sections, so a light-mode device
    // still paints dark. FAILS-ON-REVERT: back to useHostTheme() and this case reads paper.
    ["light", DARK_THEME],
  ];
  test.each(THEMES)("E5-a %s theme: the design's rows, painted from the Host theme", async (name, theme) => {
    scheme = name;
    rpc.mockResolvedValue({ data: answer({}), error: null });
    const t = await mount({ mode: "event" });
    const host = byId(t, "checkout-reminders-event") as Node;
    expect(StyleSheet.flatten(host.props.style as never)).toEqual(expect.objectContaining({ backgroundColor: theme.canvas }));
    const all = textOf(host);
    expect(all).toContain("CHECKOUT REMINDERS");
    expect(all).toContain("Remind people who don't finish");
    expect(all).toContain("Up to 2 emails from Harmattan Club");
    expect(all).toContain("First reminder1 hour after");
    expect(all).toContain("Second reminder24 hours after");
    expect(all).toContain("Discount in second reminderNone");
    expect(all).toContain("Reminders stop when they buy, the event sells out, sales close or it starts.");
    const titles = t.root.findAll(
      (n) => n.type === "Text" && textOf(n) === "Remind people who don't finish",
    );
    expect(StyleSheet.flatten(titles[0].props.style as never)).toEqual(expect.objectContaining({ color: theme.text1 }));
    expect(rpc).toHaveBeenCalledWith("biz_checkout_reminder_settings_get", { p_brand_id: BRAND_ID, p_event_id: EVENT_ID });
  });

  // #4928 S2 rework (tester verdict 7788562772, P3-b): in light mode the kit Switch's paper "on"
  // track vanished on the white card. It now takes the Host scheme and paints the on track with the
  // theme's primary fill (light: paperUi ink; dark: paper, unchanged).
  // FAILS-ON-REVERT: drop `scheme={theme.scheme}` from CheckoutRemindersSettings and the light
  // case reads the dark paper track.
  test.each(THEMES)("P3-b %s theme: the switch's on track is the theme's primary fill", async (name, theme) => {
    scheme = name;
    rpc.mockResolvedValue({ data: answer({}), error: null });
    const t = await mount({ mode: "event" });
    const track = t.root.findAll(
      (n) => n.props.testID === "checkout-reminders-switch" && typeof n.type === "string",
    )[0];
    expect(track).toBeDefined();
    const bg = (StyleSheet.flatten(track.props.style as never) as { backgroundColor?: string }).backgroundColor;
    expect(bg).toBe(theme.primaryFill);
    expect(bg).not.toBe(theme.field);
  });

  test("E5-b save round-trip: 48 hours is sent and the stored answer shows", async () => {
    rpc.mockImplementation(async (name) =>
      name === "biz_checkout_reminder_settings_set"
        ? { data: answer({ secondAfterMin: 2880, followsBrand: false }), error: null }
        : { data: answer({}), error: null },
    );
    const t = await mount({ mode: "event" });
    await press(t, "checkout-reminders-second");
    expect(byId(t, "sheet-open")).toBeDefined();
    expect(textOf(byId(t, "sheet-open") as Node)).toContain("12 hours after24 hours after48 hours after");
    await press(t, "checkout-reminders-option-2880");
    expect(setCalls()).toEqual([
      { brandId: BRAND_ID, eventId: EVENT_ID, enabled: true, firstAfterMin: 60, secondAfterMin: 2880, reminder2DiscountId: null },
    ]);
    expect(textOf(byId(t, "checkout-reminders-event") as Node)).toContain("Second reminder48 hours after");
  });

  test("E5-c the second reminder's code is one of the brand's own listed codes", async () => {
    rpc.mockImplementation(async (name) =>
      name === "biz_checkout_reminder_settings_set"
        ? { data: answer({ reminder2DiscountId: CODE_ID }), error: null }
        : { data: answer({}), error: null },
    );
    const t = await mount({ mode: "event" });
    await press(t, "checkout-reminders-code");
    expect(textOf(byId(t, "sheet-open") as Node)).toContain("NoneSUPPER10 · 10% off");
    await press(t, `checkout-reminders-option-${CODE_ID}`);
    expect(setCalls()[0]).toEqual(expect.objectContaining({ reminder2DiscountId: CODE_ID }));
    expect(textOf(byId(t, "checkout-reminders-event") as Node)).toContain("Discount in second reminderSUPPER10");
  });

  test("E5-d brand mode writes the default new events follow: no event, no code", async () => {
    rpc.mockImplementation(async (name) =>
      name === "biz_checkout_reminder_settings_set"
        ? { data: answer(null, { firstAfterMin: 120 }), error: null }
        : { data: answer(null), error: null },
    );
    const t = await mount({ mode: "brand" });
    expect(rpc).toHaveBeenCalledWith("biz_checkout_reminder_settings_get", { p_brand_id: BRAND_ID, p_event_id: null });
    const all = textOf(byId(t, "checkout-reminders-brand") as Node);
    expect(all).not.toContain("Discount in second reminder");
    expect(all).toContain("New events start with these settings.");
    await press(t, "checkout-reminders-first");
    await press(t, "checkout-reminders-option-120");
    expect(setCalls()).toEqual([{ brandId: BRAND_ID, enabled: true, firstAfterMin: 120, secondAfterMin: 1440 }]);
    expect(textOf(byId(t, "checkout-reminders-brand") as Node)).toContain("First reminder2 hours after");
  });

  test("E6 reminders off: the notice and Turn on, which saves enabled", async () => {
    rpc.mockImplementation(async (name) =>
      name === "biz_checkout_reminder_settings_set"
        ? { data: answer({ enabled: true, followsBrand: false }), error: null }
        : { data: answer({ enabled: false, followsBrand: false }), error: null },
    );
    const t = await mount({ mode: "event" });
    const off = byId(t, "checkout-reminders-off") as Node;
    expect(textOf(off)).toContain("Reminders are off for this event");
    expect(textOf(off)).toContain("Turn on");
    expect(textOf(byId(t, "checkout-reminders-event") as Node)).not.toContain("First reminder");
    await press(t, "checkout-reminders-turn-on");
    expect(setCalls()[0]).toEqual(expect.objectContaining({ enabled: true, eventId: EVENT_ID }));
    expect(t.root.findAllByProps({ testID: "checkout-reminders-off" })).toHaveLength(0);
    expect(textOf(byId(t, "checkout-reminders-event") as Node)).toContain("First reminder1 hour after");
  });

  test("ERR a refused save shows a toast and the stored value stays", async () => {
    rpc.mockImplementation(async (name) =>
      name === "biz_checkout_reminder_settings_set"
        ? { data: null, error: { message: "insufficient_event_permission" } }
        : { data: answer({}), error: null },
    );
    const t = await mount({ mode: "event" });
    await press(t, "checkout-reminders-switch");
    await act(async () => {
      await Promise.resolve();
    });
    expect(textOf(byId(t, "toast") as Node)).toBe("Couldn't save your reminder settings. Try again.");
    expect(textOf(byId(t, "checkout-reminders-event") as Node)).toContain("First reminder1 hour after");
  });
});
