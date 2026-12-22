// #4962 — inbox-safe campaigns, mounted for real: the pause and warning banners (light and dark), the
// "Sending · X of Y" row and bar, the big-send block, People counts, the bounced note and the composer's
// footer caption; Cancel → "Stop sending?" on a gradual send and the "Stopped" row; the preview's From
// address. Mocked at the boundaries only: the data hooks and the router.
import React from "react";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer");
const { act } = TestRenderer;

const mockPush = jest.fn();
// #4972 — the deliverability components load on intent through LazyDeliverability (one chunk);
// these suites test the components, so they render them synchronously. The lazy wrappers'
// own loading is covered by the last describe in this file.
jest.mock("../deliverability/LazyDeliverability", () => {
  const ui = jest.requireActual("../deliverability/deliverabilityUi");
  return {
    LazyBrandEmailHealthBanner: ui.BrandEmailHealthBanner,
    LazyCampaignSendingMeta: ui.CampaignSendingMeta,
    LazySendProgressBar: ui.SendProgressBar,
    LazyPeopleEmailHealthCard: ui.PeopleEmailHealthCard,
    LazyPersonEmailStatusNote: ui.PersonEmailStatusNote,
    LazyPacedSendReviewBlock: ui.PacedSendReviewBlock,
  };
});

jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("../../../services/supabase", () => ({ supabase: {} }));

const mockHealth = { current: undefined as unknown };
const mockProgress = { current: undefined as unknown };
const mockListHealth = { current: undefined as unknown };
const mockStatus = { current: undefined as unknown };
jest.mock("../../../hooks/marketing/useEmailDeliverability", () => ({
  useBrandEmailHealth: () => ({ data: mockHealth.current, hasResolved: true }),
  useCampaignSendProgress: () => ({ data: mockProgress.current, hasResolved: true }),
  useBrandEmailListHealth: () => ({ data: mockListHealth.current, hasResolved: true }),
  useBrandPeopleEmailStatus: () => ({ data: mockStatus.current }),
}));
jest.mock("../../../hooks/useCurrentBrand", () => ({ useCurrentBrand: () => ({ id: "00000000-0000-4000-8000-0000000000b1" }) }));

import { BrandEmailHealthBanner } from "../deliverability/BrandEmailHealthBanner";
import { EmailHealthBanner } from "../deliverability/EmailHealthBanner";
import { PeopleEmailHealthCard } from "../deliverability/PeopleEmailHealthCard";
import { PersonEmailStatusNote } from "../deliverability/PersonEmailStatusNote";
import { SendProgressBar } from "../deliverability/SendProgressBar";
import { PacedSendReviewBlock } from "../deliverability/PacedSendReviewBlock";
import { CampaignCard } from "../CampaignCard";
import { OverviewRecentCampaignRow } from "../OverviewRecentCampaignRow";
import { OverviewMetricCard } from "../OverviewMetricCard";
import { EmailPreviewPane } from "../EmailPreviewPane";
import { color } from "../../../constants/designSystem";
import { HELP_SUPPORT_PERSON_ROUTE } from "../../../constants/supportHostFacing";
import { DARK_PALETTE, LIGHT_PALETTE } from "../deliverability/deliverabilityPalette";
import { groupCampaignRows } from "../../../features/marketing/campaignListGroups";
import type { MarketingCampaignRow } from "../../../types/marketing";

const text = (node: any): string => {
  if (node === null || node === undefined) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(text).join(" ");
  return typeof node === "object" ? text(node.children ?? []) : "";
};
const mounted: any[] = [];
function mount(node: React.ReactElement): any {
  let tree: any;
  act(() => {
    tree = TestRenderer.create(node);
  });
  mounted.push(tree);
  return tree;
}
const find = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === "string");
const press = (tree: any, testID: string): void => {
  const target = tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.props.onPress === "function")[0];
  act(() => target.props.onPress());
};
const flat = (style: unknown): Record<string, any> => Object.assign({}, ...[style].flat(5).filter(Boolean));

beforeEach(() => {
  mockPush.mockReset();
  mockHealth.current = undefined;
  mockProgress.current = undefined;
  mockListHealth.current = undefined;
  mockStatus.current = undefined;
});
afterEach(() => {
  while (mounted.length > 0) act(() => mounted.pop().unmount());
});

const BRAND = "00000000-0000-4000-8000-0000000000b1";
const HELD = { state: "held", metric: "unsubscribe", heldSince: "2026-12-18T14:05:00Z", waitingCampaigns: 2 } as const;
const WARN = { state: "warning", metric: "unsubscribe", heldSince: null, waitingCampaigns: 0 } as const;

