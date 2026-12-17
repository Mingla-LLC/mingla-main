/**
 * #4928 S3 — the event screen's Unfinished tile (SC-E1), rendered with the real count hook, the
 * real grid order and the real ActionTile, against a mocked summary RPC.
 *
 *   T1  shown: 4 waiting -> "Unfinished" right after Orders, "4 waiting", badge 4
 *   T2  hidden at 0 waiting, and hidden while the Mingla switch is off (flagOn false)
 *   T3  hidden for a scanner: the summary is never even asked for
 *   T4  hidden on another kind of listing and while the role is loading
 *   T5  the badge does not change existing tiles: no badge without a count
 *   T6  the event screen wires the tile exactly like its neighbours
 *
 * FAILS-ON-REVERT: drop `canReadUnfinished` from useUnfinishedTileCount and T3 asks the server
 * for a scanner; drop "unfinished" from EVENT_GRID_CORE and T1 has no tile.
 */
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = { props: Record<string, unknown>; children: Array<Node | string>; type: unknown };
type Renderer = { root: { findAllByProps: (p: Record<string, unknown>) => Node[] }; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const EVENT_ID = "49280000-0000-4000-8000-0000000003e1";
const rpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();
// ORCH-1004: the #4928 reads wait for the restored session (isAuthReady); the session is ready here.
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (name: string, args: Record<string, unknown>) => rpc(name, args) },
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/GlassCard", () => {
  const { View } = require("react-native");
  return { GlassCard: ({ children }: { children: React.ReactNode }) => <View>{children}</View> };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Text } from "react-native";
import { ActionTile } from "../ActionTile";
import { eventGridSections, type EventGridTileKey } from "../eventGridTiles";
import { useUnfinishedTileCount } from "../../../hooks/useUnfinishedTileCount";

const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

const SCANNER = { isLoading: false, isError: false, role: "scanner", rank: 10 };
const MARKETING = { isLoading: false, isError: false, role: "marketing_manager", rank: 20 };
const OWNER = { isLoading: false, isError: false, role: "brand_owner", rank: 60 };

/** The event grid's core row, as app/event/[id]/index.tsx builds it, around the real tile. */
const Grid: React.FC<{ role: typeof OWNER; ticketed?: boolean }> = ({ role, ticketed = true }) => {
  const waiting = useUnfinishedTileCount({ eventId: EVENT_ID, isTicketedEvent: ticketed, role });
  const { core } = eventGridSections({
    edit: true,
    promote: false,
    insights: true,
    guestQuestions: true,
    dates: false,
    doorSales: false,
    brandPage: true,
    unfinished: waiting > 0,
  });
  return (
    <>
      {core.map((key: EventGridTileKey) =>
        key === "unfinished" ? (
          <ActionTile
            key={key}
            fill
            icon="clock"
            label="Unfinished"
            sub={`${waiting} waiting`}
            badge={waiting}
            accessibilityLabel={`Unfinished checkouts, ${waiting} waiting`}
            onPress={() => undefined}
            testID="event-tile-unfinished"
          />
        ) : (
          <Text key={key} testID={`tile-${key}`}>
            {key}
          </Text>
        ),
      )}
    </>
  );
};

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

let tree: Renderer | null = null;
const mount = async (el: React.ReactElement): Promise<Renderer> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    tree = TestRenderer.create(<QueryClientProvider client={client}>{el}</QueryClientProvider>);
  });
  await settle();
  return tree as Renderer;
};
const summary = (waiting: number, flagOn = true) => ({
  data: { flagOn, waiting, reminded: 1, paidAfterReminder: 2, recoveredMinor: 10550000, currency: "NGN", remindersOn: true },
  error: null,
});
const order = (t: Renderer): string[] =>
  t.root
    .findAllByProps({})
    .filter((n) => typeof n.props.testID === "string" && /^(tile-|event-tile-unfinished$)/.test(n.props.testID as string))
    .map((n) => String(n.props.testID))
    .filter((id, i, all) => all.indexOf(id) === i);

beforeEach(() => {
  rpc.mockReset();
});
afterEach(async () => {
  if (tree !== null) {
    const t = tree;
    await act(async () => t.unmount());
    tree = null;
  }
});

