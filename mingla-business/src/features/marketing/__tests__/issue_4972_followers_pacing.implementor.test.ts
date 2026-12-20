/**
 * #4972 (A) — a Followers-only email Blast never fetched the gradual-send estimate: the composer's
 * email count came from the buyer lane's reach, which a Followers (or Friends of followers, Book,
 * saved group) pick never fills. Round 5: the per-person combined reach timed out (57014) for 1,096
 * followers, so a Followers pick now feeds the estimate from People's fast "get your Blasts" count
 * (biz_brand_followers_reach_v1) and Friends of followers from the picker's ring count, never the
 * combined reach RPC, until the review's sealed quote takes over.
 * Run: npx jest src/features/marketing/__tests__/issue_4972_followers_pacing.implementor.test.ts --maxWorkers=2
 * FAILS-ON-REVERT: restoring `channel === "email" ? displayedReachable : reach?.reachable_email`
 * gives null for 1,096 followers.
 */
import { readFileSync } from "fs";
import path from "path";

import { circleEmailEstimate, composerEmailRecipients } from "../composerAudience";

describe("#4972 A — the email people a Blast reaches, for the estimate", () => {
  it("Followers before the review: the server's email reach (1,096), not null", () => {
    expect(composerEmailRecipients({
      emailTicked: true, leadIsEmail: true, displayedReachable: null, laneReachableEmail: null, pickedEmailReachable: 1096,
    })).toBe(1096);
  });
  it("once the review has its sealed quote, the quote wins", () => {
    expect(composerEmailRecipients({
      emailTicked: true, leadIsEmail: true, displayedReachable: 1090, laneReachableEmail: null, pickedEmailReachable: 1096,
    })).toBe(1090);
  });
  it("email alongside another lead method: the lane's reach, else the pick's", () => {
    expect(composerEmailRecipients({
      emailTicked: true, leadIsEmail: false, displayedReachable: 40, laneReachableEmail: null, pickedEmailReachable: 1096,
    })).toBe(1096);
    expect(composerEmailRecipients({
      emailTicked: true, leadIsEmail: false, displayedReachable: 40, laneReachableEmail: 365, pickedEmailReachable: null,
    })).toBe(365);
  });
  it("email not ticked, or nothing known yet: nothing is estimated", () => {
    expect(composerEmailRecipients({
      emailTicked: false, leadIsEmail: true, displayedReachable: 10, laneReachableEmail: 10, pickedEmailReachable: 10,
    })).toBeNull();
    expect(composerEmailRecipients({
      emailTicked: true, leadIsEmail: true, displayedReachable: null, laneReachableEmail: null, pickedEmailReachable: null,
    })).toBeNull();
  });
});

describe("#4972 A — a circle pick uses the fast circle counts, never the combined reach", () => {
  it("Followers → get your Blasts; Friends of followers → the ring count; anything else → nothing", () => {
    expect(circleEmailEstimate({ sealedAudienceKind: "brand_followers", followersReachable: 1096, extendedCount: 4000 })).toBe(1096);
    expect(circleEmailEstimate({ sealedAudienceKind: "brand_circle_extended", followersReachable: 1096, extendedCount: 4000 })).toBe(4000);
    expect(circleEmailEstimate({ sealedAudienceKind: "all_brand_people", followersReachable: 1096, extendedCount: 4000 })).toBeNull();
    expect(circleEmailEstimate({ sealedAudienceKind: "combined_sources", followersReachable: 1096, extendedCount: 4000 })).toBeNull();
  });
  it("followers-only: the 1,096 reaches the pacing estimate", () => {
    const picked = circleEmailEstimate({ sealedAudienceKind: "brand_followers", followersReachable: 1096, extendedCount: null });
    expect(composerEmailRecipients({
      emailTicked: true, leadIsEmail: true, displayedReachable: null, laneReachableEmail: null, pickedEmailReachable: picked,
    })).toBe(1096);
  });
  const compose = readFileSync(
    path.join(__dirname, "../../../../app/(tabs)/marketing/campaigns/compose.tsx"),
    "utf8",
  );
  it("the composer reads useBrandFollowersReach and never asks the combined reach RPC by email", () => {
    expect(compose).toContain('useBrandFollowersReach(brandId, followersPicked && sendChannels.has("email"))');
    expect(compose).toContain("followersReachable: followersReach.data?.reachable ?? null,");
    // The only combined-reach call left is the SMS card's; none passes channel "email".
    const calls = compose.split("getCombinedAudienceReach({").slice(1).map((c) => c.slice(0, c.indexOf("})")));
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain('channel: "sms"');
    expect(compose).toContain("pickedEmailReachable,\n  });");
    expect(compose).toContain('useEmailPacingEstimate(brandId, emailRecipients, sendChannels.has("email"))');
  });
});
