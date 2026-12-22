/**
 * #4892 — "Didn't get it" on the campaign screen, mounted for real.
 *
 * Run: npx jest --config jest.issue1780.render.cjs --maxWorkers=2 issue_4892_not_delivered
 *
 * - SMS, push and email each list who the method did not reach: the brand's
 *   own people by name with one plain reason, followers as one unnamed line
 *   with no reason (I-4273-SKIPPED-LINE-GIVES-NO-REASON).
 * - No phone number and no email address anywhere in the tree.
 * - Nothing missed, or a campaign with no sealed targets: no section.
 * - Loading, and a failed read with Try again.
 * - The list reads on the dark canvas and on the light (paper) Host theme.
 *
 * FAILS ON REVERT: remove the list from [id].tsx, show a reason for a
 * follower, or show a raw code instead of the approved line.
 */
import React from "react";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer");
const { act } = TestRenderer;

const mockRouteId = { current: "48920000-0000-4000-8000-0000000000c2" };
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({ id: mockRouteId.current }),
}));
jest.mock("../../../../../src/services/supabase", () => ({ supabase: {} }));
jest.mock("../compose", () => require("../../../../../src/components/marketing/SentCampaignPreviews"));
jest.mock("../../../../../src/components/ui/EmptyState", () => {
  const ReactModule = require("react");
  const { Text } = require("react-native");
  return {
    EmptyState: (props: { title: string; description?: string }) =>
      ReactModule.createElement(Text, null, `${props.title} ${props.description ?? ""}`),
  };
});
jest.mock("../../../../../src/hooks/useStickyFooterOffset", () => ({ useStickyFooterOffset: () => 24 }));
jest.mock("../../../../../src/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ isWideDesktop: false, isWeb: false, width: 390 }),
}));
let mockGroupState: Record<string, unknown> = {};
// [TEST-MOD #4962] the report also reads how far a gradually sent email has got; these sends are not paced.
jest.mock("../../../../../src/hooks/marketing/useEmailDeliverability", () => ({
  useCampaignSendProgress: () => ({ data: null, hasResolved: true }),
}));
jest.mock("../../../../../src/hooks/marketing/useCampaignGroupView", () => ({
  useCampaignGroupView: () => mockGroupState,
}));
jest.mock("../../../../../src/hooks/marketing/useCampaignReport", () => ({
  useCampaignReport: (id: string | null) => (id === null
    ? { data: undefined, isLoading: false, isError: false, hasResolved: false, refetch: jest.fn() }
    : {
      data: {
        campaign: { audience_name_snapshot: "Your Book" },
        recipientStats: {
          total: 7, queued: 0, accepted: 5, delivered: 0, opened: 0, trackedDelivered: 0, preview_skipped: 0,
          failed: 2, bounced: 0, complained: 0, unsubscribed: 0, clicked: 0,
          hasDeliveryCoverage: false, hasOpenCoverage: false, deliveryHealthy: true, openHealthy: true,
        },
        clickStats: { total_clicks: 0, unique_clickers: 0, top_links: [] },
        recipients: [
          { id: "r1", recipient_email: "chidi@example.test", status: "bounced", sent_at: null, click_count: 0,
            failure_reason: "resend_bounce:MailboxFull", delivered_at: null, opened_at: null },
        ],
      },
      isLoading: false, isError: false, hasResolved: true, refetch: jest.fn(),
    }),
}));
jest.mock("../../../../../src/hooks/marketing/useCampaignFailureReason", () => ({
  useCampaignFailureReason: () => null,
}));
const mockNotDeliveredFor = jest.fn();
const mockRefetch = jest.fn(async () => undefined);
jest.mock("../../../../../src/hooks/marketing/useCampaignNotDelivered", () => ({
  useCampaignNotDelivered: (id: string | null) => mockNotDeliveredFor(id),
}));

import CampaignReportRoute from "../[id]";
import { CampaignNotDeliveredList } from "../../../../../src/components/marketing/CampaignNotDeliveredList";
import { DARK_THEME, LIGHT_THEME } from "../../../../../src/hooks/useHostTheme";
import type { NotDeliveredRow } from "../../../../../src/services/marketing/marketingReportService";

const HEAD = "48920000-0000-4000-8000-0000000000c1";
const SMS = "48920000-0000-4000-8000-0000000000c2";
const PUSH = "48920000-0000-4000-8000-0000000000c3";