describe("3 · the warning and the pause", () => {
  it("nothing for a healthy brand", () => {
    const tree = mount(<BrandEmailHealthBanner brandId={BRAND} brandName="Harmattan Club" />);
    expect(tree.toJSON()).toBeNull();
    mockHealth.current = { state: "ok", metric: null, heldSince: null, waitingCampaigns: 0 };
    const again = mount(<BrandEmailHealthBanner brandId={BRAND} brandName="Harmattan Club" />);
    expect(again.toJSON()).toBeNull();
  });

  it.each([["dark"], ["light"]] as const)("the warning, %s: calm, tips expand in place, no support button", (scheme) => {
    const tree = mount(<EmailHealthBanner health={WARN} brandName="Harmattan Club" onContactSupport={jest.fn()} scheme={scheme} />);
    const words = text(tree.toJSON());
    expect(words).toContain("Your recent emails are getting more unsubscribes than usual.");
    expect(words).toContain("Sending fewer, more relevant emails helps them land in inboxes.");
    expect(words).toContain("How to fix it");
    expect(words).not.toContain("Contact support");
    expect(words).not.toContain("Send less often");
    const button = find(tree, "email-health-banner-how-to-fix")[0];
    expect(button.props.accessibilityState).toEqual({ expanded: false });
    press(tree, "email-health-banner-how-to-fix");
    const open = text(tree.toJSON());
    expect(open).toContain("Send less often to the same guests. One promo a week is plenty.");
    expect(open).toContain("Only add people who asked to hear from you.");
    expect(find(tree, "email-health-banner-how-to-fix")[0].props.accessibilityState).toEqual({ expanded: true });
    const palette = scheme === "light" ? LIGHT_PALETTE : DARK_PALETTE;
    const card = find(tree, "email-health-banner-warning")[0];
    expect(flat(card.props.style).backgroundColor).toBe(palette.warnFill);
  });

  it("the warning names the metric that tripped", () => {
    const bounce = mount(<EmailHealthBanner health={{ ...WARN, metric: "bounce" }} brandName={null} onContactSupport={jest.fn()} />);
    expect(text(bounce.toJSON())).toContain("more bounces than usual");
    const spam = mount(<EmailHealthBanner health={{ ...WARN, metric: "complaint" }} brandName={null} onContactSupport={jest.fn()} />);
    expect(text(spam.toJSON())).toContain("a few spam reports");
  });

  it.each([["dark"], ["light"]] as const)("the pause, %s: names the brand, reassures, Contact support opens Messages", (scheme) => {
    mockHealth.current = HELD;
    const tree = mount(<BrandEmailHealthBanner brandId={BRAND} brandName="Harmattan Club" scheme={scheme} />);
    const words = text(tree.toJSON());
    expect(words).toContain("Email campaigns are paused while Mingla reviews Harmattan Club.");
    expect(words).toContain("Too many people unsubscribed from, or couldn't receive, your recent emails.");
    expect(words).toContain("Ticket emails, texts and push still go out.");
    expect(words).toContain("Contact support");
    expect(words).not.toMatch(/@|support@/);
    press(tree, "email-health-banner-contact-support");
    expect(mockPush).toHaveBeenCalledWith(HELP_SUPPORT_PERSON_ROUTE);
    const card = find(tree, "email-health-banner-held")[0];
    expect(flat(card.props.style).backgroundColor).toBe((scheme === "light" ? LIGHT_PALETTE : DARK_PALETTE).holdFill);
  });

  it("the composer's compact pause drops the reason paragraph and keeps the button", () => {
    const tree = mount(<EmailHealthBanner health={HELD} brandName="Harmattan Club" onContactSupport={jest.fn()} compact />);
    const words = text(tree.toJSON());
    expect(words).not.toContain("Too many people unsubscribed");
    expect(words).toContain("Ticket emails, texts and push still go out.");
    expect(words).toContain("Contact support");
  });

  it("#4972 a control label is never clamped: it wraps inside the card instead of ellipsising", () => {
    const tree = mount(<EmailHealthBanner health={HELD} brandName="Harmattan Club" onContactSupport={jest.fn()} />);
    const label = tree.root.findAll((n: any) => n.type === "Text" && text(n.props.children) === "Contact support")[0];
    expect(label.props.numberOfLines).toBeUndefined();
    const button = find(tree, "email-health-banner-contact-support")[0];
    expect(flat(button.props.style).maxWidth).toBe("100%");
  });
});

