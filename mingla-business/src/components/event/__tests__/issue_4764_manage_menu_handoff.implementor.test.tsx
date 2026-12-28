// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): a menu choice runs only after the menu sheet's onDismissed
/**
 * #4764 — on iPhone "Share RSVP" in the Hub's "…" menu often opened nothing:
 * the menu closed and the share sheet opened in the same tap, iOS refused the
 * second window, and the button stayed dead until the app restarted.
 *
 * FAILS ON REVERT: run any row as `onClose(); onShare();` again and that row
 * fires before `onDismissed`.
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Node {
  props: Record<string, unknown>;
  findAll: (predicate: (node: Node) => boolean) => Node[];
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { root: Node; unmount: () => void };
  act: (fn: () => void) => void;
};
const { act } = TestRenderer;

interface SheetProps {
  visible: boolean;
  onClose: () => void;
  onDismissed: () => void;
  children: React.ReactNode;
}
let sheet: SheetProps;
jest.mock("../../ui/Sheet", () => ({
  Sheet: (p: SheetProps) => {
    sheet = p;
    return p.children;
  },
}));
jest.mock("../../ui/Icon", () => ({ Icon: (): null => null }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// eslint-disable-next-line import/first
import type { EventCardStatus } from "../EventListCard";
// eslint-disable-next-line import/first
import { EventManageMenu } from "../EventManageMenu";
// eslint-disable-next-line import/first
import { TripManageMenu } from "../../trip/TripManageMenu";

const HANDLERS = [
  "onShare", "onEdit", "onViewPublic", "onEndSales", "onCancelEvent", "onDeleteDraft",
  "onDuplicate", "onUnpublish", "onOpenOrders", "onTransitionalToast", "onPromote", "onCancelTrip",
] as const;

/** Like the Hub and event page: the menu is mounted only while the parent says open. */
function mount(menu: (handlers: Record<string, () => void>) => React.ReactElement) {
  const calls: string[] = [];
  const Parent: React.FC = () => {
    const [open, setOpen] = React.useState(true);
    const handlers: Record<string, () => void> = {
      onClose: () => { calls.push("onClose"); setOpen(false); },
    };
    for (const name of HANDLERS) handlers[name] = () => { calls.push(name); };
    return open ? menu(handlers) : null;
  };
  let tree!: ReturnType<typeof TestRenderer.create>;
  act(() => { tree = TestRenderer.create(<Parent />); });
  const rows = (): Node[] =>
    tree.root.findAll((n) => typeof n.props.onPress === "function" && typeof n.props.accessibilityLabel === "string");
  const labels = (): string[] => [...new Set(rows().map((n) => n.props.accessibilityLabel as string))];
  const press = (label: string): void => {
    const row = rows().find((n) => n.props.accessibilityLabel === label);
    if (row === undefined) throw new Error(`no row ${label}`);
    act(() => (row.props.onPress as () => void)());
  };
  return { calls, labels, press, unmount: () => act(() => tree.unmount()) };
}

const eventMenu = (status: EventCardStatus, isRsvp: boolean) => (handlers: Record<string, () => void>) =>
  React.createElement(EventManageMenu as unknown as React.FC<Record<string, unknown>>, {
    visible: true,
    event: { id: "e1", name: "Night", isRsvp, status: status === "draft" ? "draft" : "live" },
    status,
    brand: { id: "b1", displayName: "Brand" },
    ...handlers,
  });
const tripMenu = (handlers: Record<string, () => void>) =>
  React.createElement(TripManageMenu as unknown as React.FC<Record<string, unknown>>, { visible: true, ...handlers });

const cases: [string, (handlers: Record<string, () => void>) => React.ReactElement][] = [
  ...(["live", "upcoming", "draft", "past"] as const).flatMap((status) =>
    [false, true].map((rsvp): [string, ReturnType<typeof eventMenu>] =>
      [`${status} ${rsvp ? "RSVP" : "event"} menu`, eventMenu(status, rsvp)])),
  ["trip menu", tripMenu],
];

describe("#4764 a menu choice waits for the menu to go", () => {
  test.each(cases)("%s: every row runs once, only after the sheet has gone", (_name, menu) => {
    const first = mount(menu);
    const labels = first.labels();
    first.unmount();
    expect(labels.length).toBeGreaterThanOrEqual(3);
    for (const label of labels) {
      const probe = mount(menu);
      probe.press(label);
      // Sliding away; the parent has not been told, so nothing else can open.
      expect(sheet.visible).toBe(false);
      expect(probe.calls).toEqual([]);
      act(() => sheet.onDismissed());
      expect(probe.calls).toHaveLength(2);
      expect(probe.calls[0]).toBe("onClose");
      act(() => sheet.onDismissed());
      expect(probe.calls).toHaveLength(2);
      probe.unmount();
    }
  });

  test("Share RSVP is on the Hub menu and shares", () => {
    const probe = mount(eventMenu("upcoming", true));
    probe.press("Share RSVP");
    act(() => sheet.onDismissed());
    expect(probe.calls).toEqual(["onClose", "onShare"]);
    probe.unmount();
  });

  test("a second tap or a tap outside while it slides away changes nothing", () => {
    const probe = mount(eventMenu("upcoming", true));
    probe.press("Share RSVP");
    probe.press("Cancel RSVP");
    act(() => sheet.onClose());
    expect(probe.calls).toEqual([]);
    act(() => sheet.onDismissed());
    expect(probe.calls).toEqual(["onClose", "onShare"]);
    probe.unmount();
  });

  test("dismissing the menu without a choice just closes it", () => {
    const probe = mount(eventMenu("upcoming", true));
    act(() => sheet.onClose());
    expect(probe.calls).toEqual(["onClose"]);
    probe.unmount();
  });
});
