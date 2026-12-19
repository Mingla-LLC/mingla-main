// #4962 — the "Who gets this?" sheet: plain rows, the Friends of your followers
// states, importing into Your Book from the sheet, and every whole-sheet state.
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
let mockOnline = true;
jest.mock("../../ui/useShareNetworkState", () => ({ useShareNetworkState: () => mockOnline }));
let mockPhone = false;
jest.mock("../../../features/phone-contacts/canUsePhoneContacts", () => ({ useCanUsePhoneContacts: () => mockPhone }));
const mockFlowProps: { current: Record<string, any> | null } = { current: null };
jest.mock("../../../features/phone-contacts/LazyPhoneContactsFlow", () => ({
  LazyPhoneContactsFlow: (props: Record<string, any>) => {
    mockFlowProps.current = props;
    return null;
  },
}));
const mockToast = jest.fn();
jest.mock("../../ui/toastStore", () => ({
  nextToastEntryId: () => 1,
  useToastStore: { getState: () => ({ upsert: (entry: unknown) => mockToast(entry), remove: jest.fn() }) },
}));

let mockOrdersFail = false;
const mockFrom = jest.fn((table: string) => ({
  select: () =>
    table === "orders"
      ? {
          in: () => ({
            eq: async () => (mockOrdersFail
              ? { data: null, error: new Error("network") }
              : { data: mockOrders, error: null }),
          }),
        }
      : { eq: async () => ({ data: [], error: null }) },
}));
let mockOrders: unknown[] = [];
jest.mock("../../../services/supabase", () => ({ supabase: { from: (table: string) => mockFrom(table) } }));
jest.mock("../../../services/marketing/marketingAudienceService", () => ({ listEventAudiences: jest.fn(async () => []) }));
jest.mock("../../../services/marketing/eventInviteeAudienceService", () => ({ listEventInviteeAudiences: jest.fn(async () => []) }));
let mockBookTotal = 3;
jest.mock("../../../services/marketing/marketingCampaignService", () => ({
  getOrCreateMarketingBookAudience: jest.fn(async () => ({ audienceId: "book-audience", activeBookTotal: mockBookTotal })),
}));
jest.mock("../../../services/marketing/manualGroupService", () => ({ listManualGroups: jest.fn(async () => []) }));
const mockSummary = jest.fn(async (input: { sources: readonly string[] }) => ({
  peopleCount: input.sources.length === 0 ? 0 : 48,
  sources: [],
  followersTotal: mockFollowersTotal,
  followersAlsoInBook: 0,
}));
let mockFollowersTotal: number | null = 2;
jest.mock("../../../services/marketing/marketingCombinedAudienceService", () => ({
  getCombinedAudienceSummary: (input: { sources: readonly string[] }) => mockSummary(input),
}));

import {
  AudiencePickerSheet,
  circleRow,
  methodBlockedLine,
  ROW_COUNTING,
  ROW_COUNT_FAILED,
  type CircleAudiencePickerState,
} from "../AudiencePickerSheet";
import { composeImportHref, parseBookBefore } from "../../../features/contact-import/composeImportLink";
import { composeReturnHref } from "../../../features/contact-import/composeReturn";
import { pickerDoneLabel } from "../../../features/marketing/blastSendModel";
import { ComposerStepWho } from "../ComposerStepWho";
import {
  __forgetInMemoryComposeStashesForTest,
  stashComposeForImport,
  takeComposeImportStash,
} from "../../../features/contact-import/composeImportStash";
import {
  TILE_FILE_ACTION,
  TILE_FILE_BODY,
  TILE_FILE_TITLE,
  TILE_PHONE_ACTION,
  TILE_PHONE_BODY,
  TILE_PHONE_TITLE,
} from "../../people/EmptyBookContactsTile";
import { addedAndSelectedBanner } from "../../../features/invites/inviteSelectionModel";
import { PICKER_IMPORT_COPY, pickerAddedBanner } from "../AudiencePickerSheet";
import fs from "fs";
import path from "path";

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

