/* eslint-disable @typescript-eslint/no-require-imports, import/first -- jest doubles are declared before the modules they replace */
/**
 * #4832 — Explorer's RSVP event page: the viewer's own reply, and past events.
 *
 * Mounts the REAL shared RSVP state, body and floating bar with the screen's
 * own pieces: the going-list query (useMyGoingRsvps), useOwnRsvpReply and
 * explorerRsvpAcquisitionState. The page itself is too large to mount here
 * (no test mounts it), so the last cases pin that the screen wires exactly
 * these pieces. Runs under app-mobile/jest.issue2774.render.cjs.
 *
 * FAILS-ON-REVERT:
 *  - stop passing restoredRsvp, or drop the primary-row snapshot -> S-1 fails
 *    (Going / Maybe / Can't go offered again to a guest who replied);
 *  - unlock before the page's own read settles, or on a failed read -> S-2 fails;
 *  - stop refreshing the going list after an accepted reply -> S-3 fails;
 *  - drop the end-date rule or show the floating bar on a past event -> S-4 fails;
 *  - drop onAcquisitionClosed -> S-5 fails (the refusal closed the dialog and
 *    nothing else changed);
 *  - the screen stops wiring these pieces -> S-6 fails.
 */
import React from "react";

const TestRenderer = require("react-test-renderer") as typeof import("react-test-renderer");
const { act } = TestRenderer;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