describe("2 · honest progress", () => {
  const rows = (over: Partial<MarketingCampaignRow> & Record<string, unknown> = {}): MarketingCampaignRow[] => [
    {
      id: "00000000-0000-4000-8000-0000000000c1",
      account_id: "a",
      brand_id: BRAND,
      audience_id: "x",
      template_id: null,
      name: "Rooftop Sessions is back",
      channel: "email",
      channel_payload: {},
      status: "scheduled",
      scheduled_for: "2026-12-19T10:00:00Z",
      sent_at: null,
      recipient_count: 3800,
      created_at: "2026-12-19T09:00:00Z",
      updated_at: "2026-12-19T09:00:00Z",
      paced_at: "2026-12-19T10:05:00Z",
      held_at: null,
      ...over,
    } as unknown as MarketingCampaignRow,
  ];
  const sendingProgress = {
    sent: 1240,
    total: 3800,
    waitingPaced: 2560,
    waitingHeld: 0,
    skippedUndeliverable: 12,
    notSentEventStarted: 0,
    notSentStopped: 0,
    pacedAt: "2026-12-19T10:05:00Z",
    heldAt: null,
    stoppedAt: null as string | null,
    eta: new Date(Date.now() + 3 * 3600 * 1000).toISOString(),
  };
  const card = (data: MarketingCampaignRow[], extra: Record<string, unknown> = {}) => (
    <CampaignCard
      group={groupCampaignRows(data)[0]}
      onResume={jest.fn()}
      onCancel={jest.fn()}
      onDelete={jest.fn()}
      onOpenReport={jest.fn()}
      {...extra}
    />
  );

  it("a partly sent paced campaign says Sending, with a bar, never 'Scheduled for'", () => {
    mockProgress.current = sendingProgress;
    const tree = mount(card(rows()));
    const words = text(tree.toJSON());
    expect(words).toMatch(/Sending · 1,240 of 3,800 · done by about /);
    expect(words).not.toMatch(/Scheduled for/);
    expect(words).not.toContain("Cancel");
    const bar = find(tree, "campaign-meta-bar")[0];
    expect(bar.props.accessibilityRole).toBe("progressbar");
    expect(bar.props.accessibilityLabel).toBe("Sent 1,240 of 3,800");
    expect(bar.props.accessibilityValue).toEqual({ min: 0, max: 3800, now: 1240 });
  });

  it("while the count loads the row keeps its ordinary line", () => {
    const tree = mount(card(rows()));
    expect(text(tree.toJSON())).toMatch(/Scheduled for/);
  });

  it("a plain scheduled campaign is unchanged: Scheduled for, and Cancel", () => {
    const tree = mount(card(rows({ paced_at: null })));
    expect(text(tree.toJSON())).toMatch(/Scheduled for/);
    expect(text(tree.toJSON())).toContain("Cancel");
    expect(find(tree, "campaign-meta-bar")).toHaveLength(0);
  });

  it("a paused brand's due campaign reads Paused, with the review words", () => {
    mockProgress.current = { ...sendingProgress, sent: 0, waitingPaced: 0, waitingHeld: 3800, pacedAt: null, heldAt: "2026-12-19T10:05:00Z", eta: null };
    const tree = mount(card(rows({ paced_at: null, held_at: "2026-12-19T10:05:00Z" }), { brandHeld: true }));
    expect(text(tree.toJSON())).toContain("Paused · sends when the review is done");
    expect(text(tree.toJSON())).not.toMatch(/Scheduled for/);
    const meta = find(tree, "campaign-meta-paused")[0];
    expect(meta.props.accessibilityLabel).toBe("Paused campaign Rooftop Sessions is back, sends when the review is done");
  });

  it("a campaign stopped partway reads Paused · n of m sent", () => {
    mockProgress.current = { ...sendingProgress, waitingPaced: 0, waitingHeld: 2560, heldAt: "2026-12-19T10:05:00Z", eta: null };
    const tree = mount(card(rows({ status: "sending", held_at: "2026-12-19T10:05:00Z" }), { brandHeld: true }));
    expect(text(tree.toJSON())).toContain("Paused · 1,240 of 3,800 sent");
  });

  it("Cancel on a gradual send asks to stop it (onStop with the row and name)", () => {
    mockProgress.current = sendingProgress;
    const onStop = jest.fn();
    const tree = mount(card(rows({ status: "sending" }), { onStop }));
    const cancel = find(tree, "campaign-stop-sending")[0];
    expect(text(cancel).trim()).toBe("Cancel");
    expect(cancel.props.accessibilityLabel).toBe("Stop sending campaign Rooftop Sessions is back");
    press(tree, "campaign-stop-sending");
    expect(onStop).toHaveBeenCalledWith("00000000-0000-4000-8000-0000000000c1", "Rooftop Sessions is back");
  });

  it("a paused row has the same Cancel", () => {
    mockProgress.current = { ...sendingProgress, waitingPaced: 0, waitingHeld: 2560, heldAt: "2026-12-19T10:05:00Z", eta: null };
    const tree = mount(card(rows({ status: "sending", held_at: "2026-12-19T10:05:00Z" }), { brandHeld: true, onStop: jest.fn() }));
    expect(find(tree, "campaign-stop-sending")).toHaveLength(1);
  });

  it("a stopped campaign reads Stopped · n of m sent, in the warning colour, with no action", () => {
    mockProgress.current = { ...sendingProgress, waitingPaced: 0, total: 3800, notSentStopped: 2560, stoppedAt: "2026-12-19T12:00:00Z", eta: null };
    const tree = mount(card(rows({ status: "cancelled", stopped_at: "2026-12-19T12:00:00Z", recipient_count: 1240, failure_reason: "stopped_by_host" }), { onStop: jest.fn() }));
    const meta = find(tree, "campaign-meta-stopped")[0];
    expect(text(meta)).toBe("Stopped · 1,240 of 3,800 sent");
    expect(meta.props.accessibilityLabel).toBe("Stopped campaign Rooftop Sessions is back, 1,240 of 3,800 sent");
    const words = text(tree.toJSON());
    expect(words).not.toMatch(/Cancel|Delete|Cancelled/);
  });

  it("while a stopped row's counts load (or are a minute old) it still says Stopped, never Sending or Cancelled", () => {
    const tree = mount(card(rows({ status: "cancelled", stopped_at: "2026-12-19T12:00:00Z", recipient_count: 900 })));
    expect(text(tree.toJSON())).toContain("Stopped · 900 sent");
    expect(text(tree.toJSON())).not.toContain("Cancelled");
    mockProgress.current = sendingProgress;
    const stale = mount(card(rows({ status: "cancelled", stopped_at: "2026-12-19T12:00:00Z", recipient_count: 900 })));
    expect(text(stale.toJSON())).toContain("Stopped · 900 sent");
    expect(text(stale.toJSON())).not.toMatch(/Sending/);
    expect(find(stale, "campaign-meta-bar")).toHaveLength(0);
  });

  it("the bar's fill moves to the share sent", () => {
    const tree = mount(<SendProgressBar progress={sendingProgress} height={6} />);
    expect(flat(find(tree, "send-progress-bar")[0].props.style).height).toBe(6);
    expect(find(tree, "send-progress-bar-fill")).toHaveLength(1);
  });
});

