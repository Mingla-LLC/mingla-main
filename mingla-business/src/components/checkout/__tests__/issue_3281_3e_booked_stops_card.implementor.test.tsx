/**
 * issue #3281 3d/3e (wave 2, buyer web) — the confirmation's "Your stops".
 *
 *   STREET   Show address / Share after booking stops: street + Open in maps.
 *   CALM     I'll send it, not sent, > 24 h: "Your host will send the meeting point".
 *   DUE      not sent within 24 h: the approved warning + "Message {Brand}".
 *   SENT     the host's text and "Sent …".
 *   FAILCLOSED an unknown setting never shows a street.
 *   ERROR    could not read → "Couldn't load your stops. Try again." → retry reads again.
 *   CONTACT  never a dead tap: takes messages → the sheet; else email → mailto;
 *            else phone → tel; else Mingla support.
 *   WIRED    the confirm screen passes the payload's experienceStops through.
 *
 * FAILS-ON-REVERT: make bookedStopView return "street" for every stop (DUE,
 * CALM, SENT, FAILCLOSED red); drop the support fallback in MessageBrandButton
 * (CONTACT support red).
 */
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockMessage = { available: false, open: jest.fn(), overlays: null };
jest.mock("../../brandContact/useBrandMessage", () => ({
  useBrandMessage: () => mockMessage,
}));
const mockOpenExternal = jest.fn<(url: string) => void>();
jest.mock("../../brandContact/brandContactLinks", () => ({
  openExternalUrl: (url: string) => mockOpenExternal(url),
}));
const mockChannels: { row: Record<string, unknown> | null } = { row: null };
jest.mock("../../../services/supabase", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: mockChannels.row, error: null }),
        }),
      }),
    }),
  },
}));

import { ExperienceBookedStopsCard } from "../ExperienceBookedStopsCard";
import { EXPERIENCE_HOST_SENDS_MEETING_POINT } from "@mingla/offering-rendering/experienceStopAddress";
import { EXPERIENCE_MEETING_POINT_NOT_SENT } from "@mingla/offering-rendering/experienceBookedStops";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: Array<Node | string>;
  findAll: (p: (n: Node) => boolean) => Node[];
};
type Tree = { root: Node; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => Tree;
  act: (cb: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;
const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : (node.children ?? []).map(textOf).join("");
const pressId = async (tree: Tree, testID: string): Promise<void> => {
  const node = tree.root.findAll((n) => n.props?.testID === testID && typeof n.props?.onPress === "function")[0];
  if (node === undefined) throw new Error(`no ${testID}`);
  await act(async () => {
    await (node.props.onPress as () => unknown)();
  });
};

const stops = (mp: Record<string, unknown>, third = "host_sends") => ({
  orderId: "o1",
  eventId: "e1",
  bookedStartAt: "2026-12-14T10:00:00.000Z",
  stops: [
    { id: "s1", stopOrder: 0, placeName: "Terra Kulture", areaLine: "Victoria Island, NG", addressVisibility: "after_booking", address: "1376 Tiamiyu Savage St", lat: 6.43, lng: 3.42 },
    { id: "s2", stopOrder: 1, placeName: "Freedom Park", areaLine: "Lagos Island, NG", addressVisibility: "public", address: "1 Hospital Rd", lat: 6.45, lng: 3.39 },
    { id: "s3", stopOrder: 2, placeName: "Boat to Tarkwa Bay", areaLine: "Lekki, NG", addressVisibility: third, address: "Five Cowries Terminal", lat: 6.44, lng: 3.43 },
  ],
  meetingPoint: { state: "not_sent", text: null, sentAt: null, revision: null, dueSoon: false, ...mp },
});

const brand = { id: "b1", name: "Harmattan Club", slug: "harmattan-club", theme: {} as never };

const mount = async (
  raw: unknown,
  over: { unavailable?: boolean; onReload?: () => Promise<{ experienceStops: unknown; unavailable: boolean }> } = {},
): Promise<Tree> => {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(
      <ExperienceBookedStopsCard
        experienceStops={raw}
        unavailable={over.unavailable ?? false}
        onReload={over.onReload ?? (async () => ({ experienceStops: raw, unavailable: false }))}
        brand={brand}
        experienceTitle="Island Day Out"
        timezone="Africa/Lagos"
        orderRef="7K2Q91AB"
      />,
    );
  });
  return tree;
};