// react-test-renderer has no portals: draw the RN-web Modal's children in place.
jest.mock("react-native", () => {
  const RN = jest.requireActual("react-native");
  const ReactLib = jest.requireActual("react");
  return {
    ...RN,
    Modal: ({ visible, children }: { visible: boolean; children: React.ReactNode }) =>
      visible ? ReactLib.createElement(ReactLib.Fragment, null, children) : null,
    // RN-web's TextInput reaches for `document`, which this node lane lacks.
    TextInput: (props: Record<string, unknown>) => ReactLib.createElement("input", { "data-testid": props.testID }),
  };
});
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: jest.fn(), channel: jest.fn(), removeChannel: jest.fn() },
}));
const mockFetchGoing = jest.fn();
jest.mock("../../../services/calendarService", () => ({
  CalendarService: { fetchUserGoingRsvps: (...args: unknown[]) => mockFetchGoing(...args) },
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RsvpOfferingBody,
  RsvpOfferingFloatingBar,
  useRsvpOfferingState,
  type RsvpOfferingBodyProps,
  type RsvpOfferingConfig,
} from "@mingla/offering-rendering/RsvpOfferingBody";
import { EventAcquisitionNotice } from "@mingla/offering-rendering/EventOfferingBody";
import { createThemePalette } from "@mingla/offering-rendering/themePalette";
import { resolveTheme } from "@mingla/offering-rendering/themeResolver";
import { useMyGoingRsvps } from "../../../hooks/useCalendarEntries";
import { useOwnRsvpReply } from "../../../hooks/useOwnRsvpReply";
import {
  explorerRsvpAcquisitionState,
  type ServerAcquisitionClosed,
} from "../../../utils/explorerRsvpAcquisition";
import { RSVP_REPLY_CHECKING, RSVP_REPLY_CHECK_FAILED } from "../../../utils/rsvpOwnReply";
import type { ConsumerRsvpRow } from "../../../services/calendarService";

const fs = require("node:fs") as typeof import("node:fs");
const path = require("node:path") as typeof import("node:path");

const theme = resolveTheme(null, null);
const palette = createThemePalette(theme);
const USER = "48320000-0000-4000-8000-0000000000a1";
const EVENT = "48320000-0000-4000-8000-0000000000e1";
const FUTURE_END = "2099-12-20T23:00:00+00:00";
const PAST_END = "2020-12-20T23:00:00+00:00";

const config: RsvpOfferingConfig = {
  capacity: null,
  goingCount: 3,
  allowPlusOnes: false,
  plusOnesMax: 0,
  waitlistEnabled: false,
  manualApproval: false,
} as RsvpOfferingConfig;

const baseEvent = {
  id: EVENT,
  name: "Lantern Room Social",
  brandId: "brand-1",
  brandSlug: "lantern-room",
  eventSlug: "social",
  description: "",
  dateLine: "Sat 20 Dec",
  dateSubline: null,
  datesList: [],
  status: "published",
  endedAt: null,
  format: "in-person",
  venueName: "Lantern Room",
  address: "1 Test Street",
  hideAddressUntilTicket: false,
  locationGeo: null,
  cityGeo: null,
  coverHue: 0,
  coverMediaUrl: null,
  coverMediaType: null,
  coverCredit: null,
  tickets: [],
  currency: "USD",
  partyTypes: [],
  vibeTags: [],
  musicGenres: [],
} as unknown as RsvpOfferingBodyProps["event"];

const ownRow = (over: Partial<ConsumerRsvpRow> = {}): ConsumerRsvpRow => ({
  rsvpId: "rsvp-own",
  guestId: null,
  role: "primary",
  qrCode: "qr-own",
  status: "going",
  approvalStatus: "approved",
  plusGuestNames: [],
  displayName: "Ada Obi",
  coverMediaUrl: null,
  eventId: EVENT,
  eventTitle: "Lantern Room Social",
  eventSlug: "social",
  brandId: "brand-1",
  brandName: "Lantern Room",
  masterDateUtc: null,
  masterDateEndUtc: null,
  timezone: "Africa/Lagos",
  venue: { locationText: "Lantern Room", isOnline: false, onlineUrl: null },
  invitedBy: null,
  ...over,
});

const submit = jest.fn();
let latest: ReturnType<typeof useRsvpOfferingState> | null = null;

/** The screen's RSVP branch, reduced to the pieces #4832 touches. */
function Page({ userId, endAt }: { userId: string | null; endAt: string | null }) {
  const going = useMyGoingRsvps(userId ?? undefined);
  const own = useOwnRsvpReply<ConsumerRsvpRow>({
    userId,
    eventId: EVENT,
    enabled: true,
    read: going,
    display: { eventName: "Lantern Room Social", dateLine: "Sat 20 Dec", venueLine: "Lantern Room" },
  });
  const [serverClosed, setServerClosed] = React.useState<ServerAcquisitionClosed>(null);
  const acquisition = explorerRsvpAcquisitionState(
    { masterEndAtUtc: endAt, nextEndAtUtc: null },
    serverClosed,
    Date.now(),
  );
  const event = { ...baseEvent, acquisitionState: acquisition };
  const onClosed = (kind: "ended" | "unavailable") => {
    setTimeout(() => setServerClosed(kind), 0);
  };
  const state = useRsvpOfferingState({
    event,
    brand: null,
    palette,
    theme,
    config,
    isLoggedIn: userId !== null,
    replyIdentity: userId,
    initialGuestName: "Ada Obi",
    initialGuestEmail: "ada@example.test",
    initialGuestPhone: "+2348000000000",
    onSubmit: submit,
    restoredRsvp: own.restoredRsvp,
    recoveryNotice: own.recoveryNotice,
    onRecoveryRetry: own.onRecoveryRetry,
    onRsvpResolved: own.onRsvpResolved,
    onAcquisitionClosed: onClosed,
  });
  latest = state;
  return (
    <>
      {acquisition.kind !== "current" ? (
        <EventAcquisitionNotice
          state={acquisition}
          eventType="rsvp"
          brandName="Lantern Room"
          palette={palette}
          theme={theme}
        />
      ) : null}
      <RsvpOfferingBody
        event={event}
        brand={null}
        palette={palette}
        theme={theme}
        config={config}
        isLoggedIn={userId !== null}
        onSubmit={submit}
        state={state}
        onAcquisitionClosed={onClosed}
        testID="page-body"
      />
      {acquisition.kind !== "current" ? null : (
        <RsvpOfferingFloatingBar
          palette={palette}
          theme={theme}
          config={config}
          state={state}
          testID="page-dock"
        />
      )}
    </>
  );
}

type Tree = import("react-test-renderer").ReactTestRenderer;
type Inst = import("react-test-renderer").ReactTestInstance;
const trees: Tree[] = [];
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
};
const mount = async (client: QueryClient, userId: string | null, endAt: string | null = FUTURE_END) => {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <Page userId={userId} endAt={endAt} />
      </QueryClientProvider>,
    );
  });
  trees.push(tree);
  return tree;
};
const host = (tree: Tree | Inst, id: string): Inst[] =>
  ("root" in tree ? tree.root : tree).findAll((n) => typeof n.type !== "string" && n.props.testID === id);
