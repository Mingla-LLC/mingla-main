/**
 * #4557 item 1 — the event and RSVP screens say who can see the event, and the
 * row opens the existing visibility picker as a sheet that saves in place
 * through the SAME server path Edit uses.
 *
 * The real OfferingVisibilityControl is mounted; only native leaves and the
 * Supabase client are mocked. The save goes through the real
 * offeringVisibilitySave -> issue2009ApplyEditorVisibility / updateLiveRsvp, so
 * the RPC each one sends is what Edit sends.
 *
 * Fails on revert: drop the row (no testID), the chevron rule, the RSVP
 * discovery rule or the shared save path, and a case below goes red.
 */

import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: (...a: [string, Record<string, unknown>]) => rpc(...a) } }));
jest.mock("../../ui/Sheet", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactActual = require("react");
  return {
    Sheet: ({ visible, children }: { visible: boolean; children?: unknown }) =>
      visible ? ReactActual.createElement("MockSheet", null, children) : null,
  };
});
jest.mock("../../ui/SheetScrollLayout", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactActual = require("react");
  return {
    SheetScrollLayout: ({ children, footer }: { children?: unknown; footer?: unknown }) =>
      ReactActual.createElement("MockLayout", null, children, footer),
  };
});
jest.mock("../../ui/Button", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactActual = require("react");
  return { Button: (props: Record<string, unknown>) => ReactActual.createElement("MockButton", props) };
});
jest.mock("../../ui/Icon", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactActual = require("react");
  return { Icon: (props: { name: string }) => ReactActual.createElement("MockIcon", { name: props.name }) };
});
jest.mock("../../ui/PickerSheetHead", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactActual = require("react");
  return { PickerSheetHead: (props: { title: string }) => ReactActual.createElement("MockHead", { title: props.title }) };
});
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../utils/appsFlyer", () => ({ logAppsFlyerEvent: () => undefined }), { virtual: true });

import { OfferingVisibilityControl } from "../OfferingVisibilityControl";
import {
  VISIBILITY_ROW,
  VISIBILITY_SAVE_REASON,
  VISIBILITY_SHEET_TITLE,
  visibilityRowAccessibilityLabel,
  visibilityRowMode,
} from "../visibilityRowCopy";
import {
  RSVP_DISCOVERY_UNAVAILABLE,
  VISIBILITY_HELPERS,
  VISIBILITY_OPTIONS,
  rsvpVisibilityPatch,
} from "../visibilityChoices";
import type { LiveEvent } from "../../../store/liveEventStore";

type HostNode = { type: unknown; props: Record<string, unknown>; children: (HostNode | string)[] };
type Tree = { root: { findAll: (predicate: (node: HostNode) => boolean) => HostNode[] } };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Tree;
  act: (callback: () => Promise<void> | void) => Promise<void> | void;
};
const act = TestRenderer.act;
type ReactTestInstance = HostNode;
const press = (node: HostNode | undefined): unknown => (node?.props.onPress as () => unknown)();

