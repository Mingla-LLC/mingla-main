// #3682 — product label "Extended circle" → "Friends of followers".
import React from "react";
import fs from "fs";
import path from "path";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../ui/Sheet", () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: unknown }) =>
    visible ? children : null,
}));
jest.mock("../../ui/Skeleton", () => ({ Skeleton: () => null }));
jest.mock("lucide-react-native", () => {
  const icon = () => null;
  return { Check: icon, Lock: icon, Plus: icon };
});
jest.mock("../../ui/useShareNetworkState", () => ({ useShareNetworkState: () => true }));
jest.mock("../../../features/phone-contacts/canUsePhoneContacts", () => ({ useCanUsePhoneContacts: () => false }));
jest.mock("../../../features/phone-contacts/LazyPhoneContactsFlow", () => ({ LazyPhoneContactsFlow: () => null }));
jest.mock("../../../services/marketing/marketingCombinedAudienceService", () => ({
  // #4962: the Followers row reads followersTotal (one owner with the send), never the circle count.
  getCombinedAudienceSummary: jest.fn(async () => ({ peopleCount: 0, sources: [], followersTotal: 42, followersAlsoInBook: 0 })),
}));

const ordersEq = jest.fn(async () => ({
  data: [
    {
      event_id: "event-1",
      events: { id: "event-1", title: "Launch", brand_id: "brand-1" },
    },
  ],
  error: null,
}));
const audiencesEq = jest.fn(async () => ({
  data: [
    {
      id: "followers-audience",
      query_definition: { kind: "brand_followers", brand_id: "brand-1" },
    },
  ],
  error: null,
}));
const from = jest.fn((table: string) => ({
  select: () =>
    table === "orders"
      ? { in: () => ({ eq: ordersEq }) }
      : { eq: audiencesEq },
}));
jest.mock("../../../services/supabase", () => ({ supabase: { from } }));
// [TEST-MOD-APPROVED #4596] event rows come from the server's discovery RPC
// (biz_marketing_event_audiences_v1), not the orders scan; mock its answer.
jest.mock("../../../services/marketing/marketingAudienceService", () => ({
  listEventAudiences: jest.fn(async () => [
    { eventId: "event-1", title: "Launch", eventType: "event", name: "Buyers of Launch", startsAt: null,
      buyerCount: 1, guestCount: 0, peopleCount: 1, pendingReviewCount: 0 },
  ]),
}));
// #4764 C6: the "Invited to {event}" read; none for these ring cases.
jest.mock("../../../services/marketing/eventInviteeAudienceService", () => ({
  listEventInviteeAudiences: jest.fn(async () => []),
}));
jest.mock("../../../services/marketing/marketingCampaignService", () => ({
  getOrCreateMarketingBookAudience: jest.fn(async () => ({
    audienceId: "book-audience",
    activeBookTotal: 12,
  })),
}));
jest.mock("../../../services/marketing/manualGroupService", () => ({
  listManualGroups: jest.fn(async () => [{
    groupId: "group-1",
    name: "VIP regulars",
    memberCount: 7,
  }]),
}));

import { AudiencePickerSheet } from "../AudiencePickerSheet";
import { ComposerReviewSheet } from "../ComposerReviewSheet";
import { parseAudienceParam } from "../../../hooks/marketing/parseAudienceParam";
import { buildComposeAudienceHref } from "../../../utils/composeAudienceHref";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => any;
  act: (callback: () => void | Promise<void>) => void | Promise<void>;
};

const renderedText = (node: any): string => {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(renderedText).join(" ");
  return node && typeof node === "object"
    ? renderedText(node.children ?? [])
    : "";
};

