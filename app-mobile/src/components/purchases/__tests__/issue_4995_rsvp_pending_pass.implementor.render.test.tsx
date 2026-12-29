// MINGLA-INVARIANT: I-4995-PENDING-NOT-GOING | issue #4995 | an RSVP the host has not approved reads "RSVP · Pending" on the Profile Purchases card, and its pass shows "RSVP · Waiting for approval", a Pending chip, "Your pass appears here once <brand> approves you" in place of the QR, no Valid chip, no QR and a disabled "Show at the door"; its Where row and calendar entry never show a withheld address.
// MINGLA-INVARIANT: I-4995-OWN-LINK-OPENS-PASS | issue #4995 | a signed-in account opening its own pass link opens the pass in Purchases and never sees "Is this your ticket?"; someone else's link keeps the sheet.
/**
 * #4995 — a guest waiting for RSVP approval is not shown as going, and an
 * owner's own pass link opens the pass.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON REVERT: restore the "RSVP · Going" pill for every RSVP, or the
 * route's landed sheet for a link the account owns -> red.
 */
import React from "react";
import fs from "fs";
import path from "path";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
const { act } = TestRenderer;

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

jest.mock("react-i18next", () => {
  const purchases = jest.requireActual("../../../i18n/locales/en/purchases.json");
  const lookup = (key: string): unknown =>
    key.split(".").reduce<unknown>(
      (node, part) =>
        node && typeof node === "object"
          ? (node as Record<string, unknown>)[part]
          : undefined,
      purchases,
    );
  const t = (key: string, options: Record<string, unknown> = {}): string => {
    const plural = typeof options.count === "number"
      ? lookup(`${key}_${options.count === 1 ? "one" : "other"}`)
      : undefined;
    const value = plural ?? lookup(key);
    if (typeof value !== "string") return key;
    return value.replace(/{{\s*(\w+)\s*}}/g, (match, name) =>
      name in options ? String(options[name]) : match
    );
  };
  return {
    initReactI18next: { type: "3rdParty", init: () => undefined },
    useTranslation: () => ({ t, i18n: { language: "en" } }),
  };
});
jest.mock("@mingla/offering-rendering", () => ({ EventCoverMedia: () => null }));
jest.mock("../../../services/postHogService", () => ({
  postHogService: { capture: jest.fn() },
}));
const mockPurchases: { current: Record<string, unknown> } = { current: {} };
jest.mock("../../../hooks/usePurchases", () => ({
  usePurchases: () => mockPurchases.current,
}));
jest.mock("../../profile/SettingsRow", () => () => null);

const { PendingRsvpPass, pendingRsvpWhereLine, isRsvpAwaitingApproval } = require("../PendingRsvpPass");
const { PurchasesCard } = require("../../profile/PurchasesCard");
const { ownedClaimPath, signedInClaimLinkOutcome } = require("../../../utils/claimLinkOwnership");
const purchasesCopy = require("../../../i18n/locales/en/purchases.json");

type Renderer = import("react-test-renderer").ReactTestRenderer;
type Node = import("react-test-renderer").ReactTestInstance;

const mounted: Renderer[] = [];
function render(element: React.ReactElement): Renderer {
  let renderer: Renderer | undefined;
  act(() => {
    renderer = TestRenderer.create(element);
  });
  mounted.push(renderer as Renderer);
  return renderer as Renderer;
}
afterEach(() => {
  while (mounted.length) {
    const r = mounted.pop() as Renderer;
    act(() => r.unmount());
  }
});

function text(renderer: Renderer): string {
  return renderer.root
    .findAll((node: Node) => typeof node.type === "string" && node.children.every((c) => typeof c === "string"))
    .map((node: Node) => node.children.join(""))
    .join(" ");
}

function rsvpItem(status: string) {
  return {
    key: "rsvp:r1",
    id: "r1",
    kind: "rsvp",
    title: "Rooftop Night",
    brandName: "Lantern Room",
    coverMediaUrl: null,
    coverMediaType: null,
    startsAt: "2099-01-10T20:00:00.000Z",
    endsAt: "2099-01-10T23:00:00.000Z",
    timezone: "UTC",
    venueLine: null,
    status,
    count: 1,
    amountCents: null,
    refundedAmountCents: 0,
    currency: null,
    source: null,
    shared: false,
    raw: {},
  };
}