describe("#4928 S3 — the Unfinished tile", () => {
  test("T1 4 waiting: the tile sits right after Orders with '4 waiting' and a badge of 4", async () => {
    rpc.mockResolvedValue(summary(4));
    const t = await mount(<Grid role={OWNER} />);
    expect(rpc).toHaveBeenCalledWith("biz_unfinished_checkout_summary", { p_event_id: EVENT_ID });
    const ids = order(t);
    expect(ids.indexOf("event-tile-unfinished")).toBe(ids.indexOf("tile-orders") + 1);
    const tile = t.root.findAllByProps({ testID: "event-tile-unfinished" })[0];
    expect(textOf(tile)).toContain("Unfinished");
    expect(textOf(tile)).toContain("4 waiting");
    expect(textOf(t.root.findAllByProps({ testID: "event-tile-unfinished-badge" })[0])).toBe("4");
    expect(tile.props.accessibilityLabel).toBe("Unfinished checkouts, 4 waiting");
  });

  test("T1b a marketing manager sees it too", async () => {
    rpc.mockResolvedValue(summary(2));
    const t = await mount(<Grid role={MARKETING} />);
    expect(t.root.findAllByProps({ testID: "event-tile-unfinished" }).length).toBeGreaterThan(0);
  });

  test("T2 nobody waiting: no tile", async () => {
    rpc.mockResolvedValue(summary(0));
    const t = await mount(<Grid role={OWNER} />);
    expect(rpc).toHaveBeenCalled();
    expect(t.root.findAllByProps({ testID: "event-tile-unfinished" })).toHaveLength(0);
    expect(order(t)).toContain("tile-orders");
  });

  test("T2b the Mingla switch off: no tile, even with a stale count", async () => {
    rpc.mockResolvedValue(summary(3, false));
    const t = await mount(<Grid role={OWNER} />);
    expect(t.root.findAllByProps({ testID: "event-tile-unfinished" })).toHaveLength(0);
  });

  test("T2c the count failed to load: no tile (never a dead tile)", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    const t = await mount(<Grid role={OWNER} />);
    expect(t.root.findAllByProps({ testID: "event-tile-unfinished" })).toHaveLength(0);
  });

  test("T3 a scanner: no tile, and the summary is never asked for", async () => {
    rpc.mockResolvedValue(summary(4));
    const t = await mount(<Grid role={SCANNER} />);
    expect(rpc).not.toHaveBeenCalled();
    expect(t.root.findAllByProps({ testID: "event-tile-unfinished" })).toHaveLength(0);
  });

  test("T4 another kind of listing, or the role still loading: no tile and no read", async () => {
    rpc.mockResolvedValue(summary(4));
    const t = await mount(<Grid role={OWNER} ticketed={false} />);
    expect(t.root.findAllByProps({ testID: "event-tile-unfinished" })).toHaveLength(0);
    await act(async () => t.unmount());
    tree = null;
    const t2 = await mount(<Grid role={{ ...OWNER, isLoading: true }} />);
    expect(t2.root.findAllByProps({ testID: "event-tile-unfinished" })).toHaveLength(0);
    expect(rpc).not.toHaveBeenCalled();
  });

  test("T5 an existing tile without a count renders no badge and no ring", async () => {
    const t = await mount(<ActionTile icon="ticket" label="Orders" sub="9 sold" onPress={() => undefined} testID="orders" />);
    expect(t.root.findAllByProps({ testID: "orders-badge" })).toHaveLength(0);
  });

  test("T6 the event screen wires the tile like its neighbours: after Orders, its own page, the badge", () => {
    const root = path.resolve(__dirname, "../../../..");
    const page = fs.readFileSync(path.join(root, "app/event/[id]/index.tsx"), "utf8");
    expect(page).toMatch(/unfinished: unfinishedWaiting > 0/);
    expect(page).toMatch(
      /case "unfinished":[\s\S]{0,400}label="Unfinished"[\s\S]{0,80}sub=\{`\$\{unfinishedWaiting\} waiting`\}[\s\S]{0,60}badge=\{unfinishedWaiting\}[\s\S]{0,200}\/event\/\$\{event\.id\}\/unfinished/,
    );
    expect(page).toContain("role: currentBrandRole,");
  });
});
