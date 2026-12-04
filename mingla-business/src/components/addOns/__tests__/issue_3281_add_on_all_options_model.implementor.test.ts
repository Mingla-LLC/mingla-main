// MINGLA-INVARIANT: I-ADDON-ALL-OPTIONS-MODEL | issue #3281 | The Add-ons model sends appliesToAll with every ticket listed when "All" is on, keeps the current links when "All" is turned off, turns "All" off when one ticket leaves, and a per-ticket switch saves the whole list through the editor's one save.
/**
 * issue #3281 all-options + C — the pure model behind the "All tickets" pill
 * and the per-ticket add-on switches.
 *
 * Fails on revert: drop appliesToAll from the save item, keep "all" on when one
 * ticket is switched off, or send only the flipped add-on -> red.
 */

import { describe, expect, test } from "@jest/globals";

import {
  addOnComesWith,
  addOnTargetsLabel,
  buildTargetSwitchSaveList,
  canApplyToAll,
  emptyAddOnForm,
  formFromAddOn,
  parseOfferingAddOns,
  saveItemFromForm,
  targetSwitchProblem,
  toggleAllTargets,
  toggleOneTarget,
  validateAddOnForm,
} from "../addOnsEditorModel";

const EVENT = "32813300-0000-4000-8300-000000000004";
const FREE = "32813300-0000-4000-8300-000000000011";
const PAID = "32813300-0000-4000-8300-000000000012";
const VIP = "32813300-0000-4000-8300-000000000013";
const K = (id: string): string => `tt:${id}`;

const raw = (over: Record<string, unknown> = {}, addOns: unknown[] = []): unknown => ({
  eventId: EVENT,
  eventType: "event",
  revision: 7,
  multiLinkEnabled: true,
  freeParentEnabled: true,
  currency: "USD",
  dates: [],
  targets: [
    { kind: "ticket_type", ticketTypeId: FREE, name: "Free", isFree: true, priceCents: 0, validOccurrenceKeys: null },
    { kind: "ticket_type", ticketTypeId: PAID, name: "Paid", isFree: false, priceCents: 1000, validOccurrenceKeys: null },
    { kind: "ticket_type", ticketTypeId: VIP, name: "VIP", isFree: false, priceCents: 5000, validOccurrenceKeys: null },
  ],
  addOns,
  ...over,
});
const addOn = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "a1", name: "Dinner", description: null, priceCents: 2500, isUnlimited: true, quantityTotal: null,
  maxPerTicket: 1, validOccurrenceKeys: null, photoPath: null, photoThumbPath: null, showOnPublicPage: true,
  sortOrder: 0, soldCount: 0, soldOccurrenceKeys: [],
  targets: [{ kind: "ticket_type", ticketTypeId: PAID }],
  ...over,
});

describe("#3281 the All pill", () => {
  test("parse reads appliesToAll; absent reads off", () => {
    const p = parseOfferingAddOns(raw({}, [addOn({ appliesToAll: true }), addOn({ id: "a2" })]));
    expect(p.addOns.map((a) => a.appliesToAll)).toEqual([true, false]);
  });

  test("on links every ticket and sends appliesToAll; off keeps the current links", () => {
    const p = parseOfferingAddOns(raw());
    const context = { payload: p, currency: "USD", kind: "event" as const };
    let form = { ...emptyAddOnForm([K(PAID)]), name: "Dinner", priceText: "25" };
    form = { ...form, ...toggleAllTargets(form, p) };
    expect(form.appliesToAll).toBe(true);
    expect(form.targetKeys).toEqual([K(FREE), K(PAID), K(VIP)]);
    expect(validateAddOnForm(form, context)).toBeNull();
    const item = saveItemFromForm(form, context, 0);
    expect(item.appliesToAll).toBe(true);
    expect(item.targets.map((t) => (t.kind === "ticket_type" ? t.ticketTypeId : t.kind))).toEqual([FREE, PAID, VIP]);
    form = { ...form, ...toggleAllTargets(form, p) };
    expect(form.appliesToAll).toBe(false);
    expect(form.targetKeys).toEqual([K(FREE), K(PAID), K(VIP)]);
    expect(saveItemFromForm(form, context, 0).appliesToAll).toBe(false);
  });

  test("tapping one ticket while All is on turns All off and keeps the others", () => {
    const p = parseOfferingAddOns(raw({}, [addOn({ appliesToAll: true, targets: [] })]));
    const form = formFromAddOn(p.addOns[0], "USD");
    expect(form.appliesToAll).toBe(true);
    const next = toggleOneTarget(form, p, K(FREE));
    expect(next).toEqual({ appliesToAll: false, targetKeys: [K(PAID), K(VIP)], dateKeys: null });
  });

  test("not offered on an RSVP, nor while multi-link is off", () => {
    expect(canApplyToAll("rsvp", { multiLinkEnabled: true, eventType: "rsvp" })).toBe(false);
    expect(canApplyToAll("event", { multiLinkEnabled: false, eventType: "event" })).toBe(false);
    expect(canApplyToAll("trip", { multiLinkEnabled: true, eventType: "trip" })).toBe(true);
  });

  test("the list chip names All, with the offering's noun", () => {
    const p = parseOfferingAddOns(raw({}, [addOn({ appliesToAll: true })]));
    expect(addOnTargetsLabel(p.addOns[0], p, "trip")).toBe("All packages");
    expect(addOnTargetsLabel(p.addOns[0], p, "experience")).toBe("All options");
  });
});

