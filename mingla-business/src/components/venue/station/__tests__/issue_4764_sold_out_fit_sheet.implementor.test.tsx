/**
 * #4764 — the station's "Mark sold out" sheet: title, Close and search stay
 * pinned, the list scrolls, and the sheet does not shrink while searching.
 * FAILS ON REVERT: the sheet was a plain View in the default "half" sheet.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }) }));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useQuery: () => ({ data: [{ menuItemId: "i1", name: "Suya", stockLeft: 3, openTickets: 0, soldOut: false }], isPending: false, isError: false, refetch: jest.fn() }),
}));
jest.mock("../../../../hooks/useFloorLayout", () => ({ useFloorLayout: () => ({ boardColumns: false }) }));
jest.mock("../../../../hooks/useMotionPreferences", () => ({ useReduceMotion: () => true }));
jest.mock("../../../../hooks/useScreenAwake", () => ({ useScreenAwake: () => undefined }));
jest.mock("../../../../hooks/useStationBoard", () => ({
  useStationActions: () => ({}),
  useStationBoard: () => ({ connection: "live", query: { isPending: false, isError: false, dataUpdatedAt: 0, refetch: jest.fn(), data: { tickets: [], serverNow: "2026-12-10T10:00:00Z", timezone: "UTC", venueName: "K" } } }),
}));
jest.mock("../../../../services/venueStationService", () => ({ StationError: class extends Error {} }));
jest.mock("../../../../services/venueStockService", () => ({ fetchStationStock: jest.fn(), setStationSoldOut: jest.fn(), StockError: class extends Error {} }));
jest.mock("../../../../hooks/stockRefresh", () => ({ refreshStockReads: jest.fn() }));
jest.mock("../../../../utils/floorPdf", () => ({ openFloorPdf: jest.fn() }));
jest.mock("../../../../wrappers/SmartScrollView", () => ({ ScrollView: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("../stationSound", () => ({ createStationSoundPlayer: () => ({ support: () => "ready", dispose: () => undefined, play: async () => true, unlock: async () => "ready" }) }));
jest.mock("../StationBoard", () => ({
  StationBoard: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("BoardProbe", props),
}));
jest.mock("../StationStart", () => ({ StationStart: (): null => null }));
jest.mock("../../../ui/Sheet", () => ({ Sheet: (): null => null }));
jest.mock("../../../ui/Toast", () => ({ Toast: (): null => null }));
jest.mock("../../../ui/Button", () => ({
  Button: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ButtonProbe", props),
}));
jest.mock("../../../ui/Input", () => ({
  Input: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("InputProbe", props),
}));
jest.mock("../../../ui/FitSheet", () => ({
  FitSheet: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    return react.createElement("FitSheetProbe", props,
      react.createElement("FitHeader", null, props.header as React.ReactNode),
      react.createElement("FitScroll", null, props.children as React.ReactNode));
  },
}));

/* eslint-disable import/first */
import { StationScreen } from "../StationScreen";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { root: Node; unmount(): void };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const within = (root: Node, type: string, id: string): number =>
  root.findAll((n) => n.type === type)[0]!.findAll((n) => typeof n.type === "string" && n.props.testID === id).length;

describe("#4764 station sold-out sheet", () => {
  test("pins the head and search over a scrolling list, keyboard-aware and never shrinking", async () => {
    let tree!: { root: Node; unmount(): void };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(<StationScreen venueId="v" initialStation="kitchen" startedOnLoad />);
    });
    const board = tree.root.findAll((n) => n.type === "BoardProbe")[0]!;
    await TestRenderer.act(async () => { (board.props.onSoldOut as () => void)(); });
    const sheet = tree.root.findAll((n) => n.type === "FitSheetProbe")[0]!;
    expect([sheet.props.visible, sheet.props.keyboardAware, sheet.props.holdTallest]).toEqual([true, true, true]);
    expect(within(tree.root, "FitHeader", "station-sold-out-close")).toBe(1);
    expect(within(tree.root, "FitHeader", "station-sold-out-search")).toBe(1);
    expect(within(tree.root, "FitScroll", "station-sold-out-row-i1")).toBe(1);
    const search = tree.root.findAll((n) => n.type === "InputProbe")[0]!;
    await TestRenderer.act(async () => { (search.props.onChangeText as (v: string) => void)("zzz"); });
    expect(within(tree.root, "FitScroll", "station-sold-out-row-i1")).toBe(0);
    await TestRenderer.act(async () => { tree.unmount(); });
  });
});
