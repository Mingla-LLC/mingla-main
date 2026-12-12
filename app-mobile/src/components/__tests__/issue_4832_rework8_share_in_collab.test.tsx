/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 rework 8 (D1) — Share from a card inside a collab session.
 *
 * The collab deck is a full-screen RN Modal. iOS presents an RN Modal from the
 * window its host view sits in, and the share sheet was always mounted at the
 * app root, which was already presenting the collab deck: the card stepped
 * aside, no share sheet ever appeared (show timeout), and the session later
 * froze. The sheet is now mounted in the newest `ShareSheetHost` (the collab
 * deck renders one inside its window), the move happens only while the sheet
 * has no window, and a host that goes away closes the sheet.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON 4738b923e0: there is no ShareSheetHost and the sheet is only ever
 * rendered at the provider (root).
 */
import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockTrack = jest.fn();
const mockOpen = { fn: jest.fn() as jest.Mock, real: false };

jest.mock("@mingla/sharing", () => ({
  ...jest.requireActual("../../../../packages/sharing/index.js"),
  checkContentShareReadinessDetailed: () => new Promise(() => undefined),
}), { virtual: true });
jest.mock("@react-native-community/netinfo", () => ({ __esModule: true, default: { addEventListener: () => () => undefined, fetch: async () => ({ isConnected: true }) } }), { virtual: true });
jest.mock("expo-image", () => {
  const R = jest.requireActual("react");
  return { Image: (p: Record<string, unknown>) => R.createElement("ExpoImage", p) };
}, { virtual: true });
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: [], status: "success", fetchStatus: "idle", dataUpdatedAt: Number.MAX_SAFE_INTEGER, errorUpdatedAt: 0 }),
  useQueryClient: () => ({ fetchQuery: async () => [], invalidateQueries: async () => undefined, setQueryData: () => undefined }),
}), { virtual: true });
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }), { virtual: true });
jest.mock("../ui/BaseBottomSheet", () => {
  const R = jest.requireActual("react");
  return {
    // Always rendered (as the real one is: a hidden RN Modal), with its visibility.
    BaseBottomSheet: (p: Record<string, unknown>) => R.createElement("ShareSheet", { visible: p.visible, surfaceId: p.surfaceId }),
    BottomSheetTextInput: (p: Record<string, unknown>) => R.createElement("TextInput", p),
  };
});
jest.mock("../ui/Icon", () => {
  const R = jest.requireActual("react");
  return { Icon: (p: Record<string, unknown>) => R.createElement("Icon", { name: p.name }) };
});
jest.mock("../../constants/colors", () => ({ colors: { primary: "#eb7825" } }));
jest.mock("../../services/supabase", () => ({ supabase: { functions: { invoke: () => new Promise(() => undefined) } } }));
jest.mock("../../services/mixpanelService", () => ({ mixpanelService: { track: (...args: unknown[]) => mockTrack(...args) } }));
jest.mock("../../services/appsFlyerService", () => ({ logAppsFlyerEvent: () => undefined }));
jest.mock("../../services/referralEarningsService", () => ({ fetchBuyerReferralLink: async () => null }));
jest.mock("../../services/contentShareDeliveryService", () => ({
  clearContentShareOperationId: async () => undefined,
  listContentShareRecipients: async () => [],
  loadContentShareOperation: async () => null,
  reconcileContentShareOperation: async () => ({ senderNote: null, targets: [] }),
  sendContentShareToRecipients: async () => ({ sent: 0, failed: 0, failedKeys: [], unavailableKeys: [] }),
  subscribeContentShareRecipientInvalidation: () => () => undefined,
}));
jest.mock("../../utils/hapticFeedback", () => ({ HapticFeedback: { selection: () => undefined, success: () => undefined, light: () => undefined } }));
jest.mock("../../hooks/queryKeys", () => ({ contentShareRecipientKeys: { all: ["share-recipients"], list: (id: string) => ["share-recipients", id] } }));
jest.mock("../../store/appStore", () => ({ useAppStore: (select: (state: unknown) => unknown) => select({ user: { id: "user-1" } }) }));
jest.mock("../share/shareSheetPerf", () => ({
  beginShareSheetOpen: () => undefined, beginShareSheetScroll: () => undefined, endShareSheetScroll: () => undefined,
  markShareRecipientsRendered: () => undefined, markShareSheetFirstFrame: () => undefined, markShareSheetSettled: () => undefined,
}));

const RN = require("react-native");
jest.spyOn(RN.AppState, "addEventListener").mockReturnValue({ remove: () => undefined });
jest.spyOn(RN.Linking, "addEventListener").mockReturnValue({ remove: () => undefined });

const shareProvider = require("../share/UnifiedShareProvider");
const { ShareSheetHost } = require("../share/shareSheetHost");
const { resetNativeSurfaceStoreForTests, useNativeSurfaceStore } = require("../../store/nativeSurfaceStore");