beforeEach(() => {
  mockMessage.available = false;
  mockMessage.open.mockReset();
  mockOpenExternal.mockReset();
  mockChannels.row = null;
});

describe("#3281 3d/3e — buyer web Your stops", () => {
  test("STREET + CALM", async () => {
    const tree = await mount(stops({}));
    const text = textOf(tree.root as unknown as Node);
    expect(text).toContain("Your stops");
    expect(text).toContain("1376 Tiamiyu Savage St");
    expect(text).toContain("1 Hospital Rd");
    expect(text).toContain("Open in maps");
    expect(text).toContain(EXPERIENCE_HOST_SENDS_MEETING_POINT);
    expect(text).not.toContain(EXPERIENCE_MEETING_POINT_NOT_SENT);
    expect(text).not.toContain("Five Cowries Terminal");
    expect(text).toContain("Lekki, NG");
    tree.unmount();
  });

  test("DUE shows the warning and Message {Brand}", async () => {
    const tree = await mount(stops({ dueSoon: true }));
    const text = textOf(tree.root as unknown as Node);
    expect(text).toContain(EXPERIENCE_MEETING_POINT_NOT_SENT);
    expect(text).toContain("Message Harmattan Club");
    tree.unmount();
  });

  test("SENT shows the host's text", async () => {
    const tree = await mount(stops({ state: "sent", text: "Meet at gate 2.", sentAt: "2026-12-13T17:40:00Z", revision: 1 }));
    const text = textOf(tree.root as unknown as Node);
    expect(text).toContain("Meeting point");
    expect(text).toContain("Meet at gate 2.");
    expect(text).toMatch(/Sent /);
    tree.unmount();
  });

  test("FAILCLOSED an unknown setting never shows a street", async () => {
    const tree = await mount(stops({}, "secret"));
    expect(textOf(tree.root as unknown as Node)).not.toContain("Five Cowries Terminal");
    tree.unmount();
  });

  test("ERROR → retry reads again", async () => {
    const onReload = jest.fn(async () => ({ experienceStops: stops({}), unavailable: false }));
    const tree = await mount(null, { unavailable: true, onReload });
    expect(textOf(tree.root as unknown as Node)).toContain("Couldn't load your stops. Try again.");
    await pressId(tree, "booked-stops-retry");
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(textOf(tree.root as unknown as Node)).toContain("1 Hospital Rd");
    tree.unmount();
  });

  test("CONTACT: sheet, then email, then phone, then Mingla support", async () => {
    mockMessage.available = true;
    let tree = await mount(stops({ dueSoon: true }));
    await pressId(tree, "booked-stops-message-brand");
    expect(mockMessage.open).toHaveBeenCalledTimes(1);
    expect(mockOpenExternal).not.toHaveBeenCalled();
    tree.unmount();

    mockMessage.available = false;
    mockChannels.row = { contact_email: "hello@harmattanclub.ng", contact_phone: "+234 803 555 0100" };
    tree = await mount(stops({ dueSoon: true }));
    await pressId(tree, "booked-stops-message-brand");
    expect(mockOpenExternal.mock.calls[0][0]).toMatch(/^mailto:hello@harmattanclub\.ng\?subject=About%20my%20booking%20for%20Island%20Day%20Out/);
    tree.unmount();

    mockChannels.row = { contact_email: null, contact_phone: "+234 803 555 0100" };
    tree = await mount(stops({ dueSoon: true }));
    await pressId(tree, "booked-stops-message-brand");
    expect(mockOpenExternal.mock.calls[1][0]).toBe("tel:+2348035550100");
    tree.unmount();

    mockChannels.row = { contact_email: null, contact_phone: null };
    tree = await mount(stops({ dueSoon: true }));
    await pressId(tree, "booked-stops-message-brand");
    expect(mockOpenExternal.mock.calls[2][0]).toMatch(/^mailto:support@usemingla\.com\?subject=/);
    tree.unmount();
  });

  test("WIRED: the confirm screen renders the card from the payload", () => {
    const confirm = fs.readFileSync(
      path.resolve(__dirname, "../../../../app/checkout-experience/[experienceEventId]/confirm.tsx"),
      "utf8",
    );
    expect(confirm).toContain("<ExperienceBookedStopsCard");
    expect(confirm).toContain("experienceStops: order.experienceStops,");
    expect(confirm).not.toMatch(/useAuth\(/);
  });
});
