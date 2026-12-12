/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4814 — SharedCardArrivalHost turns an arrival into the expanded card on top
 * of the deck.
 *
 *   resolves  → a visible ExpandedCardModal with `sharedFrom`, deck shown first
 *   resume    → toast "Here is the card Ada sent you" (or "…you were sent")
 *   sharer    → no "From" row when the viewer shared the link
 *   0 rows    → alert "This card is no longer on Mingla"; OK clears
 *   throw     → alert "Couldn't open the card" with Try again (retries)
 *   close     → clear(); the deck is never touched
 *
 * #4832 R-6 — the host is one stable mount and a managed surface:
 *   close     → the card stays rendered with visible=false; clear() only after
 *               its window has natively gone (entry removed)
 *   slot      → with another card on screen, a resolved arrival waits
 *               (visible=false) until that window has gone, then presents
 *   ready     → ready=false resolves nothing (the link stays pending)
 *   refused   → not shown within the timeout: "Couldn't open the card" with
 *               Try again (no re-fetch) / Cancel
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 * FAILS-ON-REVERT: drop `sharedFrom={loaded.sharedFrom}` or the
 * `result === null` gone branch in SharedCardArrivalHost and the matching
 * cases fail.
 */
import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let mockResolve: (code: string) => Promise<unknown> = async () => null;
const mockModalProps: Array<Record<string, unknown>> = [];
const mockToast = { info: jest.fn(), success: jest.fn(), error: jest.fn(), show: jest.fn() };

/** #4832: when false, the mocked card's window never reports a native show (iOS refused it). */
const mockPresent = { autoShow: true };
// The card stands in for ExpandedCardModal + its adapter: it registers in the
// one touch owner like the real native window does (request on open, show,
// closing on close; the test delivers the native dismiss itself).
jest.mock("../../ExpandedCardModal", () => {
  const R = jest.requireActual("react");
  const surfaces = jest.requireActual("../../../store/nativeSurfaceStore");
  return {
    __esModule: true,
    default: function MockExpandedCardModal(p: Record<string, unknown>) {
      mockModalProps.push(p);
      const was = R.useRef(false);
      R.useLayoutEffect(() => {
        const store = surfaces.useNativeSurfaceStore.getState();
        const id = p.surfaceId as string;
        if (p.visible && !was.current) {
          store.request(id);
          if (mockPresent.autoShow) store.markShown(id);
        } else if (!p.visible && was.current) {
          store.markHidden(id, false);
        }
        was.current = Boolean(p.visible);
      }, [p.visible]);
      const from = p.sharedFrom as { firstName: string } | null;
      return p.target ? R.createElement("ExpandedCardModal", { testID: "expanded-card" }, from ? `From ${from.firstName}` : "no-from") : null;
    },
  };
});
jest.mock("../../../services/nativeContentCardSnapshotService", () => ({
  nativeContentCardSnapshotService: { resolveByShareCode: (code: string) => mockResolve(code) },
}));
jest.mock("../../../services/cardPayloadAdapter", () => ({ cardPayloadToExpandedCardData: (p: Record<string, unknown>) => ({ ...p, adapted: true }) }));
jest.mock("../../../services/savedCardsService", () => ({ savedCardsService: { saveCard: jest.fn(async () => undefined) } }));
jest.mock("../../../services/contentShareController", () => ({ openExpandedCardContentShare: jest.fn() }));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("../../../services/appsFlyerService", () => ({ logAppsFlyerEvent: jest.fn() }));
jest.mock("../../../hooks/useSavedCards", () => ({ useSavedCards: () => ({ data: [] }) }));
jest.mock("../../ui/Toast", () => ({ toastManager: mockToast }));

const RN = require("react-native");
const SharedCardArrivalHost = require("../SharedCardArrivalHost").default;
const { useSharedCardArrivalStore } = require("../../../store/sharedCardArrivalStore");
const { mixpanelService } = require("../../../services/mixpanelService");
const { NATIVE_SURFACE_TIMEOUT_MS, resetNativeSurfaceStoreForTests, surfacePhaseOf, useNativeSurfaceStore } = require("../../../store/nativeSurfaceStore");
const surfaces = () => useNativeSurfaceStore.getState();
const lastProps = () => mockModalProps[mockModalProps.length - 1];
const nativeDismiss = async (id = "expanded:arrival") => { await TestRenderer.act(async () => { surfaces().markDismissed(id, false); }); };

