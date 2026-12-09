/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 — the pre-warmed link is the one the sheet uses (real call path).
 *
 *   deck card expanded → the deck's pre-warm request (captureExpandedShareCard
 *   + expandedCardContentShareRequest, exactly what SwipeableCards runs) →
 *   prewarmContentShare → ONE shared-card request · then that card's expanded
 *   Share (captureExpandedShareCard at admission → openExpandedCardContentShare)
 *   → the real UnifiedShareProvider opens with Share already enabled, makes NO
 *   second shared-card request, and reports share_link_ready cache=hit.
 *
 * Real modules: contentShareAdapter, contentSharePrewarm, contentShareController,
 * recommendationToExpandedCardData, UnifiedShareProvider. Mocked: the network
 * (supabase invoke, readiness fetch), storage, analytics and native UI shells.
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS-ON-REVERT: drop the cache read in prepareContentShare / the open-time
 * peek, or let the deck pre-warm build a different request than the expanded
 * Share, and the invoke count becomes 2 or the cache label is not `hit`.
 */
import React from "react";
import { readFileSync } from "fs";
import { join } from "path";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockInvoke = jest.fn();
const mockTrack = jest.fn();
const mockStorage = new Map<string, string>();

jest.mock("@mingla/sharing", () => ({
  ...jest.requireActual("../../../../../packages/sharing/index.js"),
  checkContentShareReadinessDetailed: () => new Promise(() => undefined),
}), { virtual: true });
jest.mock("@react-native-community/netinfo", () => ({
  __esModule: true,
  default: { addEventListener: () => () => undefined, fetch: async () => ({ isConnected: true, isInternetReachable: true }) },
}), { virtual: true });
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockStorage.get(key) ?? null,
    setItem: async (key: string, value: string) => { mockStorage.set(key, value); },
  },
}), { virtual: true });
jest.mock("expo-image", () => {
  const R = jest.requireActual("react");
  return { Image: (p: Record<string, unknown>) => R.createElement("ExpoImage", p) };
}, { virtual: true });
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: [], status: "success", fetchStatus: "idle", dataUpdatedAt: Number.MAX_SAFE_INTEGER, errorUpdatedAt: 0 }),
  useQueryClient: () => ({ fetchQuery: async () => [], invalidateQueries: async () => undefined, setQueryData: () => undefined }),
}), { virtual: true });
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }), { virtual: true });
jest.mock("../../ui/BaseBottomSheet", () => {
  const R = jest.requireActual("react");
  return {
    BaseBottomSheet: (p: Record<string, unknown>) => {
      if (!p.visible) return null;
      const scroll = p.scrollProps as Record<string, unknown>;
      return R.createElement("Sheet", null, p.header as React.ReactNode, scroll.ListHeaderComponent as React.ReactNode, p.stickyFooter as React.ReactNode);
    },
    BottomSheetTextInput: (p: Record<string, unknown>) => R.createElement("TextInput", p),
  };
});
jest.mock("../../ui/Icon", () => {
  const R = jest.requireActual("react");
  return { Icon: (p: Record<string, unknown>) => R.createElement("Icon", { name: p.name }) };
});
jest.mock("../../../constants/colors", () => ({ colors: { primary: "#eb7825" } }));
jest.mock("../../../services/supabase", () => ({ supabase: { functions: { invoke: (...args: unknown[]) => mockInvoke(...args) } } }));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: { track: (...args: unknown[]) => mockTrack(...args) } }));
jest.mock("../../../services/appsFlyerService", () => ({ logAppsFlyerEvent: () => undefined }));
jest.mock("../../../services/referralEarningsService", () => ({ fetchBuyerReferralLink: async () => null }));
jest.mock("../../../services/contentShareDeliveryService", () => ({
  clearContentShareOperationId: async () => undefined,
  listContentShareRecipients: async () => [],
  loadContentShareOperation: async () => null,
  reconcileContentShareOperation: async () => ({ senderNote: null, targets: [] }),
  sendContentShareToRecipients: async () => ({ sent: 0, failed: 0, failedKeys: [], unavailableKeys: [] }),
  subscribeContentShareRecipientInvalidation: () => () => undefined,
}));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { selection: () => undefined, success: () => undefined, light: () => undefined } }));
jest.mock("../../../hooks/queryKeys", () => ({ contentShareRecipientKeys: { all: ["share-recipients"], list: (id: string) => ["share-recipients", id] } }));
jest.mock("../../../store/appStore", () => ({ useAppStore: (select: (state: unknown) => unknown) => select({ user: { id: "user-1" } }) }));
jest.mock("../shareSheetPerf", () => ({
  beginShareSheetOpen: () => undefined, beginShareSheetScroll: () => undefined, endShareSheetScroll: () => undefined,
  markShareRecipientsRendered: () => undefined, markShareSheetFirstFrame: () => undefined, markShareSheetSettled: () => undefined,
}));

const RN = require("react-native");
jest.spyOn(RN.AppState, "addEventListener").mockReturnValue({ remove: () => undefined });
Object.defineProperty(RN.AppState, "currentState", { configurable: true, get: () => "active" });

