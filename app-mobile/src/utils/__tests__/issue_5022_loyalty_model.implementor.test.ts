/**
 * #5022 — which words go with which numbers, a held reward's clock, and what
 * became of it. Pure; no React.
 * FAILS ON REVERT: count the hold on the phone's own clock, or read a refusal's
 * server words, and these go red.
 */
import { readdirSync, readFileSync } from "fs";
import { join } from "path";

import examples from "../../../../packages/loyalty-contract/src/examples.json";
import {
  cardRowWords,
  clockText,
  countedKey,
  COUNTED_WORDS,
  daysToAskAbout,
  dealWords,
  earningEndWords,
  holdEnding,
  holdLeftMs,
  insideSentence,
  keepLastWords,
  lastSeenText,
  loyaltyDay,
  loyaltyTicketEventId,
  notNowWords,
  nthVisit,
  oneFullStop,
  progressWords,
  quietWords,
  refusalKey,
  rewardsReadyWords,
  widestWordEm,
} from "../loyaltyModel";

const copy = require("../../i18n/locales/en/loyalty.json") as Record<string, string>;
const card = (examples as any).answers.loyalty_card.card;
const row = (examples as any).answers.my_loyalty_cards.cards[1];
const at = (iso: string): number => Date.parse(iso);

// FAILS ON REVERT: use the many form for one ("1 points to go").
describe("one of something", () => {
  it("has its own words, and no other number takes them", () => {
    for (const key of COUNTED_WORDS) {
      expect(copy[`${key}One`]).toBeTruthy();
      expect(countedKey(key, { n: 1 }, "en")).toBe(`${key}One`);
      for (const n of [0, 2, 11, 21]) expect(countedKey(key, { n }, "en")).toBe(key);
    }
    expect(countedKey("pointsSpoken", { have: 1, need: 200 }, "en")).toBe("pointsSpokenOne");
    expect(countedKey("notCounted", { n: 1 }, "en")).toBe("notCounted");
    expect(copy.pointsToGoOne).toBe("{{n}} point to go");
  });
  it("French and Portuguese say none like one", () => {
    expect(countedKey("pointsCount", { n: 0 }, "fr")).toBe("pointsCountOne");
    expect(countedKey("pointsCount", { n: 0 }, "pt")).toBe("pointsCountOne");
    expect(countedKey("pointsTakenBack", { have: 0 }, "fr")).toBe("pointsTakenBackOne");
    expect(countedKey("pointsCount", { n: 0 }, "de")).toBe("pointsCount");
    expect(countedKey("visitsToGo", { n: 0 }, "fr")).toBe("visitsToGo");
  });
});