const READY: CircleAudiencePickerState = {
  followers: { count: 2, state: "ready", enabled: true },
  extended: { count: 40, state: "ready", enabled: true },
};

const mounted: any[] = [];
afterEach(async () => {
  await TestRenderer.act(async () => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
  mockOnline = true;
  mockPhone = false;
  mockOrdersFail = false;
  mockOrders = [];
  mockBookTotal = 3;
  mockFollowersTotal = 2;
  mockFlowProps.current = null;
  mockToast.mockReset();
  mockSummary.mockClear();
});

async function mount(extra: Partial<React.ComponentProps<typeof AudiencePickerSheet>> = {}, reach = READY) {
  let tree: any;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      <AudiencePickerSheet
        visible
        actorId="actor-1"
        brandId="brand-1"
        brandName="Harmattan Club"
        selectedAudienceId={null}
        onClose={jest.fn()}
        onSelect={jest.fn()}
        bookBlastEnabled
        circleAudienceEnabled
        circleReach={reach}
        multiSelect={{ selectedKeys: [], onDone: jest.fn() }}
        {...extra}
      />,
    );
  });
  await TestRenderer.act(async () => { await settle(); });
  await TestRenderer.act(async () => { await settle(); });
  mounted.push(tree);
  return tree;
}
const row = (tree: any, name: string) =>
  tree.root.findAll(
    (node: any) =>
      node.props.accessibilityRole === "checkbox" &&
      typeof node.props.accessibilityLabel === "string" &&
      node.props.accessibilityLabel.startsWith(`${name},`) &&
      node.props.onPress,
  )[0];
const byTestId = (tree: any, id: string) =>
  tree.root.findAll((node: any) => node.props.testID === id && node.props.onPress)[0];

describe("#4962 circle rows, pure", () => {
  const base = { followersTotal: null, followersZero: false, brandName: "Harmattan Club", channels: ["email"] as const };
  it("Friends of your followers is a normal group with people in it", () => {
    expect(circleRow({ ...base, ring: "extended", state: READY.extended })).toEqual({
      name: "Friends of your followers",
      line: "Their friends, and people who came to your events",
      slot: { kind: "count", people: 40 },
      pickable: true,
    });
  });
  it("a count the server is still building says so and cannot be ticked", () => {
    const shaped = circleRow({ ...base, ring: "extended", state: { count: null, state: "unavailable", enabled: true, reasonCode: "refresh_pending" } });
    expect(shaped).toMatchObject({ line: "Counting. Ready in a few minutes.", slot: { kind: "spinner" }, pickable: false });
  });
  it("a failed count offers Try again in the count's place", () => {
    const onRetry = jest.fn();
    const shaped = circleRow({ ...base, ring: "followers", onRetry, state: { count: null, state: "unavailable", enabled: true, reasonCode: "request_failed" } });
    expect(shaped.line).toBe("Couldn’t count right now");
    expect(shaped.slot).toEqual({ kind: "retry", onRetry });
  });
  it("zero followers explains both follower rows", () => {
    // #4962 (one owner): the Followers row reads followersTotal only.
    expect(circleRow({ ...base, followersTotal: 0, ring: "followers", state: { count: 0, state: "ready", enabled: true } }).line).toBe("No followers yet");
    expect(circleRow({ ...base, followersZero: true, ring: "extended", state: { count: 0, state: "ready", enabled: true } }).line)
      .toBe("Starts when people follow you");
  });
  it("a method that cannot reach the group names itself", () => {
    expect(methodBlockedLine(["sms"])).toBe("Can’t get texts yet. Pick Email or Push.");
    expect(methodBlockedLine(["email"])).toBe("Can’t get emails yet. Pick Text or Push.");
    const shaped = circleRow({ ...base, channels: ["sms"], ring: "extended", state: { count: 40, state: "ready", enabled: false } });
    expect(shaped).toMatchObject({ line: "Can’t get texts yet. Pick Email or Push.", slot: { kind: "count", people: 40 }, pickable: false });
  });
  it("Done keeps the last total while recounting", () => {
    expect(pickerDoneLabel({ state: "counting", last: 48 })).toBe("Done · 48 people");
  });
});