const liveEvent = (patch: Partial<LiveEvent> = {}): LiveEvent => ({
  id: "event-1",
  serverEventId: "server-event-1",
  brandId: "brand-1",
  brandSlug: "lantern-room",
  eventSlug: "supper",
  status: "scheduled",
  publishedAt: "2026-12-01T12:00:00.000Z",
  cancelledAt: null,
  endedAt: null,
  event_type: "event",
  name: "Lantern Room supper",
  description: "",
  format: "in_person",
  category: null,
  whenMode: "single",
  date: "2026-12-18",
  doorsOpen: "19:30",
  endsAt: "23:00",
  timezone: "Europe/London",
  recurrenceRule: null,
  multiDates: null,
  venueName: "Main Hall",
  address: "1 High Street",
  onlineUrl: null,
  hideAddressUntilTicket: false,
  coverHue: 25,
  coverMediaUrl: null,
  coverMediaType: null,
  coverMediaProvider: null,
  coverMediaSourceUrl: null,
  coverMediaCredit: null,
  coverMediaCreditUrl: null,
  coverMediaAlt: null,
  currency: "GBP",
  tickets: [],
  visibility: "unlisted",
  requireApproval: false,
  allowTransfers: true,
  hideRemainingCount: false,
  passwordProtected: false,
  privateGuestList: false,
  inPersonPaymentsEnabled: false,
  rsvpCapacity: null,
  rsvpAllowPlusOnes: false,
  rsvpPlusOnesMax: 0,
  rsvpWaitlistEnabled: false,
  rsvpApprovalMode: "auto",
  rsvpDiscoverable: false,
  rsvpGoingCount: 0,
  rsvpContributionEnabled: false,
  rsvpContributionSuggestedCents: null,
  rsvpContributionMinCents: null,
  orders: [],
  createdAt: "2026-12-01T11:00:00.000Z",
  updatedAt: "2026-12-01T12:00:00.000Z",
  ...patch,
}) as LiveEvent;

function mount(props: Partial<React.ComponentProps<typeof OfferingVisibilityControl>> & { event: LiveEvent }) {
  const onToast = jest.fn<(m: string) => void>();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree!: Tree;
  act(() => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <OfferingVisibilityControl
          kind="event"
          phase="upcoming"
          canEdit
          onToast={onToast}
          testID="vis"
          {...props}
        />
      </QueryClientProvider>,
    );
  });
  return { tree, onToast };
}

const byTestId = (tree: Tree, id: string): ReactTestInstance[] =>
  tree.root.findAll((node) => node.props.testID === id && node.props.accessibilityLabel !== undefined);
const host = (tree: Tree, id: string): ReactTestInstance | undefined =>
  tree.root.findAll((node) => node.props.testID === id && node.props.accessibilityLabel !== undefined)[0];
const texts = (tree: Tree): string =>
  tree.root.findAll((node) => typeof node.props.children === "string").map((n) => n.props.children as string).join(" | ");
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await Promise.resolve(); });
  }
};

beforeEach(() => {
  rpc.mockReset();
});

describe("#4557 the words", () => {
  test("each state names who can see it, with the approved line", () => {
    expect(VISIBILITY_ROW.public).toMatchObject({ label: "Anyone can find it", line: "On your brand page and open to anyone." });
    expect(VISIBILITY_ROW.unlisted).toMatchObject({ label: "Only people with the link", line: "Off your brand page. Anyone with the link can open it." });
    expect(VISIBILITY_ROW.private).toMatchObject({ label: "Guest list only", line: "Only guests you add can get in." });
    expect(VISIBILITY_SHEET_TITLE).toBe("Who can see this event");
  });
  test("the screen-reader label", () => {
    expect(visibilityRowAccessibilityLabel("unlisted", true)).toBe(
      "Who can see it: Only people with the link. Off your brand page. Anyone with the link can open it. Double-tap to change.",
    );
    expect(visibilityRowAccessibilityLabel("public", false)).toBe(
      "Who can see it: Anyone can find it. On your brand page and open to anyone.",
    );
  });
  test("draft hidden; past or no edit rights read-only; otherwise tappable", () => {
    expect(visibilityRowMode({ published: false, phase: "upcoming", canEdit: true })).toBe("hidden");
    expect(visibilityRowMode({ published: true, phase: "past", canEdit: true })).toBe("readonly");
    expect(visibilityRowMode({ published: true, phase: "upcoming", canEdit: false })).toBe("readonly");
    expect(visibilityRowMode({ published: true, phase: "live", canEdit: true })).toBe("tappable");
  });
  test("the sheet's choices and words are exactly the Settings and RSVP steps' (no drift)", () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const step6 = require("../CreatorStep6Settings") as {
      VISIBILITY_OPTIONS: unknown; VISIBILITY_HELPERS: unknown;
    };
    const step5 = require("../../rsvp/RsvpStep5Setup") as { RSVP_DISCOVERY_UNAVAILABLE: unknown };
    /* eslint-enable @typescript-eslint/no-require-imports */
    expect(VISIBILITY_OPTIONS).toEqual(step6.VISIBILITY_OPTIONS);
    expect(VISIBILITY_HELPERS).toEqual(step6.VISIBILITY_HELPERS);
    expect(RSVP_DISCOVERY_UNAVAILABLE).toEqual(step5.RSVP_DISCOVERY_UNAVAILABLE);
  });
  test("the RSVP rule: Unlisted and Private save the discovery feed off", () => {
    expect(rsvpVisibilityPatch("public")).toEqual({ visibility: "public" });
    expect(rsvpVisibilityPatch("unlisted")).toEqual({ visibility: "unlisted", rsvpDiscoverable: false });
    expect(rsvpVisibilityPatch("private")).toEqual({ visibility: "private", rsvpDiscoverable: false });
  });
});