describe("#3281 C the per-ticket switches", () => {
  test("on adds this ticket to the add-on and sends the whole list with the revision's items", () => {
    const tote = addOn({ id: "a2", name: "Tote", priceCents: 0, targets: [{ kind: "ticket_type", ticketTypeId: FREE }] });
    const p = parseOfferingAddOns(raw({}, [addOn(), tote]));
    const list = buildTargetSwitchSaveList(p, "a1", K(VIP), true);
    expect(list).not.toBeNull();
    expect(list?.map((i) => i.id)).toEqual(["a1", "a2"]);
    expect(list?.[0].targets).toEqual([
      { kind: "ticket_type", ticketTypeId: PAID },
      { kind: "ticket_type", ticketTypeId: VIP },
    ]);
    expect(list?.[1].targets).toEqual([{ kind: "ticket_type", ticketTypeId: FREE }]);
  });

  test("off on an All add-on turns All off and keeps every other ticket", () => {
    const p = parseOfferingAddOns(raw({}, [addOn({ appliesToAll: true, targets: [] })]));
    expect(addOnComesWith(p.addOns[0], K(FREE))).toBe(true);
    const list = buildTargetSwitchSaveList(p, "a1", K(FREE), false);
    expect(list?.[0].appliesToAll).toBe(false);
    expect(list?.[0].targets).toEqual([
      { kind: "ticket_type", ticketTypeId: PAID },
      { kind: "ticket_type", ticketTypeId: VIP },
    ]);
  });

  test("off on a linked add-on removes only this ticket", () => {
    const p = parseOfferingAddOns(raw({}, [addOn({ targets: [
      { kind: "ticket_type", ticketTypeId: PAID }, { kind: "ticket_type", ticketTypeId: VIP }] })]));
    expect(buildTargetSwitchSaveList(p, "a1", K(PAID), false)?.[0].targets).toEqual([
      { kind: "ticket_type", ticketTypeId: VIP },
    ]);
  });

  test("the same refusals as the editor: paid on free with free parents off, one ticket with multi-link off", () => {
    const strict = parseOfferingAddOns(raw({ freeParentEnabled: false, multiLinkEnabled: false }, [addOn()]));
    expect(targetSwitchProblem(strict, strict.addOns[0], K(FREE), "event")).toBe(
      "Paid add-ons need a paid ticket for now.",
    );
    expect(targetSwitchProblem(strict, strict.addOns[0], K(VIP), "trip")).toBe(
      "Each add-on can come with one package for now.",
    );
    const open = parseOfferingAddOns(raw({}, [addOn()]));
    expect(targetSwitchProblem(open, open.addOns[0], K(VIP), "event")).toBeNull();
    expect(targetSwitchProblem(open, open.addOns[0], "tt:unknown", "experience")).toBe(
      "Save this option to add add-ons.",
    );
  });
});
