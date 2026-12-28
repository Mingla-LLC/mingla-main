/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #3729 — the armed Confirm Cancel label is not red on red.
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";
import { StyleSheet } from "react-native";

import { color } from "../../../constants/designSystem";
import type { Reservation } from "../../../types/venueReservation";
import { ReservationDetailSheet } from "../ReservationDetailSheet";

// #5022: a deposit's money lines ask the server through the signed-in session, which cannot load here.
jest.mock("../../money/LazyOrderMoney", () => ({ LazyHostOrderMoney: () => null }));
// #4764: the detail sheet scrolls through SmartScrollView, whose native keyboard library cannot load here.
jest.mock("../../../wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { ScrollView: RN.ScrollView, DONE_BAR_OCCUPIED: 53 };
});
jest.mock("../../../wrappers/useKeyboardHeight", () => ({ useKeyboardHeight: () => 0 }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../ui/Sheet", () => ({
  Sheet: ({ children }: { children?: React.ReactNode }) => {
    const R = require("react") as typeof React;
    const { View } = require("react-native") as typeof import("react-native");
    return R.createElement(View, null, children);
  },
}));

// @ts-expect-error react-test-renderer ships without declarations in this workspace.
const TestRenderer = require("react-test-renderer") as typeof import("react-test-renderer");

const reservation: Reservation = {
  id: "r1",
  brandId: "b",
  venueId: "v",
  placePoolId: null,
  tableId: null,
  reservedFor: "2026-08-27T13:00:00.000Z",
  partySize: 2,
  status: "confirmed",
  source: "mingla",
  createdVia: "operator",
  guestName: "Guest",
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

describe("#3729 armed Cancel label", () => {
  test("after the first tap the label is the on-danger colour, not the button fill", async () => {
    let tree: any = null;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <ReservationDetailSheet
          visible
          onClose={() => undefined}
          reservation={reservation}
          tableNames={[]}
          timeZone="Africa/Lagos"
          onAction={() => undefined}
          acting={false}
        />,
      );
    });
    const button = () =>
      tree.root.findAll(
        (n: any) => n.props.testID === "reservation-action-cancel" && typeof n.props.onPress === "function",
      )[0];
    await TestRenderer.act(async () => {
      button().props.onPress();
    });
    const label = button().findAll((n: any) => n.type === "Text")[0];
    expect(label.props.children).toBe("Tap again to confirm");
    const labelColor = StyleSheet.flatten(label.props.style).color;
    const fill = StyleSheet.flatten(button().props.style).backgroundColor;
    expect(labelColor).toBe(color.onDanger);
    expect(fill).toBe(color.danger);
    expect(labelColor).not.toBe(fill);
  });
});