describe("#4962 the sheet", () => {
  it("shows Friends of your followers with its count and lets the host tick it", async () => {
    const tree = await mount();
    expect(row(tree, "Friends of your followers").props.accessibilityLabel)
      .toBe("Friends of your followers, 40 people. Their friends, and people who came to your events.");
    await TestRenderer.act(async () => row(tree, "Friends of your followers").props.onPress());
    expect(row(tree, "Friends of your followers").props.accessibilityState.checked).toBe(true);
  });

  it("shows a spinner in the count slot while friends of followers are counting", async () => {
    const tree = await mount({}, { ...READY, extended: { count: null, state: "unavailable", enabled: true, reasonCode: "refresh_pending" } });
    expect(text(tree.toJSON())).toContain("Counting. Ready in a few minutes.");
    const spinner = tree.root.findAll((node: any) => node.props.accessibilityLabel === "Counting Friends of your followers");
    expect(spinner.length).toBeGreaterThan(0);
  });

  it("no import entry for a host who cannot import", async () => {
    const tree = await mount({ canImport: false, onImportFile: jest.fn() });
    expect(byTestId(tree, "audience-import-entry")).toBeUndefined();
  });

  it("Add from my contacts opens the phone flow inside the sheet; people added are ticked and announced", async () => {
    mockPhone = true;
    const tree = await mount({ canImport: true });
    const entry = byTestId(tree, "audience-import-entry");
    expect(entry.props.accessibilityLabel).toBe("Add from my contacts to Your Book");
    await TestRenderer.act(async () => entry.props.onPress());
    expect(mockFlowProps.current?.visible).toBe(true);
    expect(mockFlowProps.current?.mode).toBe("book");
    mockBookTotal = 15;
    await TestRenderer.act(async () => mockFlowProps.current?.onAdded({ brandPersonIds: new Array(12).fill("p"), withPhone: [], skipped: 0 }));
    await TestRenderer.act(async () => { await settle(); });
    await TestRenderer.act(async () => { await settle(); });
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ kind: "success", message: "12 people added to Your Book and selected." }));
    expect(row(tree, "Your Book").props.accessibilityLabel).toContain("15 people");
    expect(row(tree, "Your Book").props.accessibilityState.checked).toBe(true);
  });

  it("nothing imported changes nothing and says nothing", async () => {
    mockPhone = true;
    const tree = await mount({ canImport: true });
    await TestRenderer.act(async () => byTestId(tree, "audience-import-entry").props.onPress());
    await TestRenderer.act(async () => mockFlowProps.current?.onAdded({ brandPersonIds: [], withPhone: [], skipped: 0 }));
    expect(mockToast).not.toHaveBeenCalled();
    expect(row(tree, "Your Book").props.accessibilityState.checked).toBe(false);
  });

  it("an empty Book becomes the import card; on the web it is Import a file", async () => {
    mockBookTotal = 0;
    const onImportFile = jest.fn();
    const tree = await mount({ canImport: true, onImportFile });
    const out = text(tree.toJSON());
    expect(out).toContain("Bring in your contacts");
    expect(out).toContain("Upload a CSV of people you know.");
    await TestRenderer.act(async () => byTestId(tree, "audience-import-entry").props.onPress());
    expect(onImportFile).toHaveBeenCalledWith(0);
  });

  it("back from a file import: the people it added are ticked and announced once", async () => {
    mockBookTotal = 115;
    const handled = jest.fn();
    const tree = await mount({ canImport: true, onImportFile: jest.fn(), importReturn: { bookBefore: 3 }, onImportReturnHandled: handled });
    expect(row(tree, "Your Book").props.accessibilityState.checked).toBe(true);
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ message: "112 people added to Your Book and selected." }));
    expect(handled).toHaveBeenCalledTimes(1);
  });

  it("back from a file import that added no one: nothing ticked, no message", async () => {
    const handled = jest.fn();
    const tree = await mount({ importReturn: { bookBefore: 3 }, onImportReturnHandled: handled });
    expect(row(tree, "Your Book").props.accessibilityState.checked).toBe(false);
    expect(mockToast).not.toHaveBeenCalled();
    expect(handled).toHaveBeenCalledTimes(1);
  });

  it("#4962 rework: a Followers count still being made is asked for again, then shown", async () => {
    mockFollowersTotal = null;
    const tree = await mount();
    expect(text(tree.toJSON())).toContain("Counting. Ready in a few minutes.");
    const firstReads = mockSummary.mock.calls.filter(([input]) => input.sources.length === 0).length;
    mockFollowersTotal = 7;
    await TestRenderer.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5_300));
    });
    expect(mockSummary.mock.calls.filter(([input]) => input.sources.length === 0).length).toBeGreaterThan(firstReads);
    const followers = row(tree, "Followers");
    expect(followers.props.accessibilityLabel).toContain("7");
  }, 15_000);

  it("nobody to send to yet: one card with the next steps", async () => {
    mockBookTotal = 0;
    mockFollowersTotal = 0;
    const goToPeople = jest.fn();
    const tree = await mount({ canImport: true, onImportFile: jest.fn(), onGoToPeople: goToPeople }, {
      followers: { count: 0, state: "ready", enabled: true },
      extended: { count: 0, state: "ready", enabled: true },
    });
    const out = text(tree.toJSON());
    expect(out).toContain("No one to send to yet");
    expect(out).toContain("Add people to Your Book, or share your brand page so people can follow you.");
    expect(out).toContain("Pick at least one group");
    const go = tree.root.findAll((node: any) => node.props.accessibilityLabel === "Go to People" && node.props.onPress)[0];
    await TestRenderer.act(async () => go.props.onPress());
    expect(goToPeople).toHaveBeenCalledTimes(1);
  });

  it("a whole-sheet failure says so, with Try again; offline has its own words", async () => {
    mockOrdersFail = true;
    const tree = await mount();
    expect(text(tree.toJSON())).toContain("Couldn’t load your groups. Check your connection and try again.");
    mockOnline = false;
    const offline = await mount();
    expect(text(offline.toJSON())).toContain("You’re offline. Connect to load your groups.");
    const retry = offline.root.findAll((node: any) => node.props.accessibilityLabel === "Try again" && node.props.onPress)[0];
    mockOrdersFail = false;
    await TestRenderer.act(async () => retry.props.onPress());
    await TestRenderer.act(async () => { await settle(); });
    expect(text(offline.toJSON())).toContain("Your Book");
  });

  it("Select all becomes Clear all and takes only groups with people", async () => {
    const tree = await mount();
    const selectAll = byTestId(tree, "audience-picker-select-all");
    expect(selectAll.props.accessibilityLabel).toBe("Select all groups");
    await TestRenderer.act(async () => selectAll.props.onPress());
    expect(byTestId(tree, "audience-picker-select-all").props.accessibilityLabel).toBe("Clear all groups");
    expect(row(tree, "Followers").props.accessibilityState.checked).toBe(true);
  });
});

