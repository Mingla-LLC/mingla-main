// MINGLA-INVARIANT: I-4832-SHARE-OPEN-IDEMPOTENT | issue #4832 | openContentShare never throws for a busy or repeated request; ShareModal always calls onClose, so Share is never left dead.
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 test 5 — Share opens idempotently (RC-3).
 *
 *  - ShareModal (the deck's Share bridge) calls onClose after EVERY attempt,
 *    even when the provider answers 'busy', so `showShareModal` never sticks;
 *  - the real UnifiedShareProvider: the same request twice is 'already_open'
 *    (no throw, one share_presentation_requested); a different request while
 *    open is 'busy' (no throw, no state change); the share sheet covers the
 *    deck from the open commit (requested before the window shows).
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON THE PRE-#4832 CODE: openContentShare threw `share_presentation_busy`
 * inside ShareModal's effect, so onClose was skipped.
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
    BaseBottomSheet: (p: Record<string, unknown>) => (p.visible ? R.createElement("Sheet", null, p.header as React.ReactNode) : null),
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
const ShareModal = require("../ShareModal").default;
const { isDeckCovered, resetNativeSurfaceStoreForTests, surfacePhaseOf, useNativeSurfaceStore } = require("../../store/nativeSurfaceStore");

type Renderer = import("react-test-renderer").ReactTestRenderer;
const PLACE = { kind: "place" as const, identity: { placePoolId: "pool-1" }, messageContext: {} };

describe("#4832 Share opens idempotently and the bridge always resets", () => {
  beforeEach(() => {
    resetNativeSurfaceStoreForTests();
    mockTrack.mockReset();
    jest.useFakeTimers();
  });
  // Leaves no watchdog or share-preparation timer behind: under the CI step's
  // --runInBand a timer that fires after this file logs into a frozen console,
  // and Jest then exits 1 with every test green (#1486 dormant render suites).
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); resetNativeSurfaceStoreForTests(); });

  it("ShareModal calls onClose even when the provider answers busy (Share never stays dead)", () => {
    const openContentShare = jest.fn(() => "busy");
    const spy = jest.spyOn(shareProvider, "useUnifiedShare").mockReturnValue({ openContentShare, beginExpandedPresentation: jest.fn() });
    const onClose = jest.fn();
    TestRenderer.act(() => {
      TestRenderer.create(React.createElement(ShareModal, {
        isOpen: true, onClose, experienceData: { id: "pool-1", placePoolId: "pool-1", placeId: "g1", title: "Lantern Room" }, dateTimePreferences: {},
      }));
    });
    expect(openContentShare).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("the real provider: the same request twice is already_open, a different one is busy, and nothing throws", () => {
    let openContentShare: ((input: unknown) => string) | null = null;
    function Capture(): null {
      openContentShare = shareProvider.useUnifiedShare().openContentShare;
      return null;
    }
    let renderer: Renderer | null = null;
    TestRenderer.act(() => {
      renderer = TestRenderer.create(React.createElement(shareProvider.UnifiedShareProvider, null, React.createElement(Capture)));
    });
    let first = "";
    TestRenderer.act(() => { first = (openContentShare as unknown as (input: unknown) => string)(PLACE); });
    expect(first).toBe("opened");
    // The share sheet covers the deck from the open commit, before its window shows.
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), "share-sheet")).toBe("requested");
    expect(isDeckCovered(useNativeSurfaceStore.getState())).toBe(true);
    let second = "";
    let third = "";
    expect(() => TestRenderer.act(() => {
      second = (openContentShare as unknown as (input: unknown) => string)(PLACE);
      third = (openContentShare as unknown as (input: unknown) => string)({ ...PLACE, identity: { placePoolId: "pool-2" } });
    })).not.toThrow();
    expect(second).toBe("already_open");
    expect(third).toBe("busy");
    expect(mockTrack.mock.calls.filter(([event]) => event === "share_presentation_requested")).toHaveLength(1);
    TestRenderer.act(() => (renderer as unknown as Renderer).unmount());
  });
});