describe("1 · big send block", () => {
  it("title, body, a decorative strip hidden from screen readers", () => {
    const tree = mount(
      <PacedSendReviewBlock
        block={{
          title: "Big send, sent gradually",
          body: "This goes out over about 3 hours so inboxes keep trusting it. Your most engaged guests get it first. Expected to finish by about 4:10 PM.",
          deliveryLabel: "Now, finishing by about 4:10 PM",
        }}
        scheme="light"
      />,
    );
    const words = text(tree.toJSON());
    expect(words).toContain("Big send, sent gradually");
    expect(words).toContain("Your most engaged guests get it first.");
    const strip = find(tree, "paced-review-strip")[0];
    expect(strip.props.accessibilityElementsHidden).toBe(true);
    expect(strip.props.importantForAccessibility).toBe("no-hide-descendants");
    expect(strip.children).toHaveLength(3);
    expect(words).not.toMatch(/\d+ people/);
  });
});

describe("4 · People: counts, never who", () => {
  it("two cells and the bounced line", () => {
    mockListHealth.current = { undeliverable: 12, optedOut: 31 };
    const tree = mount(<PeopleEmailHealthCard brandId={BRAND} />);
    const words = text(tree.toJSON());
    expect(words).toContain("Can't receive email");
    expect(words).toContain("12");
    expect(words).toContain("Opted out of email");
    expect(words).toContain("31");
    expect(words).toContain("12 addresses bounced, so Mingla stops emailing them automatically.");
    expect(find(tree, "people-email-health")[0].props.accessibilityLabel).toBe("Email list: 12 can't receive email, 31 opted out");
  });
  it("hidden when both counts are 0 and when nothing has loaded", () => {
    mockListHealth.current = { undeliverable: 0, optedOut: 0 };
    expect(mount(<PeopleEmailHealthCard brandId={BRAND} />).toJSON()).toBeNull();
    mockListHealth.current = undefined;
    expect(mount(<PeopleEmailHealthCard brandId={BRAND} />).toJSON()).toBeNull();
  });
  it("only opted out: no bounced line", () => {
    mockListHealth.current = { undeliverable: 0, optedOut: 4 };
    const tree = mount(<PeopleEmailHealthCard brandId={BRAND} scheme="light" />);
    expect(find(tree, "people-email-health-note")).toHaveLength(0);
  });
  it("a bounced person shows Email bounced and how to fix it; an opted-out one only the label", () => {
    const person = "00000000-0000-4000-8000-0000000000a1";
    mockStatus.current = { [person]: "bounced" };
    const bounced = mount(<PersonEmailStatusNote personId={person} />);
    expect(text(bounced.toJSON())).toContain("Email bounced");
    expect(text(bounced.toJSON())).toContain("If it was a typo, update the address and email works again.");
    mockStatus.current = { [person]: "opted_out" };
    const out = mount(<PersonEmailStatusNote personId={person} />);
    expect(text(out.toJSON())).toBe("Opted out");
    mockStatus.current = {};
    expect(mount(<PersonEmailStatusNote personId={person} />).toJSON()).toBeNull();
  });
});

