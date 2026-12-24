/**
 * #5022 — which words go with which numbers, a held reward's clock, and what
 * became of it. Pure; no React.
 * FAILS ON REVERT: count the hold on the phone's own clock, or read a refusal's
 * server words, and these go red.
 */
import examples from "../../../../packages/loyalty-contract/src/examples.json";
import {
  cardRowWords,
  clockText,
  daysToAskAbout,
  dealWords,
  holdEnding,
  holdLeftMs,
  keepLastWords,
  loyaltyDay,
  loyaltyTicketEventId,
  nthVisit,
  refusalKey,
  rewardsReadyWords,
} from "../loyaltyModel";

const copy = require("../../i18n/locales/en/loyalty.json") as Record<string, string>;
const card = (examples as any).answers.loyalty_card.card;
const row = (examples as any).answers.my_loyalty_cards.cards[1];
const at = (iso: string): number => Date.parse(iso);

describe("a held reward's time", () => {
  const until = "2026-12-24T20:10:00Z";
  const serverNow = "2026-12-24T20:00:00Z";

  it("counts from the server's now, not from this phone's clock", () => {
    // This phone is three hours fast. The guest still has all ten minutes.
    const answeredAt = at("2026-12-24T23:00:00Z");
    expect(holdLeftMs(until, serverNow, answeredAt, answeredAt)).toBe(600_000);
    expect(holdLeftMs(until, serverNow, answeredAt, answeredAt + 61_000)).toBe(539_000);
  });

  it("never goes below nothing, and a clock set back never adds time", () => {
    const answeredAt = at(serverNow);
    expect(holdLeftMs(until, serverNow, answeredAt, answeredAt + 3_600_000)).toBe(0);
    expect(holdLeftMs(until, serverNow, answeredAt, answeredAt - 3_600_000)).toBe(600_000);
  });

  it("reads as a clock", () => {
    expect(clockText(600_000)).toBe("10:00");
    expect(clockText(5_400)).toBe("0:06");
    expect(clockText(0)).toBe("0:00");
  });
});

describe("what became of a held reward", () => {
  const last = { rewardId: "r1", heldUntil: "2026-12-24T20:10:00Z" };
  const reward = (state: string) => ({ ...card.rewards[0], rewardId: "r1", state });
  const now = (time: string) => `2026-12-24T${time}:00Z`;

  it("is nothing while it is still held", () => {
    expect(holdEnding(last, { rewards: [reward("held")], now: now("20:05") })).toBeNull();
  });
  it("was given", () => {
    expect(holdEnding(last, { rewards: [reward("used")], now: now("20:05") })).toBe("given");
  });
  it("was refused when it came back before its time was up", () => {
    expect(holdEnding(last, { rewards: [reward("ready")], now: now("20:05") })).toBe("refused");
  });
  it("ran out when it came back after", () => {
    expect(holdEnding(last, { rewards: [reward("ready")], now: now("20:10") })).toBe("ran_out");
  });
  it("still says so for a points reward, which leaves the list", () => {
    expect(holdEnding(last, { rewards: [], now: now("20:11") })).toBe("ran_out");
  });
  it("is not news two days later", () => {
    expect(holdEnding(last, { rewards: [], now: "2026-12-26T21:00:00Z" })).toBeNull();
  });
});

describe("words from numbers", () => {
  it("says the deal from its own numbers", () => {
    expect(dealWords(card.programs[0].deal, "en")).toEqual({
      key: "onVisit",
      params: { reward: card.programs[0].deal.rewards[0].title, nth: "6th" },
    });
  });
  it("gives English its endings and other languages the bare number", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 112].map((n) => nthVisit(n, "en"))).toEqual([
      "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "112th",
    ]);
    expect(nthVisit(3, "pl")).toBe("3");
  });
  it("has a word for every state a card can be in, and says one as one", () => {
    for (const state of ["ready", "held", "closed", "host_left", "closing", "collecting"]) {
      for (const toGo of [null, 1, 3]) {
        const words = cardRowWords({ ...row, state, toGo, toGoUnit: toGo === null ? null : "visits" });
        expect(typeof copy[words.key]).toBe("string");
      }
    }
    expect(cardRowWords({ ...row, state: "collecting", toGo: 1, toGoUnit: "visits" }).key).toBe("visitsToGoOne");
    expect(rewardsReadyWords(0)).toBeNull();
    expect(rewardsReadyWords(1)?.key).toBe("rewardReadyOne");
  });
  it("keeps a day on the host's calendar and on one line", () => {
    expect(loyaltyDay("2026-12-31", "en-US", 2026)).toBe("Dec\u00a031");
    expect(loyaltyDay("2027-01-01", "en-US", 2026)).toBe("Jan\u00a01,\u00a02027");
  });
  it("leaves no lonely last word and no doubled full stop", () => {
    expect(keepLastWords("Do this in front of the staff now")).toBe("Do this in front of the staff\u00a0now");
    expect(keepLastWords("до 14 дек. 2027 г.. Любой визит")).not.toContain("..");
  });
});

describe("refusals", () => {
  it("has the reader's words for every code the server can send", () => {
    for (const code of Object.keys((examples as any).refusals)) {
      expect(typeof copy[refusalKey(code)]).toBe("string");
    }
  });
  it("falls back plainly on a code it doesn't know, or none at all", () => {
    expect(refusalKey("something_new")).toBe("refused_other");
    expect(refusalKey(null)).toBe("refused_other");
  });
});

describe("days to ask about", () => {
  const now = new Date(2026, 11, 24, 12);
  const base = { programs: [], visits: [], requests: [] };
  it("offers thirty days, newest first", () => {
    const days = daysToAskAbout(base, now);
    expect(days).toHaveLength(30);
    expect(days[0]).toBe("2026-12-24");
    expect(days[29]).toBe("2026-11-25");
  });
  it("leaves out stamped days and days already asked, but not a day that wasn't found", () => {
    const days = daysToAskAbout(
      {
        programs: [{ ...card.programs[0], stampDays: ["2026-12-20"] }],
        visits: [],
        requests: [
          { ...card.requests[0], visitOn: "2026-12-19", answer: null },
          { ...card.requests[0], visitOn: "2026-12-18", answer: "not_found" },
        ],
      },
      now,
    );
    expect(days).not.toContain("2026-12-20");
    expect(days).not.toContain("2026-12-19");
    expect(days).toContain("2026-12-18");
  });
});

describe("the ticket's event", () => {
  const order = { eventId: "e1", paymentStatus: "paid", cancelledAt: null };
  const later = "2099-01-01T00:00:00Z";
  it("is the paid order's, or the going RSVP's", () => {
    expect(loyaltyTicketEventId(order, null, later)).toBe("e1");
    expect(loyaltyTicketEventId(null, { eventId: "e2", status: "going" }, later)).toBe("e2");
  });
  it("is nothing once refunded, cancelled, not going or over", () => {
    expect(loyaltyTicketEventId({ ...order, paymentStatus: "refunded" }, null, later)).toBeNull();
    expect(loyaltyTicketEventId({ ...order, cancelledAt: later }, null, later)).toBeNull();
    expect(loyaltyTicketEventId(null, { eventId: "e2", status: "maybe" }, later)).toBeNull();
    expect(loyaltyTicketEventId(order, null, "2020-01-01T00:00:00Z")).toBeNull();
  });
});
