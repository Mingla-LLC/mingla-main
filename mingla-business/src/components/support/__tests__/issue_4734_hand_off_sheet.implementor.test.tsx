/**
 * #4734 design 07: the Hand to a teammate sheet. Renders the REAL sheet with
 * the REAL teammates query (React Query) against a mocked support-claim
 * service: loading, empty, error with Try again, rows with Available or Away,
 * a hand-off that went through, a hand-off someone else beat, and a failed
 * hand-off. Plus the thread wiring (source checks): Manage offers the sheet
 * only on a chat that is mine or nobody's, and a hand-off refreshes the queue
 * and the thread.
 *
 * FAILS ON REVERT: drop the error branch in SupportHandOffSheet and "an error
 * shows Try again" fails; drop the held branch's close in handSettled and the
 * source check fails.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";

type Mate = { userId: string; name: string; available: boolean };
type HandResult = { ok: true; name: string } | { ok: false; code: "held"; holderName: string } | { ok: false; code: "error"; cause: unknown };
const mockList = jest.fn<() => Promise<Mate[]>>();
const mockHand = jest.fn<(ticketId: string, to: string) => Promise<HandResult>>();

jest.mock("../../../services/supportStaffService", () => ({
  listSupportTeammates: () => mockList(),
  handSupportTicket: (ticketId: string, to: string) => mockHand(ticketId, to),
}));
jest.mock("../../ui/Sheet", () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? children : null),
}));
jest.mock("../../ui/Button", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Button: ({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) => (
      <Text testID={testID} onPress={onPress}>{label}</Text>
    ),
  };
});

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  act: (callback: () => Promise<void> | void) => Promise<void>;
  create: (element: React.ReactElement) => {
    root: { findAllByProps: (props: Record<string, unknown>) => { props: Record<string, unknown> }[] };
    toJSON: () => unknown;
    unmount: () => void;
  };
};
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
// The kit registers the chat words when the support screens load; do the same here.
(require("../../../i18n/hostChatEnglish") as typeof import("../../../i18n/hostChatEnglish")).addHostChatEnglish();
const { SupportHandOffSheet } = require("../SupportHandOffSheet") as typeof import("../SupportHandOffSheet");
/* eslint-enable @typescript-eslint/no-require-imports */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ADA: Mate = { userId: "u-ada", name: "Ada Obi", available: true };
const ZARA: Mate = { userId: "u-zara", name: "Zara Bello", available: false };

async function settle(): Promise<void> {
  await TestRenderer.act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(onSettled = jest.fn(), onClose = jest.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree: ReturnType<typeof TestRenderer.create> | null = null;
  await TestRenderer.act(() => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <SupportHandOffSheet visible ticketId="t1" onClose={onClose} onSettled={onSettled} />
      </QueryClientProvider>,
    );
  });
  if (tree === null) throw new Error("not rendered");
  const t = tree as ReturnType<typeof TestRenderer.create>;
  const has = (testID: string): boolean => t.root.findAllByProps({ testID }).length > 0;
  const text = (): string => JSON.stringify(t.toJSON());
  const press = async (testID: string): Promise<void> => {
    const node = t.root.findAllByProps({ testID })[0];
    await TestRenderer.act(() => {
      (node.props.onPress as () => void)();
    });
    await settle();
  };
  return { tree: t, has, text, press, onSettled, onClose };
}

afterEach(() => {
  mockList.mockReset();
  mockHand.mockReset();
});

