/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 rework 4 (P2, I-4832-NO-UNMOUNT-WHILE-PRESENTED) — a shared card that
 * arrived on a cold start must survive the shell being remounted or swapped for
 * its loading screen.
 *
 * The tester's cold-start log: the card presented, then `af_login`, then
 * "Render: AuthLoading screen", then "[native-surface] unmounted while presented
 * expanded:arrival". AppContent is keyed on the session owner
 * (`<SessionManagementProvider key={sessionOwnerId}>`) and returns a loading
 * screen while auth loads, so a card mounted INSIDE it was torn down while
 * presented. The arrival now mounts once above the keyed shell
 * (SharedCardArrivalRoot); the shell only publishes readiness.
 *
 * #4832 rework 6 (retest 4: still 2 of 2 on a cold-start link). The root was
 * per index SCREEN; a cold-start link can leave two index screens mounted for a
 * moment, each with its own arrival root presenting the same card under the
 * same id, and the one that went away unmounted its presented window while the
 * other kept the card on screen. The root now mounts once in app/_layout.tsx,
 * a second root stays inert, and only the shell that owns the readiness can
 * withdraw it.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON THE PRE-REWORK-4 CODE: there is no SharedCardArrivalRoot / shell
 * store, and app/index.tsx mounts the host inside AppContent.
 */
import React from "react";
import fs from "fs";
import path from "path";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockModalProps: Array<Record<string, unknown>> = [];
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
        if (p.visible && !was.current) { store.request(id); store.markShown(id); }
        else if (!p.visible && was.current) store.markHidden(id, false);
        was.current = Boolean(p.visible);
      }, [p.visible]);
      // The real adapter's unmount check, verbatim in spirit.
      R.useLayoutEffect(() => () => {
        if (was.current) console.error("[native-surface] unmounted while presented", p.surfaceId);
      }, []);
      return p.target ? R.createElement("ExpandedCardModal", null, "card") : null;
    },
  };
});
jest.mock("../../../services/nativeContentCardSnapshotService", () => ({
  nativeContentCardSnapshotService: { resolveByShareCode: async () => ({ version: 1, kind: "place", card: { id: "place-1", title: "Lantern Room" }, viewerIsSharer: false }) },
}));
jest.mock("../../../services/cardPayloadAdapter", () => ({ cardPayloadToExpandedCardData: (p: Record<string, unknown>) => p }));
jest.mock("../../../services/savedCardsService", () => ({ savedCardsService: { saveCard: jest.fn(async () => undefined) } }));
jest.mock("../../../services/contentShareController", () => ({ openExpandedCardContentShare: jest.fn() }));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("../../../services/appsFlyerService", () => ({ logAppsFlyerEvent: jest.fn() }));
jest.mock("../../../hooks/useSavedCards", () => ({ useSavedCards: () => ({ data: [] }) }));
jest.mock("../../ui/Toast", () => ({ toastManager: { info: jest.fn(), success: jest.fn(), error: jest.fn() } }));

const host = require("../SharedCardArrivalHost");
const { useSharedCardArrivalStore } = require("../../../store/sharedCardArrivalStore");
const { resetNativeSurfaceStoreForTests, surfacePhaseOf, useNativeSurfaceStore } = require("../../../store/nativeSurfaceStore");

type Renderer = import("react-test-renderer").ReactTestRenderer;
const flush = async () => { for (let i = 0; i < 6; i += 1) await TestRenderer.act(async () => { await Promise.resolve(); }); };

/** Stands in for AppContent: publishes readiness, or shows its loading screen. */
function Shell({ ready, userId }: { ready: boolean; userId: string | undefined }): React.ReactElement {
  host.usePublishSharedCardArrivalShell({ ready, userId, showDeck: () => undefined });
  return React.createElement("Shell", null);
}
/** Stands in for SessionManagedAppContent: a session-keyed shell plus the stable arrival root. */
function App({ session, ready, userId, loading }: { session: string; ready: boolean; userId: string | undefined; loading?: boolean }) {
  return React.createElement(React.Fragment, null,
    loading ? React.createElement("AuthLoading", { key: session }) : React.createElement(Shell, { key: session, ready, userId }),
    React.createElement(host.SharedCardArrivalRoot));
}

