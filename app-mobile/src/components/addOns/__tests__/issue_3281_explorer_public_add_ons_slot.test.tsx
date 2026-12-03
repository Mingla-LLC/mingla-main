// MINGLA-INVARIANT: I-ADDON-EXPLORER-SLOT-OPT-IN | issue #3281 | Explorer detail screens list add-ons only while FEATURE_FLAG_ADD_ONS is on, with stored public object thumbnails, never an image transformation URL.
/**
 * issue #3281 S2 — Explorer's `addOns` slot for the shared offering bodies.
 * FAILS-ON-REVERT: drop the FEATURE_FLAG_ADD_ONS check (the off case reds) or
 * build the thumbnail from a transformation endpoint (the URL case reds).
 */
import React from "react";

// The shared block is pinned by its own suites; here only the slot's wiring.
jest.mock("@mingla/offering-rendering/OfferingAddOnsBlock", () => ({
  OfferingAddOnsBlock: (): null => null,
}));
const mockPicker = (): null => null;
jest.mock("@mingla/offering-rendering/OfferingAddOnsPicker", () => ({
  OfferingAddOnsPicker: mockPicker,
}));
const mockFlag = { on: false };
jest.mock("../../../config/featureFlags", () => ({
  get FEATURE_FLAG_ADD_ONS() {
    return mockFlag.on;
  },
}));

type Slot = ((id: string, addOns: unknown, currency: string | null, palette: unknown) => React.ReactNode) | null;
const load = (): { publicAddOnsSlot: () => Slot; addOnPhotoUrl: (p: string) => string } => {
  let mod!: { publicAddOnsSlot: () => Slot; addOnPhotoUrl: (p: string) => string };
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require("../publicAddOnsSlot");
  });
  return mod;
};

describe("#3281 Explorer public add-ons slot", () => {
  test("off: no slot", () => {
    mockFlag.on = false;
    expect(load().publicAddOnsSlot()).toBeNull();
  });
  test("on: a slot that renders the shared block for that card", () => {
    mockFlag.on = true;
    const slot = load().publicAddOnsSlot();
    expect(typeof slot).toBe("function");
    const el = slot?.("t-1", [{ id: "a" }], "USD", {}) as React.ReactElement<Record<string, unknown>>;
    expect(el.props).toMatchObject({ enabled: true, id: "t-1", currency: "USD" });
  });
  test("thumbnails are the stored public objects, never a transformation URL", () => {
    const url = load().addOnPhotoUrl("add-ons/e1/x1_thumb.jpg");
    expect(url).toMatch(/\/storage\/v1\/object\/public\/event_covers\/add-ons\/e1\/x1_thumb\.jpg$/);
    expect(url).not.toContain("render/image");
  });
  test("#3281 pick slot: off -> none; a chosen ticket gets the picker with its count; RSVP and read-only cards keep the list", () => {
    mockFlag.on = false;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const offMod = (() => { let m!: { publicAddOnsPickSlot: (a: unknown) => unknown }; jest.isolateModules(() => { m = require("../publicAddOnsSlot"); }); return m; })();
    expect(offMod.publicAddOnsPickSlot({ picks: {}, onPick: () => undefined })).toBeNull();

    mockFlag.on = true;
    let m!: {
      publicAddOnsPickSlot: (a: unknown) => (id: string, addOns: unknown, currency: string | null, palette: unknown, ctx?: unknown) => React.ReactElement<Record<string, unknown>>;
    };
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      m = require("../publicAddOnsSlot");
    });
    const onPick = jest.fn();
    const slot = m.publicAddOnsPickSlot({ picks: { "t-1": [{ addOnId: "a", quantity: 1 }] }, onPick });
    const chosen = slot("t-1", [{ id: "a" }], "NGN", {}, { ticketName: "Adult", quantity: 2 });
    expect(chosen.props).toMatchObject({ id: "t-1", ticketName: "Adult", quantity: 2, selected: [{ addOnId: "a", quantity: 1 }] });
    (chosen.props.onSelectedChange as (n: unknown) => void)(undefined);
    expect(onPick).toHaveBeenCalledWith("t-1", undefined);
    expect(slot("rsvp", [], "NGN", {}, { ticketName: "RSVP", quantity: 1 }).props).toMatchObject({ enabled: true, id: "rsvp" });
    expect(slot("t-2", [], "NGN", {}, { ticketName: "Package" }).props).toMatchObject({ enabled: true, id: "t-2" });
  });
  test("#3281 gap 2: an experience page draws 'How many' per option and picks add-ons under it", () => {
    mockFlag.on = true;
    let m!: {
      publicAddOnsPickSlot: (a: unknown) => (id: string, addOns: unknown, currency: string | null, palette: unknown, ctx?: unknown) => React.ReactElement<Record<string, unknown>>;
    };
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      m = require("../publicAddOnsSlot");
    });
    const onQuantityChange = jest.fn();
    const slot = m.publicAddOnsPickSlot({
      picks: {},
      onPick: () => undefined,
      quantityOf: (id: string) => (id === "kids" ? 2 : 0),
      onQuantityChange,
      maxQuantityOf: () => 4,
    });
    // The experience body gives no count (no stepper of its own).
    const el = slot("kids", [], "NGN", {}, { ticketName: "Kids" });
    expect(el.props).toMatchObject({ id: "kids", quantity: 2, maxQuantity: 4 });
    (el.props.onQuantityChange as (n: number) => void)(3);
    expect(onQuantityChange).toHaveBeenCalledWith("kids", 3);
  });
});

