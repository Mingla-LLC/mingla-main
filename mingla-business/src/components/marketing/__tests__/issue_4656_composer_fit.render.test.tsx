// #4656 — the phone composer shows one method's message at a time, and the
// sent sheet is centred and says what happened to EACH method.
import React from "react";
import * as fs from "fs";
import * as path from "path";
import { StyleSheet } from "react-native";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer");
const { act } = TestRenderer;

jest.mock("react-native-reanimated", () => {
  const LocalReact = require("react") as typeof React;
  const AnimatedView = ({ children, ...props }: React.PropsWithChildren) =>
    LocalReact.createElement("AnimatedView", props, children);
  return {
    __esModule: true,
    default: { View: AnimatedView },
    Easing: { bezier: jest.fn(), out: jest.fn(), cubic: "cubic" },
    useReducedMotion: () => true,
    useSharedValue: (value: unknown) => ({ value }),
    useAnimatedStyle: (factory: () => unknown) => factory(),
    withDelay: (_delay: number, value: unknown) => value,
    withSequence: (...values: unknown[]) => values.at(-1),
    withSpring: (value: unknown) => value,
    withTiming: (value: unknown) => value,
  };
});
jest.mock("expo-haptics", () => ({
  NotificationFeedbackType: { Success: "success" },
  notificationAsync: jest.fn(),
  selectionAsync: jest.fn(),
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../../services/supabase", () => ({
  supabase: { functions: { invoke: jest.fn() }, from: jest.fn() },
}));
jest.mock("../../../services/marketing/marketingBookSendService", () => {
  const actual = jest.requireActual("../../../services/marketing/marketingBookSendService");
  return { ...actual, confirmMarketingBook: jest.fn() };
});

import { ComposerEditTabs, editTabMeta } from "../ComposerEditTabs";
import { ComposerSentConfirmation } from "../ComposerSentConfirmation";
import {
  sentChannelRow,
  sentGroupTitle,
  type SentChannelResult,
} from "../../../services/marketing/campaignSendCopy";
import { confirmSiblingChannels } from "../../../services/marketing/campaignChannelGroupService";
import { confirmMarketingBook } from "../../../services/marketing/marketingBookSendService";

const treeText = (value: unknown): string => {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(treeText).join(" ");
  if (value && typeof value === "object" && "children" in value) {
    return treeText((value as { children?: unknown }).children);
  }
  return "";
};
const mount = (element: React.ReactElement): any => {
  let renderer: any;
  act(() => { renderer = TestRenderer.create(element); });
  return renderer;
};
const byTestId = (renderer: any, id: string) =>
  renderer.root.findAll((node: any) => node.props.testID === id && typeof node.type === "string");

const emailNow: SentChannelResult = { channel: "email", delivered: 3, deferred: 0, failed: 0, scheduled: false };
const smsHeld: SentChannelResult = { channel: "sms", delivered: 0, deferred: 2, failed: 0, scheduled: false };
const pushNow: SentChannelResult = { channel: "push", delivered: 2, deferred: 0, failed: 0, scheduled: false };

