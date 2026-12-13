/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 C4/C5/B2/D — the Explorer share sheet, mounted.
 *
 *   Share elsewhere is enabled the moment the link exists, with the preview
 *   check still pending · a tap while it is pending waits up to 1.5 s on the
 *   SAME check and then shares · a `terminal` preview does not share ·
 *   `invalid` and `rate_limited` show their own line and no Retry share ·
 *   `timeout` keeps Retry share · a link already in memory shows at open ·
 *   the sheet never uses a fixed 90% snap.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS-ON-REVERT: restore `shareReady` needing readiness === 'ready', the
 * RETRYABLE set with 400/429 in it, or `snapPoints={['90%']}` and this fails.
 */
import React from "react";
import { readFileSync } from "fs";
import { join } from "path";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockState: {
  handler: ((input: Record<string, unknown>) => void) | null;
  prepare: jest.Mock;
  peek: jest.Mock;
  share: jest.Mock;
  readiness: jest.Mock;
  sheetProps: Record<string, unknown> | null;
  recipients: Array<Record<string, unknown>>;
} = { recipients: [], handler: null, prepare: jest.fn(), peek: jest.fn(() => null), share: jest.fn(async () => undefined), readiness: jest.fn(), sheetProps: null };

jest.mock("@mingla/sharing", () => ({
  ...jest.requireActual("../../../../../packages/sharing/index.js"),
  checkContentShareReadinessDetailed: (...args: unknown[]) => mockState.readiness(...args),
}), { virtual: true });
jest.mock("@react-native-community/netinfo", () => ({ __esModule: true, default: { addEventListener: () => () => undefined } }), { virtual: true });
jest.mock("expo-image", () => {
  const R = jest.requireActual("react");
  return { Image: (p: Record<string, unknown>) => R.createElement("ExpoImage", p) };
}, { virtual: true });
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: mockState.recipients, status: "success", fetchStatus: "idle", dataUpdatedAt: Number.MAX_SAFE_INTEGER, errorUpdatedAt: 0 }),
  useQueryClient: () => ({ fetchQuery: async () => [], invalidateQueries: async () => undefined, setQueryData: () => undefined }),
}), { virtual: true });
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }), { virtual: true });
jest.mock("../../ui/BaseBottomSheet", () => {
  const R = jest.requireActual("react");
  return {
    BaseBottomSheet: (p: Record<string, unknown>) => {
      mockState.sheetProps = p;
      if (!p.visible) return null;
      const scroll = p.scrollProps as Record<string, unknown>;
      const rows = ((scroll.data as unknown[]) ?? []).map((item, index) => (scroll.renderItem as (mockInfo: unknown) => React.ReactNode)({ item, index }));
      return R.createElement("Sheet", null, p.header as React.ReactNode, scroll.ListHeaderComponent as React.ReactNode, ...rows, p.stickyFooter as React.ReactNode);
    },
    BottomSheetTextInput: (p: Record<string, unknown>) => R.createElement("TextInput", p),
  };
});
jest.mock("../../ui/Icon", () => {
  const R = jest.requireActual("react");
  return { Icon: (p: Record<string, unknown>) => R.createElement("Icon", { name: p.name }) };
});
jest.mock("../../../constants/colors", () => ({ colors: { primary: "#eb7825" } }));
jest.mock("../../../services/contentShareAdapter", () => ({
  prepareContentShare: (...args: unknown[]) => mockState.prepare(...args),
  peekPreparedContentShare: (...args: unknown[]) => mockState.peek(...args),
  contentSharePrepareState: () => "miss",
  lateBuyerReferralFor: () => null,
  sharePreparedContent: (...args: unknown[]) => mockState.share(...args),
  adoptContentShareVersion: (prepared: unknown) => prepared,
  applyBuyerReferralLink: (prepared: unknown) => prepared,
  trackContentShareEvent: () => undefined,
}));
jest.mock("../../../services/contentShareDeliveryService", () => ({
  clearContentShareOperationId: async () => undefined,
  listContentShareRecipients: async () => [],
  loadContentShareOperation: async () => null,
  reconcileContentShareOperation: async () => ({ senderNote: null, targets: [] }),
  sendContentShareToRecipients: async () => ({ sent: 0, failed: 0, failedKeys: [], unavailableKeys: [] }),
  subscribeContentShareRecipientInvalidation: () => () => undefined,
}));
jest.mock("../../../services/contentShareController", () => ({
  registerContentShareHandler: (next: ((input: Record<string, unknown>) => void) | null) => { mockState.handler = next; },
}));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { selection: () => undefined, success: () => undefined, light: () => undefined } }));
jest.mock("../../../hooks/queryKeys", () => ({ contentShareRecipientKeys: { all: ["share-recipients"], list: (id: string) => ["share-recipients", id] } }));
jest.mock("../../../store/appStore", () => ({ useAppStore: (select: (state: unknown) => unknown) => select({ user: { id: "user-1" } }) }));
jest.mock("../shareSheetPerf", () => ({
  beginShareSheetOpen: () => undefined, beginShareSheetScroll: () => undefined, endShareSheetScroll: () => undefined,
  markShareRecipientsRendered: () => undefined, markShareSheetFirstFrame: () => undefined, markShareSheetSettled: () => undefined,
}));

