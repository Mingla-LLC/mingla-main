/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 C1–C3 — a deck card's share link is pre-warmed only when the card is
 * expanded, inside a strict hourly budget, and the tap reuses it.
 *
 *   single-flight: 2 pre-warms + 1 tap = 1 create · 10 min TTL ·
 *   the 7th pre-warm in an hour makes no create · a 429 pauses pre-warming ·
 *   an `invalid` result is cached, an `unavailable` one is not ·
 *   the pre-warm key is the tap's key (`contentShareRequestForCard`) ·
 *   the deck pre-warms on expand and has no "rested on top" timer.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS-ON-REVERT: delete the budget check in `prewarmContentShare`, the cache
 * read in `prepareContentShare`, or the deck's expand effect and this fails.
 */
import { readFileSync } from "fs";
import { join } from "path";

jest.mock("@mingla/sharing", () => jest.requireActual("../../../../packages/sharing/index.js"), { virtual: true });
jest.mock("react-native", () => ({ Platform: { OS: "ios" }, Share: { share: jest.fn() }, AppState: { currentState: "active" } }), { virtual: true });
const mockStorage = new Map<string, string>();
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockStorage.get(key) ?? null,
    setItem: async (key: string, value: string) => { mockStorage.set(key, value); },
  },
}), { virtual: true });
const mockNetwork = { isConnected: true, isInternetReachable: true };
jest.mock("@react-native-community/netinfo", () => ({ __esModule: true, default: { fetch: async () => mockNetwork } }), { virtual: true });
const mockInvoke = jest.fn();
jest.mock("../supabase", () => ({ supabase: { functions: { invoke: (...args: unknown[]) => mockInvoke(...args) } } }));
jest.mock("../contentShareController", () => ({ openUnifiedContentShare: jest.fn() }));
jest.mock("../mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("../appsFlyerService", () => ({ logAppsFlyerEvent: jest.fn() }));
jest.mock("../referralEarningsService", () => ({ fetchBuyerReferralLink: jest.fn(async () => null) }));
jest.mock("../../components/share/UnifiedShareProvider", () => ({ useUnifiedShare: () => ({ openContentShare: jest.fn() }) }));

const adapter = require("../contentShareAdapter");
const prewarm = require("../contentSharePrewarm");
const { contentShareRequestForCard, shareDateTimePreferences } = require("../../components/ShareModal");

const created = (code: string) => ({
  data: {
    shortCode: code, version: 1, message: `See https://usemingla.com/s/${code}`,
    facts: { schemaVersion: 1, kind: "place", title: "Lantern Room" }, media: null, destination: { kind: "place", placeId: "g" },
  },
  error: null,
});
const flush = () => new Promise((resolve) => setImmediate(resolve));
let counter = 0;
const deckCard = () => ({ id: `pool-${++counter}`, placePoolId: `pool-${counter}`, placeId: `ChIJ-${counter}`, title: "Lantern Room" });
const requestFor = (card: object) => contentShareRequestForCard(card, shareDateTimePreferences(undefined));

describe("#4832 deck share pre-warm", () => {
  beforeEach(() => {
    adapter.resetContentSharePrepareCacheForTests();
    prewarm.resetContentSharePrewarmForTests();
    mockStorage.clear();
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async () => created("Aa0Bb1Cc2Dd3Ee4F"));
    mockNetwork.isConnected = true;
  });
  afterEach(() => jest.useRealTimers());

  it("single-flights two pre-warms and a tap into ONE create", async () => {
    const { kind, identity, messageContext } = requestFor(deckCard());
    expect(await prewarm.prewarmContentShare(kind, identity, messageContext)).toBe("started");
    expect(await prewarm.prewarmContentShare(kind, identity, messageContext)).toBe("inflight");
    const tapped = await adapter.prepareContentShare(kind, identity, "generic", messageContext);
    await flush();
    expect(tapped.shortCode).toBe("Aa0Bb1Cc2Dd3Ee4F");
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(prewarm.takePrewarmedShare(kind, identity, messageContext)?.shortCode).toBe("Aa0Bb1Cc2Dd3Ee4F");
  });

  it("forgets a prepared link after 10 minutes", async () => {
    jest.useFakeTimers({ now: Date.parse("2026-12-09T12:00:00Z") });
    const { kind, identity, messageContext } = requestFor(deckCard());
    await adapter.prepareContentShare(kind, identity, "generic", messageContext);
    expect(adapter.peekPreparedContentShare(kind, identity, messageContext)).not.toBeNull();
    jest.setSystemTime(Date.parse("2026-12-09T12:10:01Z"));
    expect(adapter.peekPreparedContentShare(kind, identity, messageContext)).toBeNull();
  });

  it("spends at most 6 pre-warms per rolling hour, and the ledger survives a restart", async () => {
    const outcomes: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      const { kind, identity, messageContext } = requestFor(deckCard());
      outcomes.push(await prewarm.prewarmContentShare(kind, identity, messageContext));
      await flush();
    }
    expect(outcomes.slice(0, 6)).toEqual(Array(6).fill("started"));
    expect(outcomes[6]).toBe("budget");
    expect(mockInvoke).toHaveBeenCalledTimes(6);
    expect(JSON.parse(mockStorage.get(prewarm.SHARE_PREWARM_LEDGER_KEY) ?? "[]")).toHaveLength(6);

    // A "restart" forgets memory but reads the stored ledger: still no budget.
    prewarm.resetContentSharePrewarmForTests();
    const { kind, identity, messageContext } = requestFor(deckCard());
    expect(await prewarm.prewarmContentShare(kind, identity, messageContext)).toBe("budget");
    expect(mockInvoke).toHaveBeenCalledTimes(6);
  });

  it("stops all pre-warming for 60 minutes after a 429, silently", async () => {
    mockInvoke.mockImplementationOnce(async () => ({ data: null, error: { name: "FunctionsHttpError", context: { status: 429 } } }));
    const first = requestFor(deckCard());
    expect(await prewarm.prewarmContentShare(first.kind, first.identity, first.messageContext)).toBe("started");
    await flush(); await flush();
    const next = requestFor(deckCard());
    expect(await prewarm.prewarmContentShare(next.kind, next.identity, next.messageContext)).toBe("paused");
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it("caches an `invalid` refusal but not an `unavailable` one", async () => {
    const invalid = requestFor(deckCard());
    mockInvoke.mockImplementationOnce(async () => ({ data: null, error: { name: "FunctionsHttpError", context: { status: 400 } } }));
    await prewarm.prewarmContentShare(invalid.kind, invalid.identity, invalid.messageContext);
    await flush(); await flush();
    await expect(adapter.prepareContentShare(invalid.kind, invalid.identity, "generic", invalid.messageContext)).rejects.toMatchObject({ reason: "invalid" });
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    const unavailable = requestFor(deckCard());
    mockInvoke.mockImplementationOnce(async () => ({ data: null, error: { name: "FunctionsHttpError", context: { status: 503 } } }));
    await prewarm.prewarmContentShare(unavailable.kind, unavailable.identity, unavailable.messageContext);
    await flush(); await flush();
    const tapped = await adapter.prepareContentShare(unavailable.kind, unavailable.identity, "generic", unavailable.messageContext);
    expect(tapped.shortCode).toBe("Aa0Bb1Cc2Dd3Ee4F");
    expect(mockInvoke).toHaveBeenCalledTimes(3);
  });

  it("never pre-warms while offline", async () => {
    mockNetwork.isConnected = false;
    const { kind, identity, messageContext } = requestFor(deckCard());
    expect(await prewarm.prewarmContentShare(kind, identity, messageContext)).toBe("offline");
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("builds the tap's exact request: same key as the deck Share button and AppHandlers' defaults", () => {
    const card = deckCard();
    const request = requestFor(card);
    expect(request).toEqual({
      kind: "place",
      identity: { sourceScope: undefined, sourceRecordId: undefined, placePoolId: card.placePoolId, googlePlaceId: card.placeId, savedCardId: undefined },
      messageContext: { planningPreference: { timeOfDay: "Afternoon", dayOfWeek: "Weekend", planningTimeframe: "This month" } },
    });
    expect(adapter.contentShareRequestKey(request.kind, request.identity, request.messageContext))
      .toBe(JSON.stringify([request.kind, request.identity, request.messageContext]));
    const handlers = readFileSync(join(__dirname, "../../components/AppHandlers.tsx"), "utf8");
    for (const literal of ['timeOfDay: userPreferences.timeOfDay || "Afternoon"', 'dayOfWeek: userPreferences.dayOfWeek || "Weekend"', 'planningTimeframe: userPreferences.planningTimeframe || "This month"']) {
      expect(handlers).toContain(literal);
    }
  });

  it("the deck pre-warms ONLY when a card is expanded (no 2.5 s rest timer)", () => {
    const deck = readFileSync(join(__dirname, "../../components/SwipeableCards.tsx"), "utf8");
    expect(deck).toMatch(/if \(!isExpandedModalVisible \|\| !selectedCardForExpansion \|\| expandedBrandExperience\) \{[\s\S]*?void prewarmContentShare\(/);
    expect((deck.match(/prewarmContentShare\(/g) ?? []).length).toBe(1);
    const effect = deck.slice(deck.indexOf("const lastPrewarmedShareRef"), deck.indexOf("const handleCloseExpandedModal"));
    expect(effect).toContain("isExpandedModalVisible");
    expect(effect).not.toMatch(/setTimeout|currentRec/);
  });
});
