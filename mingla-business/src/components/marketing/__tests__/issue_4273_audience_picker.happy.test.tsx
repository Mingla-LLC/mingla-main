// #4273 wave B — the audience picker: same sheet, tick boxes, a de-duplicated Done.
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../ui/Sheet", () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: unknown }) => (visible ? children : null),
}));
jest.mock("../../ui/Skeleton", () => ({ Skeleton: () => null }));
jest.mock("lucide-react-native", () => {
  const icon = () => null;
  return { Check: icon, Lock: icon, Plus: icon };
});
jest.mock("../../ui/useShareNetworkState", () => ({ useShareNetworkState: () => true }));
jest.mock("../../../features/phone-contacts/canUsePhoneContacts", () => ({ useCanUsePhoneContacts: () => false }));
jest.mock("../../../features/phone-contacts/LazyPhoneContactsFlow", () => ({ LazyPhoneContactsFlow: () => null }));

const mockFrom = jest.fn((table: string) => ({
  select: () =>
    table === "orders"
      ? {
          in: () => ({
            eq: async () => ({
              data: [{ event_id: "e1", events: { id: "e1", title: "Highlife", brand_id: "brand-1" } }],
              error: null,
            }),
          }),
        }
      : { eq: async () => ({ data: [], error: null }) },
}));
jest.mock("../../../services/supabase", () => ({ supabase: { from: (table: string) => mockFrom(table) } }));
// [TEST-MOD-APPROVED #4596] event rows come from the server's discovery RPC
// (biz_marketing_event_audiences_v1), not the orders scan; mock its answer.
// #4764 C6: the picker also reads "Invited to {event}" rows
// (biz_marketing_event_invitee_audiences_v1). Default: none, so the #4273
// cases keep their rows; the #4764 block below sets its own answers.
const mockInvitees = jest.fn(async (): Promise<unknown[]> => []);
jest.mock("../../../services/marketing/marketingAudienceService", () => ({
  listEventAudiences: jest.fn(async () => [
    { eventId: "e1", title: "Highlife", eventType: "event", name: "Buyers of Highlife", startsAt: null,
      buyerCount: 1, guestCount: 0, peopleCount: 1, pendingReviewCount: 0 },
  ]),
}));
jest.mock("../../../services/marketing/eventInviteeAudienceService", () => ({
  listEventInviteeAudiences: () => mockInvitees(),
}));
jest.mock("../../../services/marketing/marketingCampaignService", () => ({
  getOrCreateMarketingBookAudience: jest.fn(async () => ({ audienceId: "book-audience", activeBookTotal: 3 })),
}));
jest.mock("../../../services/marketing/manualGroupService", () => ({
  listManualGroups: jest.fn(async () => [
    { groupId: "g1", name: "VIP", memberCount: 2 },
    { groupId: "g2", name: "Empty group", memberCount: 0 },
  ]),
}));
const mockSummary = jest.fn(async (input: { sources: readonly string[] }) => ({
  // A real overlap: the sum of the rows would be 3 + 1 = 4.
  peopleCount: input.sources.length === 0 ? 0 : 3,
  sources: [],
  followersTotal: 1,
  followersAlsoInBook: 1,
}));
jest.mock("../../../services/marketing/marketingCombinedAudienceService", () => ({
  getCombinedAudienceSummary: (input: { sources: readonly string[] }) => mockSummary(input),
}));

import { AudiencePickerSheet, type AudienceOption } from "../AudiencePickerSheet";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => any;
  act: (callback: () => void | Promise<void>) => void | Promise<void>;
};

const text = (node: any): string => {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(text).join(" ");
  return node && typeof node === "object" ? text(node.children ?? []) : "";
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 230));

const REACH = {
  // The reach snapshot leaves Book people out, so it reads 0 for this follower.
  followers: { count: 0, state: "ready" as const, enabled: true },
  extended: { count: 0, state: "ready" as const, enabled: true },
};

