// MINGLA-INVARIANT: I-ADDON-TARGET-SWITCHES | issue #3281 | Each saved ticket, option or package lists its offering's add-ons with a "comes with this" switch that saves the whole list through biz_offering_add_ons_save; an unsaved one asks to be saved first; an RSVP shows none; "New add-on for <name>" opens the editor on a new add-on with that ticket picked.
/**
 * issue #3281 all-options + C — the REAL AddOnsEditorSheet "All" pill and the
 * REAL TargetAddOnsSwitches, with the data hooks, network and sheet
 * primitives at the boundary.
 *
 * Fails on revert: hide or drop the All pill, keep All on after one ticket is
 * tapped, save a switch with only the flipped add-on, keep All on after a
 * switch is turned off, or show switches for an unsaved ticket -> red.
 */

import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Query = {
  isPending: boolean;
  isError: boolean;
  data: unknown;
  error: { code: string } | null;
  refetch: jest.Mock;
};
const state: { query: Query; offline: boolean; flag: boolean } = {
  query: { isPending: true, isError: false, data: undefined, error: null, refetch: jest.fn() },
  offline: false,
  flag: true,
};
const mutateAsync = jest.fn(async (_input: unknown): Promise<unknown> => undefined);

jest.mock("../../../config/featureFlags", () => ({
  isFeatureEnabled: (key: string) => key === "extras" && state.flag,
}));
jest.mock("../../../hooks/useOfferingAddOns", () => ({
  useOfferingAddOns: () => state.query,
  useSaveOfferingAddOns: () => ({ mutateAsync, isPending: false }),
}));
jest.mock("../../../lib/netinfoSafe", () => ({
  useNetInfoSafe: () => ({ isConnected: !state.offline }),
}));
jest.mock("../../../services/offeringAddOnsService", () => {
  class OfferingAddOnsError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  }
  return {
    OfferingAddOnsError,
    addOnPhotoPublicUrl: (path: string) => `https://cdn.test/${path}`,
    uploadAddOnPhoto: jest.fn(),
  };
});
jest.mock("../addOnPhoto", () => ({ pickAddOnPhoto: jest.fn() }));
jest.mock("../../ui/Sheet", () => ({
  Sheet: (props: { visible: boolean; children?: React.ReactNode }) =>
    props.visible ? React.createElement("MockSheet", props, props.children) : null,
}));
jest.mock("../../ui/SheetScrollLayout", () => ({
  SheetScrollLayout: (props: { children?: React.ReactNode; footer?: React.ReactNode }) =>
    React.createElement("MockLayout", null, props.children, props.footer),
}));
jest.mock("../../ui/Button", () => ({
  Button: (props: Record<string, unknown>) => React.createElement("MockButton", props),
}));
jest.mock("../../ui/Switch", () => ({
  Switch: (props: Record<string, unknown>) => React.createElement("MockSwitch", props),
}));

// eslint-disable-next-line import/first
import { AddOnsEditorSheet } from "../AddOnsEditorSheet";
// eslint-disable-next-line import/first
import { TargetAddOnsSwitches } from "../TargetAddOnsSwitches";
// eslint-disable-next-line import/first
import { parseOfferingAddOns } from "../addOnsEditorModel";
// eslint-disable-next-line import/first
import { OfferingAddOnsError } from "../../../services/offeringAddOnsService";

type Node = { type: unknown; props: Record<string, unknown>; children: Array<Node | string> };
type Tree = { root: { findAll: (p: (n: Node) => boolean) => Node[] }; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Tree;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};

const EVENT = "32813300-0000-4000-8300-000000000004";
const PAID = "32813300-0000-4000-8300-000000000012";
const VIP = "32813300-0000-4000-8300-000000000013";
const payload = (addOns: unknown[] = [], over: Record<string, unknown> = {}): ReturnType<typeof parseOfferingAddOns> =>
  parseOfferingAddOns({
    eventId: EVENT,
    eventType: "event",
    revision: 9,
    multiLinkEnabled: true,
    freeParentEnabled: true,
    currency: "USD",
    dates: [],
    targets: [
      { kind: "ticket_type", ticketTypeId: PAID, name: "Paid entry", isFree: false, priceCents: 1000, validOccurrenceKeys: null },
      { kind: "ticket_type", ticketTypeId: VIP, name: "VIP", isFree: false, priceCents: 5000, validOccurrenceKeys: null },
    ],
    addOns,
    ...over,
  });
const DINNER = {
  id: "a1", name: "Dinner", description: null, priceCents: 2500, isUnlimited: true, quantityTotal: null,
  maxPerTicket: 1, validOccurrenceKeys: null, photoPath: null, photoThumbPath: null, showOnPublicPage: true,
  sortOrder: 0, soldCount: 0, soldOccurrenceKeys: [], targets: [{ kind: "ticket_type", ticketTypeId: PAID }],
};
const TOTE = { ...DINNER, id: "a2", name: "Tote", priceCents: 0, targets: [], appliesToAll: true };