describe("#4557 the row", () => {
  test.each(["public", "unlisted", "private"] as const)("%s shows its label, line and chevron", (visibility) => {
    const { tree } = mount({ event: liveEvent({ visibility }) });
    const row = byTestId(tree, "vis")[0];
    expect(row).toBeDefined();
    expect(row.props.accessibilityLabel).toBe(visibilityRowAccessibilityLabel(visibility, true));
    expect(row.props.accessibilityRole).toBe("button");
    expect(texts(tree)).toContain(VISIBILITY_ROW[visibility].label);
    expect(texts(tree)).toContain(VISIBILITY_ROW[visibility].line);
    expect(tree.root.findAll((n) => n.type === ("MockIcon" as never) && n.props.name === "chevR")).toHaveLength(1);
  });

  test("a draft (never published) shows no row", () => {
    const { tree } = mount({ event: liveEvent({ publishedAt: "" }) });
    expect(host(tree, "vis")).toBeUndefined();
  });

  test("a past or cancelled event shows the row without the chevron and is not tappable", () => {
    const { tree } = mount({ event: liveEvent({ status: "cancelled" }), phase: "past" });
    const row = host(tree, "vis");
    expect(row).toBeDefined();
    expect(row?.props.onPress).toBeUndefined();
    expect(row?.props.accessibilityLabel).toBe(visibilityRowAccessibilityLabel("unlisted", false));
    expect(tree.root.findAll((n) => n.type === ("MockIcon" as never) && n.props.name === "chevR")).toHaveLength(0);
    expect(tree.root.findAll((n) => n.type === ("MockSheet" as never))).toHaveLength(0);
  });

  test("someone who cannot edit gets the same read-only row", () => {
    const { tree } = mount({ event: liveEvent(), canEdit: false });
    expect(host(tree, "vis")?.props.onPress).toBeUndefined();
  });
});

