/**
 * #4720 — the Blast composer shows one audience's numbers, from one owner.
 * Rows and reach follow the PICKED group (never the `?audience=` link the
 * composer opened on), and the Who row and review sheet read the same figures.
 */
import {
  composerAudienceFigures,
  resolveParamForPickedKeys,
} from "../composerAudience";

const BRAND = "11111111-1111-1111-1111-111111111111";
const EVENT = "22222222-2222-2222-2222-222222222222";

describe("#4720 reach follows the picked group", () => {
  it("brand buyers resolve the current brand's buyers", () => {
    expect(resolveParamForPickedKeys(["brand_buyers"], BRAND)).toEqual({ kind: "brand", id: BRAND });
    expect(resolveParamForPickedKeys(["brand_buyers"], null)).toBeNull();
  });
  it("one event resolves that event's buyers", () => {
    expect(resolveParamForPickedKeys([`event:${EVENT}`], BRAND)).toEqual({ kind: "event", id: EVENT });
  });
  it("Book, saved groups, followers, mixes and nothing picked have no buyer rows", () => {
    for (const keys of [[], ["book"], ["group:g1"], ["followers"], ["extended"], ["brand_buyers", "book"], ["event:"]]) {
      expect(resolveParamForPickedKeys(keys, BRAND)).toBeNull();
    }
  });
});

const base = {
  sealedAudienceKind: null,
  isBookAudience: false,
  combinedPeople: null,
  circleTotal: null,
  bookQuote: null,
  groupReachable: null,
  laneTotal: null,
  laneReachable: null,
};

describe("#4720 Who row and review sheet share one owner", () => {
  it("a buyer lane reads its own lane", () => {
    expect(composerAudienceFigures({ ...base, laneTotal: 40, laneReachable: 31 })).toEqual({ total: 40, reachable: 31 });
  });
  it("the Book and saved groups read the server quote, never a buyer lane", () => {
    expect(composerAudienceFigures({
      ...base,
      sealedAudienceKind: "all_brand_people",
      isBookAudience: true,
      bookQuote: { selectedCount: 12, reachableCount: 9 },
      laneTotal: 40,
      laneReachable: 31,
    })).toEqual({ total: 12, reachable: 9 });
  });
  it("followers read the circle count and the quote", () => {
    expect(composerAudienceFigures({
      ...base,
      sealedAudienceKind: "brand_followers",
      isBookAudience: true,
      circleTotal: 7,
      bookQuote: { selectedCount: 7, reachableCount: 5 },
    })).toEqual({ total: 7, reachable: 5 });
  });
  it("a combined audience reads the server's people count", () => {
    expect(composerAudienceFigures({
      ...base,
      sealedAudienceKind: "combined_sources",
      isBookAudience: true,
      combinedPeople: 20,
      laneReachable: 31,
    })).toEqual({ total: 20, reachable: null });
  });
  it("the review's group figures win for reachable", () => {
    expect(composerAudienceFigures({
      ...base,
      sealedAudienceKind: "combined_sources",
      isBookAudience: true,
      combinedPeople: 20,
      bookQuote: { selectedCount: 20, reachableCount: 15 },
      groupReachable: 18,
    }).reachable).toBe(18);
  });
});
