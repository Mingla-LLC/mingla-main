/**
 * #4764 — Filter guests (and Sort) fits its content and scrolls.
 * FAILS ON REVERT: the sheet was a plain View in a "half" sheet.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../../hooks/useGuestRosterList", () => ({
  useGuestRoster: () => ({
    data: { rows: [], summary: undefined, nextCursor: null, canBulkActions: false, canExport: false },
    isLoading: false, isError: false, isFetching: false, isRefetching: false, isRefetchError: false,
    isFetchNextPageError: false, isFetchingNextPage: false, hasNextPage: false,
    isStaleTruth: false, isOffline: false, refreshFromFirstPage: jest.fn(), loadMore: jest.fn(), fetchNextPage: jest.fn(),
  }),
}));
jest.mock("../../../hooks/useOfferingAccountInvites", () => ({ useOfferingAccountInvites: () => ({ data: undefined }) }));
jest.mock("../../../hooks/useEventFreeTickets", () => ({
  useEventFreeTickets: () => ({ data: undefined }),
  useEventGuestCapacity: () => ({ data: undefined }),
}));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../services/guestRosterService", () => ({
  createGuestRosterRequestId: jest.fn(), executeGuestRosterAction: jest.fn(),
  previewGuestRosterAction: jest.fn(), setGuestRosterRsvpApproval: jest.fn(),
}));
jest.mock("../../../services/supabase", () => ({ supabase: {} }));
jest.mock("../AccountInviteSummaryCard", () => ({ AccountInviteSummaryCard: (): null => null }));
jest.mock("../../forms/formsOwner", () => ({
  GuestAnswersChip: (): null => null, GuestAnswersPanel: (): null => null, GuestFormRequestRow: (): null => null,
}));
jest.mock("../../ui/EmptyState", () => ({ EmptyState: (): null => null }));
jest.mock("../../ui/Input", () => ({ Input: (): null => null }));
jest.mock("../../ui/Pill", () => ({ Pill: (): null => null }));
jest.mock("../../ui/ScreenHeader", () => ({ ScreenHeader: (): null => null }));
jest.mock("../../ui/Button", () => ({ Button: (): null => null }));
jest.mock("../../ui/Sheet", () => ({ Sheet: (): null => null }));
jest.mock("../../ui/FitSheet", () => ({
  FitSheet: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    // The two areas FitSheet draws: the scrolling body, and the pinned footer.
    return react.createElement("FitSheetProbe", props,
      react.createElement("FitScroll", null, props.children as React.ReactNode),
      react.createElement("FitFooter", null, props.footer as React.ReactNode));
  },
}));

/* eslint-disable import/first */
import { GuestRosterExperience } from "../GuestRosterExperience";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { root: Node };
  act: (work: () => void | Promise<void>) => Promise<void>;
};

describe("#4764 guest filter sheet", () => {
  test("filters and sorts are the scrolling body of one FitSheet, with no footer", async () => {
    let tree!: { root: Node };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(<GuestRosterExperience eventId="11111111-1111-4111-8111-111111111111" onBack={jest.fn()} onOpenOrder={jest.fn()} onExport={jest.fn()} />);
    });
    const sheets = tree.root.findAll((n) => n.type === "FitSheetProbe");
    expect(sheets).toHaveLength(1);
    expect(sheets[0]!.props.footer).toBeUndefined();
    const labels = sheets[0]!.findAll((n) => String(n.props.accessibilityLabel ?? "").startsWith("Filter guests by "));
    expect(labels.length).toBeGreaterThan(0);
    expect(sheets[0]!.findAll((n) => String(n.props.accessibilityLabel ?? "").startsWith("Sort guests by ")).length).toBeGreaterThan(0);
  });
});