describe("D13 · clicks lead the funnel", () => {
  it("the hero cell and the quiet Opened row", () => {
    const hero = mount(<OverviewMetricCard label="CLICKED" value={1310} percent={11} emphasis="hero" />);
    const heroHost = hero.root.findAll((n: any) => n.props?.accessible === true && typeof n.type === "string")[0];
    expect(flat(heroHost.props.style).borderColor).toBe(color.lineStrong);
    expect(text(hero.toJSON())).toContain("11%");
    const quiet = mount(<OverviewMetricCard label="OPENED (ESTIMATE)" value={6020} emphasis="quiet" helper="Opens are an estimate." />);
    const words = text(quiet.toJSON());
    expect(words).toContain("OPENED (ESTIMATE)");
    expect(words).toContain("Opens are an estimate.");
    const host = quiet.root.findAll((n: any) => n.props?.accessible === true && typeof n.type === "string")[0];
    expect(flat(host.props.style).borderStyle).toBe("dashed");
    expect(flat(host.props.style).backgroundColor).toBe("transparent");
  });
});

describe("#4972 Overview says Stopped like Campaigns, and nothing is ellipsised", () => {
  const recent = (over: Record<string, unknown> = {}) => ({
    id: "00000000-0000-4000-8000-0000000000c9", name: "Rooftop Sessions is back for one more night", status: "cancelled" as const,
    sent_at: null, scheduled_for: null, recipient_count: 100, created_at: "2026-12-19T10:00:00Z", stopped_at: "2026-12-19T12:00:00Z",
    ...over,
  });
  it("a stopped send reads Stopped; one cancelled before it went reads Cancelled", () => {
    const stopped = mount(<OverviewRecentCampaignRow campaign={recent()} onPress={jest.fn()} />);
    expect(text(stopped.toJSON())).toMatch(/Stopped · 100 recipients/);
    expect(text(stopped.toJSON())).not.toContain("Cancelled");
    const cancelled = mount(<OverviewRecentCampaignRow campaign={recent({ stopped_at: null })} onPress={jest.fn()} />);
    expect(text(cancelled.toJSON())).toMatch(/Cancelled · 100 recipients/);
  });
  it("no Text in the row or a campaign card is clamped to one line", () => {
    const row = mount(<OverviewRecentCampaignRow campaign={recent()} onPress={jest.fn()} />);
    expect(row.root.findAll((n: any) => n.type === "Text" && n.props.numberOfLines !== undefined)).toHaveLength(0);
  });
  it("the Overview way cards stack before the title runs out of room; titles and names are never clamped", () => {
    const src = (rel: string) => readFileSync(path.resolve(__dirname, "..", rel), "utf8");
    const overview = src("BlastPromotionOverview.tsx");
    const min = Number(/WAY_CELL_MIN_WIDTH = (\d+)/.exec(overview)?.[1]);
    expect(min).toBeGreaterThanOrEqual(320);
    expect(overview).toMatch(/minWidth: WAY_CELL_MIN_WIDTH/);
    expect(overview).not.toMatch(/styles\.wayTitle\} numberOfLines/);
    expect(src("CampaignCard.tsx")).not.toMatch(/styles\.name\} numberOfLines/);
  });
});

describe("the composer preview's From", () => {
  it("the server's address sits quietly under the brand name; none means the name alone", () => {
    const withAddress = mount(
      <EmailPreviewPane subject="Friday" bodyHtml="<p>Doors at 9</p>" brandName="Harmattan Club" variables={{}}
        fromAddress="harmattanclub@updates.usemingla.com" scrollable={false} />,
    );
    expect(text(find(withAddress, "email-preview-from-address")[0])).toBe("<harmattanclub@updates.usemingla.com>");
    expect(text(withAddress.toJSON())).toContain("Harmattan Club");
    const without = mount(<EmailPreviewPane subject="Friday" bodyHtml="<p>Doors at 9</p>" brandName="Harmattan Club" variables={{}} scrollable={false} />);
    expect(find(without, "email-preview-from-address")).toHaveLength(0);
  });
});