describe("#4962 the composer's audience line", () => {
  const who = (props: Partial<React.ComponentProps<typeof ComposerStepWho>>) => {
    let tree: any;
    TestRenderer.act(() => {
      tree = TestRenderer.create(
        <ComposerStepWho audienceName="Your Book + Followers" reachableEmail={null} totalAudience={null} onOpenPicker={jest.fn()} {...props} />,
      );
    });
    mounted.push(tree);
    return text(tree.toJSON());
  };
  it("names the method, never reachable", () => {
    expect(who({ audienceLine: "48 people · 41 by email" })).toContain("48 people · 41 by email");
    const fallback = who({ totalAudience: 8, reachableEmail: 6 });
    expect(fallback).toContain("8 people · 6 by email");
    expect(fallback).not.toContain("reachable");
  });
  it("says Counting… while the total is counted, not a stale number", () => {
    const out = who({ counting: true, totalAudience: 9, reachableEmail: 8, audienceLine: null });
    expect(out).toContain("Counting…");
    expect(out).not.toContain("9 people");
  });
});

describe("#4962 the CSV import round trip", () => {
  it("opens the import with the draft and Book count, and returns to the sheet", () => {
    const id = "0b9e8f6a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
    expect(composeImportHref("brand-1", id, 8)).toBe(`/(tabs)/people/import?returnTo=compose&brandId=brand-1&draft=${id}&bookBefore=8`);
    expect(composeImportHref("brand-1", null, null)).toBe("/(tabs)/people/import?returnTo=compose&brandId=brand-1");
    expect(composeReturnHref(id, "8")).toBe(`/(tabs)/marketing/campaigns/compose?draft=${id}&openAudience=1&bookBefore=8`);
    expect(composeReturnHref("not-a-uuid", "x")).toBe("/(tabs)/marketing/campaigns/compose?openAudience=1");
    expect(parseBookBefore("12")).toBe(12);
    expect(parseBookBefore(["3"])).toBe(3);
    expect(parseBookBefore("-1")).toBeNull();
    expect(parseBookBefore(undefined)).toBeNull();
  });
});