// FAILS ON REVERT: say stamps last until the quiet day when the program ends sooner.
describe("how long stamps and points last", () => {
  const program = (kind: string, more: object = {}): any => ({ kind, stage: "live", have: 3, lastEarnOn: null, lastUseOn: null, ...more });
  const closing = { stage: "closing", lastEarnOn: "2027-03-24", lastUseOn: "2027-06-22" };
  const says = (programs: any[], quietEndsOn: string | null = "2027-12-24") => quietWords({ quietEndsOn, programs })?.key ?? null;
  it("names only what lasts that long", () => {
    expect(says([program("visits"), program("points")])).toBe("quietEnd");
    expect(says([program("visits", closing), program("points")])).toBe("quietEndPoints");
    expect(says([program("visits"), program("points", closing)])).toBe("quietEndStamps");
    expect(says([program("visits", closing)])).toBeNull();
    expect(says([program("visits"), program("points", { have: 0 })])).toBe("quietEndStamps");
    expect(says([program("visits", { stage: "closed" })])).toBeNull();
    expect(says([program("visits")], null)).toBeNull();
  });
  it("still says it when staying away ends them before the program does", () => {
    expect(says([program("visits", closing)], "2027-02-01")).toBe("quietEndStamps");
    expect(says([program("points", closing)], "2027-03-24")).toBe("quietEndPoints");
    expect(says([program("visits", closing)], "2027-05-01")).toBeNull();
  });
  // FAILS ON REVERT: "Any visit before then keeps them going" to someone whose visits add nothing.
  it("says a visit keeps them going only where one would", () => {
    const no = { canEarn: false };
    const yes = { canEarn: true };
    expect(says([program("visits", no), program("points", no)])).toBe("lastsUntil");
    expect(says([program("visits", no)])).toBe("lastsUntilStamps");
    expect(says([program("points", no)])).toBe("lastsUntilPoints");
    // A visit that counts on one keeps the whole card, even one they have nothing on yet.
    expect(says([program("visits", no), program("points", yes)])).toBe("quietEnd");
    expect(says([program("visits", no), program("points", { ...yes, have: 0 })])).toBe("quietEndStamps");
    // Not once that one has closed.
    expect(says([program("visits", no), program("points", { stage: "closed" })])).toBe("lastsUntilStamps");
    // Nor when visits stop counting before the day comes: one after that would add nothing.
    expect(says([program("points", { ...closing, ...yes })], "2027-05-01")).toBe("lastsUntilPoints");
    expect(says([program("points", { ...closing, ...yes }), program("visits", yes)], "2027-05-01")).toBe("quietEnd");
  });
});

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
  it("takes the server's word over the clock, for this reward only", () => {
    const lastHold = { rewardId: "r1", title: "x", ended: "refused" as const, at: now("20:09") };
    expect(holdEnding(last, { rewards: [], now: now("20:11"), lastHold })).toBe("refused");
    expect(holdEnding(last, { rewards: [], now: now("20:11"), lastHold: { ...lastHold, rewardId: "r2" } })).toBe("ran_out");
  });
  it("says when points were taken back, and only when the server does", () => {
    const taken = (examples as any).holdEnds.find((end: any) => end.reason === "points_taken_back");
    const lastHold = { ...taken, rewardId: "r1" };
    expect(holdEnding(last, { rewards: [], now: now("20:05"), lastHold })).toBe("points_taken_back");
    expect(holdEnding(last, { rewards: [], now: now("20:05"), lastHold: { ...lastHold, reason: null } })).toBe("ran_out");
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
        const words = cardRowWords({ ...row, have: null, need: null, state, toGo, toGoUnit: toGo === null ? null : "visits" });
        expect(typeof copy[words.key]).toBe("string");
      }
    }
    expect(cardRowWords({ ...row, state: "collecting", have: 5, need: 6 }).params).toEqual({ n: 1 });
    // A state from a newer server still gets words this app has.
    expect(cardRowWords({ ...row, state: "brand_new" as never })).toEqual({ key: "cardTitle" });
    // So does a kind of card it hasn't met: its numbers aren't called points.
    expect(cardRowWords({ ...row, state: "collecting", kind: "nights" as never, have: 1, need: 6 })).toEqual({ key: "cardTitle" });
    expect(typeof copy.cardTitle).toBe("string");
    expect(rewardsReadyWords(0)).toBeNull();
    expect(rewardsReadyWords(1)).toEqual({ key: "rewardsReady", params: { n: 1 } });
  });
  // FAILS ON REVERT: count from a program the server says nothing can be added to.
  it.each(["collecting", "closing"] as const)("never says how many to go once nothing can be added: %s", (state) => {
    const none = { ...row, state, reason: null, kind: null, have: null, held: 0, need: null, toGo: null, toGoUnit: null };
    expect(cardRowWords(none)).toEqual({ key: state === "closing" ? "closing" : "cardTitle" });
    expect(progressWords({ ...none, state: "collecting" } as never)).toBeNull();
  });
  it("puts a host's title inside an English sentence without touching names", () => {
    expect(insideSentence("A free cocktail", "en")).toBe("a free cocktail");
    expect(insideSentence("Free entry", "en-GB")).toBe("free entry");
    for (const title of ["$10 off", "Lantern Room special", "Aperol spritz", "A", "VIP table"]) {
      expect(insideSentence(title, "en")).toBe(title);
    }
    expect(insideSentence("A free cocktail", "ru")).toBe("A free cocktail");
  });
  it("counts what is left from the same numbers as the dots", () => {
    const at3of6 = { ...row, kind: "visits", have: 3, need: 6, toGoUnit: "visits" };
    for (const state of ["collecting", "closing"]) {
      expect(cardRowWords({ ...at3of6, state, toGo: 1 })).toEqual({ key: "visitsToGo", params: { n: 3 } });
    }
    expect(cardRowWords({ ...at3of6, state: "collecting", kind: "points", have: 160, need: 200, toGo: 9 })).toEqual({ key: "pointsToGo", params: { n: 40 } });
    // A server that sends no numbers still gets its own count.
    expect(cardRowWords({ ...at3of6, state: "collecting", have: null, need: null, toGo: 1 }).params).toEqual({ n: 1 });
  });
  it("keeps a day on the host's calendar and on one line", () => {
    expect(loyaltyDay("2026-12-31", "en-US", 2026)).toBe("Dec\u00a031");
    expect(loyaltyDay("2027-01-01", "en-US", 2026)).toBe("Jan\u00a01,\u00a02027");
  });
  /**
   * The phone's engine: it ignores the calendar and digits asked for as options,
   * and the digits asked for in the language tag. Only the tag's calendar counts.
   * FAILS ON REVERT: ask for either as an option again, and Arabic shows the
   * Islamic year, Thai the Buddhist one, Persian its own.
   */
  it("shows the ordinary calendar and digits in every language, the way the phone writes dates", () => {
    const real = Date.prototype.toLocaleString;
    const OWN: Record<string, string> = { ar: "islamic-umalqura", th: "buddhist", fa: "persian" };
    const DIGITS: Record<string, string> = { ar: "arab", fa: "arabext" };
    const spy = jest.spyOn(Date.prototype, "toLocaleString").mockImplementation(function (this: Date, locale?: any, options?: any) {
      const { calendar: _c, numberingSystem: _n, ...rest } = options ?? {};
      const [tag, more = ""] = String(locale).split("-u-");
      const lang = tag.split("-")[0];
      const calendar = /ca-([a-z]+)/.exec(more)?.[1] ?? OWN[lang] ?? "gregory";
      return real.call(this, `${tag}-u-ca-${calendar}-nu-${DIGITS[lang] ?? "latn"}`, rest);
    });
    try {
      for (const locale of ["ar-SA", "ar-EG", "th-TH", "fa-IR", "en-US", "de-DE", "ja-JP", "hi-IN", "bn-BD"]) {
        const day = loyaltyDay("2027-01-09", locale, 2026).replace(/\u2060/g, "");
        expect([locale, day]).toEqual([locale, expect.stringMatching(/9/)]);
        expect([locale, day]).toEqual([locale, expect.stringContaining("2027")]);
        expect(day).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9]/);
        expect(loyaltyDay("2026-12-24", locale, 2026).replace(/\u2060/g, "")).toContain("24");
      }
      expect(loyaltyDay("2026-12-24", "ar-SA", 2026).replace(/\u00a0/g, " ")).toBe("24 ديسمبر");
      expect(lastSeenText(at("2026-12-24T18:05:00Z"), at("2026-12-26T18:05:00Z"), "ar-SA")).toMatch(/24/);
    } finally {
      spy.mockRestore();
    }
  });
  // FAILS ON REVERT: keep naming the last day to earn after it has gone.
  it("the last day to earn is only named while it is still ahead", () => {
    const closing = { kind: "visits", stage: "closing", lastEarnOn: "2026-12-24", canEarn: false } as const;
    expect(earningEndWords(closing, "2026-12-24T12:00:00Z")).toEqual({ key: "stampsEnd", day: "2026-12-24" });
    expect(earningEndWords(closing, "2026-12-26T12:00:00Z")).toEqual({ key: "programClosed" });
    expect(earningEndWords({ ...closing, kind: "points" }, "2026-12-20T12:00:00Z")).toEqual({ key: "pointsEnd", day: "2026-12-24" });
    // The host's day can still be running when this phone's is over.
    expect(earningEndWords({ ...closing, canEarn: true }, "2026-12-26T12:00:00Z")?.key).toBe("stampsEnd");
    expect(earningEndWords({ ...closing, stage: "closed" }, "2026-12-20T12:00:00Z")).toEqual({ key: "programClosed" });
    expect(earningEndWords({ ...closing, stage: "live" }, "2026-12-20T12:00:00Z")).toBeNull();
    for (const key of ["programClosed", "stampsEnd", "pointsEnd"]) expect(copy[key]).toBeTruthy();
  });
  // FAILS ON REVERT: say "2 visits to go" while the host is paused.
  it("someone collecting while the host is paused reads that it's paused", () => {
    for (const state of ["collecting", "closing", "ready", "not_today"]) {
      expect(cardRowWords({ ...row, state, have: 4, need: 6, reason: "clock_stopped" })).toEqual({ key: "pausedTitle" });
    }
  });
  // FAILS ON REVERT: count a Korean letter as narrow as a Latin one, and two words held together break inside.
  it("never holds more Korean together than a line can take", () => {
    const end = keepLastWords("프로그램이 종료되었어요 프로그램이 종료되었어요", 20).split(" ").pop()!.replace(/\u2060/g, "");
    expect(end).toBe("종료되었어요");
    // Nor a number and its word, once both are wider than the line.
    expect(keepLastWords("$10 off for 1234 Treuepunkte", 14).split(" ")).toContain("Treuepunkte");
    expect(keepLastWords("Get 200 points", 60)).toContain("200\u00a0points");
  });
  it("never ends on one or two stray words, and never glues more than fits", () => {
    const tail = (text: string, chars: number): string =>
      keepLastWords(text, chars).split(" ").pop()!.replace(/\u00a0/g, " ");
    expect(tail("They find your name on their list and mark it given.", 45)).toBe("list and mark it given.");
    expect(tail("You can leave this screen. The time keeps running.", 45)).toBe("The time keeps running.");
    for (const text of Object.values(copy)) {
      for (const chars of [16, 24, 45]) {
        const end = tail(text, chars);
        expect(end.length <= chars * 0.7 || !end.includes(" ")).toBe(true);
        // Only the spaces change.
        expect(keepLastWords(text, chars).replace(/\u00a0/g, " ")).toBe(text.replace(/\u00a0/g, " "));
      }
    }
  });
  it("a short line higher up is no reason to leave one word alone at the end", () => {
    // The smallest iPhone at the largest text: thirteen letters a line.
    const held = (text: string, chars: number) => keepLastWords(text, chars, true).split(" ").map((one) => one.replace(/\u00a0/g, " "));
    expect(held("200 points. 112 points to go", 13)).toEqual(["200", "points.", "112 points", "to go"]);
    for (const [have, toGo] of [[200, 112], [1000, 940], [80, 75]]) {
      for (const chars of [13, 14, 16]) expect(held(`${have} points. ${toGo} points to go`, chars).pop()).not.toBe("go");
    }
    // Still not when joining is what would empty the line above.
    expect(held("Get updates about your appointment tomorrow", 22).pop()).toBe("tomorrow");
  });
  it("keeps a number with the word it counts, and a Japanese date whole", () => {
    expect(keepLastWords("A free cocktail · 3 visits to go", 20)).toContain("3\u00a0visits");
    expect(keepLastWords("Good for 60 days once it is full and more", 40)).toContain("60\u00a0days");
    // Wider than the line at the largest text: it breaks between its words, never inside "2027".
    const long = "Points deal changes on Mar\u00a025,\u00a02027";
    expect(keepLastWords(long, 20)).toContain("Mar\u00a025,\u00a02027");
    expect(keepLastWords(long, 11)).toContain("25, 2027");
    expect(loyaltyDay("2027-03-24", "ko-KR", 2026)).toBe("2027년 3월 24일");
    expect(loyaltyDay("2027-03-24", "ja-JP", 2026)).toBe([..."2027年3月24日"].join("\u2060"));
  });
  it("keeps a borrowed Japanese word whole", () => {
    expect(keepLastWords("ポイントカード", 12)).toBe([..."ポイントカード"].join("\u2060"));
    expect(keepLastWords("使えます", 12)).toBe("使えま\u2060す");
  });
  it("never cuts a Korean word in two", () => {
    const shown = keepLastWords("그 전에 방문하면 연장돼요.", 24);
    expect(shown).toContain([..."방문하면"].join("\u2060"));
    expect(keepLastWords("Mingla를 떠났어요", 24)).toContain([..."Mingla를"].join("\u2060"));
    expect(shown.replace(/\u2060/g, "").replace(/\u00a0/g, " ")).toBe("그 전에 방문하면 연장돼요.");
  });
  it("changes nothing a reader sees in Japanese or Chinese", () => {
    for (const text of ["来場：あなたの特典内容", "スタッフの前で操作してください。制限時間は10分です。", "渡したと記録しました：A free cocktail。", "重试", "使"]) {
      expect(keepLastWords(text, 12).replace(/\u2060/g, "").replace(/\u00a0/g, " ")).toBe(text);
    }
    expect(keepLastWords("来場：あなたの特典内容", 12)).toMatch(/特\u2060典\u2060内\u2060容$/);
  });
  it("knows how wide the longest word is", () => {
    expect(widestWordEm("Сначала проверьте документ")).toBeCloseTo(9 * 0.62);
    expect(widestWordEm("ポイントカード")).toBe(7);
    expect(widestWordEm("คุณกำลังใช้รางวัลอยู่ทำรายการนั้นให้เสร็จก่อน")).toBe(8);
    expect(widestWordEm("")).toBe(0);
    // Capitals draw wider.
    expect(widestWordEm("COCKTAIL")).toBeGreaterThan(widestWordEm("cocktail"));
  });
  it("has no doubled full stop after a date that ends in one", () => {
    expect(oneFullStop("до 14 дек. 2027 г.. Любой визит")).toBe("до 14 дек. 2027 г. Любой визит");
    expect(oneFullStop("Wait...")).toBe("Wait...");
  });
  it("says where someone is from the offer's numbers, and nothing without them", () => {
    const mine = { cardId: "c", line: "SERVER WORDS", kind: "visits" as const, have: 5, need: 6 };
    expect(progressWords(mine)).toEqual({ key: "visitsToGo", params: { n: 1 } });
    expect(progressWords({ ...mine, kind: "points", have: 160, need: 200 })).toEqual({ key: "pointsToGo", params: { n: 40 } });
    expect(progressWords({ ...mine, kind: "points", have: 210, need: 200 })).toEqual({ key: "ready" });
    expect(progressWords({ ...mine, kind: "nights" as never })).toBeNull();
    expect(progressWords({ cardId: "c", line: "x" } as never)).toBeNull();
    expect(progressWords(null)).toBeNull();
  });
});

