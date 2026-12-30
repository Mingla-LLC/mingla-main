/* eslint-disable import/first */
// MINGLA-INVARIANT: I-4508-NO-MAPS-WHILE-HOST-DECIDES | issue #4508 | on an RSVP whose address is hidden, a reply still waiting for the host shows the "once the host approves you" line and no way to open maps or copy the address; an approved or maybe reply, and an event that shows its address to everyone, keep them.
/**
 * #4508: the location card of the real shared RSVP body.
 *
 * FAILS-ON-REVERT: drop `!awaitingHost` from addressRevealed.
 */

import React from "react";
import { View } from "react-native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("react-native", () => {
  const base = jest.requireActual("../../../../__manual_mocks__/react-native.js");
  const curve = (t: number): number => t;
  return {
    ...base,
    Easing: { inOut: () => curve, out: () => curve, in: () => curve, ease: curve, linear: curve },
    AccessibilityInfo: { announceForAccessibility: () => undefined },
  };
});
jest.mock(
  "react-native-svg",
  () => ({
    __esModule: true,
    default: ({ children }: { children?: React.ReactNode }) => children ?? null,
    Circle: () => null,
    Path: () => null,
    Rect: () => null,
    G: () => null,
  }),
  { virtual: true },
);

type TestNode = {
  type: unknown;
  props: Record<string, unknown>;
  children: (TestNode | string)[];
  findAll: (predicate: (node: TestNode) => boolean) => TestNode[];
};
type Renderer = {
  root: TestNode;
  update: (node: React.ReactElement) => void;
  unmount: () => void;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (
    node: React.ReactElement,
    options?: { createNodeMock?: (element: { type: unknown; props: Record<string, unknown> }) => unknown },
  ) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

import {
  RsvpOfferingBody,
  useRsvpOfferingState,
  type RsvpOfferingBodyProps,
} from "@mingla/offering-rendering/RsvpOfferingBody";
import type { RsvpGuestSnapshot } from "@mingla/offering-rendering/rsvpGuestSnapshot";
import { createThemePalette } from "@mingla/offering-rendering/themePalette";
import { resolveTheme } from "@mingla/offering-rendering/themeResolver";

const theme = resolveTheme(null, null);
const palette = createThemePalette(theme);
const textOf = (node: TestNode | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

const event = {
  id: "event-4508-wait",
  name: "Harmattan Night",
  dateLine: "Fri 1 Jan · 7 PM",
  description: "",
  format: "in_person",
  venueName: "Harmattan Hall",
  address: null,
  hideAddressUntilTicket: true,
  currency: "USD",
  tickets: [],
} as unknown as RsvpOfferingBodyProps["event"];

const reply = (
  guestStatus: RsvpGuestSnapshot["guestStatus"],
  guestApproval: RsvpGuestSnapshot["guestApproval"],
): RsvpGuestSnapshot => ({
  version: 1, eventId: "event-4508-wait", rsvpId: "rsvp-1", guestStatus, guestApproval, details: null, savedAtMs: 1,
} as unknown as RsvpGuestSnapshot);

const Page: React.FC<Partial<RsvpOfferingBodyProps>> = (overrides) => {
  const props = {
    event, brand: null, palette, theme, isLoggedIn: false,
    config: {
      capacity: null, goingCount: 0, allowPlusOnes: true, plusOnesMax: 5, waitlistEnabled: false,
      manualApproval: true, visibility: "public", discoverable: true,
    },
    onSubmit: jest.fn(), onOpenMaps: jest.fn(), onCopyAddress: jest.fn(),
    ...overrides,
  } as unknown as RsvpOfferingBodyProps;
  const state = useRsvpOfferingState(props);
  return <View><RsvpOfferingBody {...props} state={state} /></View>;
};

const page = async (overrides: Partial<RsvpOfferingBodyProps>): Promise<{ text: string; maps: boolean }> => {
  let tree!: Renderer;
  await act(async () => {
    tree = TestRenderer.create(<Page {...overrides} />, { createNodeMock: () => ({ focus: () => undefined }) });
  });
  const text = tree.root.findAll((n) => n.type === "Text").map(textOf).join(" | ");
  await act(async () => tree.unmount());
  return { text, maps: /Open maps|Copy address/.test(text) };
};

describe("#4508 the location card while the host decides", () => {
  it("before a reply: the unlock line, no maps", async () => {
    const { text, maps } = await page({});
    expect(text).toContain("Full address shared once you're going");
    expect(maps).toBe(false);
  });

  it.each(["going", "maybe"] as const)("%s and pending: says the host decides, no maps or copy", async (status) => {
    const { text, maps } = await page({ restoredRsvp: reply(status, "pending") });
    expect(text).toContain("Full address shared once the host approves you");
    expect(text).not.toContain("once you're going");
    expect(maps).toBe(false);
  });

  it("approved: maps and copy are back and the line is gone", async () => {
    const { text, maps } = await page({ restoredRsvp: reply("going", "approved") });
    expect(text).not.toContain("Full address shared");
    expect(maps).toBe(true);
  });

  it("an event that shows its address to everyone keeps maps while pending", async () => {
    const { text, maps } = await page({
      event: { ...event, hideAddressUntilTicket: false, address: "1 Public Road, Raleigh" },
      restoredRsvp: reply("going", "pending"),
    });
    expect(text).toContain("1 Public Road, Raleigh");
    expect(maps).toBe(true);
  });
});