type Renderer = import("react-test-renderer").ReactTestRenderer;
type Node = import("react-test-renderer").ReactTestInstance;
const PLACE = { kind: "place" as const, identity: { placePoolId: "pool-1" }, messageContext: {} };

let openContentShare: ((input: unknown) => string) | null = null;
function Capture(): null {
  openContentShare = shareProvider.useUnifiedShare().openContentShare;
  return null;
}
/** The app: the provider at the root, and (when open) a full-screen window with a host inside. */
function App({ collabOpen }: { collabOpen: boolean }): React.ReactElement {
  return React.createElement(shareProvider.UnifiedShareProvider, null,
    React.createElement(Capture),
    collabOpen ? React.createElement("CollabWindow", null, React.createElement(ShareSheetHost)) : null);
}
const sheets = (r: Renderer): Node[] => r.root.findAll((n: Node) => (n.type as unknown) === "ShareSheet");
const insideCollab = (n: Node): boolean => {
  for (let p: Node | null = n.parent; p; p = p.parent) if ((p.type as unknown) === "CollabWindow") return true;
  return false;
};

describe("#4832 rework 8 (D1): the share sheet opens inside the collab deck's window", () => {
  beforeEach(() => { resetNativeSurfaceStoreForTests(); jest.useFakeTimers(); });
  // Leaves no watchdog or share-preparation timer behind: under the CI step's
  // --runInBand a timer that fires after this file logs into a frozen console,
  // and Jest then exits 1 with every test green (#1486 dormant render suites).
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); resetNativeSurfaceStoreForTests(); });

  it("with no full-screen window the sheet is the root's; with the collab deck open it is mounted inside it, and it opens there", () => {
    let r: Renderer | null = null;
    TestRenderer.act(() => { r = TestRenderer.create(React.createElement(App, { collabOpen: false })); });
    const root = r as unknown as Renderer;
    expect(sheets(root)).toHaveLength(1);
    expect(insideCollab(sheets(root)[0])).toBe(false);

    TestRenderer.act(() => root.update(React.createElement(App, { collabOpen: true })));
    expect(sheets(root)).toHaveLength(1);
    expect(insideCollab(sheets(root)[0])).toBe(true);

    let result = "";
    TestRenderer.act(() => { result = (openContentShare as unknown as (input: unknown) => string)(PLACE); });
    expect(result).toBe("opened");
    const open = sheets(root);
    expect(open).toHaveLength(1);
    expect(insideCollab(open[0])).toBe(true);
    expect(open[0].props.visible).toBe(true);
    expect(open[0].props.surfaceId).toBe("share-sheet");
    TestRenderer.act(() => root.unmount());
  });

  it("never moves a sheet that has a window; a host that goes away closes the sheet, and the next open is the root's again", () => {
    let r: Renderer | null = null;
    TestRenderer.act(() => { r = TestRenderer.create(React.createElement(App, { collabOpen: true })); });
    const root = r as unknown as Renderer;
    TestRenderer.act(() => { (openContentShare as unknown as (input: unknown) => string)(PLACE); });
    expect(insideCollab(sheets(root)[0])).toBe(true);

    // The collab window closes (it first waited for this sheet's window).
    TestRenderer.act(() => {
      root.update(React.createElement(App, { collabOpen: false }));
      // What the real sheet's adapter does when its host unmounts it.
      useNativeSurfaceStore.getState().remove("share-sheet");
    });
    // The sheet was not re-presented from the root under the closing window...
    expect(sheets(root).filter((n) => n.props.visible === true)).toHaveLength(0);
    // ...the provider closed it (Share is not left 'busy'), and it is the root's again.
    expect(sheets(root)).toHaveLength(1);
    expect(insideCollab(sheets(root)[0])).toBe(false);
    let again = "";
    TestRenderer.act(() => { again = (openContentShare as unknown as (input: unknown) => string)(PLACE); });
    expect(again).toBe("opened");
    expect(sheets(root)[0].props.visible).toBe(true);
    expect(insideCollab(sheets(root)[0])).toBe(false);
    TestRenderer.act(() => root.unmount());
  });

  it("CollabDeckSheet renders the host inside its window", () => {
    const fs = require("fs");
    const path = require("path");
    const src = fs.readFileSync(path.join(__dirname, "..", "connections", "CollabDeckSheet.tsx"), "utf8");
    const modalAt = src.indexOf("<Modal");
    const hostAt = src.indexOf("<ShareSheetHost />");
    expect(modalAt).toBeGreaterThan(-1);
    expect(hostAt).toBeGreaterThan(modalAt);
    expect(src.indexOf("</Modal>")).toBeGreaterThan(hostAt);
  });
});