const mounted: any[] = [];
afterEach(async () => {
  await TestRenderer.act(async () => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

async function mount(onDone: (options: AudienceOption[]) => void, onClose = jest.fn(), selectedKeys: string[] = [], reach: unknown = REACH, eventAudiencesAllowed?: boolean) {
  let tree: any;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      <AudiencePickerSheet
        visible
        actorId="actor-1"
        brandId="brand-1"
        brandName="Harmattan"
        selectedAudienceId={null}
        onClose={onClose}
        onSelect={jest.fn()}
        bookBlastEnabled
        manualGroupsEnabled
        circleAudienceEnabled
        circleReach={reach as typeof REACH}
        multiSelect={{ selectedKeys, onDone }}
        eventAudiencesAllowed={eventAudiencesAllowed}
      />,
    );
  });
  await TestRenderer.act(async () => { await settle(); });
  await TestRenderer.act(async () => { await settle(); });
  mounted.push(tree);
  return tree;
}
// #4962 — a row's spoken label is "{name}, {count}. {line}."
const row = (tree: any, name: string) =>
  tree.root.findAll(
    (node: any) =>
      node.props.accessibilityRole === "checkbox" &&
      typeof node.props.accessibilityLabel === "string" &&
      (node.props.accessibilityLabel.startsWith(`${name},`) || node.props.accessibilityLabel.startsWith(`${name}.`)) &&
      node.props.onPress,
  )[0];
const done = (tree: any) => tree.root.findByProps({ testID: "audience-picker-done", accessibilityRole: "button" });

describe("#4596 fix pass 2 event rows follow the server's rank rule", () => {
  it("a role below event_manager sees no event row (the server would refuse it at quote)", async () => {
    const hidden = text((await mount(jest.fn(), jest.fn(), [], REACH, false)).toJSON());
    expect(hidden).not.toContain("Buyers of Highlife");
    expect(hidden).toContain("All buyers of Harmattan");
    const shown = text((await mount(jest.fn(), jest.fn(), [], REACH, true)).toJSON());
    expect(shown).toContain("Buyers of Highlife");
  });
});

