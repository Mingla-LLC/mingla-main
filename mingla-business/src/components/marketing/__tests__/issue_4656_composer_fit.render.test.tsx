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
// The native keyboard-aware scroller needs the native keyboard module; the
// tests below exercise ComposerMethodCards' reveal helper, not the scroller.
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: () => null }));
jest.mock("expo-constants", () => ({ __esModule: true, default: { expoConfig: { extra: { EXPO_PUBLIC_MINGLA_BUSINESS_WEB_URL: "https://host.usemingla.com" } } } }));
jest.mock("../../../services/supabase", () => ({
  supabase: { functions: { invoke: jest.fn() }, from: jest.fn() },
}));
jest.mock("../../../services/marketing/marketingBookSendService", () => {
  const actual = jest.requireActual("../../../services/marketing/marketingBookSendService");
  return { ...actual, confirmMarketingBook: jest.fn() };
});

import { ComposerEditTabs, editTabMeta } from "../ComposerEditTabs";
import { SmsComposeCard } from "../SmsComposeCard";
import {
  linkableEventUrl,
  listLinkableEvents,
  toLinkableEvents,
  type LinkableEventRow,
} from "../../../services/marketing/smsEventLinks";
import { revealFocusedField, TYPING_REVEAL_HEADROOM } from "../ComposerMethodCards";
import { supabase } from "../../../services/supabase";
import { ComposerSentConfirmation } from "../ComposerSentConfirmation";
import {
  appendEventLink,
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

const composeSource = (): string =>
  fs.readFileSync(path.join(__dirname, "../../../../app/(tabs)/marketing/campaigns/compose.tsx"), "utf8");

describe("#4656 typing mode: the message gets the screen while the keyboard is up", () => {
  it("is on for phones while the keyboard is up, from the approved keyboard hook", () => {
    const source = composeSource();
    expect(source).toContain('import { useKeyboardIsVisible } from "../../../../src/wrappers/useKeyboardIsVisible";');
    expect(source).toMatch(/const keyboardUp = useKeyboardIsVisible\(\);\s*const typingMode = !methodCardsFlow && keyboardUp;/);
    expect(source).not.toMatch(/Keyboard\s*\.\s*addListener/);
  });

  it("hides the audience and Send by rows, never the editor", () => {
    const source = composeSource();
    const topRows = source.slice(source.indexOf("styles.topRows,"), source.indexOf('testID="composer-top-rows"'));
    expect(topRows).toContain("typingMode ? styles.typingModeHidden : null");
    // The editor slot is never hidden by typing mode (that would rebuild its WebView).
    const slot = source.slice(source.indexOf('testID="composer-editor-slot"') - 1200, source.indexOf('testID="composer-editor-slot"'));
    expect(slot).not.toContain("typingMode");
  });

  it("steps the Send bar aside and keeps it in the file for the layout gate", () => {
    const source = composeSource();
    expect(source).toMatch(/\{!typingMode \? \(\s*<>\s*(\{\/\*[\s\S]*?\*\/\}\s*)*<ComposerCommitScrim \/>[\s\S]*?<ComposerCommitBar/);
  });

  it("slims the method tabs and drops their counts while typing", () => {
    const source = composeSource();
    expect(source).toMatch(/<ComposerEditTabs\s*slim=\{typingMode\}/);
    const renderer = mount(
      <ComposerEditTabs slim channels={["email", "sms"]} active="email" onSelect={jest.fn()} reachFor={() => 3} />,
    );
    const row = byTestId(renderer, "composer-edit-tabs")[0];
    expect(StyleSheet.flatten(row.props.style).padding).toBe(3);
    const tabs = renderer.root.findAll((node: any) => node.props.accessibilityRole === "tab" && node.props.onPress);
    expect(StyleSheet.flatten(tabs[0].props.style({ pressed: false })).minHeight).toBe(36);
    expect(treeText(renderer.toJSON())).not.toContain("3 people");
  });
});

describe("#4656 SMS + Event adds an event link", () => {
  const row = (over: Partial<LinkableEventRow>): LinkableEventRow => ({
    id: "e1",
    title: "Detty December",
    slug: "detty-dec",
    event_type: "event",
    status: "scheduled",
    visibility: "public",
    master_start_at: null,
    ...over,
  });

  it("links only events a guest can open, on the right public path", () => {
    expect(linkableEventUrl(row({}), "harmattan")).toMatch(/\/e\/harmattan\/detty-dec$/);
    expect(linkableEventUrl(row({ visibility: "hidden" }), "harmattan")).toMatch(/\/e\/harmattan\/detty-dec$/);
    expect(linkableEventUrl(row({ event_type: "trip" }), "harmattan")).toMatch(/\/t\/harmattan\/detty-dec$/);
    expect(linkableEventUrl(row({ event_type: "experience" }), "harmattan")).toMatch(/\/exp\/harmattan\/detty-dec$/);
    expect(linkableEventUrl(row({ status: "draft" }), "harmattan")).toBeNull();
    expect(linkableEventUrl(row({ status: "cancelled" }), "harmattan")).toBeNull();
    expect(linkableEventUrl(row({ visibility: "private" }), "harmattan")).toBeNull();
    expect(linkableEventUrl(row({}), null)).toBeNull();
    expect(linkableEventUrl(row({ slug: " " }), "harmattan")).toBeNull();
    expect(toLinkableEvents([row({}), row({ id: "e2", status: "draft" })], "harmattan").map((e) => e.id)).toEqual(["e1"]);
  });

  it("appends the link once, after the text", () => {
    expect(appendEventLink("Doors 8 PM.  ", "https://x/e/a/b")).toBe("Doors 8 PM. https://x/e/a/b");
    expect(appendEventLink("", "https://x/e/a/b")).toBe("https://x/e/a/b");
    expect(appendEventLink("See https://x/e/a/b", "https://x/e/a/b")).toBe("See https://x/e/a/b");
  });

  it("shows + Event beside + Form on the SMS card", () => {
    const onAddEvent = jest.fn();
    const renderer = mount(
      <SmsComposeCard
        value="Hi"
        onChangeText={jest.fn()}
        reachableSms={2}
        currencyCode="NGN"
        onAddEvent={onAddEvent}
        onAddForm={jest.fn()}
      />,
    );
    expect(byTestId(renderer, "sms-add-event")).toHaveLength(1);
    expect(byTestId(renderer, "sms-add-form")).toHaveLength(1);
    const button = renderer.root.find((node: any) => node.props.testID === "sms-add-event" && node.props.onPress);
    act(() => button.props.onPress());
    expect(onAddEvent).toHaveBeenCalled();
  });

  it("wires + Event to the picker and appends through the SMS edit path", () => {
    const source = composeSource();
    expect(source).toContain("onAddEvent={() => setEventLinkPickerOpen(true)}");
    expect(source).toContain("setSmsBody(appendEventLink(smsBody, event.url));");
    expect(source).toMatch(/const SmsEventLinkPicker = React\.lazy\(/);
  });
});

// Device check on an iPhone 13 simulator (Lantern Room, 30 Nov 2026) found two
// faults the unit tests above could not see. These pin both fixes.
describe("#4656 device check: typing mode keeps the focused SMS or push field in view", () => {
  const field = (y: number | null) => ({
    measureLayout: (_relativeTo: unknown, onSuccess: (x: number, y: number, w: number, h: number) => void, onFail?: () => void) => {
      if (y === null) onFail?.();
      else onSuccess(0, y, 300, 120);
    },
  });

  it("scrolls the focused field back near the top once the rows collapse", () => {
    const scrollTo = jest.fn();
    revealFocusedField({ scrollTo }, {} as never, field(300) as never);
    expect(scrollTo).toHaveBeenCalledWith({ y: 300 - TYPING_REVEAL_HEADROOM, animated: true });
  });

  it("never scrolls past the top, and leaves fields outside the cards alone", () => {
    const scrollTo = jest.fn();
    revealFocusedField({ scrollTo }, {} as never, field(20) as never);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
    scrollTo.mockClear();
    revealFocusedField({ scrollTo }, {} as never, field(null) as never);
    revealFocusedField({ scrollTo }, {} as never, null);
    revealFocusedField(null, {} as never, field(300) as never);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("runs when typing mode turns on, measured against the cards' own content", () => {
    expect(composeSource()).toMatch(/<ComposerMethodCards\s*inFlow=\{methodCardsFlow\}\s*typingMode=\{typingMode\}/);
    const cards = fs.readFileSync(path.join(__dirname, "../ComposerMethodCards.tsx"), "utf8");
    expect(cards).toMatch(/if \(inFlow \|\| !typingMode\) return undefined;/);
    expect(cards).toContain("TextInput.State.currentlyFocusedInput()");
    expect(cards).toMatch(/<View ref=\{contentRef\} collapsable=\{false\}/);
  });
});

describe("#4656 device check: + Event loads the brand's events", () => {
  type Result = { data: unknown; error: unknown };
  const chain = (result: Result) => {
    const node: Record<string, jest.Mock> & { then?: unknown } = {};
    for (const method of ["select", "eq", "is", "in", "order", "limit"]) node[method] = jest.fn(() => node);
    node.then = (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject);
    return node;
  };
  const from = supabase.from as unknown as jest.Mock;
  afterEach(() => from.mockReset());

  it("never asks the dates view for event_type, and reads each kind from events", async () => {
    const view = chain({
      data: [
        { id: "e1", title: "Review Night", slug: "review-night", status: "scheduled", visibility: "public", master_start_at: null },
        { id: "t1", title: "Wythe Weekender", slug: "wythe", status: "scheduled", visibility: "hidden", master_start_at: null },
      ],
      error: null,
    });
    const kinds = chain({ data: [{ id: "e1", event_type: "event" }, { id: "t1", event_type: "trip" }], error: null });
    from.mockImplementation((relation: string) => (relation === "events" ? kinds : view));

    const events = await listLinkableEvents("brand-1", "lanternroom");

    expect(from).toHaveBeenCalledWith("events_with_master_date_view");
    expect(String(view.select.mock.calls[0][0])).not.toContain("event_type");
    expect(kinds.select).toHaveBeenCalledWith("id, event_type");
    expect(kinds.in).toHaveBeenCalledWith("id", ["e1", "t1"]);
    expect(events.map((event) => event.url)).toEqual([
      expect.stringMatching(/\/e\/lanternroom\/review-night$/),
      expect.stringMatching(/\/t\/lanternroom\/wythe$/),
    ]);
  });

  it("surfaces a failed read instead of an empty list", async () => {
    from.mockImplementation(() => chain({ data: null, error: new Error("column does not exist") }));
    await expect(listLinkableEvents("brand-1", "lanternroom")).rejects.toThrow("column does not exist");
  });
});

describe("#4656 device check: the line being typed in an email is never behind the keyboard", () => {
  // The keyboard-avoiding wrapper measures against its parent (the route root),
  // so the status bar and brand bar above the root were never counted and the
  // last ~1 line of the email plus its toolbar sat behind the keyboard.
  it("adds the route root's measured top on screen to the keyboard offset", () => {
    const source = composeSource();
    expect(source).toContain(
      "keyboardVerticalOffset={DONE_BAR_OCCUPIED + MIN_VISIBLE_CLEARANCE + hostWindowTop}",
    );
    expect(source).toMatch(/<View\s+ref=\{hostRef\}\s+onLayout=\{measureHostTop\}/);
    expect(source).toMatch(/hostRef\.current\?\.measureInWindow\(\(_x, y\) => setHostWindowTop\(Math\.max\(0, Math\.round\(y\)\)\)\)/);
    // Web keeps its viewport pin; the native measurement never runs there.
    expect(source).toMatch(/const measureHostTop = useCallback\(\(\): void => \{\s*if \(Platform\.OS === "web"\) return;/);
  });
});

describe("#4656 device check: the phone preview opens on the method being edited", () => {
  it("sets the preview tab to the edit tab before opening, and labels to match", () => {
    const source = composeSource();
    expect(source).toMatch(
      /const openPreviewOnEditTab = \(\): void => \{\s*if \(editTabsOn\) setPreviewTab\(activeEditTab\);\s*setShowPreview\(true\);\s*\};/,
    );
    expect(source).toContain("onPreview={openPreviewOnEditTab}");
    expect(source).toContain('previewOpensOn === "email" ? "Preview email" : "Preview message"');
  });
});