const textOf = (node: Inst | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const allText = (tree: Tree | Inst): string => textOf("root" in tree ? tree.root : tree);
/** The floating bar's Going control: a pressable that is not disabled is live. */
const dockGoing = (tree: Tree): Inst | undefined => {
  const dock = host(tree, "rsvp-floating-decision-card")[0];
  return dock === undefined ? undefined : host(dock, "orch-1150-rsvp-going")[0];
};
const isDisabled = (node: Inst): boolean =>
  node.props["aria-disabled"] === true || node.props.accessibilityState?.disabled === true;
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

beforeEach(() => {
  latest = null;
  mockFetchGoing.mockReset();
  submit.mockReset();
});
afterEach(async () => {
  for (const tree of trees.splice(0)) {
    await act(async () => {
      tree.unmount();
    });
  }
});

describe("#4832 — the viewer's own RSVP is restored", () => {
  it("S-1 a signed-in guest who replied Going sees You're going; the bar offers no live Going", async () => {
    mockFetchGoing.mockResolvedValue([ownRow()]);
    const tree = await mount(newClient(), USER);
    await flush();
    expect(mockFetchGoing).toHaveBeenCalledWith(USER);
    expect(latest?.guestStatus).toBe("going");
    expect(allText(host(tree, "page-body")[0])).toContain("You're going");
    const going = dockGoing(tree);
    expect(going).toBeDefined();
    expect(textOf(going as Inst)).toContain("You're going");
    expect(isDisabled(going as Inst)).toBe(true);
    expect(latest?.replyLocked).toBe(false);
  });

  it("S-1b a plus-one's claimed row, another event or no row leaves a fresh invite", async () => {
    for (const rows of [[ownRow({ role: "guest", invitedBy: "Rita" })], [ownRow({ eventId: "other" })], []]) {
      mockFetchGoing.mockResolvedValue(rows);
      const tree = await mount(newClient(), USER);
      await flush();
      expect(latest?.guestStatus).toBe(null);
      expect(isDisabled(dockGoing(tree) as Inst)).toBe(false);
      await act(async () => {
        tree.unmount();
      });
      trees.splice(trees.indexOf(tree), 1);
    }
  });

  it("S-1c signed out: unchanged, nothing is read and nothing is locked", async () => {
    const tree = await mount(newClient(), null);
    await flush();
    expect(mockFetchGoing).not.toHaveBeenCalled();
    expect(latest?.replyLocked).toBe(false);
    expect(latest?.guestStatus).toBe(null);
    expect(isDisabled(dockGoing(tree) as Inst)).toBe(false);
  });

  it("S-2 the reply is locked while read, stays locked on failure, and a retry reads again", async () => {
    let resolveRead!: (rows: ConsumerRsvpRow[]) => void;
    mockFetchGoing.mockReturnValueOnce(new Promise((r) => { resolveRead = r; }));
    const client = newClient();
    const tree = await mount(client, USER);
    expect(latest?.replyLocked).toBe(true);
    expect(allText(tree)).toContain(RSVP_REPLY_CHECKING);
    await act(async () => {
      resolveRead([ownRow({ approvalStatus: "pending", qrCode: null })]);
    });
    await flush();
    expect(latest?.replyLocked).toBe(false);
    expect(latest?.guestStatus).toBe("going");
    expect(latest?.guestApproval).toBe("pending");

    // A failed read: fail closed, with a retry.
    mockFetchGoing.mockRejectedValueOnce(new Error("offline"));
    const failed = await mount(newClient(), USER);
    await flush();
    expect(latest?.replyLocked).toBe(true);
    expect(allText(failed)).toContain(RSVP_REPLY_CHECK_FAILED);
    mockFetchGoing.mockResolvedValueOnce([ownRow()]);
    await act(async () => {
      expect(latest?.recoveryAction?.testID).toBe("rsvp-recovery-retry");
      latest?.recoveryAction?.onPress();
    });
    await flush();
    expect(mockFetchGoing).toHaveBeenCalledTimes(3);
    expect(latest?.replyLocked).toBe(false);
    expect(latest?.guestStatus).toBe("going");
  });

  it("S-2b a copy kept from an earlier launch is provisional until the page's own read settles", async () => {
    const client = newClient();
    client.setQueryData(["myGoingRsvps", USER], [ownRow()], { updatedAt: Date.now() - 10 * 60_000 });
    let resolveRead!: (rows: ConsumerRsvpRow[]) => void;
    mockFetchGoing.mockReturnValueOnce(new Promise((r) => { resolveRead = r; }));
    await mount(client, USER);
    expect(latest?.guestStatus).toBe("going");
    expect(latest?.replyLocked).toBe(true);
    // The server says the reply is gone (changed on another device).
    await act(async () => {
      resolveRead([]);
    });
    await flush();
    expect(latest?.replyLocked).toBe(false);
    expect(latest?.guestStatus).toBe(null);
  });

  it("S-3 an accepted reply refreshes the going list", async () => {
    mockFetchGoing.mockResolvedValue([]);
    const client = newClient();
    await mount(client, USER);
    await flush();
    expect(mockFetchGoing).toHaveBeenCalledTimes(1);
    submit.mockResolvedValue({
      status: "going",
      approvalStatus: "approved",
      rsvpId: "rsvp-own",
      confirmationToken: null,
      credentials: [],
      anonymousRecovery: [],
    });
    mockFetchGoing.mockResolvedValue([ownRow()]);
    await act(async () => {
      latest?.onGoingTap();
    });
    await act(async () => {
      const dialog = latest?.confirmDialog as React.ReactElement<{ children: React.ReactElement<{ onConfirm: () => Promise<void> }> }>;
      await dialog.props.children.props.onConfirm();
    });
    await flush();
    expect(submit).toHaveBeenCalled();
    expect(mockFetchGoing).toHaveBeenCalledTimes(2);
    expect(latest?.guestStatus).toBe("going");
    expect(latest?.replyLocked).toBe(false);
  });
});

describe("#4832 — a past RSVP event takes no replies", () => {
  it("S-4 an event whose end has passed shows the closed notice, no decision box and no floating bar", async () => {
    const tree = await mount(newClient(), null, PAST_END);
    await flush();
    expect(host(tree, "issue-1902-rsvp-acquisition-notice").length).toBeGreaterThan(0);
    expect(host(tree, "orch-1163-rsvp-inline-box")).toHaveLength(0);
    expect(host(tree, "rsvp-floating-decision-card")).toHaveLength(0);
  });

  it("S-4b an unknown end keeps the page open (the server decides)", async () => {
    const tree = await mount(newClient(), null, null);
    await flush();
    expect(host(tree, "issue-1902-rsvp-acquisition-notice")).toHaveLength(0);
    expect(host(tree, "rsvp-floating-decision-card")).toHaveLength(1);
  });

  it("S-5 the server's rsvp_event_ended closes the page instead of silently closing the dialog", async () => {
    mockFetchGoing.mockResolvedValue([]);
    submit.mockRejectedValue(new Error("rsvp_event_ended"));
    const tree = await mount(newClient(), USER);
    await flush();
    expect(host(tree, "rsvp-floating-decision-card")).toHaveLength(1);
    await act(async () => {
      latest?.onMaybe();
      await Promise.resolve();
    });
    await flush();
    expect(host(tree, "issue-1902-rsvp-acquisition-notice").length).toBeGreaterThan(0);
    expect(allText(tree)).toContain("This event has ended. RSVPs are closed.");
    expect(host(tree, "orch-1163-rsvp-inline-box")).toHaveLength(0);
    expect(host(tree, "rsvp-floating-decision-card")).toHaveLength(0);
  });
});

describe("#4832 — the event screen wires these pieces", () => {
  const screen = fs.readFileSync(path.resolve(__dirname, "../ConsumerEventDetailScreen.tsx"), "utf8");
  it("S-6 own reply, end-date state, the refusal, the notice and the hidden bar", () => {
    expect(screen).toMatch(/useOwnRsvpReply<ConsumerRsvpRow>\(\{[\s\S]*?read: myGoingRsvps,/);
    expect(screen).toMatch(/explorerRsvpAcquisitionState\(\s*rsvpEndDates,\s*rsvpServerClosed,/);
    expect(screen).toMatch(/\{ \.\.\.cardToPublicEvent\(seed, \[\]\), acquisitionState: rsvpAcquisitionState \}/);
    const stateCall = screen.slice(screen.indexOf("const rsvpState = useRsvpOfferingState({"));
    for (const wire of [
      "restoredRsvp: ownRsvpReply.restoredRsvp,",
      "recoveryNotice: ownRsvpReply.recoveryNotice,",
      "onRecoveryRetry: ownRsvpReply.onRecoveryRetry,",
      "onRsvpResolved: ownRsvpReply.onRsvpResolved,",
      "onAcquisitionClosed: handleRsvpAcquisitionClosed,",
    ]) {
      expect(stateCall.slice(0, 2000)).toContain(wire);
    }
    expect(screen).toMatch(/rsvpAcquisitionState\.kind !== "current" \? \(\s*<EventAcquisitionNotice/);
    expect(screen).toMatch(/rsvpAcquisitionState\.kind !== "current" \? null : \(\s*<View[\s\S]{0,200}<RsvpOfferingFloatingBar/);
  });
});
