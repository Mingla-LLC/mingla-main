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

import { ComposerMethodRow, methodRowModel } from "../ComposerMethodRow";
import { SmsComposeCard } from "../SmsComposeCard";
import {
  linkableEventUrl,
  listLinkableEvents,
  toLinkableEvents,
  type LinkableEventRow,
} from "../../../services/marketing/smsEventLinks";
import { revealFocusedField, revealOffset, TYPING_REVEAL_HEADROOM } from "../ComposerMethodCards";
import { smsCounterLine } from "../../../utils/smsCost";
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
  // #4656 design — one row is both "Send by" and the edit tabs.
  it("lists the methods that are on as tabs and the allowed ones that are off as + chips", () => {
    const model = methodRowModel(new Set(["email", "sms"]), {});
    expect(model.on).toEqual(["email", "sms"]);
    expect(model.addable).toEqual(["push"]);
    // A method this audience cannot use is neither a tab nor a + chip.
    expect(methodRowModel(new Set(["email"]), { push: "no Mingla accounts" })).toEqual({ on: ["email"], addable: ["sms"] });
  });

  it("marks the active tab, switches, and adds a method with its + chip", () => {
    const onSelect = jest.fn();
    const onToggle = jest.fn();
    const renderer = mount(
      <ComposerMethodRow selected={new Set(["email", "sms"])} active="email" onSelect={onSelect} onToggle={onToggle} />,
    );
    const text = treeText(renderer.toJSON());
    expect(text).toContain("Email");
    expect(text).toContain("SMS");
    expect(text).toContain("+ Push · free");
    expect(text).not.toContain("SEND BY");
    const tabs = renderer.root.findAll((node: any) => node.props.accessibilityRole === "tab" && node.props.onPress);
    expect(tabs).toHaveLength(2);
    expect(tabs[0].props.accessibilityState).toEqual({ selected: true });
    expect(tabs[1].props.accessibilityState).toEqual({ selected: false });
    act(() => tabs[1].props.onPress());
    expect(onSelect).toHaveBeenCalledWith("sms");
    act(() => renderer.root.findAll((node: any) => node.props.testID === "composer-add-method-push" && node.props.onPress)[0].props.onPress());
    expect(onToggle).toHaveBeenCalledWith("push");
    expect(onSelect).toHaveBeenLastCalledWith("push");
  });

  it("removes a method with the active tab's ✕ or a long press, but never the last one", () => {
    const onToggle = jest.fn();
    const two = mount(
      <ComposerMethodRow selected={new Set(["email", "sms"])} active="sms" onSelect={jest.fn()} onToggle={onToggle} />,
    );
    act(() => two.root.findAll((node: any) => node.props.testID === "composer-remove-method-sms" && node.props.onPress)[0].props.onPress());
    expect(onToggle).toHaveBeenCalledWith("sms");
    const emailTab = two.root.findAll((node: any) => node.props.testID === "composer-edit-tab-email" && node.props.onLongPress)[0];
    act(() => emailTab.props.onLongPress());
    expect(onToggle).toHaveBeenLastCalledWith("email");
    const one = mount(
      <ComposerMethodRow selected={new Set(["sms"])} active="sms" onSelect={jest.fn()} onToggle={jest.fn()} />,
    );
    expect(byTestId(one, "composer-remove-method-sms")).toHaveLength(0);
    const only = one.root.findAll((node: any) => node.props.testID === "composer-edit-tab-sms" && node.props.onPress)[0];
    expect(only.props.onLongPress).toBeUndefined();
  });

  it("the composer hides the email editor without unmounting it, and never stacks the cards under it on a phone", () => {
    const source = fs.readFileSync(
      path.join(__dirname, "../../../../app/(tabs)/marketing/campaigns/compose.tsx"),
      "utf8",
    );
    // #4656 design — tabs are on for native only, whenever two or more methods
    // are on; the method row is both "Send by" and the tabs.
    expect(source).toMatch(/const editTabsOn = !methodCardsFlow && sendChannels\.size > 1;/);
    expect(source).toContain("<ComposerMethodRow");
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
    const tabs = source.slice(source.indexOf("<ComposerMethodRow"), source.indexOf("/>", source.indexOf("<ComposerMethodRow")));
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
    expect(source).toMatch(/<ComposerMethodRow\s*slim=\{typingMode\}/);
    const renderer = mount(
      <ComposerMethodRow slim selected={new Set(["email", "sms"])} active="email" onSelect={jest.fn()} onToggle={jest.fn()} />,
    );
    const row = byTestId(renderer, "composer-edit-tabs")[0];
    expect(StyleSheet.flatten(row.props.style).padding).toBe(3);
    const tabs = renderer.root.findAll((node: any) => node.props.accessibilityRole === "tab" && node.props.onPress);
    expect(StyleSheet.flatten(tabs[0].props.style({ pressed: false })).minHeight).toBe(36);
    // While typing: tabs only, no + chips and no remove buttons.
    expect(byTestId(renderer, "composer-add-method-push")).toHaveLength(0);
    expect(byTestId(renderer, "composer-remove-method-email")).toHaveLength(0);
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

  it("scrolls the focused field's card back near the top once the rows collapse", () => {
    const scrollTo = jest.fn();
    // #4656 design — the card's top (with its heading), not the field, goes
    // just under the tabs: the field at 300 sits in the card that starts at 260.
    revealFocusedField({ scrollTo }, {} as never, field(300) as never, [0, 260, 600]);
    expect(scrollTo).toHaveBeenCalledWith({ y: 260 - TYPING_REVEAL_HEADROOM, animated: true });
    expect(TYPING_REVEAL_HEADROOM).toBe(12);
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

// #4656 design (approved by Seth, 1 Dec 2026): compact SMS card, typing reveal
// by card, SMS-only single box, preview clear of the Android status bar, quiet
// email toolbar. These pin each part of the design.
describe("#4656 design: compact SMS card", () => {
  it("says the count in plain words instead of an Encoding box", () => {
    expect(smsCounterLine({ encoding: "GSM-7", charCount: 118, segmentsPerRecipient: 1 })).toEqual({ text: "118 / 160 · 1 text each", warn: false });
    expect(smsCounterLine({ encoding: "UCS-2", charCount: 40, segmentsPerRecipient: 1 })).toEqual({ text: "40 / 70 with emoji · 1 text each", warn: false });
    expect(smsCounterLine({ encoding: "GSM-7", charCount: 214, segmentsPerRecipient: 2 })).toEqual({ text: "214 characters · 2 texts each", warn: true });
    expect(smsCounterLine({ encoding: "MMS", charCount: 300, segmentsPerRecipient: 1 }).text).toBe("300 characters · 1 picture message each");
  });

  it("has no Encoding / Per recipient box and puts + Event, + Form, + Photo and + Follow in one row", () => {
    const onFollow = jest.fn();
    const renderer = mount(
      <SmsComposeCard
        value="Hi"
        onChangeText={jest.fn()}
        reachableSms={3}
        currencyCode="NGN"
        brandId="b1"
        onAddEvent={jest.fn()}
        onAddForm={jest.fn()}
        onPickMedia={jest.fn()}
        onIncludeFollowCtaChange={onFollow}
      />,
    );
    const text = treeText(renderer.toJSON());
    expect(text).not.toContain("Encoding");
    expect(text).not.toContain("Per recipient");
    expect(text).not.toContain("GSM-7");
    expect(text).toContain("TEXT MESSAGE");
    expect(text).toContain("3 can get this");
    expect(text).toMatch(/\d+ \/ 160 · 1 text each/);
    const row = byTestId(renderer, "sms-chip-row")[0];
    const ids = row.findAll((node: any) => typeof node.props.testID === "string" && node.props.onPress).map((node: any) => node.props.testID);
    expect(ids).toEqual(["sms-add-event", "sms-add-form", "sms-add-photo", "sms-follow-link"]);
    const follow = renderer.root.findAll((node: any) => node.props.testID === "sms-follow-link" && node.props.onPress)[0];
    expect(follow.props.accessibilityState).toEqual({ checked: false, disabled: false });
    act(() => follow.props.onPress());
    expect(onFollow).toHaveBeenCalledWith(true);
  });

  it("shows ✓ Follow when the Follow link is on, and the counter warns past one text", () => {
    const renderer = mount(
      <SmsComposeCard value={"x".repeat(200)} onChangeText={jest.fn()} reachableSms={3} currencyCode="NGN" includeFollowCta onIncludeFollowCtaChange={jest.fn()} />,
    );
    const text = treeText(renderer.toJSON());
    expect(text).toContain("✓ Follow");
    expect(text).toMatch(/characters · 2 texts each/);
    const counter = renderer.root.findAll((node: any) => node.props.testID === "sms-counter" && typeof node.type === "string")[0];
    expect(StyleSheet.flatten(counter.props.style).color).toBeDefined();
  });
});

describe("#4656 picture texts: the composer's photo note", () => {
  it("says US and Canada get the photo and everyone else, Nigeria included, a link", () => {
    const renderer = mount(
      <SmsComposeCard
        value="Hi"
        onChangeText={jest.fn()}
        reachableSms={3}
        currencyCode="USD"
        media={[{ key: "m1", uri: null, uploading: false }]}
        onPickMedia={jest.fn()}
      />,
    );
    const text = treeText(renderer.toJSON());
    expect(text).toContain("US and Canadian numbers get the photo;");
    expect(text).toContain("other countries, Nigeria included, get a link to it.");
    expect(text).toContain("counts as 3 of your monthly texts");
    expect(text).not.toContain("Nigerian numbers get the words only");
  });
});

describe("#4656 design: typing keeps the card's heading in view", () => {
  it("scrolls to the top of the card that holds the field, just under the tabs", () => {
    expect(revealOffset([0, 260, 600], 300)).toBe(260 - TYPING_REVEAL_HEADROOM);
    expect(revealOffset([0, 260, 600], 120)).toBe(0);
    expect(revealOffset([], 400)).toBe(0);
  });
});

describe("#4656 design: SMS only is one message box", () => {
  it("hides the shared Title / message box when SMS is the only method", () => {
    const source = composeSource();
    expect(source).toContain('const sharedMessageShown = !(sendChannels.size === 1 && sendChannels.has("sms"));');
    expect(source).toMatch(/\) : sharedMessageShown \? \(\s*\/\* Email off/);
  });
});

describe("#4656 design: the preview clears the Android status bar", () => {
  it("pads the preview by the screen's top inset read outside the Modal, not a SafeAreaView inside it", () => {
    const source = composeSource();
    // A <SafeAreaView> inside the Modal measured its own window and read 0 on
    // Android (seen on the Samsung A72, 2 Dec): Done sat under the battery.
    expect(source).not.toMatch(/<SafeAreaView[^>]*previewTopInset/);
    expect(source).toContain("const previewTopInset = useSafeAreaInsets().top;");
    expect(source).toMatch(/Platform\.OS === "android" \? \(\s*<View\s*style=\{\[styles\.previewTopInset, \{ height: previewTopInset \}\]\}/);
    const header = source.indexOf("<View style={styles.previewHeader}>");
    expect(source.indexOf("composer-preview-top-inset")).toBeLessThan(header);
    // The hook runs in the screen, not inside the Modal's children.
    expect(source.indexOf("useSafeAreaInsets().top")).toBeLessThan(source.indexOf("visible={showPreview}"));
  });

  it("draws the preview window edge to edge on Android so the inset is the whole status bar", () => {
    const source = composeSource();
    expect(source).toMatch(/visible=\{showPreview\}[\s\S]{0,160}statusBarTranslucent/);
  });
});

describe("#4656 design: the SMS heading and reach note never collide", () => {
  const card = fs.readFileSync(path.join(__dirname, "../SmsComposeCard.tsx"), "utf8");
  const block = (name: string): string => {
    const start = card.indexOf(`  ${name}: {`);
    return card.slice(start, card.indexOf("  },", start));
  };

  it("keeps a 12 px gap and lets only the reach note shrink and wrap", () => {
    expect(block("headerRow")).toContain("gap: space[3]");
    expect(block("headerRow")).toContain('alignItems: "flex-start"');
    expect(block("label")).toContain("flexShrink: 0");
    expect(block("reach")).toContain("flexShrink: 1");
    expect(block("reach")).toContain("minWidth: 0");
    expect(block("reach")).toContain('textAlign: "right"');
  });
});

describe("#4656 design: a quieter email toolbar on the phone", () => {
  it("shows Bold / Italic / Underline / Link only while typing on a phone", () => {
    const source = composeSource();
    expect(source).toContain("formattingShown={methodCardsFlow || typingMode}");
    const bar = fs.readFileSync(path.join(__dirname, "../ComposerV2/InsertionBar.tsx"), "utf8");
    expect(bar).toMatch(/\{formattingShown \? \(<>\s*<Glyph\s*label="B"/);
    expect(bar).toContain("formattingShown = true,");
    const editor = fs.readFileSync(path.join(__dirname, "../ComposerV2/ComposerV2Editor.tsx"), "utf8");
    expect(editor).toContain("formattingShown={formattingShown}");
  });
});

describe("#4972 a paced send-now email never reads as going out in under a minute", () => {
  const note = "It goes out gradually, most engaged guests first, finishing by about Tue, Dec 22.";
  it("one method: the sheet gives the paced note instead", () => {
    const renderer = mount(
      <ComposerSentConfirmation visible isSendNow pacedNote={note} onDismiss={jest.fn()} onViewInCampaigns={jest.fn()} />,
    );
    const text = treeText(renderer.toJSON());
    expect(text).toContain(note);
    expect(text).not.toContain("under a minute");
  });
  it("several methods: the email row says Sending gradually with the finish; the others are unchanged", () => {
    const renderer = mount(
      <ComposerSentConfirmation
        visible
        isSendNow
        pacedNote={note}
        channelResults={[emailNow, pushNow]}
        onDismiss={jest.fn()}
        onViewInCampaigns={jest.fn()}
      />,
    );
    const email = treeText(byTestId(renderer, "composer-sent-row-email")[0]);
    expect(email).toContain("Sending gradually");
    expect(email).toContain(note);
    expect(email).not.toContain("under a minute");
  });
  it("not paced: the usual copy", () => {
    const renderer = mount(
      <ComposerSentConfirmation visible isSendNow pacedNote={null} onDismiss={jest.fn()} onViewInCampaigns={jest.fn()} />,
    );
    expect(treeText(renderer.toJSON())).toContain("Your campaign goes out in under a minute");
  });
});

describe("#4972 a Blast sent while paused is saved, and the sheet says so", () => {
  it("one method: Saved. It sends once the pause is lifted.", () => {
    const renderer = mount(
      <ComposerSentConfirmation visible isSendNow={false} held onDismiss={jest.fn()} onViewInCampaigns={jest.fn()} />,
    );
    const text = treeText(renderer.toJSON());
    expect(text).toContain("Saved.");
    expect(text).toContain("It sends once the pause is lifted.");
    expect(text).not.toContain("On the way");
    expect(text).not.toContain("Scheduled.");
    expect(text).not.toContain("under a minute");
  });
  it("several methods: the paused email row says Paused; push keeps its own row", () => {
    const renderer = mount(
      <ComposerSentConfirmation
        visible
        isSendNow
        held={false}
        channelResults={[{ ...emailNow, delivered: 0, held: true }, pushNow]}
        onDismiss={jest.fn()}
        onViewInCampaigns={jest.fn()}
      />,
    );
    const email = treeText(byTestId(renderer, "composer-sent-row-email")[0]);
    expect(email).toContain("Paused");
    expect(email).toContain("Saved. It sends once the pause is lifted.");
    expect(treeText(byTestId(renderer, "composer-sent-row-push")[0])).toContain("Sending now");
  });
});