// FAILS ON REVERT: call it ready from the full balance, or count what's set aside a second time.
describe("points set aside for a reward being handed over", () => {
  const mine = { cardId: "c", line: "SERVER WORDS", kind: "points" as const, need: 200 };
  const inList = { ...row, state: "collecting", kind: "points", need: 200 };
  it.each([
    ["nothing set aside, enough", 210, 0, { key: "ready" }],
    ["an older server", 210, undefined, { key: "ready" }],
    ["nothing set aside, not enough", 160, 0, { key: "pointsToGo", params: { n: 40 } }],
    ["what's left isn't enough for another", 210, 200, { key: "inUse" }],
    ["one short of another", 399, 200, { key: "inUse" }],
    ["a refund took it below what's set aside", 150, 200, { key: "inUse" }],
    ["a refund took it all", 0, 200, { key: "inUse" }],
    ["enough for another, but none can start yet", 400, 200, { key: "inUse" }],
  ])("%s", (_what, have, held, says) => {
    expect(progressWords({ ...mine, have, held })).toEqual(says);
  });
  it("the list says the same, from the full balance as it comes", () => {
    for (const state of ["collecting", "closing"]) {
      expect(cardRowWords({ ...inList, state, have: 210, held: 200 })).toEqual({ key: "inUse" });
      expect(cardRowWords({ ...inList, state, have: 160, held: 0 })).toEqual({ key: "pointsToGo", params: { n: 40 } });
    }
    expect(cardRowWords({ ...inList, state: "held", have: 210, held: 200 })).toEqual({ key: "inUse" });
    // Another one full or affordable can't be started until this one is settled.
    expect(cardRowWords({ ...inList, state: "ready", have: 400, held: 200 })).toEqual({ key: "inUse" });
    expect(cardRowWords({ ...inList, state: "ready", have: 200, held: 0 })).toEqual({ key: "ready" });
  });
});