const member = (over: Record<string, unknown>) => ({
  campaignId: HEAD, channel: "email", status: "sent", name: "Winter Social", isHead: false,
  createdAt: "2026-12-14T17:00:00Z", updatedAt: "2026-12-14T18:04:00Z",
  scheduledFor: null, sentAt: "2026-12-14T18:04:00Z",
  payload: { kind: "email", subject: "Doors at 9", body_html: "<p>Doors at 9</p>", body_text: "" },
  snapshot: null, push: null, sms: null, cost: null,
  ...over,
});
const blast = () => [
  member({ campaignId: HEAD, isHead: true }),
  member({ campaignId: SMS, channel: "sms", payload: { kind: "sms", body: "Doors at 9" },
    sms: { segmentsSent: 5, messagesAccepted: 5, deferred: 0 } }),
  member({ campaignId: PUSH, channel: "push", payload: { kind: "push", body: "Doors at 9" },
    push: { queued: 0, sent: 3, failed: 0, skipped: 2 } }),
];
const ready = () => {
  mockGroupState = {
    data: { groupId: HEAD, focusCampaignId: SMS, brand: { name: "Harmattan Club", slug: "harmattan-club", coverUrl: null }, members: blast() },
    isLoading: false, isError: false, notFound: false, hasResolved: true, refetch: jest.fn(),
  };
};

const ROWS: Record<string, NotDeliveredRow[]> = {
  [SMS]: [
    { displayName: "Adaeze Okafor", channel: "sms", status: "failed", reasonCode: "invalid_recipient", kind: "known" },
    { displayName: null, channel: "sms", status: "failed", reasonCode: null, kind: "wider" },
  ],
  [PUSH]: [
    { displayName: "Kemi Bello", channel: "push", status: "skipped", reasonCode: "no_device", kind: "known" },
    { displayName: null, channel: "push", status: "skipped", reasonCode: null, kind: "wider" },
    { displayName: null, channel: "push", status: "skipped", reasonCode: null, kind: "wider" },
  ],
  [HEAD]: [
    { displayName: "Chidi Eze", channel: "email", status: "bounced", reasonCode: "resend_bounce:MailboxFull", kind: "known" },
  ],
};
const resolved = (rows: NotDeliveredRow[] | undefined) => ({
  data: rows, isError: false, hasResolved: rows !== undefined, refetch: mockRefetch,
});

