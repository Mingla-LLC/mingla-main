/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #3729 — Host reservations read joined_table_ids and show every table on the
 * agenda card and in the detail sheet.
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";

import type { Reservation } from "../../../types/venueReservation";

let mockReservationsQuery: Record<string, unknown>;

// #5022: a deposit's money lines ask the server through the signed-in session, which cannot load here.
jest.mock("../../money/LazyOrderMoney", () => ({ LazyHostOrderMoney: () => null }));
// #4764: the detail sheet scrolls through SmartScrollView, whose native keyboard library cannot load here.
jest.mock("../../../wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { ScrollView: RN.ScrollView, DONE_BAR_OCCUPIED: 53 };
});
jest.mock("../../../wrappers/useKeyboardHeight", () => ({ useKeyboardHeight: () => 0 }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../../hooks/useCurrentBrandRole", () => ({
  useCurrentBrandRole: () => ({ rank: 60 }),
}));
jest.mock("../../../hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ isWideDesktop: false }),
}));
jest.mock("../../../hooks/useVenueReservations", () => ({
  useVenueReservations: () => mockReservationsQuery,
  useCreateReservation: () => ({ mutate: jest.fn(), isPending: false }),
  useTransitionReservation: () => ({ mutate: jest.fn(), isPending: false }),
}));
jest.mock("../../../hooks/useVenueTables", () => ({
  useVenueTables: () => ({
    data: [
      { id: "m1", name: "M1" },
      { id: "m2", name: "M2" },
      { id: "t1", name: "T1" },
    ],
    isLoading: false,
    isError: false,
  }),
}));
jest.mock("../../../hooks/useVenueAvailability", () => ({
  useVenueAvailabilityConfig: () => ({
    data: { ianaTimezone: "Africa/Lagos" },
    isLoading: false,
    isError: false,
  }),
}));
jest.mock("../../ui/GlassCard", () => ({
  GlassCard: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => {
    const R = require("react") as typeof React;
    const { View } = require("react-native") as typeof import("react-native");
    return R.createElement(View, { testID }, children);
  },
}));
jest.mock("../../ui/Sheet", () => ({
  Sheet: ({ children, visible }: { children?: React.ReactNode; visible: boolean }) => {
    const R = require("react") as typeof React;
    const { View } = require("react-native") as typeof import("react-native");
    return visible ? R.createElement(View, { testID: "sheet" }, children) : null;
  },
}));
jest.mock("../../ui/Button", () => ({
  Button: ({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) => {
    const R = require("react") as typeof React;
    const { Pressable, Text } = require("react-native") as typeof import("react-native");
    return R.createElement(Pressable, { onPress, testID }, R.createElement(Text, null, label));
  },
}));
jest.mock("../ReservationCreateSheet", () => ({ ReservationCreateSheet: () => null }));
jest.mock("lucide-react-native", () => {
  const R = require("react") as typeof React;
  const Icon = (props: Record<string, unknown>): React.ReactElement =>
    R.createElement("MockIcon", props);
  return { AlertTriangle: Icon, Calendar: Icon, Check: Icon, ChevronLeft: Icon, ChevronRight: Icon };
});

import { VenueReservationsModule } from "../VenueReservationsModule";

// @ts-expect-error react-test-renderer ships without declarations in this workspace.
const TestRenderer = require("react-test-renderer") as typeof import("react-test-renderer");

const row: Reservation = {
  id: "grp",
  brandId: "brand",
  venueId: "venue",
  placePoolId: null,
  tableId: "m1",
  joinedTableIds: ["m2", "t1"],
  reservedFor: "2026-08-27T13:00:00.000Z",
  partySize: 9,
  status: "confirmed",
  source: "mingla",
  createdVia: "consumer",
  guestName: "Group Guest",
  guestPhoneE164: null,
  guestEmail: null,
  consumerUserId: null,
  occasion: null,
  guestNotes: null,
  tags: [],
  feeCents: null,
  feeCurrency: null,
  paymentStatus: "none",
  createdAt: "2026-08-01T00:00:00.000Z",
  refund: null,
};

const texts = (root: { findAll: (p: (n: any) => boolean) => any[] }): string =>
  root
    .findAll((n) => typeof n.props.children === "string")
    .map((n) => String(n.props.children))
    .join(" | ");

describe("#3729 group booking table words", () => {
  test("the agenda card and the detail sheet both show Tables M1 + M2 + T1", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-08-27T12:00:00.000Z"));
    mockReservationsQuery = { data: [row], isLoading: false, isError: false, isFetching: false, refetch: jest.fn() };
    let tree: any = null;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(<VenueReservationsModule brandId="brand" venueId="venue" />);
    });
    expect(texts(tree.root)).toContain("Party of 9 · Tables M1 + M2 + T1");
    const card = tree.root.findAll(
      (n: any) => n.props.testID === "reservation-card-grp" && typeof n.props.onPress === "function",
    )[0];
    await TestRenderer.act(async () => {
      card.props.onPress();
    });
    const sheet = tree.root.findAll((n: any) => n.props.testID === "sheet")[0];
    expect(texts(sheet)).toContain("Party of 9 · Tables M1 + M2 + T1");
    jest.useRealTimers();
  });
});