const { UnifiedShareProvider } = require("../UnifiedShareProvider");
const { captureExpandedShareCard, expandedCardContentShareRequest, openExpandedCardContentShare } = require("../../../services/contentShareController");
const { prewarmContentShare } = require("../../../services/contentSharePrewarm");
const { recommendationToExpandedCardData } = require("../../utils/recommendationToExpandedCardData");

type Renderer = import("react-test-renderer").ReactTestRenderer;
const CODE = "Aa0Bb1Cc2Dd3Ee4F";
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("#4832 pre-warm reuse through the real call path", () => {
  it("expand → pre-warm → tap that card's Share: one request, Share ready at open, cache=hit", async () => {
    mockInvoke.mockImplementation(async () => ({
      data: {
        shortCode: CODE, version: 1, message: `See it https://usemingla.com/s/${CODE}`,
        facts: { schemaVersion: 1, kind: "place", title: "Lantern Room" }, media: null,
        destination: { kind: "place", placeId: "ChIJ-lantern" },
      },
      error: null,
    }));
    const userPreferences = { timeOfDay: "Evening", dayOfWeek: "Friday", planningTimeframe: "This week" };
    // The deck Recommendation → the expanded card, through the deck's own mapper.
    const deckRec = { id: "pool-lantern", placePoolId: "pool-lantern", placeId: "ChIJ-lantern", title: "Lantern Room", category: "bar", image: null, images: [] };
    const expandedCard = recommendationToExpandedCardData(deckRec);

    let renderer: Renderer | null = null;
    await TestRenderer.act(async () => { renderer = TestRenderer.create(React.createElement(UnifiedShareProvider, null, null)); });

    // 1. The card is expanded: SwipeableCards' effect builds this request and pre-warms it.
    const deckRequest = expandedCardContentShareRequest(captureExpandedShareCard(expandedCard, userPreferences));
    expect(await prewarmContentShare(deckRequest.kind, deckRequest.identity, deckRequest.messageContext ?? {})).toBe("started");
    await TestRenderer.act(async () => { await flush(); await flush(); });
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    // 2. The person taps Share on that expanded card: ExpandedCardModal captures at admission, then opens.
    mockTrack.mockClear();
    const captured = captureExpandedShareCard(expandedCard, userPreferences);
    await TestRenderer.act(async () => { openExpandedCardContentShare(captured, "explorer_expanded"); });

    expect(mockInvoke).toHaveBeenCalledTimes(1);
    const shareButton = (renderer as unknown as Renderer).root.findAll((node) => node.props.accessibilityLabel === "Share elsewhere" && typeof node.props.onPress === "function")[0];
    expect(shareButton.props.disabled).toBe(false);
    const ready = mockTrack.mock.calls.filter(([event]) => event === "share_link_ready").map(([, props]) => props);
    expect(ready).toEqual([expect.objectContaining({ cache: "hit", source: "tap", kind: "place" })]);
  });

  it("the deck's expand effect builds the pre-warm with the expanded Share's own capture and mapping", () => {
    const deck = readFileSync(join(__dirname, "../../SwipeableCards.tsx"), "utf8");
    expect(deck).toMatch(/expandedCardContentShareRequest\(captureExpandedShareCard\(selectedCardForExpansion, userPreferences\)\)/);
    const modal = readFileSync(join(__dirname, "../../ExpandedCardModal.tsx"), "utf8");
    expect(modal).toMatch(/const captured: ExpandedCardData = captureExpandedShareCard\(cardToCapture, userPreferences\);/);
    const controller = readFileSync(join(__dirname, "../../../services/contentShareController.ts"), "utf8");
    expect(controller).toMatch(/openUnifiedContentShare\(\{\s*\.\.\.expandedCardContentShareRequest\(card\), producerSurface,/);
  });

  it("P3: when the share sheet's window closes, the deck resets its swipe stage (no swallowed first swipe)", () => {
    const { subscribeContentShareSheetClosed, notifyContentShareSheetClosed } = require("../../../services/contentShareController");
    const reset = jest.fn();
    const unsubscribe = subscribeContentShareSheetClosed(reset);
    notifyContentShareSheetClosed();
    expect(reset).toHaveBeenCalledTimes(1);
    unsubscribe();
    notifyContentShareSheetClosed();
    expect(reset).toHaveBeenCalledTimes(1);

    const provider = readFileSync(join(__dirname, "../UnifiedShareProvider.tsx"), "utf8");
    const dismiss = provider.slice(provider.indexOf("const handleNativeDismiss"), provider.indexOf("const handleSheetChange"));
    expect(dismiss).toContain("notifyContentShareSheetClosed();");
    const deck = readFileSync(join(__dirname, "../../SwipeableCards.tsx"), "utf8");
    expect(deck).toMatch(/subscribeContentShareSheetClosed\(\(\) => \{\s*invalidateDeckSwipe\('share-sheet-closed'\);/);
  });
});