describe("#4962 typed text survives Import a file without a draft", () => {
  it("the stash hands back exactly what was typed, once, for that brand only", () => {
    stashComposeForImport("brand-1", {
      subject: "Friday at Harmattan",
      body: "<p>Doors at 9.</p>",
      smsBody: "Doors at 9. Reply STOP to opt out",
      pushBody: null,
      sendChannels: ["email", "sms"],
    });
    expect(takeComposeImportStash("brand-2")).toBeNull();
    expect(takeComposeImportStash("brand-1")).toEqual({
      subject: "Friday at Harmattan",
      body: "<p>Doors at 9.</p>",
      smsBody: "Doors at 9. Reply STOP to opt out",
      pushBody: null,
      sendChannels: ["email", "sms"],
    });
    expect(takeComposeImportStash("brand-1")).toBeNull();
  });

  it("a web reload on the import page keeps the typed text (this tab's session storage)", () => {
    const store = new Map<string, string>();
    const fake = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const g = globalThis as { sessionStorage?: unknown };
    const before = g.sessionStorage;
    g.sessionStorage = fake;
    try {
      stashComposeForImport("brand-1", {
        subject: "Friday at Harmattan", body: "<p>Doors at 9.</p>", smsBody: null, pushBody: "Doors at 9", sendChannels: ["email", "push"],
      });
      __forgetInMemoryComposeStashesForTest(); // the reload
      expect(takeComposeImportStash("brand-2")).toBeNull();
      expect(takeComposeImportStash("brand-1")).toEqual({
        subject: "Friday at Harmattan", body: "<p>Doors at 9.</p>", smsBody: null, pushBody: "Doors at 9", sendChannels: ["email", "push"],
      });
      expect(store.size).toBe(0);
      expect(takeComposeImportStash("brand-1")).toBeNull();
      // A tampered or foreign value is ignored, never restored.
      store.set("mingla.composeImportStash.brand-1", JSON.stringify({ subject: 1, body: "x", smsBody: null, pushBody: null, sendChannels: [] }));
      expect(takeComposeImportStash("brand-1")).toBeNull();
      store.set("mingla.composeImportStash.brand-1", JSON.stringify({ subject: "", body: "x", smsBody: null, pushBody: null, sendChannels: ["fax"] }));
      expect(takeComposeImportStash("brand-1")).toBeNull();
    } finally {
      g.sessionStorage = before;
    }
  });

  it("the composer stashes before opening the import and restores on the way back", () => {
    const compose = fs.readFileSync(path.join(__dirname, "../../../../app/(tabs)/marketing/campaigns/compose.tsx"), "utf8");
    const handler = compose.slice(compose.indexOf("const handleImportFile"), compose.indexOf("const reopenAfterImport"));
    expect(handler.indexOf("stashComposeForImport(brandId")).toBeGreaterThan(-1);
    expect(handler.indexOf("stashComposeForImport(brandId")).toBeLessThan(handler.indexOf("router.push(composeImportHref"));
    expect(compose).toMatch(/takeComposeImportStash\(brandId\)[\s\S]*?setSubject\(stash\.subject\)[\s\S]*?setBody\(stash\.body\)/);
  });
});