describe("the wiring is in the shipped files", () => {
  const read = (rel: string) => readFileSync(path.resolve(__dirname, "../../../..", rel), "utf8");
  it("the composer feeds the footer caption, the pause banner and the review block", () => {
    const composer = read("app/(tabs)/marketing/campaigns/compose.tsx");
    expect(composer).toMatch(/infoCaption=\{pacedCaptionText\}/);
    expect(composer).toMatch(/<BrandEmailHealthBanner[^>]*compact/);
    // #4972: the pause banner is in normal flow ABOVE the editor (it pushes it down), never inside
    // the Send bar where it grew over the formatting toolbar.
    const banner = composer.indexOf('testID="composer-held-banner-slot"');
    expect(banner).toBeGreaterThan(-1);
    expect(composer.indexOf("<ComposerV2Editor", banner)).toBeGreaterThan(banner);
    expect(composer).not.toMatch(/topSlot=/);
    expect(read("src/components/marketing/ComposerCommitBar.tsx")).not.toMatch(/topSlot/);
    // #4972: the paced Sent sheet and the estimate's focus refetch are wired.
    expect(composer).toMatch(/pacedNote=\{sentPacedNote\}/);
    expect(composer).toMatch(/addListener\("focus" as never, \(\) => refetchPacingEstimate\(\)\)/);
    expect(composer).toMatch(/pacedBlock=\{pacedBlock\}/);
    // Option A (U1): Send is never blocked by the pause.
    expect(composer).not.toMatch(/commitDisabled=\{[^}]*composerHeld/);
    const bar = read("src/components/marketing/ComposerCommitBar.tsx");
    expect(bar).toMatch(/composer-commit-bar-info/);
    expect(bar).toMatch(/infoCaption/);
  });
  it("#4972 People: a block's count sits under its title, never beside it", () => {
    const prim = read("src/components/people/PeoplePrimitives.tsx");
    const head = prim.slice(prim.indexOf("export function PeopleBlock"), prim.indexOf("export function DependencyStatus"));
    // The count Text is inside headerCopy (before headerCopy's closing tag), not a sibling of it.
    const copyStart = head.indexOf("style={styles.headerCopy}");
    const countAt = head.indexOf("style={styles.count}");
    const copyEnd = head.indexOf("</View></View>{children}");
    expect(copyStart).toBeGreaterThan(-1);
    expect(countAt).toBeGreaterThan(copyStart);
    expect(copyEnd).toBeGreaterThan(countAt);
  });
  it("Campaigns, Marketing home and People mount their pieces", () => {
    expect(read("app/(tabs)/marketing/campaigns/index.tsx")).toMatch(/<BrandEmailHealthBanner/);
    expect(read("app/(tabs)/marketing/index.tsx")).toMatch(/<BrandEmailHealthBanner/);
    expect(read("src/components/people/PeoplePage.tsx")).toMatch(/<PeopleEmailHealthCard/);
  });
  it("the report leads with clicks and ends with the Apple note and Sent from", () => {
    const report = read("app/(tabs)/marketing/campaigns/[id].tsx");
    const clicked = report.indexOf('label="Clicked a link"');
    const delivered = report.indexOf('label="Delivered"');
    const opened = report.indexOf("label={OPENED_ESTIMATE_LABEL}");
    expect(delivered).toBeGreaterThan(-1);
    expect(clicked).toBeGreaterThan(delivered);
    expect(opened).toBeGreaterThan(clicked);
    expect(report).toMatch(/campaign-sent-from/);
    expect(report).not.toMatch(/Opened is an estimate based on a tiny image/);
  });
  it("Campaigns asks 'Stop sending?' with Keep sending focused; the composer passes the server's From", () => {
    const list = read("app/(tabs)/marketing/campaigns/index.tsx");
    expect(list).toMatch(/onStop=\{handleStop\}/);
    expect(list).toMatch(/title=\{STOP_TITLE\}/);
    expect(list).toMatch(/cancelLabel=\{STOP_KEEP\}/);
    expect(list).toMatch(/confirmLabel=\{STOP_CONFIRM\}/);
    expect(list).toMatch(/initialFocus="cancel"/);
    expect(list).toMatch(/stopCampaignSending\(pendingStop\.id\)/);
    const composer = read("app/(tabs)/marketing/campaigns/compose.tsx");
    expect(composer).toMatch(/fromAddress=\{sendingAddress\.data\?\.fromAddress \?\? null\}/);
    expect(read("src/components/marketing/EmailPreviewPane.tsx")).not.toMatch(/@(campaigns|updates)\.usemingla/);
  });
  it("no new Host file reads a tier, an updates address or a complaint flag", () => {
    for (const rel of [
      "src/components/marketing/deliverability/EmailHealthBanner.tsx",
      "src/components/marketing/deliverability/PeopleEmailHealthCard.tsx",
      "src/features/marketing/deliverabilityCopy.ts",
      "src/services/marketing/emailDeliverabilityService.ts",
    ]) {
      const source = read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(source).not.toMatch(/sending_tier|updates\.usemingla|campaigns\.usemingla|probation|complained_at/i);
    }
  });
});

