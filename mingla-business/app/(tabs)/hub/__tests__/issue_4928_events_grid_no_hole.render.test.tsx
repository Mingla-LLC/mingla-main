/**
 * #4928 — Hub > Events grid has no blank cell and counts only what it draws.
 *
 *   G1  a published experience in the events list leaves NO empty cell and the
 *       "All" pill excludes it (the reported case: Harmattan Club's experience
 *       sorted into Past and its card rendered nothing in a 25% wrapper)
 *   G2  events and RSVPs still draw one cell each
 *   G3  isHubEventCardType is the one rule (event, rsvp, undefined/null = card;
 *       experience and trip = no card)
 *
 * FAILS ON REVERT: without the isHubEventCardType filter the experience row
 * makes 3 cells for 2 cards and "All" reads 3.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

type Row = { id: string; event_type?: string; name: string };
let mockRows: Row[] = [];
const mockBrand = { id: "b1", defaultCurrency: "NGN" };

jest.mock("../../../../src/utils/hapticFeedback", () => ({
  HapticFeedback: { selectionEnter: jest.fn(), light: jest.fn(), success: jest.fn(), warning: jest.fn(), error: jest.fn(), selection: jest.fn() },
}));
jest.mock("expo-constants", () => ({ __esModule: true, default: { expoConfig: { extra: {} } } }));
jest.mock("../../../../src/constants/publicUrls", () => ({ eventPublicUrl: () => "https://x.test/e" }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("react-native-svg", () => {
  const C = (): null => null;
  return { __esModule: true, default: C, Path: C, Circle: C, Line: C, Rect: C, G: C };
});
jest.mock("../../../../src/hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: true }) }));
jest.mock("../../../../src/hooks/useCurrentBrand", () => ({ useCurrentBrand: () => mockBrand }));
jest.mock("../../../../src/hooks/useBrandOfferingCounts", () => ({ useBrandOfferingCounts: () => ({ data: { events: 3, trips: 0, experiences: 1 } }) }));
jest.mock("../../../../src/hooks/useEventOrders", () => ({ useEventOrders: () => ({ data: [], status: "ready", isRefreshing: false }) }));
jest.mock("../../../../src/hooks/useEventBuyerNoticeStatus", () => ({ useEventBuyerNoticeStatus: () => null }));
jest.mock("../../../../src/hooks/useCurrentBrandRole", () => ({ useCurrentBrandRole: () => ({ role: "owner" }) }));
jest.mock("../../../../src/hooks/useDraftMultiSelect", () => ({
  useDraftMultiSelect: () => ({ selectionMode: false, isSelected: () => false, toggle: jest.fn(), enterWith: jest.fn(), selectedIds: [], clear: jest.fn(), count: 0 }),
}));
jest.mock("../../../../src/hooks/useDiscardOfferingDrafts", () => ({ useDiscardOfferingDrafts: () => ({ mutateAsync: jest.fn() }) }));
jest.mock("../../../../src/hooks/useServerDraftEvents", () => ({
  useDiscardServerDraft: () => ({ mutateAsync: jest.fn() }),
  useReconcilePublishedEventDrafts: () => undefined,
  useServerDraftsForBrand: () => undefined,
}));
jest.mock("../../../../src/hooks/useBusinessEvents", () => ({
  mergeServerAndLegacyLiveEvents: (server: unknown[]) => server,
  useCancelBusinessEvent: () => ({ mutateAsync: jest.fn() }),
  useEndBusinessEventTicketSales: () => ({ mutateAsync: jest.fn() }),
  useBusinessEventsForBrand: () => ({ data: mockRows, isLoading: false, isError: false }),
}));
jest.mock("../../../../src/store/draftEventStore", () => ({
  useDraftsForBrand: () => [],
  useDraftEventStore: Object.assign((sel: (s: unknown) => unknown) => sel({ deleteDraft: jest.fn() }), { getState: () => ({}) }),
}));
jest.mock("../../../../src/store/liveEventStore", () => ({
  useLiveEventsForBrand: () => [],
  useLiveEventStore: (sel: (s: unknown) => unknown) => sel({ updateLifecycle: jest.fn() }),
}));
jest.mock("../../../../src/store/hubCreatorStore", () => ({
  useHubCreatorStore: (sel: (s: unknown) => unknown) => sel({ openCreator: jest.fn(), open: jest.fn() }),
}));
jest.mock("../../../../src/hooks/marketing/useHostAdCampaigns", () => ({ useHostAdCampaigns: () => ({ liveCampaigns: [], data: [] }) }));
jest.mock("../../../../src/components/ui/ConfirmDialog", () => ({ ConfirmDialog: () => null }));
jest.mock("../../../../src/components/ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../../../src/components/ui/GlassCard", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { GlassCard: (p: { children?: React.ReactNode }) => R.createElement(RN.View, null, p.children) };
});
jest.mock("../../../../src/components/ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../../../src/components/ui/EventCoverMedia", () => ({ EventCoverMedia: () => null }));
jest.mock("../../../../src/components/ui/Pill", () => ({ Pill: () => null }));
jest.mock("../../../../src/components/offering/DraftSelectBar", () => ({ DraftSelectBar: () => null }));
jest.mock("../../../../src/components/offering/DraftSelectCheckbox", () => ({ DraftSelectCheckbox: () => null }));
jest.mock("../../../../src/components/offering/DraftSelectOverlay", () => ({
  DraftSelectOverlay: () => null,
  useDraftHoldRing: () => ({ shakeX: 0, pressHandlers: {}, playNullShake: jest.fn() }),
}));
jest.mock("../../../../src/services/businessEvents", () => ({
  duplicateBusinessEventAsDraft: jest.fn(),
  unpublishBusinessEventToDraft: jest.fn(),
}));

import EventsTab from "../events";
import { isHubEventCardType } from "../../../../src/components/event/EventListCard";

interface Node { type: unknown; props: Record<string, unknown>; children: Array<Node | string>; findAll(p: (n: Node) => boolean): Node[] }
const TestRenderer = require("react-test-renderer") as {
  create(el: React.ReactElement): { root: Node; unmount(): void };
  act(cb: () => void): void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: { root: Node; unmount(): void } | null = null;
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(""));
const render = (): { cells: number; labels: string[]; texts: string[] } => {
  TestRenderer.act(() => {
    tree = TestRenderer.create(<EventsTab />);
  });
  const root = (tree as unknown as { root: Node }).root;
  const host = (n: Node): boolean => typeof n.type === "string";
  return {
    cells: root.findAll((n) => host(n) && n.props.testID === "hub-events-cell").length,
    labels: root
      .findAll((n) => host(n) && typeof n.props.accessibilityLabel === "string" && /^Open /.test(n.props.accessibilityLabel as string))
      .map((n) => n.props.accessibilityLabel as string),
    texts: root.findAll((n) => host(n) && n.type === "Text").map(textOf),
  };
};

const row = (id: string, name: string, event_type?: string): Row => ({
  id,
  name,
  ...(event_type !== undefined ? { event_type } : {}),
});
const full = (r: Row): unknown => ({
  ...r,
  status: "scheduled",
  date: "2027-01-10",
  doorsOpen: "20:00",
  endsAt: null,
  endedAt: null,
  timezone: "Africa/Lagos",
  venueName: "Hall",
  tickets: [],
  currency: "NGN",
  coverHue: 24,
  coverMediaUrl: null,
  coverMediaType: null,
  whenMode: "single",
});
const setRows = (rows: Row[]): void => {
  mockRows = rows.map((r) => full(r) as Row);
};

afterEach(() => {
  if (tree !== null) TestRenderer.act(() => tree?.unmount());
  tree = null;
  mockRows = [];
});

describe("#4928 Hub > Events grid", () => {
  test("G1 an experience row leaves no empty cell and is not in All", () => {
    setRows([row("e1", "Night One", "event"), row("x1", "Wine Walk", "experience"), row("e2", "Night Two", "event")]);
    const out = render();
    expect(out.labels).toHaveLength(2);
    expect(out.cells).toBe(2);
    expect(out.labels.join(" ")).not.toMatch(/Wine Walk/);
    expect(out.texts.join("|")).toMatch(/All\|?\s*2/);
    expect(out.texts.join("|")).not.toMatch(/All\|?\s*3/);
  });

  test("G2 events and RSVPs each get one cell", () => {
    setRows([row("e1", "Night One", "event"), row("r1", "Rooftop RSVP", "rsvp"), row("l1", "Legacy")]);
    const out = render();
    expect(out.cells).toBe(3);
    expect(out.labels).toHaveLength(3);
  });

  test("G3 one predicate", () => {
    expect(isHubEventCardType("event")).toBe(true);
    expect(isHubEventCardType("rsvp")).toBe(true);
    expect(isHubEventCardType(undefined)).toBe(true);
    expect(isHubEventCardType(null)).toBe(true);
    expect(isHubEventCardType("experience")).toBe(false);
    expect(isHubEventCardType("trip")).toBe(false);
  });
});