const treeText = (value: unknown): string => {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(treeText).join(" ");
  if (value && typeof value === "object" && "children" in value) {
    return treeText((value as { children?: unknown }).children);
  }
  return "";
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mount = async (element: React.ReactElement = <CampaignReportRoute />): Promise<any> => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let renderer: any;
  await act(async () => { renderer = TestRenderer.create(element); });
  await act(async () => { await Promise.resolve(); });
  return renderer;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tab = (renderer: any, label: string) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  renderer.root.findAll((node: any) => node.props.accessibilityRole === "tab" && node.props.accessibilityLabel === `Show ${label}`)[0];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const byTestId = (renderer: any, id: string) => renderer.root.findAll((node: any) => node.props.testID === id);
const NO_CONTACT = /(\+?\d[\d\s()-]{6,}\d|@|\*\*)/;

beforeEach(() => {
  mockRouteId.current = SMS;
  mockRefetch.mockClear();
  mockNotDeliveredFor.mockReset();
  mockNotDeliveredFor.mockImplementation((id: string | null) => resolved(id === null ? undefined : ROWS[id] ?? []));
  ready();
});

describe("#4892 Didn't get it on every tab", () => {
  it("SMS: the Book guest by name with the plain reason; the follower unnamed, no reason", async () => {
    const renderer = await mount();
    const text = treeText(renderer.toJSON());
    expect(text).toContain("Didn't get it · 2");
    expect(text).toContain("Adaeze Okafor");
    expect(text).toContain("Their phone number doesn't look right.");
    expect(text).toContain("Someone from your wider audience");
    expect(text).toContain("No reason shown for people you only know as followers.");
    expect(text).not.toContain("invalid_recipient");
    expect(mockNotDeliveredFor).toHaveBeenLastCalledWith(SMS);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const labels = renderer.root.findAll((node: any) => typeof node.props.accessibilityLabel === "string")
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((node: any) => node.props.accessibilityLabel as string);
    expect(labels).toContain("Adaeze Okafor. Their phone number doesn't look right.");
  });

  it("push: named Book person, and the followers folded into one unnamed line", async () => {
    const renderer = await mount();
    act(() => tab(renderer, "Push · Sent").props.onPress());
    const text = treeText(renderer.toJSON());
    expect(text).toContain("Didn't get it · 3");
    expect(text).toContain("Kemi Bello");
    expect(text).toContain("They don't have the Mingla app, so push couldn't reach them.");
    expect(text).toContain("2 people from your wider audience");
    expect(mockNotDeliveredFor).toHaveBeenLastCalledWith(PUSH);
  });

  it("email: name and plain reason instead of a masked address and a raw code", async () => {
    const renderer = await mount();
    act(() => tab(renderer, "Email · Sent").props.onPress());
    const text = treeText(renderer.toJSON());
    expect(text).toContain("Chidi Eze");
    expect(text).toContain("Their inbox is full. Email didn't land.");
    expect(text).not.toContain("resend_bounce");
    expect(text).not.toContain("Reason:");
    expect(text).not.toContain("chi**@example.test");
  });

  it("no phone number or email address anywhere on any tab", async () => {
    const renderer = await mount();
    for (const label of ["SMS · Sent", "Push · Sent", "Email · Sent"]) {
      act(() => tab(renderer, label).props.onPress());
      const listText = byTestId(renderer, "campaign-not-delivered")
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((node: any) => treeText(node.children)).join(" ");
      expect(listText.length).toBeGreaterThan(0);
      expect(listText).not.toMatch(NO_CONTACT);
    }
  });

  it("nothing missed, or an old campaign with no sealed targets: no section", async () => {
    mockNotDeliveredFor.mockImplementation(() => resolved([]));
    let text = treeText((await mount()).toJSON());
    expect(text).not.toContain("Didn't get it");
    mockNotDeliveredFor.mockImplementation(() => resolved([
      { displayName: null, channel: "sms", status: "failed", reasonCode: "sms_unpriced_country", kind: "unlinked" },
    ]));
    text = treeText((await mount()).toJSON());
    expect(text).not.toContain("Didn't get it");
  });

  it("loading shows a spinner; a failed read says so and Try again refetches", async () => {
    mockNotDeliveredFor.mockImplementation(() => ({ data: undefined, isError: false, hasResolved: false, refetch: mockRefetch }));
    let renderer = await mount();
    expect(byTestId(renderer, "campaign-not-delivered-loading").length).toBeGreaterThan(0);
    mockNotDeliveredFor.mockImplementation(() => ({ data: undefined, isError: true, hasResolved: true, refetch: mockRefetch }));
    renderer = await mount();
    expect(treeText(renderer.toJSON())).toContain("Couldn't load who didn't get it.");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const retry = renderer.root.findAll((node: any) => node.props.accessibilityLabel === "Try loading who didn't get it again" && node.props.onPress)[0];
    act(() => retry.props.onPress());
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it("a draft is not read at all", async () => {
    mockGroupState = {
      data: { groupId: SMS, focusCampaignId: SMS, brand: { name: "Harmattan Club", slug: "harmattan-club", coverUrl: null },
        members: [member({ campaignId: SMS, channel: "sms", status: "draft", sentAt: null, isHead: true })] },
      isLoading: false, isError: false, notFound: false, hasResolved: true, refetch: jest.fn(),
    };
    const text = treeText((await mount()).toJSON());
    expect(text).not.toContain("Didn't get it");
    expect(mockNotDeliveredFor).toHaveBeenLastCalledWith(null);
  });
});

describe("#4892 the list in both Host themes", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const styleOf = (renderer: any, text: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const node = renderer.root.findAll((n: any) => n.type === "Text" && treeText(n.props.children) === text)[0];
    return Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean));
  };

  it.each([
    ["dark", DARK_THEME],
    ["light (paper)", LIGHT_THEME],
  ])("%s: card, name and reason take the theme's own surface and text", async (_label, theme) => {
    const renderer = await mount(
      <CampaignNotDeliveredList rows={ROWS[SMS]} hasResolved isError={false} onRetry={jest.fn()} theme={theme} />,
    );
    const card = byTestId(renderer, "campaign-not-delivered")[0];
    const cardStyle = Object.assign({}, ...[card.props.style].flat(Infinity).filter(Boolean));
    expect(cardStyle.backgroundColor).toBe(theme.neutralFill);
    expect(cardStyle.borderColor).toBe(theme.line);
    expect(styleOf(renderer, "Adaeze Okafor").color).toBe(theme.text1);
    expect(styleOf(renderer, "Their phone number doesn't look right.").color).toBe(theme.text2);
    // Name text is never the card colour (it would vanish).
    expect(styleOf(renderer, "Adaeze Okafor").color).not.toBe(cardStyle.backgroundColor);
  });
});
