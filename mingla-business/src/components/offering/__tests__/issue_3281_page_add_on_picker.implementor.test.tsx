// MINGLA-INVARIANT: I-3281-PAGE-ADD-ON-PICKER | issue #3281 | On a public page a buyer picks add-ons under a chosen ticket, package or option with the checkout's own TicketExtrasPicker and caps; an unchosen one lists its add-ons with "Add a <ticket> to pick add-ons."; every experience option shows its add-ons on phone and desktop.
/**
 * issue #3281 — add-ons on the public page.
 *
 * Mounts the REAL OfferingAddOnsPicker (which reuses TicketExtrasPicker), the
 * REAL EventOfferingBody (the slot gets the ticket's name and chosen count)
 * and the REAL ExperienceOfferingBody on desktop (Fix 6).
 *
 * FAILS-ON-REVERT:
 *  - drop the context argument from the event body's slot call -> red;
 *  - gate the experience option list behind `!isDesktop` again -> red
 *    (a desktop buyer saw no add-on at all);
 *  - show the picker under a ticket with none chosen, or drop the cap -> red.
 */

import React from "react";
import { Text } from "react-native";
import { describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface TestInstance {
  type: unknown;
  props: Record<string, unknown>;
  children: Array<TestInstance | string>;
  findAll: (predicate: (node: TestInstance) => boolean) => TestInstance[];
}
interface Renderer {
  root: TestInstance;
  update: (node: React.ReactElement) => void;
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

jest.mock("../../../../../packages/offering-rendering/LucideIcons", () => {
  const icon = (): null => null;
  return new Proxy({}, { get: () => icon });
});
jest.mock(
  "react-native-svg",
  () => {
    const node = (): null => null;
    return { __esModule: true, default: node, Svg: node, Path: node, Circle: node, Rect: node, G: node, Line: node };
  },
  { virtual: true },
);
jest.mock("../../../../../packages/offering-rendering/EventCoverMedia", () => ({
  EventCoverMedia: (): null => null,
}));
jest.mock("../../../../../packages/offering-rendering/StopSpine", () => ({
  StopSpine: (): null => null,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

// eslint-disable-next-line import/first
import { EventOfferingBody } from "../../../../../packages/offering-rendering/EventOfferingBody";
// eslint-disable-next-line import/first
import { ExperienceOfferingBody } from "../../../../../packages/offering-rendering/ExperienceOfferingBody";
// eslint-disable-next-line import/first
import {
  OfferingAddOnsPicker,
  addOnPickHint,
} from "../../../../../packages/offering-rendering/OfferingAddOnsPicker";
// eslint-disable-next-line import/first
import type { OfferingAddOnsSlot } from "../../../../../packages/offering-rendering/OfferingAddOnsBlock";
// eslint-disable-next-line import/first
import type { CheckoutAddOnRequest } from "../../../../../packages/offering-rendering/ticketCheckoutContract";

const palette = {
  page: "#fffaf5",
  accent: "#ae591b",
  accentText: "#ffffff",
  primaryText: "#101418",
  secondaryText: "#3a3f47",
  tertiaryText: "#8a8f99",
  panel: "#ffffff",
  panelStrong: "#ffffff",
  panelBorder: "#e6e0da",
  card: "#fcfbfb",
  cutoutBorder: "#eeeeee",
  glass: "#ffffff",
  glassTint: "light",
  accentWash: "#fbeee3",
} as never;
const theme = { color: "#eb7825", foregroundColor: "#ffffff", font: "inter", fontFamilyValue: "Inter", animation: "none" } as never;

const DINNER = {
  id: "x1",
  name: "Dinner after",
  description: null,
  priceCents: 300000,
  priceAllInCents: 300000,
  maxPerTicket: 1,
  isUnlimited: true,
  validOccurrenceIds: null,
  remaining: null,
  showOnPublicPage: true,
  photoPath: null,
  photoThumbPath: null,
};
const HIDDEN = { ...DINNER, id: "x2", name: "Back room", showOnPublicPage: false };

const mount = async (element: React.ReactElement): Promise<Renderer> => {
  let tree!: Renderer;
  await act(async () => {
    tree = TestRenderer.create(element);
  });
  return tree;
};
const ids = (tree: Renderer): string[] =>
  tree.root
    .findAll((n) => typeof n.type === "string" && typeof n.props.testID === "string")
    .map((n) => n.props.testID as string);
const texts = (tree: Renderer): string[] =>
  tree.root
    .findAll((n) => n.type === "Text")
    .flatMap((n) => n.children.filter((c): c is string => typeof c === "string"));
const pressByLabel = async (tree: Renderer, label: string): Promise<void> => {
  const node = tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === "function",
  )[0];
  if (node === undefined) throw new Error(`no pressable "${label}"`);
  await act(async () => {
    (node.props.onPress as () => void)();
  });
};

describe("#3281 OfferingAddOnsPicker on the public page", () => {
  test("no tickets chosen: the list and the hint, no stepper", async () => {
    const tree = await mount(
      <OfferingAddOnsPicker
        id="tt-adult"
        ticketName="Adult"
        addOns={[DINNER]}
        quantity={0}
        selected={undefined}
        onSelectedChange={() => undefined}
        currency="NGN"
        palette={palette}
      />,
    );
    expect(ids(tree)).toContain("issue-3281-page-add-ons-tt-adult-hint");
    expect(texts(tree)).toContain(addOnPickHint("Adult"));
    expect(addOnPickHint("Adult")).toBe("Add an Adult to pick add-ons.");
    expect(addOnPickHint("Kids ticket")).toBe("Add a Kids ticket to pick add-ons.");
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === "Add one Dinner after to Adult")).toEqual([]);
  });

  test("tickets chosen: the checkout picker, capped at maxPerTicket × tickets; hidden add-ons stay off the page", async () => {
    let picks: readonly CheckoutAddOnRequest[] | undefined;
    const Harness = ({ quantity }: { quantity: number }): React.ReactElement => {
      const [selected, setSelected] = React.useState<readonly CheckoutAddOnRequest[] | undefined>(undefined);
      picks = selected;
      return (
        <OfferingAddOnsPicker
          id="tt-adult"
          ticketName="Adult"
          addOns={[DINNER, HIDDEN]}
          quantity={quantity}
          selected={selected}
          onSelectedChange={setSelected}
          currency="NGN"
          palette={palette}
        />
      );
    };
    const tree = await mount(<Harness quantity={2} />);
    expect(ids(tree)).toContain("issue-3281-extra-x1");
    expect(ids(tree)).not.toContain("issue-3281-extra-x2");
    await pressByLabel(tree, "Add one Dinner after to Adult");
    await pressByLabel(tree, "Add one Dinner after to Adult");
    expect(picks).toEqual([{ addOnId: "x1", quantity: 2 }]);
    const add = tree.root.findAll((n) => n.props.accessibilityLabel === "Add one Dinner after to Adult" && n.props.accessibilityState !== undefined)[0];
    expect((add.props.accessibilityState as { disabled: boolean }).disabled).toBe(true);

    // Fewer tickets: the picks come down to the new cap, as in the cart.
    await act(async () => {
      tree.update(<Harness quantity={1} />);
    });
    expect(picks).toEqual([{ addOnId: "x1", quantity: 1 }]);
    await act(async () => {
      tree.update(<Harness quantity={0} />);
    });
    expect(picks).toBeUndefined();
  });
});

const recordingSlot = (): { slot: OfferingAddOnsSlot; calls: unknown[][] } => {
  const calls: unknown[][] = [];
  const slot: OfferingAddOnsSlot = (id, addOns, currency, pal, context) => {
    calls.push([id, context]);
    return <Text testID={`slot-${id}`}>{`add-ons for ${id}`}</Text>;
  };
  return { slot, calls };
};

describe("#3281 the bodies tell the slot what it needs to offer a pick", () => {
  test("event: each ticket's name and chosen count", async () => {
    const ticket = (id: string, name: string) => ({
      id,
      name,
      description: null,
      priceGbp: 25,
      priceAllInGbp: 27.5,
      currency: "GBP",
      isFree: false,
      isUnlimited: true,
      capacity: null,
      visibility: "visible",
      passwordProtected: false,
      password: null,
      saleStartAt: null,
      saleEndAt: null,
      approvalRequired: false,
      waitlistEnabled: false,
      availableAt: "online",
      displayOrder: 0,
      buyerExtras: [DINNER],
    });
    const { slot, calls } = recordingSlot();
    await mount(
      <EventOfferingBody
        event={
          {
            id: "e-3281",
            name: "Rooftop",
            brandId: "b-1",
            brandSlug: "sunset",
            eventSlug: "rooftop",
            description: "Late sets.",
            dateLine: "Sat 3 Oct",
            dateSubline: "8pm",
            datesList: [],
            status: "published",
            endedAt: null,
            format: "in-person",
            venueName: "The Roof",
            address: "1 High Street",
            hideAddressUntilTicket: false,
            locationGeo: null,
            cityGeo: null,
            coverHue: 25,
            coverMediaUrl: null,
            coverMediaType: null,
            coverGallery: [],
            tickets: [ticket("t-a", "General"), ticket("t-b", "VIP")],
            currency: "GBP",
          } as never
        }
        brand={{ id: "b-1", slug: "sunset", displayName: "Sunset", theme: null } as never}
        variant={"published" as never}
        bookable
        palette={palette}
        theme={theme}
        ticketQuantities={{ "t-a": 3 }}
        onChangeTicketQuantity={() => undefined}
        onProceedToCart={() => undefined}
        refundPolicyState={{ status: "unknown" }}
        addOns={slot}
      />,
    );
    expect(calls).toEqual([
      ["t-a", { ticketName: "General", quantity: 3 }],
      ["t-b", { ticketName: "VIP", quantity: 0 }],
    ]);
  });

  test("Fix 6: experience on desktop shows every option's add-ons (it showed none)", async () => {
    const opt = (ticketTypeId: string, name: string, priceCents: number, buyerExtras?: unknown) => ({
      ticketTypeId,
      name,
      priceCents,
      priceAllInCents: priceCents,
      currency: "NGN",
      isFree: priceCents === 0,
      isUnlimited: true,
      ticketsRemaining: null,
      quantityTotal: null,
      ...(buyerExtras !== undefined ? { buyerExtras } : {}),
    });
    const adult = opt("tt-adult", "Adult", 500000, [DINNER]);
    const kids = opt("tt-kids", "Kids", 0);
    const render = (variant: "phone" | "desktop", options: unknown[]) => {
      const { slot, calls } = recordingSlot();
      return mount(
        <ExperienceOfferingBody
          data={
            {
              id: "x-3281",
              title: "Live check",
              description: null,
              currency: "NGN",
              timezone: "Africa/Lagos",
              coverMediaUrl: null,
              coverMediaType: null,
              cityCountry: null,
              datesLabel: null,
              seatsLabel: null,
              startTimeLabel: null,
              intents: [],
              stops: [],
              ticket: adult,
              options,
              occurrences: [],
              openDaily: false,
              bookable: true,
              refundPolicyState: { status: "unknown" },
            } as never
          }
          brand={{ id: "b-2", slug: "h", name: "H", bio: null, coverMediaUrl: null, coverMediaType: null, coverHue: null, verified: false } as never}
          palette={palette}
          theme={theme}
          callbacks={{ onReserve: () => undefined }}
          variant={variant}
          addOns={slot}
        />,
      ).then((tree) => ({ tree, calls }));
    };
    const desktop = await render("desktop", [adult, kids]);
    expect(desktop.calls).toEqual([
      ["tt-adult", { ticketName: "Adult" }],
      ["tt-kids", { ticketName: "Kids" }],
    ]);
    expect(ids(desktop.tree)).toContain("experience-body-options-card");
    expect(ids(desktop.tree)).toEqual(expect.arrayContaining(["slot-tt-adult", "slot-tt-kids"]));

    // One option: that option's own add-ons, on desktop and phone alike.
    const single = await render("desktop", [adult]);
    expect(single.calls).toEqual([["tt-adult", { ticketName: "Adult" }]]);
    const phone = await render("phone", [adult, kids]);
    expect(phone.calls.map((c) => c[0])).toEqual(["tt-adult", "tt-kids"]);
  });

  test("gap 1: with no time picker the option card shows on desktop and the picker draws 'How many'", async () => {
    const counts: number[] = [];
    const tree = await mount(
      <OfferingAddOnsPicker
        id="tt-kids"
        ticketName="Kids"
        addOns={undefined}
        quantity={0}
        selected={undefined}
        onSelectedChange={() => undefined}
        onQuantityChange={(n) => counts.push(n)}
        maxQuantity={1}
        currency="NGN"
        palette={palette}
      />,
    );
    expect(ids(tree)).toContain("issue-3281-page-add-ons-tt-kids-quantity");
    await pressByLabel(tree, "Add one Kids");
    expect(counts).toEqual([1]);

    const { slot, calls } = recordingSlot();
    const single = {
      ticketTypeId: "tt-solo",
      name: "Solo",
      priceCents: 0,
      priceAllInCents: 0,
      currency: "NGN",
      isFree: true,
      isUnlimited: true,
      ticketsRemaining: null,
      quantityTotal: null,
    };
    const desk = await mount(
      <ExperienceOfferingBody
        data={{ id: "x", title: "Walk", description: null, currency: "NGN", timezone: "Africa/Lagos", coverMediaUrl: null, coverMediaType: null, cityCountry: null, datesLabel: null, seatsLabel: null, startTimeLabel: null, intents: [], stops: [], ticket: single, options: [single], occurrences: [], openDaily: false, bookable: true, refundPolicyState: { status: "unknown" } } as never}
        brand={{ id: "b", slug: "h", name: "H", bio: null, coverMediaUrl: null, coverMediaType: null, coverHue: null, verified: false } as never}
        palette={palette}
        theme={theme}
        callbacks={{ onReserve: () => undefined }}
        variant="desktop"
        addOns={slot}
        pickOnPage
      />,
    );
    expect(ids(desk)).toContain("experience-body-options-card");
    expect(calls.map((c) => c[0])).toEqual(["tt-solo"]);
  });
});