describe("#4972 a waiting Message all, the event-start cut-off and the campaign count", () => {
  const messageAll = (over: Record<string, unknown> = {}): MarketingCampaignRow[] => [
    {
      id: "00000000-0000-4000-8000-0000000000d7", account_id: "a", brand_id: BRAND, audience_id: "x", template_id: null,
      name: "Unfinished checkouts · Lagos Lights", channel: "email", channel_payload: {}, status: "sending",
      scheduled_for: null, sent_at: null, recipient_count: 0, created_at: "2026-12-19T09:00:00Z", updated_at: "2026-12-19T09:00:00Z",
      paced_at: "2026-12-19T10:05:00Z", held_at: null, email_resume_at: "2026-12-19T11:00:00Z", ...over,
    } as unknown as MarketingCampaignRow,
  ];
  // A Message all's people are on the checkout ledger, so its progress has no per-person counts.
  const noCounts = (over: Record<string, unknown> = {}) => ({
    sent: 0, total: 0, waitingPaced: 0, waitingHeld: 0, skippedUndeliverable: 0, notSentEventStarted: 0, notSentStopped: 0,
    pacedAt: "2026-12-19T10:05:00Z", heldAt: null, stoppedAt: null, eta: null, ...over,
  });
  const card = (data: MarketingCampaignRow[], extra: Record<string, unknown> = {}) => (
    <CampaignCard group={groupCampaignRows(data)[0]} onResume={jest.fn()} onCancel={jest.fn()} onDelete={jest.fn()}
      onOpenReport={jest.fn()} {...extra} />
  );

  it("G: paced and waiting reads Sending gradually, never Sending now…", () => {
    mockProgress.current = noCounts();
    const words = text(mount(card(messageAll())).toJSON());
    expect(words).toContain("Sending gradually");
    expect(words).not.toContain("Sending now");
  });
  it("G: held (the brand is paused, or the Message all waits on the hold) reads Paused", () => {
    mockProgress.current = noCounts({ heldAt: "2026-12-19T10:30:00Z" });
    const held = text(mount(card(messageAll({ held_at: "2026-12-19T10:30:00Z", paced_at: null }))).toJSON());
    expect(held).toContain("Paused · sends when the review is done");
    expect(held).not.toContain("Sending now");
    mockProgress.current = noCounts();
    const brandHeld = text(mount(card(messageAll(), { brandHeld: true })).toJSON());
    expect(brandHeld).toContain("Paused · sends when the review is done");
    expect(brandHeld).not.toContain("Sending now");
  });
  it("G: a Message all mid-pass (no resume time) still says Sending now…", () => {
    mockProgress.current = noCounts();
    expect(text(mount(card(messageAll({ email_resume_at: null }))).toJSON())).toContain("Sending now");
  });
  it("B: a Message all the event start ended reads Not sent: the event had started, on Campaigns and Overview", () => {
    mockProgress.current = undefined;
    const cut = messageAll({ status: "cancelled", paced_at: null, email_resume_at: null, event_started_skipped: 12 });
    const words = text(mount(card(cut)).toJSON());
    expect(words).toContain("Not sent: the event had started");
    expect(words).not.toContain("Cancelled");
    const overview = mount(
      <OverviewRecentCampaignRow
        campaign={{ id: "00000000-0000-4000-8000-0000000000d8", name: "Unfinished checkouts · Night Market", status: "cancelled",
          sent_at: null, scheduled_for: null, recipient_count: 0, created_at: "2026-12-19T10:00:00Z", stopped_at: null,
          event_started_skipped: 12 }}
        onPress={jest.fn()}
      />,
    );
    expect(text(overview.toJSON())).toContain("Not sent: the event had started");
    expect(text(overview.toJSON())).not.toContain("Cancelled");
  });
});