describe("why a reward can't be used now", () => {
  it("has the reader's words for each reason, and none for one it doesn't know", () => {
    expect(notNowWords({ reason: "blackout", nextOn: "2026-12-25" })).toEqual({ key: "useFrom", day: "2026-12-25" });
    expect(notNowWords({ reason: "blackout", nextOn: null })).toEqual({ key: "refused_blackout" });
    expect(notNowWords({ reason: "clock_stopped" })).toEqual({ key: "pausedTitle" });
    expect(notNowWords({ reason: "already_held" })).toEqual({ key: "inUse" });
    expect(notNowWords({ reason: null })).toBeNull();
    expect(notNowWords({ reason: "brand_new" as never })).toBeNull();
    expect(cardRowWords({ ...row, state: "not_today", reason: "brand_new" as never })).toEqual({ key: "cardTitle" });
  });
  it("a paused host's card never says how many are left or that one is ready", () => {
    for (const state of ["held", "not_today", "collecting", "closing"] as const) {
      expect(cardRowWords({ ...row, state, reason: "clock_stopped" })).toEqual({ key: "pausedTitle" });
    }
  });
});

describe("refusals", () => {
  it("has the reader's words for every code the server can send", () => {
    for (const code of Object.keys((examples as any).refusals)) {
      expect(typeof copy[refusalKey(code)]).toBe("string");
    }
  });
  it("falls back plainly on a code it doesn't know, or none at all", () => {
    expect(refusalKey("busy")).toBe("refused_busy");
    expect(refusalKey("something_new")).toBe("errorBody");
    expect(refusalKey(null)).toBe("refused_other");
  });
  it("blames the connection only when nobody answered, in every language", () => {
    for (const code of [...Object.keys((examples as any).refusals), "something_new"]) {
      expect(refusalKey(code)).not.toBe("refused_other");
    }
    expect(refusalKey("already_answered")).toBe("refused_already_answered");
    expect(refusalKey("off")).toBe("refused_not_available");
    expect(refusalKey("bad_request")).toBe("errorBody");
    const locales = join(__dirname, "../../i18n/locales");
    const read = (name: string) => JSON.parse(readFileSync(join(locales, name, "loyalty.json"), "utf8"));
    const names = readdirSync(locales);
    expect(names.length).toBeGreaterThanOrEqual(29);
    for (const name of names) {
      const words = read(name);
      for (const key of ["refused_already_answered", "refused_not_available", "errorBody", "useUnsure", "askEnded"]) {
        expect(words[key]?.length).toBeGreaterThan(3);
        expect(words[key]).not.toBe(words.refused_other);
        if (name !== "en") expect(words[key]).not.toBe(copy[key]);
      }
    }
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