describe("#1778 Business Circle audience contract", () => {
  test("keeps the roster/query implementation behind the audience-picker boundary", () => {
    const compose = fs.readFileSync(
      path.join(
        __dirname,
        "../../../../app/(tabs)/marketing/campaigns/compose.tsx",
      ),
      "utf8",
    );
    expect(compose).not.toContain(
      'from "../../../../src/hooks/marketing/useBrandCircleReach"',
    );
    expect(compose).not.toContain(
      'import { listBrandCircleReach } from "../../../../src/services/brandCircleReachService"',
    );
    expect(compose).toMatch(
      /await import\(\s*"\.\.\/\.\.\/\.\.\/\.\.\/src\/services\/brandCircleReachSummaryService"\s*\)/,
    );
    const summaryService = fs.readFileSync(
      path.join(__dirname, "../../../services/brandCircleReachSummaryService.ts"),
      "utf8",
    );
    expect(summaryService).toContain('p_ring: "all"');
    expect(summaryService).toContain("p_limit: 1");
  });

  test("deep links use privacy-safe route tokens", () => {
    const id = "11111111-2222-4333-8444-555555555555";
    const followersParam = buildComposeAudienceHref("followers", id).split(
      "audience=",
    )[1];
    const extendedParam = buildComposeAudienceHref("extended", id).split(
      "audience=",
    )[1];
    expect(parseAudienceParam(followersParam)).toEqual({
      kind: "followers",
      id,
    });
    expect(parseAudienceParam(extendedParam)).toEqual({
      kind: "extended",
      id,
    });
    expect(parseAudienceParam(`brand_followers:${id}`)).toBeNull();
  });

  // [TEST-MOD #4962] The circle groups live in the tick-box sheet ("Who gets
  // this?"); its words replaced "Mingla reach", "Names only" and "Consent controlled".
  const multi = { selectedKeys: [] as string[], onDone: jest.fn() };
  const spoken = (tree: any, name: string) =>
    tree.root.findAll(
      (node: any) =>
        node.props.accessibilityRole === "checkbox" &&
        typeof node.props.accessibilityLabel === "string" &&
        (node.props.accessibilityLabel.startsWith(`${name},`) || node.props.accessibilityLabel.startsWith(`${name}.`)),
    )[0];

  test("renders the accepted hierarchy without exposing contact details", async () => {
    let tree: any;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <AudiencePickerSheet
          visible
          actorId="actor-1"
          brandId="brand-1"
          brandName="Mingla Test"
          selectedAudienceId="followers-audience"
          onClose={jest.fn()}
          onSelect={jest.fn()}
          bookBlastEnabled
          manualGroupsEnabled
          circleAudienceEnabled
          multiSelect={multi}
          circleReach={{
            followers: { count: 42, state: "ready", enabled: true },
            extended: { count: null, state: "unavailable", enabled: false, reasonCode: "controls_not_live" },
          }}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const output = renderedText(tree.toJSON()).replace(/\s+/g, " ");
    expect(output).toContain("Who gets this?");
    expect(output).toMatch(/Your audience.*Your Book.*Followers.*Follow Mingla Test on Mingla.*42 people/);
    expect(output).toMatch(/Friends of your followers.*Not available yet/);
    expect(output).toMatch(/Saved groups.*VIP regulars.*Past events.*All buyers of Mingla Test/);
    expect(output).toContain("You see names and totals. Contact details stay private.");
    expect(output).not.toMatch(/Mingla reach|Names only|Consent controlled/);
    expect(output).not.toMatch(/[+][0-9]{8,}|@example[.]test/);

    expect(spoken(tree, "Friends of your followers").props.accessibilityState).toEqual({
      checked: false,
      disabled: true,
    });
  });

  test("keeps empty and failed follower rows visible, disabled, and recoverable", async () => {
    const retry = jest.fn();
    let tree: any;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <AudiencePickerSheet
          visible
          actorId="actor-1"
          brandId="brand-1"
          brandName="Mingla Test"
          selectedAudienceId={null}
          onClose={jest.fn()}
          onSelect={jest.fn()}
          bookBlastEnabled
          circleAudienceEnabled
          multiSelect={multi}
          onRetryCircleReach={retry}
          circleReach={{
            followers: { count: null, state: "unavailable", enabled: true, reasonCode: "refresh_failed" },
            extended: { count: null, state: "unavailable", enabled: true, reasonCode: "refresh_pending" },
          }}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const output = renderedText(tree.toJSON()).replace(/\s+/g, " ");
    expect(output).toContain("Couldn’t count right now");
    expect(output).toContain("Counting. Ready in a few minutes.");
    expect(spoken(tree, "Followers").props.accessibilityState.disabled).toBe(true);
    const retryButton = tree.root.findAll(
      (node: any) => node.props.accessibilityLabel === "Try again for Followers" && node.props.onPress,
    )[0];
    expect(retryButton).toBeDefined();
    TestRenderer.act(() => retryButton.props.onPress());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test("keeps the truthful Followers count visible while the method cannot reach them", async () => {
    let tree: any;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <AudiencePickerSheet
          visible
          actorId="actor-1"
          brandId="brand-1"
          brandName="Mingla Test"
          selectedAudienceId={null}
          onClose={jest.fn()}
          onSelect={jest.fn()}
          bookBlastEnabled
          circleAudienceEnabled
          multiSelect={multi}
          sendChannels={["sms"]}
          circleReach={{
            followers: { count: 42, state: "ready", enabled: false },
            extended: { count: null, state: "unavailable", enabled: false, reasonCode: "controls_not_live" },
          }}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const output = renderedText(tree.toJSON()).replace(/\s+/g, " ");
    expect(output).toMatch(/Followers.*Can’t get texts yet\. Pick Email or Push\..*42 people/);
  });

  test("review shows the four accepted aggregate metrics", () => {
    let tree: any;
    TestRenderer.act(() => {
      tree = TestRenderer.create(
        <ComposerReviewSheet
          visible
          audienceName="Followers"
          recipientCount={37}
          subject="Hello"
          scheduledLabel="Now"
          isSendNow
          submitting={false}
          onBack={jest.fn()}
          onClose={jest.fn()}
          onConfirm={jest.fn()}
          selectedCount={42}
          suppressedCount={3}
          unavailableCount={2}
          estimatedCostLabel="Provider cost not metered"
          quoteExpiresAt="2026-09-02T21:05:00.000Z"
          audienceReason="They follow your brand"
          disabledReason={null}
        />,
      );
    });
    const output = renderedText(tree.toJSON()).replace(/\s+/g, " ");
    expect(output).toContain("Ready to send");
    expect(output).toContain("They follow your brand");
    expect(output).not.toContain("Names only");
    expect(output).toMatch(/SELECTED POOL.*42/);
    expect(output).toMatch(/BY EMAIL.*37/);
    expect(output).not.toMatch(/reachable/i);
    expect(output).toMatch(/SKIPPED.*5/);
    expect(output).toMatch(/ESTIMATED COST.*Provider cost not metered/);
    expect(output).toContain(
      "The price and reach below are locked to this preview. Nothing sends until you tap Send now.",
    );
    expect(output).toContain(
      "Suppressed and unavailable people are skipped automatically. You are charged only for people who get it.",
    );
    expect(output).toContain(
      "Preview refreshed just now · Valid for 5 minutes",
    );
  });
});