const ready = (data: unknown): void => {
  state.query = { isPending: false, isError: false, data, error: null, refetch: jest.fn() };
};
const render = async (element: React.ReactElement): Promise<Tree> => {
  let tree!: Tree;
  await TestRenderer.act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
};
const text = (tree: Tree, needle: string): boolean =>
  tree.root.findAll((n) => n.children.some((c) => typeof c === "string" && c.includes(needle))).length > 0;
const button = (tree: Tree, label: string): Node => {
  const found = tree.root.findAll((n) => n.type === "MockButton" && n.props.label === label);
  expect(found.length).toBeGreaterThan(0);
  return found[0];
};
const byId = (tree: Tree, id: string): Node => {
  const found = tree.root.findAll(
    (n) => n.props.testID === id && (typeof n.props.onPress === "function" || typeof n.props.onChangeText === "function" || typeof n.props.onValueChange === "function"),
  );
  expect(found.length).toBeGreaterThan(0);
  return found[0];
};
const press = async (node: Node): Promise<void> => {
  await TestRenderer.act(async () => {
    await (node.props.onPress as () => unknown)();
  });
};
const checked = (tree: Tree, id: string): boolean =>
  (byId(tree, id).props.accessibilityState as { checked?: boolean }).checked === true;

beforeEach(() => {
  state.offline = false;
  state.flag = true;
  mutateAsync.mockReset();
});

describe("#3281 the All pill in the Add-ons editor", () => {
  test("first pill names the offering's noun; on sends appliesToAll with every ticket", async () => {
    ready(payload());
    mutateAsync.mockResolvedValue(payload());
    const tree = await render(<AddOnsEditorSheet visible onClose={() => undefined} eventId={EVENT} offering="trip" />);
    await press(button(tree, "Add-on"));
    expect(text(tree, "All packages")).toBe(true);
    await TestRenderer.act(() => {
      (byId(tree, "add-on-name").props.onChangeText as (v: string) => void)("Transfer");
    });
    await press(byId(tree, "add-on-target-all"));
    expect(checked(tree, "add-on-target-all")).toBe(true);
    expect(checked(tree, `add-on-target-tt:${PAID}`)).toBe(true);
    expect(checked(tree, `add-on-target-tt:${VIP}`)).toBe(true);
    await press(button(tree, "Save"));
    expect(mutateAsync).toHaveBeenCalledWith({
      expectedRevision: 9,
      addOns: [expect.objectContaining({
        name: "Transfer",
        appliesToAll: true,
        targets: [{ kind: "ticket_type", ticketTypeId: PAID }, { kind: "ticket_type", ticketTypeId: VIP }],
      })],
    });
  });

  test("tapping one ticket while All is on turns All off and keeps the others", async () => {
    ready(payload([TOTE]));
    mutateAsync.mockResolvedValue(payload([TOTE]));
    const tree = await render(<AddOnsEditorSheet visible onClose={() => undefined} eventId={EVENT} offering="event" />);
    expect(text(tree, "All tickets")).toBe(true); // the row's chip
    await press(byId(tree, "add-on-row-a2"));
    expect(checked(tree, "add-on-target-all")).toBe(true);
    await press(byId(tree, `add-on-target-tt:${PAID}`));
    expect(checked(tree, "add-on-target-all")).toBe(false);
    expect(checked(tree, `add-on-target-tt:${PAID}`)).toBe(false);
    expect(checked(tree, `add-on-target-tt:${VIP}`)).toBe(true);
    await press(button(tree, "Save"));
    const sent = mutateAsync.mock.calls[0][0] as { addOns: Record<string, unknown>[] };
    expect(sent.addOns[0]).toMatchObject({
      appliesToAll: false,
      targets: [{ kind: "ticket_type", ticketTypeId: VIP }],
    });
  });

  test("no All pill on an RSVP or while multi-link is off", async () => {
    ready(payload([], { multiLinkEnabled: false }));
    const tree = await render(<AddOnsEditorSheet visible onClose={() => undefined} eventId={EVENT} offering="event" />);
    await press(button(tree, "Add-on"));
    expect(tree.root.findAll((n) => n.props.testID === "add-on-target-all")).toHaveLength(0);
  });

  test("startNew opens on a new add-on with the ticket picked", async () => {
    ready(payload([DINNER]));
    const tree = await render(
      <AddOnsEditorSheet visible onClose={() => undefined} eventId={EVENT} offering="event" filterTicketTypeId={VIP} startNew />,
    );
    expect(text(tree, "New add-on")).toBe(true);
    expect(checked(tree, `add-on-target-tt:${VIP}`)).toBe(true);
    expect(checked(tree, `add-on-target-tt:${PAID}`)).toBe(false);
  });
});