describe("#4557 the sheet saves through Edit's path", () => {
  test("an event opens on its current choice, keeps Private locked (#1931) and saves via business_set_event_visibility", async () => {
    rpc.mockImplementation(async (name, args) => (name === "business_set_event_visibility"
      ? { data: { eventId: args.p_event_id, requestedVisibility: args.p_requested_visibility,
          storedVisibility: args.p_requested_visibility, previousStoredVisibility: "hidden",
          updatedAt: "2026-12-09T10:00:00.000Z", changed: true, revokedShareCount: 0 }, error: null }
      : { data: null, error: null }));
    const { tree } = mount({ event: liveEvent({ visibility: "unlisted" }) });
    act(() => { press(byTestId(tree, "vis")[0]); });
    expect(tree.root.findAll((n) => n.type === ("MockHead" as never))[0].props.title).toBe("Who can see this event");
    expect(byTestId(tree, "vis-option-unlisted")[0].props.accessibilityState).toMatchObject({ checked: true });
    expect(byTestId(tree, "vis-option-private")[0].props.accessibilityState).toMatchObject({ disabled: true });
    expect(texts(tree)).toContain(VISIBILITY_HELPERS.unlisted);
    const save = (): ReactTestInstance => tree.root.findAll((n) => n.type === ("MockButton" as never))[0];
    expect(save().props.disabled).toBe(true); // nothing changed yet

    act(() => { press(byTestId(tree, "vis-option-public")[0]); });
    expect(save().props.disabled).toBe(false);
    await act(async () => { await press(save()); });
    await flush();

    const call = rpc.mock.calls.find((c) => c[0] === "business_set_event_visibility");
    expect(call?.[1]).toEqual({
      p_event_id: "server-event-1",
      p_requested_visibility: "public",
      p_reason: VISIBILITY_SAVE_REASON,
      p_expected_updated_at: "2026-12-01T12:00:00.000Z",
    });
    expect(VISIBILITY_SAVE_REASON.length).toBeGreaterThanOrEqual(10);
    expect(tree.root.findAll((n) => n.type === ("MockSheet" as never))).toHaveLength(0);
  });

  test("a refusal keeps the sheet open with honest words and never claims success", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "stale_event_visibility" } });
    const { tree, onToast } = mount({ event: liveEvent({ visibility: "unlisted" }) });
    act(() => { press(byTestId(tree, "vis")[0]); });
    act(() => { press(byTestId(tree, "vis-option-public")[0]); });
    const save = tree.root.findAll((n) => n.type === ("MockButton" as never))[0];
    await act(async () => { await press(save); });
    await flush();
    expect(tree.root.findAll((n) => n.type === ("MockSheet" as never))).toHaveLength(1);
    expect(texts(tree)).toContain("This event changed elsewhere. Review the latest visibility and try again.");
    expect(onToast).not.toHaveBeenCalled();
  });

  test("an RSVP saves through business_update_rsvp_graph with the discovery feed turned off", async () => {
    rpc.mockResolvedValue({ data: { updateResult: { ok: true, notified_count: 0 } }, error: null });
    const { tree } = mount({
      kind: "rsvp",
      event: liveEvent({ event_type: "rsvp", visibility: "public", rsvpDiscoverable: true }),
    });
    act(() => { press(byTestId(tree, "vis")[0]); });
    // #4764 C3: an RSVP's Guest list only is selectable (the guest's own invite opens it); ticketed stays locked.
    expect(byTestId(tree, "vis-option-private")[0].props.accessibilityState).toMatchObject({ disabled: false });
    act(() => { press(byTestId(tree, "vis-option-unlisted")[0]); });
    const save = tree.root.findAll((n) => n.type === ("MockButton" as never))[0];
    await act(async () => { await press(save); });
    await flush();
    const call = rpc.mock.calls.find((c) => c[0] === "business_update_rsvp_graph");
    expect(call?.[1]).toMatchObject({ p_event_id: "server-event-1", p_reason: VISIBILITY_SAVE_REASON });
    expect((call?.[1] as { p_payload: unknown }).p_payload).toMatchObject({ requestedVisibility: "unlisted", rsvpDiscoverable: false, title: "Lantern Room supper" });
    expect(tree.root.findAll((n) => n.type === ("MockSheet" as never))).toHaveLength(0);
  });

  test("an RSVP the server refuses stays open with the reason in words", async () => {
    rpc.mockResolvedValue({ data: { updateResult: { ok: false, reason: "rsvp_not_editable_status" } }, error: null });
    const { tree } = mount({ kind: "rsvp", event: liveEvent({ event_type: "rsvp", visibility: "public" }) });
    act(() => { press(byTestId(tree, "vis")[0]); });
    act(() => { press(byTestId(tree, "vis-option-unlisted")[0]); });
    const save = tree.root.findAll((n) => n.type === ("MockButton" as never))[0];
    await act(async () => { await press(save); });
    await flush();
    expect(texts(tree)).toContain("This RSVP can't be edited — it may be ended or cancelled.");
  });
});