describe("#4656 edit tabs: one message on screen at a time", () => {
  it("shows nothing for a single method", () => {
    const renderer = mount(<ComposerEditTabs channels={["email"]} active="email" onSelect={jest.fn()} />);
    expect(renderer.toJSON()).toBeNull();
  });

  it("shows one tab per ticked method, marks the active one and switches", () => {
    const onSelect = jest.fn();
    const renderer = mount(
      <ComposerEditTabs
        channels={["email", "sms", "push"]}
        active="email"
        onSelect={onSelect}
        reachFor={(kind) => (kind === "email" ? 3 : kind === "sms" ? 2 : null)}
      />,
    );
    const text = treeText(renderer.toJSON());
    expect(text).toContain("Email");
    expect(text).toContain("SMS");
    expect(text).toContain("Push");
    expect(text).toContain("3 people");
    expect(text).toContain("2 people");
    const tabs = renderer.root.findAll((node: any) => node.props.accessibilityRole === "tab" && node.props.onPress);
    expect(tabs).toHaveLength(3);
    expect(tabs[0].props.accessibilityState).toEqual({ selected: true });
    expect(tabs[1].props.accessibilityState).toEqual({ selected: false });
    act(() => tabs[1].props.onPress());
    expect(onSelect).toHaveBeenCalledWith("sms");
  });

  it("only shows a count it actually has", () => {
    expect(editTabMeta(null)).toBeNull();
    expect(editTabMeta(1)).toBe("1 person");
    expect(editTabMeta(0)).toBe("0 people");
    expect(editTabMeta(Number.NaN)).toBeNull();
  });

  it("the composer hides the email editor without unmounting it, and never stacks the cards under it on a phone", () => {
    const source = fs.readFileSync(
      path.join(__dirname, "../../../../app/(tabs)/marketing/campaigns/compose.tsx"),
      "utf8",
    );
    // Tabs are on for native only, with Email plus SMS or Push.
    expect(source).toMatch(/const editTabsOn = !methodCardsFlow &&\s*sendChannels\.has\("email"\) &&\s*\(sendChannels\.has\("sms"\) \|\| sendChannels\.has\("push"\)\);/);
    expect(source).toContain("<ComposerEditTabs");
    // The editor stays mounted AND keeps its native WebView. Found on device:
    // display:none (and a flattened slot) make Fabric rebuild the WebView, so
    // the email body came back empty after visiting the SMS tab.
    const hidden = source.slice(source.indexOf("editorSlotHidden: {"), source.indexOf("editorSlotTabbed:"));
    expect(hidden).not.toMatch(/display:\s*"none"/);
    expect(hidden).toMatch(/position: "absolute"/);
    expect(hidden).toMatch(/opacity: 0/);
    expect(source).toContain('editTabsOn && activeEditTab !== "email" ? styles.editorSlotHidden : null');
    const slot = source.slice(source.indexOf("styles.editorSlotHidden : null"), source.indexOf('testID="composer-editor-slot"'));
    expect(slot).toContain("collapsable={false}");
    expect(slot).toContain('pointerEvents={editTabsOn && activeEditTab !== "email" ? "none" : "auto"}');
    // Switching tabs drops the keyboard so it never stays on a hidden editor.
    expect(source).toMatch(/onSelect=\{\(kind\) => \{\s*(\/\/[^\n]*\n\s*)*Keyboard\.dismiss\(\);\s*setEditTab\(kind\);/);
    // No per-tab counts on the composer: before the quote they overstate SMS.
    const tabs = source.slice(source.indexOf("<ComposerEditTabs"), source.indexOf("/>", source.indexOf("<ComposerEditTabs")));
    expect(tabs).not.toContain("reachFor=");
    // Under tabs the cards are not squeezed under the editor and only the active card renders.
    expect(source).toContain('sendChannels.has("email") && !editTabsOn ? styles.methodCardsUnderEditor : null');
    expect(source).toContain('sendChannels.has("sms") && (!editTabsOn || activeEditTab === "sms")');
    expect(source).toContain('sendChannels.has("push") && (!editTabsOn || activeEditTab === "push")');
  });
});

describe("#4656 the push preview is readable on the light preview sheet", () => {
  it("stands the push card on the phone canvas", () => {
    const source = fs.readFileSync(
      path.join(__dirname, "../../../../app/(tabs)/marketing/campaigns/compose.tsx"),
      "utf8",
    );
    const start = source.indexOf("const renderMethodPreview");
    const branch = source.slice(source.indexOf('if (kind === "push") {', start), source.indexOf('if (kind === "sms") {', start));
    expect(branch).toContain("styles.pushPreviewCanvas");
    expect(branch.indexOf("pushPreviewCanvas")).toBeLessThan(branch.indexOf("<PushPreview"));
    expect(source).toMatch(/pushPreviewCanvas: \{\s*flex: 1,\s*backgroundColor: color\.ink,/);
  });
});

describe("#4656 sent sheet says what happened to each method", () => {
  it("a held SMS never reads as going out in under a minute", () => {
    const row = sentChannelRow(smsHeld);
    expect(row.status).toBe("Held");
    expect(row.detail).toContain("held for allowed local messaging hours");
    expect(row.detail).not.toContain("under a minute");
  });

  it("covers sending, scheduled, partly sent and part-held", () => {
    expect(sentChannelRow(emailNow)).toEqual({ status: "Sending now", tone: "ok", detail: "To 3 people. Done in under a minute." });
    expect(sentChannelRow({ ...emailNow, scheduled: true }).status).toBe("Scheduled");
    expect(sentChannelRow({ ...emailNow, delivered: 2, failed: 1 }).status).toBe("Partly sent");
    expect(sentChannelRow({ ...smsHeld, delivered: 1 }).detail).toBe(
      "1 person now. 2 people held for allowed local messaging hours.",
    );
  });

  it("titles the group from every method", () => {
    expect(sentGroupTitle([emailNow, pushNow])).toBe("On the way.");
    expect(sentGroupTitle([emailNow, smsHeld])).toBe("Sending started.");
    expect(sentGroupTitle([emailNow, { ...pushNow, failed: 1 }])).toBe("Partly sent.");
    expect(sentGroupTitle([{ ...emailNow, scheduled: true }, { ...smsHeld, scheduled: true }])).toBe("Scheduled.");
  });

  it.each([
    [[emailNow, smsHeld], ["Email", "SMS"]],
    [[emailNow, pushNow], ["Email", "Push"]],
    [[smsHeld, pushNow], ["SMS", "Push"]],
    [[emailNow, smsHeld, pushNow], ["Email", "SMS", "Push"]],
  ])("shows one row per method for %#", (results, labels) => {
    const renderer = mount(
      <ComposerSentConfirmation
        visible
        isSendNow
        channelResults={results as SentChannelResult[]}
        unpricedRecipientCount={1}
        onDismiss={jest.fn()}
        onViewInCampaigns={jest.fn()}
      />,
    );
    for (const result of results as SentChannelResult[]) {
      expect(byTestId(renderer, `composer-sent-row-${result.channel}`)).toHaveLength(1);
    }
    const text = treeText(renderer.toJSON());
    for (const label of labels as string[]) expect(text).toContain(label);
    if ((results as SentChannelResult[]).some((row) => row.channel === "sms")) {
      expect(text).toContain("Held");
      expect(text).not.toContain("Your campaign goes out in under a minute");
    }
  });

  it("centres the title on the same axis as everything else", () => {
    const renderer = mount(
      <ComposerSentConfirmation visible isSendNow onDismiss={jest.fn()} onViewInCampaigns={jest.fn()} />,
    );
    const [title] = byTestId(renderer, "composer-sent-title");
    expect(StyleSheet.flatten(title.props.style).textAlign).toBe("center");
    expect(treeText(renderer.toJSON())).toContain("On the way.");
    // One method keeps the single sentence: no rows.
    expect(byTestId(renderer, "composer-sent-rows")).toHaveLength(0);
  });
});

describe("#4656 the methods sent after the lead report their own outcome", () => {
  it("carries held and scheduled through from the server", async () => {
    (confirmMarketingBook as jest.Mock)
      .mockResolvedValueOnce({ mode: "deferred", delivered: 0, deferred: 2, failed: 0, skippedAfterConfirm: 0 })
      .mockResolvedValueOnce({ mode: "scheduled", delivered: 0, deferred: 0, failed: 0, skippedAfterConfirm: 0 });
    const quote = { reachableCount: 2, quoteHash: "h", quotedAt: "t", estimatedCostMinor: 0, currency: "NGN" } as never;
    const sent = await confirmSiblingChannels({
      siblings: [
        { channel: "sms", campaignId: "c1", requestId: "r1", quote, error: null } as never,
        { channel: "push", campaignId: "c2", requestId: "r2", quote, error: null } as never,
      ],
      audienceKind: "all_brand_people",
      scheduledFor: null,
    });
    expect(sent[0]).toMatchObject({ channel: "sms", ok: true, delivered: 0, deferred: 2, scheduled: false });
    expect(sent[1]).toMatchObject({ channel: "push", ok: true, scheduled: true });
  });
});