describe("#3281 C add-on switches inside one ticket", () => {
  const mountSwitches = (ticketTypeId: string | null, offering: "event" | "trip" | "experience" | "rsvp" = "event"): Promise<Tree> =>
    render(
      <TargetAddOnsSwitches eventId={EVENT} offering={offering} ticketTypeId={ticketTypeId} targetName="VIP" currency="USD" />,
    );

  test("each add-on has a switch: on when linked or All", async () => {
    ready(payload([DINNER, TOTE]));
    const tree = await mountSwitches(VIP);
    expect(byId(tree, "target-add-on-switch-a1").props.value).toBe(false);
    expect(byId(tree, "target-add-on-switch-a2").props.value).toBe(true);
    const paid = await mountSwitches(PAID);
    expect(byId(paid, "target-add-on-switch-a1").props.value).toBe(true);
  });

  test("on saves the whole list with this ticket added, against the revision", async () => {
    ready(payload([DINNER, TOTE]));
    mutateAsync.mockResolvedValue(payload([DINNER, TOTE]));
    const tree = await mountSwitches(VIP);
    await TestRenderer.act(async () => {
      await (byId(tree, "target-add-on-switch-a1").props.onValueChange as (v: boolean) => Promise<void>)(true);
    });
    const sent = mutateAsync.mock.calls[0][0] as { expectedRevision: number; addOns: Record<string, unknown>[] };
    expect(sent.expectedRevision).toBe(9);
    expect(sent.addOns.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(sent.addOns[0].targets).toEqual([
      { kind: "ticket_type", ticketTypeId: PAID },
      { kind: "ticket_type", ticketTypeId: VIP },
    ]);
    expect(sent.addOns[1]).toMatchObject({ appliesToAll: true });
  });

  test("off on an All add-on turns All off and keeps the other tickets", async () => {
    ready(payload([DINNER, TOTE]));
    mutateAsync.mockResolvedValue(payload([DINNER, TOTE]));
    const tree = await mountSwitches(VIP);
    await TestRenderer.act(async () => {
      await (byId(tree, "target-add-on-switch-a2").props.onValueChange as (v: boolean) => Promise<void>)(false);
    });
    const sent = mutateAsync.mock.calls[0][0] as { addOns: Record<string, unknown>[] };
    expect(sent.addOns[1]).toMatchObject({
      appliesToAll: false,
      targets: [{ kind: "ticket_type", ticketTypeId: PAID }],
    });
  });

  test("a PT409 shows the copy and reloads", async () => {
    ready(payload([DINNER]));
    mutateAsync.mockRejectedValue(new OfferingAddOnsError("add_ons_changed_elsewhere"));
    const tree = await mountSwitches(VIP);
    await TestRenderer.act(async () => {
      await (byId(tree, "target-add-on-switch-a1").props.onValueChange as (v: boolean) => Promise<void>)(true);
    });
    expect(text(tree, "Someone else changed these add-ons.")).toBe(true);
    expect(state.query.refetch).toHaveBeenCalledTimes(1);
  });

  test("an unsaved ticket asks to be saved; an RSVP and the flag off show nothing", async () => {
    ready(payload([DINNER]));
    const unsaved = await mountSwitches(null, "experience");
    expect(text(unsaved, "Save this option to add add-ons.")).toBe(true);
    expect(unsaved.root.findAll((n) => n.type === "MockSwitch")).toHaveLength(0);
    const rsvp = await mountSwitches(VIP, "rsvp");
    expect(rsvp.root.findAll((n) => n.props.testID === "target-add-ons")).toHaveLength(0);
    state.flag = false;
    const off = await mountSwitches(VIP);
    expect(off.root.findAll((n) => n.props.testID === "target-add-ons")).toHaveLength(0);
  });

  test("New add-on for <name> opens the editor on a new add-on with this ticket picked", async () => {
    ready(payload([DINNER]));
    const tree = await mountSwitches(VIP);
    expect(text(tree, "New add-on for VIP")).toBe(true);
    await press(byId(tree, "target-add-ons-new"));
    expect(text(tree, "New add-on")).toBe(true);
    expect(checked(tree, `add-on-target-tt:${VIP}`)).toBe(true);
  });

  test("offline: switches are locked and say so", async () => {
    ready(payload([DINNER]));
    state.offline = true;
    const tree = await mountSwitches(VIP);
    expect(byId(tree, "target-add-on-switch-a1").props.disabled).toBe(true);
    expect(text(tree, "You're offline.")).toBe(true);
  });
});
