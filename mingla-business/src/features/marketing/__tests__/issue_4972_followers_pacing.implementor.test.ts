/**
 * #4972 (A) — a Followers-only email Blast never fetched the gradual-send estimate: the composer's
 * email count came from the buyer lane's reach, which a Followers (or Friends of followers, Book,
 * saved group) pick never fills. The composer now asks the server for the pick's email reach
 * (biz_marketing_combined_audience_reach_v1, the same owner the send and People use) and feeds it
 * to useEmailPacingEstimate until the review's sealed quote takes over.
 * Run: npx jest src/features/marketing/__tests__/issue_4972_followers_pacing.implementor.test.ts --maxWorkers=2
 * FAILS-ON-REVERT: restoring `channel === "email" ? displayedReachable : reach?.reachable_email`
 * gives null for 1,096 followers.
 */
import { readFileSync } from "fs";
import path from "path";

import { composerEmailRecipients } from "../composerAudience";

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

describe("#4972 A — the composer asks the server for the pick's email reach", () => {
  const compose = readFileSync(
    path.join(__dirname, "../../../../app/(tabs)/marketing/campaigns/compose.tsx"),
    "utf8",
  );
  it("reads biz_marketing_combined_audience_reach_v1 by email for picks with no lane of their own", () => {
    const effect = compose.slice(compose.indexOf("const emailReachKey ="), compose.indexOf("const pickedEmailReachable ="));
    expect(effect).toContain("pickedResolveParam === null");
    expect(effect).toContain("getCombinedAudienceReach({");
    expect(effect).toContain('channel: "email",');
    expect(effect).toContain("sources: pickedKeys,");
  });
  it("feeds that count to the estimate", () => {
    expect(compose).toContain("pickedEmailReachable,\n  });");
    expect(compose).toContain("useEmailPacingEstimate(brandId, emailRecipients, sendChannels.has(\"email\"))");
  });
});