// react-native-web's AppState has no subscription object under node; the sheet
// only needs "active" and a removable listener.
const RN = require("react-native");
jest.spyOn(RN.AppState, "addEventListener").mockReturnValue({ remove: () => undefined });
Object.defineProperty(RN.AppState, "currentState", { configurable: true, get: () => "active" });
jest.spyOn(RN, "useWindowDimensions").mockReturnValue({ width: 375, height: 812, scale: 3, fontScale: 1 });

const { UnifiedShareProvider, resolveTapReadiness, shareSheetSnapPoints } = require("../UnifiedShareProvider");

type Renderer = import("react-test-renderer").ReactTestRenderer;
const PREPARED = {
  contract: "content_share_v1", kind: "place", title: "Lantern Room", shortCode: "Aa0Bb1Cc2Dd3Ee4F", version: 1,
  url: "https://usemingla.com/s/Aa0Bb1Cc2Dd3Ee4F", shortShareUrl: "https://usemingla.com/s/Aa0Bb1Cc2Dd3Ee4F", canonicalShareUrl: null,
  message: "m", shareMessage: "m", s4Url: "https://usemingla.com/og/s/x.jpg",
  facts: { schemaVersion: 1, kind: "place", title: "Lantern Room", area: "Victoria Island" },
  media: { kind: "photo", url: "https://usemingla.com/a.jpg", posterUrl: "https://usemingla.com/a.jpg" },
  destination: { kind: "place", placeId: "g1" }, publicDetails: null,
};
const failure = (reason: string) => Object.assign(new Error(`share_create_failed:${reason}`), { reason });

async function openSheet(extra: Record<string, unknown> = {}): Promise<Renderer> {
  let renderer: Renderer | null = null;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(React.createElement(UnifiedShareProvider, null, null));
  });
  await TestRenderer.act(async () => {
    mockState.handler?.({ kind: "place", identity: { placePoolId: "pool-1" }, messageContext: {}, ...extra });
  });
  // Let the open-settle fallback (450 ms) and the prepare promise land.
  await TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(500); });
  return renderer as unknown as Renderer;
}
const byLabel = (renderer: Renderer, label: string) =>
  renderer.root.findAll((node) => node.props.accessibilityLabel === label && typeof node.props.onPress === "function");
const textOf = (renderer: Renderer) => JSON.stringify(renderer.toJSON());

