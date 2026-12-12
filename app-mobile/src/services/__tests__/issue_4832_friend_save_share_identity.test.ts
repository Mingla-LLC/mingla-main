/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 — sharing a card from a friend's saves failed with bad_identity.
 *
 * A friend's saved card_data (get-paired-saves passes it raw) carries
 * `source: 'solo'` but no record id. The client turned that into
 * `sourceScope: 'solo'` with no `sourceRecordId`, and the server (correctly)
 * refuses a scope with no record. Now scope and record id travel together or
 * not at all, from one owner (`savedSourceIdentity`), on every share surface.
 *
 *   (1) a friend's place shares exactly `{placePoolId, googlePlaceId}` and hits
 *       the deck's pre-warm cache key;
 *   (2) a friend's 2-stop plan shares `{stopPlaceIds}`;
 *   (3) your own saved record keeps its scope and record id;
 *   (4) scope-only and record-only give `{}`;
 *   (5) ShareModal and the chat picker build the same identity.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 * FAILS-ON-REVERT: put back any `sourceScope ?? source` fallback, or set
 * sourceScope in savedCardToExpandedCardData without a record id.
 */
jest.mock("@mingla/sharing", () => jest.requireActual("../../../../packages/sharing/index.js"), { virtual: true });
jest.mock("react-native", () => ({ Platform: { OS: "ios" }, Share: { share: jest.fn() }, AppState: { currentState: "active" } }), { virtual: true });
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: { getItem: async () => null, setItem: async () => undefined },
}), { virtual: true });
jest.mock("../supabase", () => ({ supabase: { functions: { invoke: jest.fn() } } }));
jest.mock("../mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("../appsFlyerService", () => ({ logAppsFlyerEvent: jest.fn() }));
jest.mock("../referralEarningsService", () => ({ fetchBuyerReferralLink: jest.fn(async () => null) }));
jest.mock("../../components/share/UnifiedShareProvider", () => ({ useUnifiedShare: () => ({ openContentShare: jest.fn() }) }));

const { contentShareRequestKey } = require("../contentShareAdapter");
const { expandedCardContentShareRequest } = require("../contentShareController");
const { savedSourceIdentity, chatPickerShareRequest } = require("../contentShareIdentity");
const { expansionTargetFromSavedPayload } = require("../../utils/expansionTargetFromSavedPayload");
const { contentShareRequestForCard, shareDateTimePreferences } = require("../../components/ShareModal");

const key = (request: { kind: string; identity: object; messageContext?: object }) =>
  contentShareRequestKey(request.kind, request.identity, request.messageContext ?? {});

/** A friend's saved place, as get-paired-saves returns its card_data. */
const friendPlace = () => ({
  id: "ChIJ-lantern",
  title: "Lantern Room",
  category: "drinks",
  placeId: "ChIJ-lantern",
  placePoolId: "pool-lantern",
  source: "solo",
});

/** A friend's saved plan with two stops. */
const friendPlan = () => ({
  id: "plan-1",
  title: "Harmattan night",
  cardType: "curated",
  source: "collaboration",
  stops: [
    { placeId: "ChIJ-a", placeName: "A" },
    { placeId: "ChIJ-b", placeName: "B" },
  ],
});

function expandedFromSaved(payload: Record<string, unknown>) {
  const target = expansionTargetFromSavedPayload(payload);
  expect(target?.kind).toBe("nightOut");
  return target.data;
}

describe("#4832 a friend's save shares by its place identity", () => {
  it("(1) a friend's place shares exactly {placePoolId, googlePlaceId}, on the deck's key", () => {
    const request = expandedCardContentShareRequest(expandedFromSaved(friendPlace()));
    expect(request.kind).toBe("place");
    expect(JSON.parse(JSON.stringify(request.identity))).toEqual({ placePoolId: "pool-lantern", googlePlaceId: "ChIJ-lantern" });
    expect(request.identity.sourceScope).toBeUndefined();

    // The deck card for the same place (no saved provenance at all).
    const deck = expandedCardContentShareRequest(expandedFromSaved({
      id: "ChIJ-lantern", title: "Lantern Room", category: "drinks", placeId: "ChIJ-lantern", placePoolId: "pool-lantern",
    }));
    expect(key(request)).toBe(key(deck));
    expect(key(request)).toBe(contentShareRequestKey("place", { placePoolId: "pool-lantern", googlePlaceId: "ChIJ-lantern" }, {}));
  });

  it("(2) a friend's 2-stop plan shares {stopPlaceIds}", () => {
    const request = expandedCardContentShareRequest(expandedFromSaved(friendPlan()));
    expect(request.kind).toBe("curated");
    expect(request.identity).toEqual({ stopPlaceIds: ["ChIJ-a", "ChIJ-b"] });
  });

  it("(3) your own saved record keeps scope and record id", () => {
    const own = { ...friendPlace(), sourceScope: "solo", sourceRecordId: "saved-1" };
    const request = expandedCardContentShareRequest(expandedFromSaved(own));
    expect(request.identity).toMatchObject({ sourceScope: "solo", sourceRecordId: "saved-1", placePoolId: "pool-lantern" });

    const ownPlan = { ...friendPlan(), sourceScope: "collaboration", sourceRecordId: "board-1" };
    expect(expandedCardContentShareRequest(expandedFromSaved(ownPlan)).identity)
      .toEqual({ sourceScope: "collaboration", sourceRecordId: "board-1" });
  });

  it("(4) the helper gives {} for a scope alone or a record alone", () => {
    expect(savedSourceIdentity({ sourceScope: "solo" })).toEqual({});
    expect(savedSourceIdentity({ source: "solo" })).toEqual({});
    expect(savedSourceIdentity({ sourceRecordId: "saved-1" })).toEqual({});
    expect(savedSourceIdentity({ sourceScope: "elsewhere", sourceRecordId: "saved-1" })).toEqual({});
    expect(savedSourceIdentity({ sourceScope: "solo", sourceRecordId: "  " })).toEqual({});
    expect(savedSourceIdentity(null)).toEqual({});
    expect(savedSourceIdentity({ sourceScope: "solo", sourceRecordId: "saved-1" }))
      .toEqual({ sourceScope: "solo", sourceRecordId: "saved-1" });
    // The mapper keeps neither half alone either.
    const recordOnly = expandedFromSaved({ ...friendPlace(), source: undefined, sourceRecordId: "saved-1" });
    expect(recordOnly.sourceScope).toBeUndefined();
    expect(recordOnly.sourceRecordId).toBeUndefined();
  });

  it("(5) ShareModal and the chat picker build the same identity", () => {
    const prefs = shareDateTimePreferences(undefined);
    const cases = [
      friendPlace(),
      friendPlan(),
      { ...friendPlace(), sourceScope: "solo", sourceRecordId: "saved-1" },
      { ...friendPlan(), sourceScope: "collaboration", sourceRecordId: "board-1" },
    ];
    for (const card of cases) {
      const modal = contentShareRequestForCard(card, prefs);
      const picker = chatPickerShareRequest(card);
      expect(picker.kind).toBe(modal.kind);
      expect(JSON.stringify(picker.identity)).toBe(JSON.stringify(modal.identity));
    }
    expect(JSON.parse(JSON.stringify(contentShareRequestForCard(friendPlace(), prefs).identity)))
      .toEqual({ placePoolId: "pool-lantern", googlePlaceId: "ChIJ-lantern" });
  });
});
