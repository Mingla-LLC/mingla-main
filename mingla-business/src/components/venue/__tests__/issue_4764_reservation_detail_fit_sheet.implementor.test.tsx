/**
 * #4764 — a long guest note scrolls; the reservation's buttons, and what they say
 * about money or a refusal, stay pinned under it.
 * FAILS ON REVERT: the sheet was a plain View at 0.7 of the screen.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

jest.mock("../../ui/FitSheet", () => ({
  FitSheet: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    return react.createElement("FitSheetProbe", props,
      react.createElement("FitScroll", null, props.children as React.ReactNode),
      react.createElement("FitFooter", null, props.footer as React.ReactNode));
  },
}));

/* eslint-disable import/first */
import type { Reservation } from "../../../types/venueReservation";
import { ReservationDetailSheet } from "../ReservationDetailSheet";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): { root: Node }; act(cb: () => void): void };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTE = "Window table please. ".repeat(60);
const reservation = (status: string): Reservation => ({
  id: "r1", status, reservedFor: "2026-08-27T13:00:00.000Z", partySize: 2, guestName: "Ada", guestNotes: NOTE,
  guestPhoneE164: null, refund: null, feeCents: null, feeCurrency: null, paymentStatus: "none", tags: [],
} as unknown as Reservation);
const render = (status: string, actionError: string | null = null): Node => {
  let tree!: { root: Node };
  TestRenderer.act(() => {
    tree = TestRenderer.create(
      <ReservationDetailSheet visible onClose={jest.fn()} reservation={reservation(status)} tableNames={[]}
        timeZone="Africa/Lagos" onAction={jest.fn()} acting={false} actionError={actionError} />,
    );
  });
  return tree.root;
};
const area = (root: Node, type: string): Node => root.findAll((n) => n.type === type)[0]!;
const has = (node: Node, p: (n: Node) => boolean): boolean => node.findAll(p).length > 0;
const isAction = (n: Node): boolean => String(n.props.testID ?? "").startsWith("reservation-action-");

describe("#4764 reservation detail", () => {
  test("the note scrolls and every button is pinned", () => {
    const root = render("confirmed", "That table is taken.");
    expect(has(area(root, "FitScroll"), (n) => String(n.props.children).includes("Window table please."))).toBe(true);
    expect(has(area(root, "FitScroll"), isAction)).toBe(false);
    expect(has(area(root, "FitFooter"), isAction)).toBe(true);
    expect(has(area(root, "FitFooter"), (n) => n.props.testID === "reservation-action-error")).toBe(true);
  });

  test("a finished reservation has no footer", () => {
    expect(area(render("cancelled_by_guest"), "FitSheetProbe").props.footer).toBeNull();
  });
});