describe("#4832 compact share sheet", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockState.prepare.mockReset();
    mockState.peek.mockReset().mockReturnValue(null);
    mockState.share.mockReset().mockResolvedValue(undefined);
    mockState.readiness.mockReset();
    mockState.recipients = [];
  });
  afterEach(() => jest.useRealTimers());

  it("enables Share elsewhere as soon as the link exists, while the preview check is still pending", async () => {
    mockState.prepare.mockResolvedValue(PREPARED);
    mockState.readiness.mockReturnValue(new Promise(() => undefined));
    const renderer = await openSheet();
    const [share] = byLabel(renderer, "Share elsewhere");
    expect(share).toBeDefined();
    expect(share.props.disabled).toBe(false);
    expect(textOf(renderer)).not.toContain("Preparing preview");
  });

  it("a tap while the check is pending waits up to 1.5 s, then shares", async () => {
    mockState.prepare.mockResolvedValue(PREPARED);
    mockState.readiness.mockReturnValue(new Promise(() => undefined));
    const renderer = await openSheet();
    const [share] = byLabel(renderer, "Share elsewhere");
    await TestRenderer.act(async () => { void share.props.onPress(); await jest.advanceTimersByTimeAsync(1400); });
    expect(mockState.share).not.toHaveBeenCalled();
    await TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(200); });
    expect(mockState.share).toHaveBeenCalledTimes(1);
    expect(mockState.readiness).toHaveBeenCalledTimes(1);
  });

  it("does not share when the preview comes back terminal", async () => {
    mockState.prepare.mockResolvedValue(PREPARED);
    let settle: (value: unknown) => void = () => undefined;
    mockState.readiness.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
    const renderer = await openSheet();
    const [share] = byLabel(renderer, "Share elsewhere");
    await TestRenderer.act(async () => {
      void share.props.onPress();
      settle({ state: "terminal", version: null });
      await jest.advanceTimersByTimeAsync(10);
    });
    expect(mockState.share).not.toHaveBeenCalled();
    expect(textOf(renderer)).toContain("This share is no longer available.");
  });

  it.each([
    ["invalid", "This place can't be shared right now."],
    ["rate_limited", "You've shared a lot in a short time. Try again in a few minutes."],
  ])("shows %s as final: its own line, no Retry share, no people list", async (reason, line) => {
    mockState.prepare.mockRejectedValue(failure(reason));
    const renderer = await openSheet();
    const json = textOf(renderer);
    expect(json).toContain(line);
    expect(json).not.toContain("Retry share");
    expect(json).not.toContain("Send in Mingla");
  });

  it("keeps Retry share for a timeout", async () => {
    mockState.prepare.mockRejectedValue(failure("timeout"));
    const renderer = await openSheet();
    expect(textOf(renderer)).toContain("This is taking too long.");
    expect(textOf(renderer)).toContain("Retry share");
  });

  it("shows a link already prepared (pre-warm) in the same commit as the sheet, with no new prepare", async () => {
    mockState.peek.mockReturnValue(PREPARED);
    mockState.readiness.mockReturnValue(new Promise(() => undefined));
    let renderer: Renderer | null = null;
    await TestRenderer.act(async () => { renderer = TestRenderer.create(React.createElement(UnifiedShareProvider, null, null)); });
    await TestRenderer.act(async () => { mockState.handler?.({ kind: "place", identity: { placePoolId: "pool-1" }, messageContext: {} }); });
    const [share] = byLabel(renderer as unknown as Renderer, "Share elsewhere");
    expect(share.props.disabled).toBe(false);
    expect(mockState.prepare).not.toHaveBeenCalled();
  });

  it("P1: selecting someone at the compact snap moves the sheet to full height, so the Send footer is on screen", async () => {
    mockState.recipients = [{ key: "user:ada", targetKind: "user", targetId: "ada", displayName: "Ada Local", initials: "AL", metaLabel: "Connection", avatarUrl: null, searchText: "ada local" }];
    mockState.prepare.mockResolvedValue(PREPARED);
    mockState.readiness.mockReturnValue(new Promise(() => undefined));
    const renderer = await openSheet();
    const opened = mockState.sheetProps as Record<string, unknown>;
    expect(opened.snapPoints).toEqual([483, 731]);
    expect(opened.initialIndex).toBe(0);
    expect(opened.restingKey).toBeUndefined();
    const row = renderer.root.findAll((node) => node.props.accessibilityRole === "checkbox" && typeof node.props.onPress === "function")[0];
    await TestRenderer.act(async () => { row.props.onPress(); });
    await TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(20); });
    const selected = mockState.sheetProps as Record<string, unknown>;
    // The sheet snaps to its last detent (full height), where the sticky footer is laid out.
    expect(selected.initialIndex).toBe((selected.snapPoints as unknown[]).length - 1);
    expect(typeof selected.restingKey).toBe("string");
    expect(textOf(renderer)).toContain("Send to 1 chat");
  });

  it("P3: a failed share shows the opener's title (or a neutral word), never 'Preparing share…'", async () => {
    mockState.prepare.mockRejectedValue(failure("invalid"));
    const titled = await openSheet({ title: "Lantern Room" });
    expect(textOf(titled)).toContain("Lantern Room");
    expect(textOf(titled)).not.toContain("Preparing share");
    expect(textOf(titled)).not.toContain('"M"');
    TestRenderer.act(() => titled.unmount());
    mockState.prepare.mockRejectedValue(failure("timeout"));
    const untitled = await openSheet();
    expect(textOf(untitled)).not.toContain("Preparing share");
    expect(textOf(untitled)).toContain("This is taking too long.");
  });

  it("P3: the sent sheet is sized to its content (no empty band under Done)", () => {
    // preview row 64 + handle 24 + success block 128 + list clearance 34 + Done footer 12+52+34.
    expect(shareSheetSnapPoints({ windowHeight: 812, bottomInset: 34, fontScale: 1, mode: "success" })).toEqual([24 + 64 + 128 + 34 + 64 + 34]);
  });

  it("sizes the sheet from the compact layout, never a fixed 90%", () => {
    const provider = readFileSync(join(__dirname, "../UnifiedShareProvider.tsx"), "utf8");
    expect(provider).not.toMatch(/snapPoints=\{\['90%'\]\}/);
    const compact = shareSheetSnapPoints({ windowHeight: 812, bottomInset: 34, fontScale: 1, mode: "compact" });
    expect(compact).toEqual([483, 731]);
    // Fixed stack above the first recipient (handle + preview + actions + name + divider + heading + search).
    expect(483 - 34 - 2.5 * 56).toBeLessThanOrEqual(350);
    expect(shareSheetSnapPoints({ windowHeight: 667, bottomInset: 0, fontScale: 1, mode: "compact" })[0]).toBeLessThanOrEqual(Math.round(667 * 0.64));
    expect(shareSheetSnapPoints({ windowHeight: 812, bottomInset: 34, fontScale: 1.5, mode: "compact" })).toEqual([731]);
    expect(shareSheetSnapPoints({ windowHeight: 812, bottomInset: 34, fontScale: 1, mode: "final" })[0]).toBeLessThan(300);
  });

  it("resolveTapReadiness: no media is ready; a settled state is kept; a missing flight shares as pending", async () => {
    expect(await resolveTapReadiness({ hasMedia: false, shortCode: "a", readiness: "pending", isOffline: false, flight: null })).toBe("ready");
    expect(await resolveTapReadiness({ hasMedia: true, shortCode: "a", readiness: "waiting", isOffline: false, flight: null })).toBe("waiting");
    expect(await resolveTapReadiness({ hasMedia: true, shortCode: "a", readiness: "pending", isOffline: true, flight: null })).toBe("offline");
    expect(await resolveTapReadiness({ hasMedia: true, shortCode: "a", readiness: "pending", isOffline: false, flight: { shortCode: "a", promise: Promise.resolve("ready") } })).toBe("ready");
  });
});