describe("#4273 audience picker", () => {
  beforeEach(() => mockSummary.mockClear());

  it("#4962: three plain sections, one privacy line, no retired words", async () => {
    const tree = await mount(jest.fn());
    const out = text(tree.toJSON()).replace(/\s+/g, " ");
    expect(out).toContain("Who gets this?");
    expect(out).toContain("Tick as many as you like. Nobody gets it twice.");
    expect(out).toMatch(/Your audience.*Your Book.*Followers.*Friends of your followers.*Saved groups.*Empty group.*VIP.*Past events.*Buyers of Highlife.*All buyers of Harmattan/);
    expect(out).toContain("You see names and totals. Contact details stay private.");
    expect(out).not.toMatch(/Mingla reach|Names only|Consent controlled|also in Your Book|reachable|Choose who gets this/);
    expect(row(tree, "Your Book").props.accessibilityRole).toBe("checkbox");
  });

  it("a follower who is also in the Book still counts on the Followers row", async () => {
    const tree = await mount(jest.fn());
    const out = text(tree.toJSON());
    expect(row(tree, "Followers").props.accessibilityLabel).toBe("Followers, 1 person. Follow Harmattan on Mingla.");
    expect(row(tree, "Followers").props.accessibilityState.disabled).toBe(false);
    expect(out).not.toContain("No followers yet");
  });

  it("empty groups say why they are empty and cannot be ticked", async () => {
    const tree = await mount(jest.fn());
    const out = text(tree.toJSON());
    expect(out).toContain("This grows as more people follow you");
    expect(out).toContain("No one in this group yet");
    expect(row(tree, "Friends of your followers").props.accessibilityState.disabled).toBe(true);
    expect(row(tree, "Empty group").props.accessibilityState.disabled).toBe(true);
  });

  it("a tap ticks and the sheet stays open; Done shows the server's total, not a sum", async () => {
    const onClose = jest.fn();
    const onDone = jest.fn();
    const tree = await mount(onDone, onClose);
    expect(text(tree.toJSON())).toContain("Pick at least one group");
    await TestRenderer.act(async () => {
      row(tree, "Your Book").props.onPress();
      row(tree, "Followers").props.onPress();
    });
    await TestRenderer.act(async () => { await settle(); });
    expect(onClose).not.toHaveBeenCalled();
    expect(row(tree, "Your Book").props.accessibilityState.checked).toBe(true);
    expect(text(tree.toJSON())).toContain("Done · 3 people");
    expect(text(tree.toJSON())).not.toContain("Done · 4 people");
    expect(mockSummary).toHaveBeenCalledWith(expect.objectContaining({
      sources: expect.arrayContaining(["book", "followers"]),
    }));
    await TestRenderer.act(async () => done(tree).props.onPress());
    expect(onDone.mock.calls[0][0].map((option: AudienceOption) => option.name)).toEqual(["Your Book", "Followers"]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Select all takes every group that has people, and only those", async () => {
    const onDone = jest.fn();
    const tree = await mount(onDone);
    await TestRenderer.act(async () => {
      tree.root.findByProps({ testID: "audience-picker-select-all", accessibilityRole: "button" }).props.onPress();
    });
    await TestRenderer.act(async () => { await settle(); });
    await TestRenderer.act(async () => done(tree).props.onPress());
    expect(onDone.mock.calls[0][0].map((option: AudienceOption) => option.name)).toEqual([
      "Your Book", "Followers", "VIP", "Buyers of Highlife", "All buyers of Harmattan",
    ]);
    expect(text(tree.toJSON())).toContain("Clear all");
  });

  it("a failed count never falls back to a sum; the host can still go on", async () => {
    mockSummary.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
    const tree = await mount(jest.fn(), jest.fn(), ["book"]);
    const out = text(tree.toJSON());
    expect(out).toMatch(/\bDone\b/);
    expect(out).not.toMatch(/Done · \d/);
    expect(done(tree).props.accessibilityState.disabled).toBe(false);
  });

  it("a tick on a row that went unavailable is not counted and not handed back", async () => {
    const onDone = jest.fn();
    const tree = await mount(onDone, jest.fn(), ["followers", "group:g1"], {
      ...REACH,
      followers: { count: 2, state: "unavailable", enabled: true, reasonCode: "refresh_failed" },
    });
    expect(row(tree, "Followers").props.accessibilityState.checked).toBe(false);
    expect(row(tree, "Followers").props.accessibilityLabel).toBe("Followers. Couldn’t count right now.");
    const counted = mockSummary.mock.calls.map(([input]) => input.sources).filter((keys) => keys.length > 0);
    expect(counted.at(-1)).toEqual(["group:g1"]);
    await TestRenderer.act(async () => done(tree).props.onPress());
    expect(onDone.mock.calls[0][0].map((option: AudienceOption) => option.name)).toEqual(["VIP"]);
  });

  it("a picked row still checking its reach holds Done rather than dropping it", async () => {
    const tree = await mount(jest.fn(), jest.fn(), ["followers", "group:g1"], {
      ...REACH,
      followers: { count: null, state: "loading", enabled: true },
    });
    expect(done(tree).props.accessibilityState.disabled).toBe(true);
    expect(text(tree.toJSON())).toContain("Counting…");
  });

  it("the tick-box sheet takes the tall snap so the rows have room", async () => {
    const tree = await mount(jest.fn());
    expect(tree.root.findAll((node: any) => node.props.snapPoint === "full").length).toBeGreaterThan(0);
  });

  it("reopens with what the composer already holds", async () => {
    const tree = await mount(jest.fn(), jest.fn(), ["group:g1"]);
    expect(row(tree, "VIP").props.accessibilityState.checked).toBe(true);
    expect(row(tree, "Your Book").props.accessibilityState.checked).toBe(false);
  });
});

describe("#4764 C6 invitee rows never take the picker down", () => {
  afterEach(() => mockInvitees.mockReset().mockImplementation(async () => []));

  it("shows an \"Invited to {event}\" row when the read answers", async () => {
    mockInvitees.mockImplementation(async () => [{ eventId: "e2", title: "Garden Party", inviteeCount: 4 }]);
    const out = text((await mount(jest.fn(), jest.fn(), [], REACH, true)).toJSON());
    expect(out).toContain("Invited to Garden Party");
    expect(out).not.toContain("Couldn't load audiences");
  });

  it("a refused invitee read leaves only those rows out", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    mockInvitees.mockImplementation(async () => { throw new Error("permission denied"); });
    // Garden Party would show if the read had answered (case above).
    const out = text((await mount(jest.fn(), jest.fn(), [], REACH, true)).toJSON());
    expect(out).not.toContain("Couldn't load audiences");
    expect(out).not.toContain("Invited to Garden Party");
    expect(out).toContain("All buyers of Harmattan");
    expect(out).toContain("Buyers of Highlife");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("a read that throws before it starts leaves only those rows out", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    mockInvitees.mockImplementation(() => { throw new TypeError("not a function"); });
    const out = text((await mount(jest.fn(), jest.fn(), [], REACH, true)).toJSON());
    expect(out).not.toContain("Couldn't load audiences");
    expect(out).toContain("VIP");
    warn.mockRestore();
  });
});