describe("#4962 the sheet matches the composer's theme", () => {
  it("uses the Host shell theme (dark until the composer has its light phase)", () => {
    const sheet = fs.readFileSync(path.join(__dirname, "../AudiencePickerSheet.tsx"), "utf8");
    expect(sheet).toContain("const theme = useHostShellTheme();");
    expect(sheet).not.toMatch(/useHostTheme\(\)/);
  });
});

describe("#4962 the picker's import words stay the empty-Book tile's words", () => {
  it("matches EmptyBookContactsTile and the invite step's banner", () => {
    expect(PICKER_IMPORT_COPY).toEqual({
      phoneTitle: TILE_PHONE_TITLE,
      phoneBody: TILE_PHONE_BODY,
      phoneAction: TILE_PHONE_ACTION,
      fileTitle: TILE_FILE_TITLE,
      fileBody: TILE_FILE_BODY,
      fileAction: TILE_FILE_ACTION,
    });
    for (const n of [0, 1, 2, 40]) expect(pickerAddedBanner(n)).toBe(addedAndSelectedBanner(n));
  });

  it("the composer's chunk imports neither module (they would land in the eager web chunk)", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "AudiencePickerSheet.tsx"), "utf8");
    expect(src).not.toMatch(/from "\.\.\/people\/EmptyBookContactsTile"/);
    expect(src).not.toMatch(/from "\.\.\/\.\.\/features\/invites\/inviteSelectionModel"/);
  });
});

// #4962 (reach count fix) — the Followers row is the one server count
// (followersTotal, private.issue_4962_followers_reach); no Math.max patch-up.
describe("#4962 the picker's Followers row is the one server count", () => {
  const base = { brandName: "Harmattan Club", channels: ["email"] as const, followersZero: false };
  const ready = { count: 1, state: "ready" as const, enabled: true };
  test("shows followersTotal even when the snapshot count (non-Book followers) is smaller", () => {
    expect(circleRow({ ...base, ring: "followers", state: ready, followersTotal: 3 }).slot).toEqual({ kind: "count", people: 3 });
  });
  test("never patches with the circle count: a smaller total wins", () => {
    expect(circleRow({ ...base, ring: "followers", state: { ...ready, count: 9 }, followersTotal: 3 }).slot)
      .toEqual({ kind: "count", people: 3 });
  });
  test("still counting, or failed with a retry, when the total is missing", () => {
    expect(circleRow({ ...base, ring: "followers", state: ready, followersTotal: null }))
      .toMatchObject({ line: ROW_COUNTING, slot: { kind: "spinner" }, pickable: false });
    const onRetryCount = jest.fn();
    const failed = circleRow({ ...base, ring: "followers", state: ready, followersTotal: null, followersFailed: true, onRetryCount });
    expect(failed).toMatchObject({ line: ROW_COUNT_FAILED, slot: { kind: "retry" }, pickable: false });
  });
  test("Friends of your followers keeps its own count", () => {
    expect(circleRow({ ...base, ring: "extended", state: { ...ready, count: 40 }, followersTotal: 3 }).slot)
      .toEqual({ kind: "count", people: 40 });
  });
});
