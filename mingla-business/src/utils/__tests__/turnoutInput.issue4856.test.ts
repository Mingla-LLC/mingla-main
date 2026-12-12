/**
 * #4856 Spec Amendment 2 — an open-ended RSVP, event or experience builds a
 * turnout input with `offering_type` and NO capacity (Ari models it; the host is
 * never asked). A limit below 2 still blocks as `missing_capacity`.
 */
import { buildDraftEvent, type DraftEvent } from "../../store/draftEventStore";
import {
  buildTurnoutInput,
  turnoutInputKey,
  TurnoutRunBudget,
  type TurnoutInputSource,
} from "../turnoutInput";

const day = (offset: number): string => {
  const value = new Date();
  value.setHours(12, 0, 0, 0);
  value.setDate(value.getDate() + offset);
  return value.toISOString().slice(0, 10);
};

const draft = (over: Partial<DraftEvent> = {}): DraftEvent => ({
  ...buildDraftEvent("brand-1", "draft-1", "2026-09-01T00:00:00.000Z"),
  name: "Lantern Room live",
  partyTypes: ["networking-event"],
  city: "Lagos",
  venueName: "Lantern Room",
  date: day(14),
  doorsOpen: "20:00",
  currency: "NGN",
  ...over,
});

const ticket = (over: Record<string, unknown>) =>
  ({ id: "t1", name: "GA", priceGbp: 5000, isFree: false, visibility: "public", capacity: 100, isUnlimited: false, ...over }) as never;

describe("#4856 open-ended turnout input", () => {
  it("RSVP with no guest limit → ok, offering_type rsvp, no capacity", () => {
    const built = buildTurnoutInput({ kind: "rsvp", draft: draft({ isRsvp: true, rsvpCapacity: null }), brandDefaultCurrency: "NGN" });
    expect(built).toMatchObject({ ok: true, input: { offering_type: "rsvp", ticket_price: 0 } });
    expect(built.ok && "capacity" in built.input).toBe(false);
  });

  it("event with an unlimited ticket → ok, offering_type event, no capacity", () => {
    const built = buildTurnoutInput({
      kind: "event",
      draft: draft({ tickets: [ticket({ isUnlimited: true, capacity: null })] }),
      brandDefaultCurrency: "NGN",
    });
    expect(built).toMatchObject({ ok: true, input: { offering_type: "event" } });
    expect(built.ok && "capacity" in built.input).toBe(false);
  });

  it("a finite event still sends its capacity and its type", () => {
    const built = buildTurnoutInput({ kind: "event", draft: draft({ tickets: [ticket({})] }), brandDefaultCurrency: "NGN" });
    expect(built).toMatchObject({ ok: true, input: { offering_type: "event", capacity: 100 } });
  });

  it("a guest limit below 2 still blocks as missing_capacity", () => {
    const source: TurnoutInputSource = { kind: "rsvp", draft: draft({ isRsvp: true, rsvpCapacity: 1 }), brandDefaultCurrency: "NGN" };
    expect(buildTurnoutInput(source)).toEqual({ ok: false, reason: "missing_capacity" });
  });

  it("open-ended and finite inputs never share a key", () => {
    const open = buildTurnoutInput({ kind: "rsvp", draft: draft({ isRsvp: true, rsvpCapacity: null }), brandDefaultCurrency: "NGN" });
    const finite = buildTurnoutInput({ kind: "rsvp", draft: draft({ isRsvp: true, rsvpCapacity: 40 }), brandDefaultCurrency: "NGN" });
    if (!open.ok || !finite.ok) throw new Error("fixture blocked");
    expect(turnoutInputKey(open.input)).not.toBe(turnoutInputKey(finite.input));
  });

  it("the run budget can be read without spending (offline never spends)", () => {
    const budget = new TurnoutRunBudget();
    expect(budget.canSpendAuto()).toBe(true);
    expect(budget.canSpendPreview("k")).toBe(true);
    expect(budget.canSpendAuto()).toBe(true);
    expect(budget.spendPreview("k")).toBe(true);
    expect(budget.canSpendPreview("k")).toBe(false);
  });
});

describe("#4856 read contract opt-in", () => {
  it("the app's turnout runs opt into the Ari read contract (older builds never send it)", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readFileSync } = require("fs") as { readFileSync: (p: string, e: string) => string };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { join } = require("path") as { join: (...p: string[]) => string };
    const service = readFileSync(join(__dirname, "../../services/growthToolsService.ts"), "utf8");
    expect(service).toContain('...(tool === "events" ? { read_contract: 2 } : {})');
  });
});