function cardWith(status: string): Renderer {
  mockPurchases.current = {
    isLoading: false,
    isError: false,
    timeline: { upcoming: [{ key: "later", items: [rsvpItem(status)] }], past: [] },
  };
  return render(
    React.createElement(PurchasesCard, {
      userId: "user-1",
      setupDeferred: false,
      onOpen: jest.fn(),
      onFinishSetup: jest.fn(),
    }),
  );
}

describe("#4995 pending RSVP", () => {
  test("the Profile card says RSVP · Pending for a guest waiting for approval", () => {
    const copy = text(cardWith("pending"));
    expect(copy).toContain("RSVP · Pending");
    expect(copy).not.toContain("RSVP · Going");
  });

  test("an approved RSVP still says RSVP · Going", () => {
    const copy = text(cardWith("going"));
    expect(copy).toContain("RSVP · Going");
    expect(copy).not.toContain("RSVP · Pending");
  });

  test("the pending pass: title, chip, waiting line, no QR, no Valid, door disabled", () => {
    const renderer = render(
      React.createElement(PendingRsvpPass, { brandName: "Lantern Room", attendeeName: "Ada Obi" }),
    );
    const copy = text(renderer);
    expect(copy).toContain("RSVP · Waiting for approval");
    expect(copy).toContain("Pending");
    expect(copy).toContain("Your pass appears here once Lantern Room approves you");
    expect(copy).toContain("Show at the door");
    expect(copy).not.toContain(purchasesCopy.ticket.status.valid);
    expect(renderer.root.findAll((node: Node) => node.type === "QRCode")).toHaveLength(0);
    const door = renderer.root.find((node: Node) => node.props.testID === "issue-4995-pending-door");
    expect(door.props.accessibilityState).toEqual({ disabled: true });
    expect(door.props.onPress).toBeUndefined();
  });

  test("the Where row keeps a withheld address back and names the venue", () => {
    const t = (key: string, options: Record<string, unknown> = {}) =>
      key === "ticket.addressAfterApproval"
        ? `${options.venue} · address shared once you're approved`
        : key === "ticket.addressAfterApprovalNoVenue"
        ? "Address shared once you're approved"
        : key;
    expect(pendingRsvpWhereLine(null, "The Loft", t)).toBe("The Loft · address shared once you're approved");
    expect(pendingRsvpWhereLine("", null, t)).toBe("Address shared once you're approved");
    // The host shows the address to everyone: it is not withheld.
    expect(pendingRsvpWhereLine("1 Public Road", "The Loft", t)).toBe("1 Public Road");
    expect(purchasesCopy.ticket.addressAfterApproval).toBe("{{venue}} · address shared once you're approved");
    expect(purchasesCopy.ticket.waitingForHost).toBe("Waiting for the host");
  });

  test("only an approved RSVP counts as going", () => {
    expect(isRsvpAwaitingApproval({ approvalStatus: "pending" })).toBe(true);
    expect(isRsvpAwaitingApproval({ approvalStatus: "denied" })).toBe(true);
    expect(isRsvpAwaitingApproval({ approvalStatus: "approved" })).toBe(false);
    expect(isRsvpAwaitingApproval(null)).toBe(false);
    // #4764: once the event is cancelled nobody is waiting for the host.
    expect(isRsvpAwaitingApproval({ approvalStatus: "pending", status: "cancelled" })).toBe(false);
  });

  // #4764 — FAILS ON REVERT: the page offered a calendar entry, a PDF and
  // "Change or cancel this RSVP" for an event that is off.
  test("a cancelled event's RSVP shows Cancelled where the pass goes, and no pass actions", () => {
    const route = fs.readFileSync(
      path.resolve(__dirname, "../../../../app/purchases/[kind]/[id].tsx"),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(route).toContain('const rsvpCancelled = rsvp?.status === "cancelled";');
    expect(route).toMatch(/\{rsvpCancelled \? \( <View [^>]*testID="issue-4764-cancelled-rsvp"> <View style=\{styles\.unavailableQr\}>/);
    expect(route).toMatch(/\{rsvpCancelled \? null : \( <QuietAction icon="calendar-outline"/);
    expect(route).toContain("{order || (rsvp && !rsvpCancelled) ? (");
    expect(route).toContain("{rsvp && !rsvpCancelled ? (");
    expect(purchasesCopy.ticket.status.void).toBe("Cancelled");
  });

  test("the purchase detail wires the pending pass, the Where row and an address-free calendar entry", () => {
    const route = fs.readFileSync(
      path.resolve(__dirname, "../../../../app/purchases/[kind]/[id].tsx"),
      "utf8",
    );
    expect(route).toContain("const rsvpPending = isRsvpAwaitingApproval(rsvp);");
    expect(route).toMatch(/\{rsvpPending \? \(\s*<PendingRsvpPass/);
    expect(route).toContain("pendingRsvp ? t(\"ticket.waitingForHost\")");
    expect(route).toContain("pendingRsvpWhereLine(item.venueLine, pendingRsvp.venueName, t)");
    expect(route).toContain("location: rsvpPending ? undefined : (item.venueLine ?? undefined),");
    expect(route).toContain("if (!rsvp || !rsvp.qrCode || isRsvpAwaitingApproval(rsvp)) {");
  });
});

describe("#4995 own pass link", () => {
  const base = { code: "AB12CD34EF" };

  test("an owned RSVP link opens the pass (or its pending screen), never the sheet", () => {
    expect(signedInClaimLinkOutcome({ ...base, ownedByCaller: true, ownedKind: "rsvp", ownedId: "r-1" }, 0))
      .toEqual({ action: "open", path: "/purchases/rsvp/r-1" });
  });

  test("an owned ticket link opens the ticket", () => {
    expect(signedInClaimLinkOutcome({ ...base, ownedByCaller: true, ownedKind: "order", ownedId: "t-1" }, null))
      .toEqual({ action: "open", path: "/purchases/order/t-1" });
  });

  test("someone else's link keeps Is this your ticket?, unless the sweep found it", () => {
    expect(signedInClaimLinkOutcome({ ...base, ownedByCaller: false }, 0)).toEqual({ action: "landed" });
    expect(signedInClaimLinkOutcome({ ...base }, null)).toEqual({ action: "landed" });
    expect(signedInClaimLinkOutcome({ ...base, ownedByCaller: false }, 2)).toEqual({ action: "none" });
    expect(signedInClaimLinkOutcome(null, 0)).toEqual({ action: "none" });
  });

  test("an owned link with no single purchase opens Purchases", () => {
    expect(ownedClaimPath({ ownedByCaller: true, ownedKind: null, ownedId: null })).toBe("/purchases");
    expect(ownedClaimPath({ ownedByCaller: false, ownedKind: "rsvp", ownedId: "r-1" })).toBeNull();
  });

  test("the start screen routes an owned link and shows the landed sheet only for the landed outcome", () => {
    const index = fs.readFileSync(path.resolve(__dirname, "../../../../app/index.tsx"), "utf8");
    const start = index.indexOf("const outcome = signedInClaimLinkOutcome(");
    expect(start).toBeGreaterThan(0);
    const block = index.slice(start, start + 900);
    expect(block).toMatch(/outcome\.action === "open"\) \{\s*router\.push\(outcome\.path as never\);/);
    expect(block).toMatch(/else if \(outcome\.action === "landed" && resolution\.status === "claim"\) \{\s*setLinkLandedClaim\(resolution\.claim\);/);
    // The only landed-sheet write on the signed-in claim path is behind the outcome.
    const signedIn = index.slice(index.indexOf("const signedInUserId = userIdRef.current;"), start + 900);
    expect(signedIn.match(/setLinkLandedClaim\(resolution\.claim\)/g)).toHaveLength(1);
  });
});