describe("#4972 round 5: Overview says what Campaigns says; a held paced Blast reads paused", () => {
  const paced = (over: Record<string, unknown> = {}) => ({
    id: "00000000-0000-4000-8000-0000000000e5", name: "Buyers of Rooftop Sessions", status: "scheduled" as const,
    sent_at: null, scheduled_for: "2026-12-20T10:00:00Z", recipient_count: 0, created_at: "2026-12-20T09:00:00Z",
    stopped_at: null, channel: "email", paced_at: "2026-12-20T10:05:00Z", held_at: null, ...over,
  });
  const progress = (over: Record<string, unknown> = {}) => ({
    sent: 100, total: 328, waitingPaced: 228, waitingHeld: 0, skippedUndeliverable: 0, notSentEventStarted: 0,
    notSentStopped: 0, pacedAt: "2026-12-20T10:05:00Z", heldAt: null, stoppedAt: null,
    eta: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString(), ...over,
  });
  it("a released paced send reads Sending · 100 of 328 on Overview, never Scheduled", () => {
    mockProgress.current = progress();
    const words = text(mount(<OverviewRecentCampaignRow campaign={paced()} onPress={jest.fn()} />).toJSON());
    expect(words).toMatch(/Sending · 100 of 328/);
    expect(words).not.toContain("Scheduled");
  });
  it("while the brand is held it reads Paused · 100 of 328 sent · sends when the review is done (Overview and Campaigns)", () => {
    mockProgress.current = progress();
    const overview = text(mount(<OverviewRecentCampaignRow campaign={paced()} onPress={jest.fn()} brandHeld />).toJSON());
    expect(overview).toContain("Paused · 100 of 328 sent · sends when the review is done");
    const card = text(mount(
      <CampaignCard group={groupCampaignRows([{ ...paced(), account_id: "a", brand_id: BRAND, audience_id: "x", template_id: null,
        channel_payload: {}, updated_at: "2026-12-20T09:00:00Z" } as unknown as MarketingCampaignRow])[0]}
        onResume={jest.fn()} onCancel={jest.fn()} onDelete={jest.fn()} onOpenReport={jest.fn()} brandHeld />,
    ).toJSON());
    expect(card).toContain("Paused · 100 of 328 sent · sends when the review is done");
    expect(card).not.toMatch(/done by about/);
  });
  it("a send that reached nobody reads the Campaigns words on Overview, never a bare Failed", () => {
    mockProgress.current = undefined;
    const words = text(mount(<OverviewRecentCampaignRow
      campaign={paced({ status: "failed", paced_at: null, failure_reason: "no_recipients" })} onPress={jest.fn()} />).toJSON());
    expect(words).toContain("Not sent: no one in this audience could receive it.");
    expect(words).not.toMatch(/^Failed/);
  });
});

// ---------------------------------------------------------------------------
const lazyProgress = {
  total: 3800,
  sent: 1240,
  waitingPaced: 2560,
  waitingHeld: 0,
  stopped: 0,
  failed: 0,
  etaAt: null,
  paced: true,
  stoppedAt: null,
} as never;

describe("#4972 lazy deliverability entries (the real LazyDeliverability, not the mock above)", () => {
  const { LazySendProgressBar } = jest.requireActual("../deliverability/LazyDeliverability");
  it("render nothing first, then the real component once the chunk loads", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let tree: any;
    act(() => {
      tree = TestRenderer.create(<LazySendProgressBar progress={lazyProgress} testID="lazy-bar" />);
    });
    expect(tree.root.findAll((n: any) => n.props.testID === "lazy-bar" && n.props.accessibilityRole === "progressbar").length).toBe(0);
    await act(async () => {
      await import("../deliverability/deliverabilityUi");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const bar = tree.root.findAll((n: any) => n.props.testID === "lazy-bar" && n.props.accessibilityRole === "progressbar");
    expect(bar.length).toBeGreaterThan(0);
    act(() => tree.unmount());
  });

  it("no screen imports a deliverability component or service directly", () => {
    const root = path.resolve(__dirname, "../../../..");
    const direct = /from "[^"]*\/deliverability\/(BrandEmailHealthBanner|EmailHealthBanner|CampaignSendingMeta|SendProgressBar|PeopleEmailHealthCard|PersonEmailStatusNote|PacedSendReviewBlock)"|import \{[^}]*\b(get|stop|list)[A-Za-z]*\b[^}]*\} from "[^"]*services\/marketing\/emailDeliverabilityService"/;
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (name === "node_modules" || name === "__tests__") continue;
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.tsx?$/.test(name) && !full.includes(`${path.sep}deliverability${path.sep}`)) {
          const source = readFileSync(full, "utf8");
          if (direct.test(source)) offenders.push(path.relative(root, full));
        }
      }
    };
    walk(path.join(root, "app"));
    walk(path.join(root, "src"));
    expect(offenders).toEqual([]);
  });
});
