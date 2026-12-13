/**
 * issue #3281 (bundle 2) — the ticket bar's "From" price and state come only
 * from tiers a buyer can pick now (`ticketIsSellable`). A tier whose sales have
 * not opened, or are paused, never sets the price, and when nothing can be
 * picked the bar says why instead of offering a Buy that leads nowhere.
 * Shared by buyer web, Explorer and Host preview (packages/offering-rendering).
 */
import { resolveOfferingCta } from "../../../../../packages/offering-rendering/offeringCta";
import { waitlistTicketFor } from "../../../../../packages/offering-rendering/waitlistTicket";
import type { PublicTicketProps } from "../../../../../packages/offering-rendering/types";

const ticket = (over: Partial<PublicTicketProps> = {}): PublicTicketProps => ({
  id: over.id ?? "t",
  name: over.name ?? "Tier",
  description: null,
  priceGbp: over.priceGbp ?? 25,
  priceAllInGbp: over.priceAllInGbp ?? 25,
  currency: over.currency ?? "NGN",
  isFree: over.isFree ?? false,
  isUnlimited: over.isUnlimited ?? true,
  capacity: over.capacity ?? null,
  visibility: over.visibility ?? "visible",
  passwordProtected: false,
  password: null,
  saleStartAt: over.saleStartAt ?? null,
  saleEndAt: over.saleEndAt ?? null,
  approvalRequired: false,
  waitlistEnabled: over.waitlistEnabled ?? false,
  availableAt: over.availableAt ?? "online",
  displayOrder: over.displayOrder ?? 0,
});

const FUTURE = new Date(Date.now() + 7 * 86_400_000).toISOString();
const PAST = new Date(Date.now() - 86_400_000).toISOString();
const bar = (tickets: PublicTicketProps[]) =>
  resolveOfferingCta({ variant: "published", bookable: true, tickets, currency: "NGN" });
const priceOf = (tickets: PublicTicketProps[]): string | null => {
  const cta = bar(tickets);
  return cta.kind === "buy" ? cta.price : null;
};

describe("#3281 the From price counts only tiers on sale now", () => {
  const onSale = ticket({ id: "door", priceGbp: 10000, priceAllInGbp: 10000 });

  test("a cheaper tier whose sales have not opened never sets From", () => {
    const early = ticket({ id: "early", priceGbp: 5000, priceAllInGbp: 5000, saleStartAt: FUTURE });
    expect(priceOf([onSale, early])).toBe(priceOf([onSale]));
    expect(priceOf([onSale, early])).not.toMatch(/5,000/);
  });

  test("a cheaper paused tier never sets From", () => {
    const paused = ticket({ id: "p", priceGbp: 5000, priceAllInGbp: 5000, visibility: "disabled" });
    expect(priceOf([onSale, paused])).toBe(priceOf([onSale]));
  });

  test("a paused free tier beside a paid one does not make From Free", () => {
    const freePaused = ticket({ id: "f", isFree: true, priceGbp: 0, priceAllInGbp: 0, visibility: "disabled" });
    const cta = bar([onSale, freePaused]);
    expect(cta.kind).toBe("buy");
    expect(cta.kind === "buy" ? cta.price : "").not.toContain("Free");
  });

  test("a free tier that has not opened yet does not make the bar free", () => {
    const freeSoon = ticket({ id: "f", isFree: true, priceGbp: 0, priceAllInGbp: 0, saleStartAt: FUTURE });
    expect(bar([onSale, freeSoon]).kind).toBe("buy");
  });

  test("the price basis names a tier on sale, not the cheaper pre-sale one", () => {
    const early = ticket({ id: "early", priceGbp: 5000, priceAllInGbp: 5000, saleStartAt: FUTURE });
    const cheap = ticket({ id: "cheap", priceGbp: 8000, priceAllInGbp: 8000 });
    const cta = bar([onSale, cheap, early]);
    expect(cta.kind === "buy" ? cta.priceBasis?.allInMajor : null).toBe(8000);
  });

  test("an on-sale free tier beside paid ones still reads From Free", () => {
    const free = ticket({ id: "f", isFree: true, priceGbp: 0, priceAllInGbp: 0 });
    expect(priceOf([onSale, free])).toBe("From Free");
  });
});

describe("#3281 when nothing can be picked now, the bar says why and is not tappable", () => {
  const soldOut = ticket({ id: "s", isUnlimited: false, capacity: 0 });
  const early = ticket({ id: "e", saleStartAt: FUTURE });
  const paused = ticket({ id: "p", visibility: "disabled" });
  const ended = ticket({ id: "x", saleEndAt: PAST });
  const door = ticket({ id: "d", availableAt: "door" });
  const unavailable = (title: string) => ({ kind: "unavailable", title, subline: null, tappable: false });

  test("a sold-out tier with a waitlist wins over pre-sale and paused tiers", () => {
    const withWaitlist = ticket({ id: "w", isUnlimited: false, capacity: 0, waitlistEnabled: true });
    expect(bar([withWaitlist, early, paused])).toEqual({ kind: "waitlist", label: "Join waitlist", tappable: true });
  });

  test("pre-sale beside sold out reads On sale soon", () => {
    expect(bar([soldOut, early])).toEqual(unavailable("On sale soon"));
  });

  test("only paused tiers read Sales paused", () => {
    expect(bar([paused, ticket({ id: "p2", visibility: "disabled" })])).toEqual(unavailable("Sales paused"));
  });

  test("paused beside sold out reads Sales paused", () => {
    expect(bar([soldOut, paused])).toEqual(unavailable("Sales paused"));
  });

  test("paused beside a pre-sale tier reads On sale soon", () => {
    expect(bar([paused, early])).toEqual(unavailable("On sale soon"));
  });

  test("a door-only tier beside a pre-sale tier reads Pay at the door", () => {
    expect(bar([door, early])).toEqual(unavailable("Pay at the door"));
  });

  test("sold out beside ended reads Sold out", () => {
    expect(bar([soldOut, ended])).toEqual(unavailable("Sold out"));
  });

  test("paused beside ended reads Sales paused, and ended alone keeps its own branch", () => {
    expect(bar([ended, paused])).toEqual(unavailable("Sales paused"));
    expect(bar([ended])).toEqual(unavailable("Sales ended"));
  });

  test("one tier on sale beside every other state still sells", () => {
    const cta = bar([soldOut, early, paused, ended, door, ticket({ id: "ok" })]);
    expect(cta.kind).toBe("buy");
    expect(cta.tappable).toBe(true);
  });
});

describe("#3281 the waitlist bar opens a sold-out tier", () => {
  test("a pre-sale tier with a waitlist listed first is skipped for the sold-out one", () => {
    const early = ticket({ id: "early", saleStartAt: FUTURE, waitlistEnabled: true });
    const full = ticket({ id: "full", isUnlimited: false, capacity: 0, waitlistEnabled: true });
    expect(bar([early, full]).kind).toBe("waitlist");
    expect(waitlistTicketFor([early, full])?.id).toBe("full");
    expect(waitlistTicketFor([early])).toBeUndefined();
  });
});