const CODE = "Aa0Bb1Cc2Dd3Ee4F";
const card = { id: "place-1", title: "Lantern Room", category: "bar", image: null };
const resolved = (viewerIsSharer = false) => async () => ({ version: 2, kind: "place", card, viewerIsSharer });

type Renderer = import("react-test-renderer").ReactTestRenderer;
const mounted: Renderer[] = [];
const onShowDeck = jest.fn();
const flush = async () => {
  for (let i = 0; i < 6; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await TestRenderer.act(async () => { await Promise.resolve(); });
  }
};
const mount = async (ready = true) => {
  let root: Renderer | null = null;
  await TestRenderer.act(async () => {
    root = TestRenderer.create(<SharedCardArrivalHost ready={ready} userId="viewer-1" onShowDeck={onShowDeck} />);
  });
  mounted.push(root!);
  return root!;
};
const arrive = async (arrival: "direct" | "resume", firstName: string | null = "Ada") => {
  await TestRenderer.act(async () => {
    useSharedCardArrivalStore.getState().open({
      code: CODE, kind: "place", arrival,
      sharedBy: firstName ? { firstName, avatarUrl: null } : null,
    });
  });
  await flush();
};
const text = (root: Renderer) =>
  root.root.findAll((n) => typeof n.props?.children === "string").map((n) => n.props.children as string).join(" | ");
const wait = (ms: number) => TestRenderer.act(() => new Promise<void>((r) => setTimeout(r, ms)));

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockModalProps.length = 0;
  mockPresent.autoShow = true;
  resetNativeSurfaceStoreForTests();
  useSharedCardArrivalStore.getState().clear();
  alertSpy = jest.spyOn(RN.Alert, "alert").mockImplementation(() => undefined);
});
afterEach(() => {
  alertSpy.mockRestore();
  while (mounted.length > 0) { const r = mounted.pop()!; TestRenderer.act(() => r.unmount()); }
});