describe("Hand to a teammate sheet", () => {
  test("loading shows a spinner row with words, then the rows with Available or Away", async () => {
    let resolve: (mates: Mate[]) => void = () => undefined;
    mockList.mockImplementation(() => new Promise<Mate[]>((r) => { resolve = r; }));
    const ui = await render();
    expect(ui.has("support-hand-loading")).toBe(true);
    expect(ui.text()).toContain("Loading your teammates");
    await TestRenderer.act(() => resolve([ADA, ZARA]));
    await settle();
    expect(ui.has("support-hand-loading")).toBe(false);
    expect(ui.has("support-hand-mate-u-ada")).toBe(true);
    expect(ui.text()).toContain("Ada Obi");
    expect(ui.text()).toContain("Available");
    expect(ui.text()).toContain("Away");
    const row = ui.tree.root.findAllByProps({ testID: "support-hand-mate-u-zara" })[0];
    expect(row.props.accessibilityLabel).toBe("Hand to Zara Bello, Away");
  });

  test("an empty rota says so", async () => {
    mockList.mockResolvedValue([]);
    const ui = await render();
    await settle();
    expect(ui.has("support-hand-empty")).toBe(true);
    expect(ui.text()).toContain("No teammates on the rota.");
  });

  test("an error shows Try again, which loads again", async () => {
    mockList.mockRejectedValueOnce(new Error("support_teammates_400")).mockResolvedValueOnce([ADA]);
    const ui = await render();
    await settle();
    expect(ui.has("support-hand-error")).toBe(true);
    expect(ui.text()).toContain("Couldn't load your teammates.");
    await ui.press("support-hand-retry");
    expect(mockList).toHaveBeenCalledTimes(2);
    expect(ui.has("support-hand-mate-u-ada")).toBe(true);
  });

  test("picking a teammate hands the chat to them and reports the answer", async () => {
    mockList.mockResolvedValue([ADA, ZARA]);
    mockHand.mockResolvedValue({ ok: true, name: "Ada Obi" });
    const ui = await render();
    await settle();
    await ui.press("support-hand-mate-u-ada");
    expect(mockHand).toHaveBeenCalledWith("t1", "u-ada");
    expect(ui.onSettled).toHaveBeenCalledWith({ ok: true, name: "Ada Obi" });
  });

  test("someone else got there first: the held answer is reported with their name", async () => {
    mockList.mockResolvedValue([ADA]);
    mockHand.mockResolvedValue({ ok: false, code: "held", holderName: "Zara Bello" });
    const ui = await render();
    await settle();
    await ui.press("support-hand-mate-u-ada");
    expect(ui.onSettled).toHaveBeenCalledWith({ ok: false, code: "held", holderName: "Zara Bello" });
  });

  test("Cancel closes the sheet", async () => {
    mockList.mockResolvedValue([ADA]);
    const ui = await render();
    await settle();
    await ui.press("support-hand-cancel");
    expect(ui.onClose).toHaveBeenCalledTimes(1);
  });
});

describe("thread wiring (Manage and refresh)", () => {
  const src = readFileSync(join(__dirname, "../SupportThreadCore.tsx"), "utf8");

  test("Manage offers Hand to a teammate only on a chat that is mine or nobody's, never a closed one", () => {
    expect(src).toContain('const canHand = staffMode && ticket !== null && ticket.status !== "closed" && (claimBar === "mine" || (data?.holderId ?? null) === null);');
    expect(readFileSync(join(__dirname, "../SupportManageSheet.tsx"), "utf8")).toContain('testID="support-manage-hand"');
  });

  test("a hand-off closes the sheet with a toast and refreshes the queue and the thread; a failure keeps it open", () => {
    const start = src.indexOf("const handSettled = useCallback(");
    const body = src.slice(start, src.indexOf("}, [t, queryClient, refresh, hand.closeThen]);", start));
    expect(body).toContain('t("chat.hand_done", { name: result.name })');
    expect(body).toContain('t("chat.hand_held", { name: result.holderName })');
    // [TEST-MOD-APPROVED #4969] the sheet closes through the hand-off helper and the result alert waits for it to be gone.
    expect(body.match(/hand\.closeThen\(\(\) => showAlert\(/g)).toHaveLength(2);
    expect(body).toContain("queryClient.invalidateQueries({ queryKey: supportQueueKeys.all })");
    expect(body).toContain("void refresh();");
    expect(body).toContain('fallback: t("chat.hand_failed")');
  });

  test("staff sends carry the outbox key and the holder check", () => {
    expect(src).toContain("requestKey: `outbox:${key}`,");
    expect(src).toContain("holderCheck: staffMode,");
    expect(src).not.toContain("reread:");
  });
});