describe("#4832 a presented arrival outlives the shell's remounts", () => {
  let mounted: Renderer[] = [];
  const create = (element: React.ReactElement): Renderer => {
    const renderer = TestRenderer.create(element);
    mounted.push(renderer);
    return renderer;
  };
  afterEach(async () => {
    for (const renderer of mounted) await TestRenderer.act(async () => { renderer.unmount(); });
    mounted = [];
  });
  beforeEach(() => {
    host.resetSharedCardArrivalRootForTests();
    mockModalProps.length = 0;
    resetNativeSurfaceStoreForTests();
    useSharedCardArrivalStore.getState().clear();
  });

  it("a session-keyed shell remount and its auth-loading screen never unmount the presented card", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let root: Renderer | null = null;
    await TestRenderer.act(async () => { root = create(React.createElement(App, { session: "u1", ready: true, userId: "u1" })); });
    await TestRenderer.act(async () => { useSharedCardArrivalStore.getState().open({ code: "Aa0Bb1Cc2Dd3Ee4F", kind: "place", sharedBy: null, arrival: "direct" }); });
    await flush();
    expect(mockModalProps[mockModalProps.length - 1].visible).toBe(true);
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), "expanded:arrival")).toBe("shown");

    // af_login → the keyed shell remounts and shows its auth-loading screen, then comes back.
    await TestRenderer.act(async () => { (root as unknown as Renderer).update(React.createElement(App, { session: "u1-again", ready: false, userId: "u1", loading: true })); });
    await TestRenderer.act(async () => { (root as unknown as Renderer).update(React.createElement(App, { session: "u1-again", ready: true, userId: "u1" })); });
    await flush();
    expect(error.mock.calls.filter(([message]) => String(message).startsWith("[native-surface]"))).toEqual([]);
    expect(mockModalProps[mockModalProps.length - 1].visible).toBe(true);
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), "expanded:arrival")).toBe("shown");
    error.mockRestore();
  });

  it("a different session owner closes the card properly (visible=false), never by unmounting it", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let root: Renderer | null = null;
    await TestRenderer.act(async () => { root = create(React.createElement(App, { session: "u1", ready: true, userId: "u1" })); });
    await TestRenderer.act(async () => { useSharedCardArrivalStore.getState().open({ code: "Aa0Bb1Cc2Dd3Ee4F", kind: "place", sharedBy: null, arrival: "direct" }); });
    await flush();
    await TestRenderer.act(async () => { (root as unknown as Renderer).update(React.createElement(App, { session: "signed-out", ready: false, userId: undefined })); });
    await flush();
    expect(mockModalProps[mockModalProps.length - 1].visible).toBe(false);
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), "expanded:arrival")).toBe("closing");
    expect(error.mock.calls.filter(([message]) => String(message).startsWith("[native-surface]"))).toEqual([]);
    error.mockRestore();
  });

  it("two index screens for a moment (cold-start link): the one that goes away neither unmounts the card nor withdraws the other's readiness", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    /** The root layout: the Stack's index screens (each a shell) and ONE arrival root beside them. */
    function Layout({ screens }: { screens: string[] }) {
      return React.createElement(React.Fragment, null,
        ...screens.map((key) => React.createElement(Shell, { key, ready: true, userId: "u1" })),
        React.createElement(host.SharedCardArrivalRoot, { key: "arrival" }));
    }
    let root: Renderer | null = null;
    await TestRenderer.act(async () => { root = create(React.createElement(Layout, { screens: ["index-1"] })); });
    await TestRenderer.act(async () => { (root as unknown as Renderer).update(React.createElement(Layout, { screens: ["index-1", "index-2"] })); });
    await TestRenderer.act(async () => { useSharedCardArrivalStore.getState().open({ code: "Aa0Bb1Cc2Dd3Ee4F", kind: "place", sharedBy: null, arrival: "direct" }); });
    await flush();
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), "expanded:arrival")).toBe("shown");
    // The older index screen leaves; the newer one (the readiness owner) stays.
    await TestRenderer.act(async () => { (root as unknown as Renderer).update(React.createElement(Layout, { screens: ["index-2"] })); });
    await flush();
    expect(host.useSharedCardArrivalShellStore.getState().shell.ready).toBe(true);
    expect(mockModalProps[mockModalProps.length - 1].visible).toBe(true);
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), "expanded:arrival")).toBe("shown");
    expect(error.mock.calls.filter(([message]) => String(message).startsWith("[native-surface]"))).toEqual([]);
    error.mockRestore();
  });

  it("a second arrival root stays inert: one card mount, one presenter", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    let root: Renderer | null = null;
    await TestRenderer.act(async () => {
      root = create(React.createElement(React.Fragment, null,
        React.createElement(Shell, { ready: true, userId: "u1" }),
        React.createElement(host.SharedCardArrivalRoot, { key: "a" }),
        React.createElement(host.SharedCardArrivalRoot, { key: "b" })));
    });
    await TestRenderer.act(async () => { useSharedCardArrivalStore.getState().open({ code: "Aa0Bb1Cc2Dd3Ee4F", kind: "place", sharedBy: null, arrival: "direct" }); });
    await flush();
    expect(warn.mock.calls.some(([message]) => String(message).includes("second arrival root"))).toBe(true);
    const cards = (root as unknown as Renderer).root.findAll((node) => (node.type as unknown) === "ExpandedCardModal");
    expect(cards).toHaveLength(1);
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), "expanded:arrival")).toBe("shown");
    warn.mockRestore();
  });

  it("the arrival is mounted once in app/_layout.tsx beside the Stack; app/index.tsx (per screen) never mounts it", () => {
    const layout = fs.readFileSync(path.join(__dirname, "../../../../app/_layout.tsx"), "utf8");
    expect(layout).toMatch(/<Stack screenOptions=\{\{ headerShown: false \}\} \/>[\s\S]*?<ErrorBoundary>\s*<SharedCardArrivalRoot \/>\s*<\/ErrorBoundary>/);
    expect((layout.match(/<SharedCardArrivalRoot\b/g) ?? []).length).toBe(1);
    const index = fs.readFileSync(path.join(__dirname, "../../../../app/index.tsx"), "utf8");
    expect(index).not.toMatch(/<SharedCardArrivalRoot\b|<SharedCardArrivalHost\b/);
    const appContent = index.slice(index.indexOf("function AppContent()"), index.indexOf("function SessionManagedAppContent()"));
    expect(appContent).not.toMatch(/<SharedCardArrivalHost\b|<SharedCardArrivalRoot\b/);
    expect(appContent).toMatch(/usePublishSharedCardArrivalShell\(\{\s*ready: canReplayDeferredLink\(/);
  });
});