describe("#4814 SharedCardArrivalHost", () => {
  it("renders nothing visible with no arrival (the card mount is stable, hidden)", async () => {
    const root = await mount();
    expect(root.toJSON()).toBeNull();
    expect(lastProps().visible).toBe(false);
    expect(lastProps().target).toBeNull();
    expect(lastProps().surfaceId).toBe("expanded:arrival");
  });

  it("shows the deck, then the expanded card with the From row", async () => {
    mockResolve = resolved();
    const root = await mount();
    await arrive("direct");
    expect(onShowDeck).toHaveBeenCalled();
    const last = mockModalProps[mockModalProps.length - 1];
    expect(last.visible).toBe(true);
    expect(last.target).toEqual({ kind: "nightOut", data: { ...card, adapted: true } });
    expect(last.sharedFrom).toEqual({ firstName: "Ada", avatarUrl: null });
    expect(text(root)).toContain("From Ada");
    expect(mixpanelService.track).toHaveBeenCalledWith("share_native_opened", expect.objectContaining({ recipient_surface: "deck_card", short_code: CODE }));
    await wait(450);
    expect(mockToast.info).not.toHaveBeenCalled();
  });

  it("resume shows the arrival toast with the name", async () => {
    mockResolve = resolved();
    await mount();
    await arrive("resume");
    await wait(450);
    expect(mockToast.info).toHaveBeenCalledWith("Here is the card Ada sent you");
  });

  it("resume with no name says 'you were sent'", async () => {
    mockResolve = resolved();
    await mount();
    await arrive("resume", null);
    await wait(450);
    expect(mockToast.info).toHaveBeenCalledWith("Here is the card you were sent");
    expect(mockModalProps[mockModalProps.length - 1].sharedFrom).toBeNull();
    // Rework P1-1: the in-window toast layer is asked for even with no name.
    expect(mockModalProps[mockModalProps.length - 1].sharedArrival).toBe(true);
  });

  it("the sharer opening their own link sees no From row", async () => {
    mockResolve = resolved(true);
    const root = await mount();
    await arrive("direct");
    expect(mockModalProps[mockModalProps.length - 1].sharedFrom).toBeNull();
    expect(mockModalProps[mockModalProps.length - 1].sharedArrival).toBe(true);
    expect(text(root)).not.toContain("From Ada");
  });

  it("a gone card shows the gone alert; OK clears the arrival", async () => {
    mockResolve = async () => null;
    await mount();
    await arrive("direct");
    expect(alertSpy).toHaveBeenCalledWith("This card is no longer on Mingla", "Ask the sender to share it again.", expect.any(Array));
    const buttons = alertSpy.mock.calls[0][2] as Array<{ text: string; onPress?: () => void }>;
    expect(buttons.map((b) => b.text)).toEqual(["OK"]);
    await TestRenderer.act(async () => { buttons[0].onPress?.(); });
    expect(useSharedCardArrivalStore.getState().pending).toBeNull();
    expect(mockModalProps.every((props) => props.visible === false)).toBe(true);
  });

  it("a failed read shows retry; Try again reads again", async () => {
    let calls = 0;
    mockResolve = async () => { calls += 1; if (calls === 1) throw new Error("network"); return resolved()(); };
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const root = await mount();
    await arrive("direct");
    expect(alertSpy).toHaveBeenCalledWith("Couldn't open the card", "Check your connection, then try again.", expect.any(Array));
    const buttons = alertSpy.mock.calls[0][2] as Array<{ text: string; onPress?: () => void }>;
    expect(buttons.map((b) => b.text)).toEqual(["Cancel", "Try again"]);
    await TestRenderer.act(async () => { buttons[1].onPress?.(); });
    await flush();
    expect(calls).toBe(2);
    expect(text(root)).toContain("From Ada");
    warn.mockRestore();
  });

  it("#4832 closing keeps the card rendered (visible=false) and clears the arrival only after the native dismiss", async () => {
    mockResolve = resolved();
    const root = await mount();
    await arrive("direct");
    const showDeckCalls = onShowDeck.mock.calls.length;
    const onClose = lastProps().onClose as () => void;
    await TestRenderer.act(async () => { onClose(); });
    expect(lastProps().visible).toBe(false);
    expect(lastProps().target).not.toBeNull();
    expect(surfacePhaseOf(surfaces(), "expanded:arrival")).toBe("closing");
    expect(useSharedCardArrivalStore.getState().pending).not.toBeNull();
    await nativeDismiss();
    expect(useSharedCardArrivalStore.getState().pending).toBeNull();
    expect(root.toJSON()).toBeNull();
    expect(onShowDeck).toHaveBeenCalledTimes(showDeckCalls);
  });

  it("#4832 a resolved arrival waits while another card's window is up, then presents", async () => {
    mockResolve = resolved();
    await TestRenderer.act(async () => { surfaces().request("expanded:deck"); surfaces().markShown("expanded:deck"); });
    await mount();
    await arrive("direct");
    expect(lastProps().visible).toBe(false);
    expect(lastProps().target).not.toBeNull();
    await TestRenderer.act(async () => { surfaces().markHidden("expanded:deck", false); });
    expect(lastProps().visible).toBe(false);
    await nativeDismiss("expanded:deck");
    expect(lastProps().visible).toBe(true);
  });

  it("#4832 ready=false resolves nothing; the link stays pending until the app is ready", async () => {
    let calls = 0;
    mockResolve = async () => { calls += 1; return resolved()(); };
    await mount(false);
    await arrive("direct");
    expect(calls).toBe(0);
    expect(lastProps().visible).toBe(false);
    expect(useSharedCardArrivalStore.getState().pending).not.toBeNull();
  });

  it("#4832 a refused presentation shows Couldn't open the card with Try again (no re-fetch)", async () => {
    let calls = 0;
    mockResolve = async () => { calls += 1; return resolved()(); };
    mockPresent.autoShow = false;
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    await mount();
    await arrive("direct");
    expect(lastProps().visible).toBe(true);
    await wait(NATIVE_SURFACE_TIMEOUT_MS + 50);
    expect(lastProps().visible).toBe(false);
    expect(alertSpy).toHaveBeenCalledWith("Couldn't open the card", "Check your connection, then try again.", expect.any(Array));
    const buttons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2] as Array<{ text: string; onPress?: () => void }>;
    expect(buttons.map((b) => b.text)).toEqual(["Cancel", "Try again"]);
    mockPresent.autoShow = true;
    await TestRenderer.act(async () => { surfaces().remove("expanded:arrival"); });
    await TestRenderer.act(async () => { buttons[1].onPress?.(); });
    await flush();
    expect(lastProps().visible).toBe(true);
    expect(calls).toBe(1);
    warn.mockRestore();
  });
});
